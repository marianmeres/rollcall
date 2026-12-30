import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type RollcallOptions, resolveOptions } from "../src/options.ts";
import { describeAdapters, resolveAdapters, runCheck } from "../src/probe/adapters.ts";
import { createProbe } from "../src/probe/fetch.ts";
import { valueAt } from "../src/probe/path.ts";
import type {
	CheckAdapter,
	CheckContext,
	CheckResult,
	GrpcHealthResponse,
	ProbeResponse,
} from "../src/probe/types.ts";
import { handTimers } from "./helpers.ts";

const URL_A = "https://shop.example/health";
const TIMEOUT_MS = 7_000;

type Settings = Record<string, unknown>;

const adapters = resolveAdapters(resolveOptions());

function builtIn(name: string): CheckAdapter {
	const adapter = adapters.get(name);
	assert.ok(adapter, name);
	return adapter;
}

const refusal = (name: string, settings: Settings) =>
	builtIn(name).validate?.(settings) ?? null;

/** What a probe resolves with when a response arrives. */
const answer = (status: number, body: unknown = ""): ProbeResponse => ({
	ok: true,
	status,
	headers: new Headers(),
	finalUrl: URL_A,
	redirects: [],
	elapsedMs: 42,
	text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

/** What it resolves with when none does. */
const noAnswer = (error: NonNullable<ProbeResponse["error"]>): ProbeResponse => ({
	ok: false,
	status: null,
	headers: null,
	finalUrl: null,
	redirects: [],
	elapsedMs: 42,
	text: async () => "",
	error,
});

function context(
	overrides: Partial<CheckContext> = {},
	response: ProbeResponse = answer(200),
) {
	const calls: Parameters<CheckContext["probe"]>[] = [];
	const ctx: CheckContext = {
		endpoint: { id: "shop", url: URL_A },
		settings: {},
		timeoutMs: TIMEOUT_MS,
		probe: async (...args) => {
			calls.push(args);
			return response;
		},
		grpcHealth: async () => assert.fail("no gRPC server is asked"),
		now: () => 0,
		...overrides,
	};
	return { ctx, calls };
}

/** Runs a built-in adapter against one response, with settings it has to accept. */
async function check(name: string, settings: Settings, response: ProbeResponse) {
	assert.equal(refusal(name, settings), null);
	return await runCheck(builtIn(name), context({ settings }, response).ctx);
}

function assertFails(result: CheckResult, message: string): void {
	assert.deepEqual({ ok: result.ok, message: result.message }, { ok: false, message });
}

describe("every built-in adapter that asks a URL", () => {
	// settings with which each passes on `PASSING`
	const PASSING = answer(200, { status: "ok" });
	const cases: [name: string, settings: Settings][] = [
		["http", {}],
		["json", {}],
		["html", { contains: "ok" }],
	];

	for (const [name, settings] of cases) {
		test(`${name} asks the endpoint's URL, or its own, within the time limit`, async () => {
			const own = "http://127.0.0.1:3000/up";
			for (const [url, asked] of [
				[undefined, URL_A],
				[own, own],
			] as const) {
				const { ctx, calls } = context(
					{ settings: url ? { ...settings, url } : settings },
					PASSING,
				);
				const result = await runCheck(builtIn(name), ctx);
				assert.equal(result.ok, true);
				assert.equal(result.status, 200);
				assert.equal(result.elapsedMs, 42);
				assert.equal(result.message, "HTTP 200");
				assert.deepEqual(calls, [[asked, { timeoutMs: TIMEOUT_MS }]]);
			}
		});

		test(`${name} fails on another status, whatever the body`, async () => {
			for (const status of [304, 404, 503]) {
				const result = await check(
					name,
					settings,
					answer(status, { status: "ok" }),
				);
				assertFails(result, `HTTP ${status}`);
				assert.equal(result.status, status);
				assert.equal(result.elapsedMs, 42);
			}
		});

		test(`${name} fails with the reason when no response arrives`, async () => {
			for (const error of [
				{ kind: "timeout", message: "timeout after 7 s" },
				{ kind: "refused_target", message: "address not allowed (link-local)" },
			] as const) {
				const result = await check(name, settings, noAnswer(error));
				assertFails(result, error.message);
				assert.equal(result.status, null);
			}
		});

		test(`${name} fails without any URL`, async () => {
			const { ctx, calls } = context({
				settings,
				endpoint: { id: "shop", url: null },
			});
			assertFails(await runCheck(builtIn(name), ctx), "there is no URL to check");
			assert.equal(calls.length, 0);
		});

		test(`${name} refuses a setting it does not know, and a bad URL`, () => {
			assert.equal(
				refusal(name, { ...settings, colour: "red" }),
				'"colour" is not a setting of this adapter',
			);
			for (const url of ["shop.example", "ftp://shop.example/", "file:///etc"]) {
				assert.equal(
					refusal(name, { ...settings, url }),
					"url must be an http or https address",
				);
			}
			for (const url of [null, 5, "", "  "]) {
				assert.equal(
					refusal(name, { ...settings, url }),
					"url must be a text that is not empty",
				);
			}
		});
	}
});

describe("http", () => {
	test("passes on any 2xx status", async () => {
		for (const status of [200, 204, 299]) {
			const result = await check("http", {}, answer(status));
			assert.equal(result.ok, true, String(status));
			assert.equal(result.message, `HTTP ${status}`);
		}
	});

	test("passes on a listed status too, given as a number or as text", async () => {
		for (const expectStatus of [
			[401, 403],
			["401", "403"],
		]) {
			const settings = { expectStatus };
			assert.equal((await check("http", settings, answer(403))).ok, true);
			assert.equal((await check("http", settings, answer(200))).ok, true);
			assertFails(await check("http", settings, answer(404)), "HTTP 404");
		}
	});

	test("refuses a list that holds anything but statuses", () => {
		for (const bad of [0, 99, 600, 401.5, "", "ok", null, true]) {
			assert.equal(
				refusal("http", { expectStatus: [401, bad] }),
				"expectStatus must hold HTTP statuses, such as 401",
				String(bad),
			);
		}
		assert.equal(
			refusal("http", { expectStatus: 401 }),
			"expectStatus must be a list",
		);
	});
});

describe("json", () => {
	test("passes on any JSON body when it has no path", async () => {
		for (const body of ["{}", "null", "[]", '"ok"']) {
			const result = await check("json", {}, answer(200, body));
			assert.equal(result.ok, true, body);
			assert.deepEqual(result.declared, {});
			assert.deepEqual(result.flags, []);
		}
	});

	test("fails on a body that is not JSON", async () => {
		for (const body of ["", "<p>ok</p>", '{"status":']) {
			assertFails(
				await check("json", {}, answer(200, body)),
				"the body is not JSON",
			);
		}
	});

	test("passes when the value at the path, as text, is the expected one", async () => {
		const body = { db: { up: true, nodes: [{ n: 3 }] }, status: "ok" };
		for (const [path, equals] of [
			["status", "ok"],
			["db.up", "true"],
			["db.nodes.0.n", "3"],
		]) {
			const result = await check("json", { path, equals }, answer(200, body));
			assert.equal(result.ok, true, path);
		}
	});

	test("fails on another value there, and on none", async () => {
		const body = { status: "degraded", n: 5, db: { up: true }, last: null };
		for (const [path, got] of [
			["status", '"degraded"'],
			["n", "5"],
			["db", '{"up":true}'],
			["last", "null"],
			["missing", "nothing"],
			["db.up.more", "nothing"],
			["constructor.name", "nothing"],
		]) {
			assertFails(
				await check("json", { path, equals: "ok" }, answer(200, body)),
				`expected "ok" at ${path}, got ${got}`,
			);
		}
	});

	test("reads strings, numbers and booleans, and skips the rest", async () => {
		const read = {
			version: "app.version",
			replicas: "replicas",
			beta: "beta",
			nothing: "missing",
			empty: "last",
			whole: "app",
			list: "list",
		};
		const body = {
			app: { version: "2.4.1" },
			replicas: 3,
			beta: false,
			last: null,
			list: [1],
		};
		const { ok, declared } = await check("json", { read }, answer(200, body));
		assert.equal(ok, true);
		assert.deepEqual(declared, { version: "2.4.1", replicas: "3", beta: "false" });
	});

	test("reads also when the expected value is not there", async () => {
		const settings = { path: "status", equals: "ok", read: { version: "version" } };
		const body = { status: "degraded", version: "2.4.1" };
		const { ok, declared } = await check("json", settings, answer(200, body));
		assert.equal(ok, false);
		assert.deepEqual(declared, { version: "2.4.1" });
	});

	test("cuts what it reads to 4000 characters, and never through one", async () => {
		const read = { long: "long", emoji: "emoji" };
		const body = { long: "x".repeat(4001), emoji: `${"x".repeat(3999)}😀` };
		const { declared } = await check("json", { read }, answer(200, body));
		assert.equal(declared?.long, "x".repeat(4000));
		assert.equal(declared?.emoji, `${"x".repeat(3999)}�`);
	});

	test("refuses a path without a value to expect, and the reverse", () => {
		const message = "path and equals are needed together";
		assert.equal(refusal("json", { path: "status" }), message);
		assert.equal(refusal("json", { equals: "ok" }), message);
	});

	test("refuses a value of another type", () => {
		for (const [settings, message] of [
			[{ path: 1, equals: "1" }, "path must be a text that is not empty"],
			[{ path: "n", equals: 1 }, "equals must be a text that is not empty"],
			[{ contract: "yes" }, "contract must be true or false"],
			[
				{ read: ["version"] },
				"read must be an object whose values are texts that are not empty",
			],
			[
				{ read: { version: "" } },
				"read must be an object whose values are texts that are not empty",
			],
		] as const) {
			assert.equal(refusal("json", settings), message);
		}
	});

	test("refuses to read into a key that metadata cannot have", () => {
		assert.equal(
			refusal("json", { read: { version: "v", "my key": "k" } }),
			'read: "my key" cannot be a metadata key',
		);
	});
});

describe("json with the contract", () => {
	const settings = { contract: true };
	const body = {
		status: "ok",
		id: "shop",
		version: "2.4.1",
		commit: "a1b2c3d",
		bootTime: "2026-12-23T13:11:00Z",
	};
	const declared = {
		version: "2.4.1",
		commit: "a1b2c3d",
		bootTime: "2026-12-23T13:11:00Z",
	};

	test("passes on the status ok and reads the three keys", async () => {
		const result = await check("json", settings, answer(200, body));
		assert.equal(result.ok, true);
		assert.deepEqual(result.declared, declared);
		assert.deepEqual(result.flags, []);
	});

	test("fails on another status in the body, and on none", async () => {
		const degraded = await check(
			"json",
			settings,
			answer(200, { ...body, status: "degraded" }),
		);
		assertFails(degraded, 'expected "ok" at status, got "degraded"');
		assert.deepEqual(degraded.declared, declared);
		assertFails(
			await check("json", settings, answer(200, {})),
			'expected "ok" at status, got nothing',
		);
	});

	test("flags the id of another endpoint, and still passes", async () => {
		const wrong = { ...body, id: "cart" };
		const result = await check("json", settings, answer(200, wrong));
		assert.equal(result.ok, true);
		assert.deepEqual(result.flags, ["id_mismatch"]);
		// without the contract an id in the body means nothing
		assert.deepEqual((await check("json", {}, answer(200, wrong))).flags, []);
	});

	test("does not flag a body without an id", async () => {
		for (const id of [undefined, null]) {
			const result = await check("json", settings, answer(200, { ...body, id }));
			assert.deepEqual(result.flags, []);
		}
	});

	test("can expect and read more", async () => {
		const more = {
			contract: true,
			path: "db",
			equals: "up",
			read: { region: "region", version: "db" },
		};
		const result = await check(
			"json",
			more,
			answer(200, { ...body, db: "up", region: "eu" }),
		);
		assert.equal(result.ok, true);
		assert.deepEqual(result.declared, { ...declared, region: "eu", version: "up" });
		assertFails(
			await check("json", more, answer(200, { ...body, db: "off" })),
			'expected "up" at db, got "off"',
		);
	});
});

describe("html", () => {
	const page = answer(
		200,
		`<!doctype html><html><head><title>Status</title></head><body>
			<h1>Shop</h1>
			<p id="status">All systems
				<b>operational</b></p>
			<p class="note"></p>
			<script>const hidden = "Outage";</script>
		</body></html>`,
	);

	test("passes when an element matches the selector, even an empty one", async () => {
		for (const selector of ["#status", "p > b", ".note"]) {
			const result = await check("html", { selector }, page);
			assert.equal(result.ok, true, selector);
		}
	});

	test("fails when nothing matches it", async () => {
		assertFails(
			await check("html", { selector: "#gone" }, page),
			"nothing matches #gone",
		);
		assertFails(
			await check("html", { selector: "#gone", contains: "Shop" }, page),
			"nothing matches #gone",
		);
		assertFails(
			await check("html", { selector: "p" }, answer(200, "")),
			"nothing matches p",
		);
	});

	test("looks for the text in the first match only", async () => {
		const contains = "systems operational";
		const passing = await check("html", { selector: "p", contains }, page);
		assert.equal(passing.ok, true);
		assertFails(
			await check("html", { selector: "h1", contains }, page),
			'"systems operational" is not in h1',
		);
	});

	test("looks for the text on the whole page without a selector", async () => {
		// line breaks and indentation count as one space, on both sides
		for (const contains of [
			"Shop All systems operational",
			"systems\n operational",
		]) {
			assert.equal((await check("html", { contains }, page)).ok, true, contains);
		}
		for (const contains of ["Outage", "shop"]) {
			assertFails(
				await check("html", { contains }, page),
				`"${contains}" is not in the page`,
			);
		}
	});

	test("refuses settings with nothing to look for", () => {
		assert.equal(refusal("html", {}), "selector or contains is needed");
		assert.equal(refusal("html", { url: URL_A }), "selector or contains is needed");
		assert.equal(
			refusal("html", { contains: " " }),
			"contains must be a text that is not empty",
		);
	});

	test("refuses a selector the library cannot use", () => {
		for (const selector of ["div[", "#", "p:nonsense", "a,,b", ".a > .b:foo(2)"]) {
			assert.equal(
				refusal("html", { selector }),
				`"${selector}" is not a selector that can be used`,
			);
		}
	});
});

describe("grpc", () => {
	const TARGET = "grpc.acme.example:50051";

	/** Runs the adapter against one answer, and tells what it asked for. */
	async function ask(
		settings: Settings,
		answer: Omit<GrpcHealthResponse, "elapsedMs">,
		url: string | null = URL_A,
	) {
		assert.equal(refusal("grpc", settings), null);
		const calls: Parameters<CheckContext["grpcHealth"]>[] = [];
		const { ctx, calls: requests } = context({
			settings,
			endpoint: { id: "shop", url },
			grpcHealth: async (...args) => {
				calls.push(args);
				return { elapsedMs: 42, ...answer };
			},
		});
		const result = await runCheck(builtIn("grpc"), ctx);
		assert.equal(requests.length, 0);
		return { result, calls };
	}

	test("passes on SERVING, and on no other status", async () => {
		for (const status of ["SERVING", "NOT_SERVING", "UNKNOWN", "SERVICE_UNKNOWN"]) {
			const { result } = await ask({ target: TARGET }, { ok: true, status });
			assert.deepEqual(result, {
				ok: status === "SERVING",
				elapsedMs: 42,
				message: status,
			});
		}
	});

	test("fails with the reason when there is no status", async () => {
		const message = "UNIMPLEMENTED: unknown service";
		const error = { kind: "other", message } as const;
		const { result } = await ask(
			{ target: TARGET },
			{ ok: false, status: null, error },
		);
		assertFails(result, message);
	});

	test("asks its target, for a service if it has one, within the time limit", async () => {
		for (const service of [undefined, "acme.Shop"]) {
			const settings = { target: TARGET, ...(service && { service }) };
			const { calls } = await ask(settings, { ok: true, status: "SERVING" });
			assert.deepEqual(calls, [[TARGET, { service, timeoutMs: TIMEOUT_MS }]]);
		}
	});

	test("asks the host and port of the endpoint's URL without a target", async () => {
		const serving = { ok: true, status: "SERVING" };
		const { result, calls } = await ask({}, serving, `https://${TARGET}/`);
		assert.equal(result.ok, true);
		assert.equal(calls[0]?.[0], TARGET);
		// its own comes first
		const other = await ask({ target: TARGET }, serving, "https://acme.example:1/");
		assert.equal(other.calls[0]?.[0], TARGET);
	});

	test("fails when neither has a host and a port", async () => {
		for (const url of [null, URL_A]) {
			const { result, calls } = await ask({}, { ok: true, status: "SERVING" }, url);
			assertFails(
				result,
				"Host and port is needed: the endpoint has no URL with a port",
			);
			assert.equal(calls.length, 0);
		}
	});

	test("refuses a target that is no host and port", () => {
		for (const target of ["grpc.acme.example", `http://${TARGET}`]) {
			assert.equal(
				refusal("grpc", { target }),
				"Host and port (target) must be like grpc.example.com:50051",
			);
		}
	});

	test("refuses a setting it does not know, and one of another type", () => {
		for (const [settings, message] of [
			[{ url: URL_A }, '"url" is not a setting of this adapter'],
			[{ target: 50051 }, "target must be a text that is not empty"],
			[{ target: TARGET, service: "" }, "service must be a text that is not empty"],
		] as const) {
			assert.equal(refusal("grpc", settings), message);
		}
	});
});

describe("runCheck", () => {
	test("turns what a custom adapter throws into a failed result", async () => {
		const runs: CheckAdapter["run"][] = [
			() => {
				throw new Error("no such queue");
			},
			async () => {
				throw new Error("no such queue");
			},
			() => Promise.reject("no such queue"),
		];
		for (const run of runs) {
			const { timers, waiting } = handTimers();
			assertFails(await runCheck({ run }, context().ctx, timers), "no such queue");
			assert.equal(waiting.size, 0);
		}
	});

	test("ends a custom adapter that never returns at the time limit", async () => {
		const { timers, waiting } = handTimers();
		let time = 1_000;
		const { ctx } = context({ now: () => time });
		const running = runCheck({ run: () => new Promise(() => {}) }, ctx, timers);

		const [limit] = waiting.values();
		assert.equal(limit?.ms, TIMEOUT_MS);
		time += TIMEOUT_MS;
		limit?.fn();

		const result = await running;
		assertFails(result, "timeout after 7 s");
		assert.equal(result.elapsedMs, TIMEOUT_MS);
	});

	test("ignores what an adapter does after the time limit", async () => {
		const { timers, waiting } = handTimers();
		const { promise, reject } = Promise.withResolvers<CheckResult>();
		const running = runCheck({ run: () => promise }, context().ctx, timers);
		for (const { fn } of waiting.values()) fn();
		assertFails(await running, "timeout after 7 s");
		// an unhandled rejection would fail the test run
		reject(new Error("too late"));
		await new Promise(setImmediate);
	});

	test("fails an adapter that gives no result", async () => {
		for (const nothing of [undefined, null, true, {}]) {
			const run = async () => nothing as unknown as CheckResult;
			assertFails(
				await runCheck({ run }, context().ctx),
				"the adapter gave no result",
			);
		}
	});

	test("passes on what an adapter gives, and fills in the time", async () => {
		let time = 0;
		const { ctx } = context({ now: () => time });
		const given = { ok: true, status: 200, declared: { a: "b" }, flags: ["slow"] };
		const run = async () => {
			time += 340;
			return given;
		};
		assert.deepEqual(await runCheck({ run }, ctx), {
			...given,
			elapsedMs: 340,
			message: undefined,
		});
		const own = await runCheck(
			{ run: async () => ({ ok: true, elapsedMs: 5 }) },
			ctx,
		);
		assert.equal(own.elapsedMs, 5);
	});

	test("makes the message one line of at most 300 characters", async () => {
		const messageOf = async (message: string) =>
			(await runCheck({ run: async () => ({ ok: false, message }) }, context().ctx))
				.message;
		assert.equal(await messageOf("first\n\tsecond "), "first second");
		assert.equal(await messageOf("x".repeat(301)), "x".repeat(300));
	});

	test("works with the real request module", async () => {
		const { probe, dispose } = createProbe(
			resolveOptions({
				lookup: async () => ["93.184.216.34"],
				fetch: async () => Response.json({ status: "ok", version: "1.0.0" }),
			}),
		);
		const { ctx } = context({ probe, settings: { contract: true } });
		const result = await runCheck(builtIn("json"), ctx);
		assert.equal(result.ok, true);
		assert.deepEqual(result.declared, { version: "1.0.0" });
		await dispose();
	});
});

describe("the list of adapters", () => {
	const run = async () => ({ ok: true });
	const withCustom = (custom: RollcallOptions["adapters"]) =>
		resolveAdapters(resolveOptions({ adapters: custom }));

	test("has the built-in ones and then the custom ones", () => {
		assert.deepEqual([...adapters.keys()], ["http", "json", "html", "grpc"]);
		const queue = { run };
		const all = withCustom({ queue });
		assert.deepEqual([...all.keys()], ["http", "json", "html", "grpc", "queue"]);
		assert.equal(all.get("queue"), queue);
		// a name comes from a request, so it must not find what every object has
		assert.equal(all.get("constructor"), undefined);
	});

	test("is described as data", () => {
		const fields = [{ key: "name", label: "Name", type: "text" as const }];
		const described = describeAdapters(
			withCustom({
				plain: { run },
				queue: { run, label: "Queue", description: "Is it short?", fields },
			}),
		);
		assert.deepEqual(described.slice(4), [
			{ name: "plain", label: "plain", description: null, fields: [] },
			{ name: "queue", label: "Queue", description: "Is it short?", fields },
		]);
		assert.deepEqual(
			described
				.slice(0, 4)
				.map(({ name, fields }) => [name, fields.map((field) => field.key)]),
			[
				["http", ["url", "expectStatus"]],
				["json", ["url", "contract", "path", "equals", "read"]],
				["html", ["url", "selector", "contains"]],
				["grpc", ["target", "service"]],
			],
		);
		assert.deepEqual(JSON.parse(JSON.stringify(described)), described);
	});
});

describe("valueAt", () => {
	const body = { a: { b: [{ c: 1 }, null] }, empty: "", "": { "": 2 } };

	test("walks objects and lists", () => {
		assert.equal(valueAt(body, "a.b.0.c"), 1);
		assert.equal(valueAt(body, "a.b.1"), null);
		assert.equal(valueAt(body, "empty"), "");
		assert.equal(valueAt(body, "."), 2);
	});

	test("finds nothing on a miss, or in what is inherited", () => {
		for (const path of [
			"x",
			"a.x",
			"a.b.2",
			"a.b.1.c",
			"empty.length",
			"a.b.0.c.d",
		]) {
			assert.equal(valueAt(body, path), undefined, path);
		}
		for (const path of ["toString", "constructor.name", "__proto__", "a.b.map"]) {
			assert.equal(valueAt(body, path), undefined, path);
		}
		for (const other of [null, undefined, 5, "text"]) {
			assert.equal(valueAt(other, "length"), undefined);
		}
	});
});
