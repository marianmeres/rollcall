// The kit against the API it was written for: its `fetch` calls an app in process, with the
// token of an agent, and what arrived is read back. Time is moved by hand.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, type TestContext, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import type { ResolvedEdge } from "../src/graph.ts";
import {
	createReporter,
	type HealthInfo,
	healthBody,
	healthResponse,
	type Reporter,
	type ReporterOptions,
} from "../src/kit.ts";
import type { RollcallOptions } from "../src/options.ts";
import { startServer } from "../src/server.ts";
import { addAgent, makeApp, ORIGIN, PEOPLE, START, type TestApp } from "./helpers.ts";

const HOUR = 3600 * 1000;
const at = (ms: number): string => new Date(START + ms).toISOString();

const ID = "acme-api";
const NO_ANSWER = { ok: false, status: 0, frozen: false };
const ACCEPTED = { ok: true, status: 200, frozen: false };

let t: TestApp;
/** The token of `write-bot`. */
let token: string;
/** What the service answers when the app checks its health. */
let health: () => Response;

afterEach(() => t.rollcall.close());

async function start(options: RollcallOptions = PEOPLE): Promise<void> {
	health = () => healthResponse({});
	t = await makeApp({
		lookup: async () => ["203.0.113.7"],
		fetch: async () => health(),
		...options,
	});
	token = (await addAgent(t, "write")).token;
}

/** Calls the app as the network would, which sends the length of a body along. */
const inProcess: typeof fetch = async (input, init) => {
	const headers = new Headers(init?.headers);
	if (typeof init?.body === "string") {
		headers.set("content-length", String(Buffer.byteLength(init.body)));
	}
	return await t.rollcall.app(new Request(input, { ...init, headers }), {
		remoteAddr: { hostname: "127.0.0.1", port: 40000 },
	});
};

/** The reporter of the service. It is one of the agent unless the options say otherwise. */
const reporter = (options: Partial<ReporterOptions> = {}): Reporter =>
	createReporter({ url: ORIGIN, token, id: ID, fetch: inProcess, ...options });

/** Every read of the endpoint has it all. */
const shown = async (id = ID) => {
	const { status, json } = await t.call("GET", `/api/endpoints/${id}`, { token });
	assert.equal(status, 200);
	return json;
};

/** The newest log row of an event. */
const newestEvent = async (): Promise<LogEntry> =>
	(await queryLog(t.ctx.db, { action: "script." })).items[0] ?? assert.fail("no event");

const freeze = async () => {
	const body = { endpoints: [ID], to: at(5 * HOUR), forWhom: "Jana", reason: "demo" };
	const { status } = await t.call("POST", "/api/freezes", { token, body });
	assert.equal(status, 201);
};

describe("the health answer", () => {
	beforeEach(() => start());

	test("holds what is known and nothing else", () => {
		const bootTime = "2026-12-23T13:11:00Z";
		const info: HealthInfo = {
			id: ID,
			version: "2.4.1",
			commit: "a1b2c3d",
			bootTime,
		};
		assert.deepEqual(healthBody(info), { status: "ok", ...info });
		assert.deepEqual(healthBody({ version: undefined, bootTime }), {
			status: "ok",
			bootTime,
		});
	});

	test("the boot time is a text, a date, or when the kit was loaded", () => {
		const bootTime = new Date(START);
		assert.equal(healthBody({ bootTime }).bootTime, bootTime.toISOString());

		const { bootTime: loaded = "" } = healthBody({});
		assert.equal(new Date(loaded).toISOString(), loaded);
		assert.ok(Date.parse(loaded) <= Date.now());
		assert.ok(Date.parse(loaded) >= performance.timeOrigin - 1);
		assert.equal(healthBody({}).bootTime, loaded);
	});

	test("a date that is none is left out, and does not break the answer", () => {
		assert.deepEqual(healthBody({ bootTime: new Date("soon") }), { status: "ok" });
	});

	test("is a 200, and a 503 when the service is not well", async () => {
		const ok = healthResponse({ id: ID });
		assert.equal(ok.status, 200);
		assert.match(ok.headers.get("content-type") ?? "", /^application\/json/);
		assert.equal(ok.headers.get("cache-control"), "no-store");
		assert.deepEqual(await ok.json(), healthBody({ id: ID }));

		const bad = healthResponse({ id: ID, status: "error" });
		assert.equal(bad.status, 503);
		assert.equal(((await bad.json()) as HealthInfo).status, "error");
	});

	test("passes rollcall's own check of the contract", async () => {
		await reporter().register({ url: "https://api.acme.example" });
		const path = `/api/endpoints/${ID}`;
		const check = { adapter: "json", settings: { contract: true } };
		const { status } = await t.call("PUT", `${path}/check`, { token, body: check });
		assert.equal(status, 200);
		const run = async () => {
			const { json } = await t.call("POST", `${path}/check-now`, { token });
			return json.result;
		};

		const info: HealthInfo = { id: ID, version: "2.4.1", commit: "a1b2c3d" };
		health = () => healthResponse(info);
		const passed = await run();
		assert.deepEqual([passed.ok, passed.status, passed.flags], [true, 200, []]);
		const { bootTime } = healthBody(info);
		assert.deepEqual(passed.declared, {
			version: "2.4.1",
			commit: "a1b2c3d",
			bootTime,
		});
		assert.equal((await shown()).agentMeta.bootTime.value, bootTime);

		health = () => healthResponse({ ...info, id: "another" });
		assert.deepEqual((await run()).flags, ["id_mismatch"]);

		health = () => healthResponse({ ...info, status: "error" });
		assert.deepEqual([(await run()).ok, (await run()).status], [false, 503]);
	});
});

describe("a report", () => {
	beforeEach(() => start());

	test("creates the entry, then changes it, in the agent's name", async () => {
		const { register } = reporter();
		const created = await register({ name: "Acme API", kind: "api" });
		assert.deepEqual(created, { ...ACCEPTED, status: 201 });
		const { items } = await queryLog(t.ctx.db, { endpoint: ID });
		assert.deepEqual(
			items.map((row) => [row.action, row.actorKind, row.actor]),
			[["endpoint.created", "agent", "write-bot"]],
		);

		assert.deepEqual(await register({ kind: "service" }), ACCEPTED);
		assert.deepEqual(await register(), ACCEPTED);
		const { name, kind } = await shown();
		assert.deepEqual([name, kind], ["Acme API", "service"]);
	});

	test("sets the agents' metadata", async () => {
		const { register, setAgentMeta } = reporter();
		await register();
		assert.deepEqual(
			await setAgentMeta({ runtime: "node 26", port: "80" }),
			ACCEPTED,
		);
		assert.deepEqual(await setAgentMeta({ port: null }), ACCEPTED);
		const { meta, agentMeta } = await shown();
		assert.deepEqual(meta, {});
		assert.deepEqual(Object.keys(agentMeta), ["runtime"]);
		const { value, updatedBy, updatedByKind } = agentMeta.runtime;
		assert.deepEqual(
			[value, updatedBy, updatedByKind],
			["node 26", "write-bot", "agent"],
		);
	});

	test("declares the whole list of dependencies", async () => {
		const { register, declareDependencies } = reporter();
		await register();
		const db = { to: "acme-db", required: true };
		const cache = { to: "https://cache.acme.example", required: false };
		assert.deepEqual(await declareDependencies([{ to: db.to }, cache]), ACCEPTED);
		const edges = async () =>
			(await shown()).dependsOn.map(
				({ ref, required, source, createdBy }: ResolvedEdge) => ({
					edge: { to: ref, required },
					by: [source, createdBy],
				}),
			);
		const by = ["agent", "write-bot"];
		assert.deepEqual(await edges(), [
			{ edge: db, by },
			{ edge: cache, by },
		]);

		assert.deepEqual(await declareDependencies([cache]), ACCEPTED);
		assert.deepEqual(await edges(), [{ edge: cache, by }]);
	});

	test("of a deploy, a boot and a shutdown is recorded", async () => {
		const { register, announceDeploy, reportBoot, announceShutdown } = reporter();
		await register();

		const release = { version: "2.4.1", commit: "a1b2c3d" };
		assert.deepEqual(await announceDeploy({ ...release, note: "hotfix" }), ACCEPTED);
		assert.partialDeepStrictEqual(await newestEvent(), {
			action: "script.deploy",
			actor: "write-bot",
			endpointId: ID,
			data: { type: "deploy", ...release, note: "hotfix" },
		});

		// a service has one object with all that it knows about itself
		const info: HealthInfo = { id: ID, ...release, version: "2.5.0", status: "ok" };
		t.clock.advance(1000);
		assert.deepEqual(await reportBoot(info), ACCEPTED);
		assert.partialDeepStrictEqual(await newestEvent(), {
			action: "script.boot",
			actor: "write-bot",
		});
		const { version, commit, bootTime } = (await shown()).agentMeta;
		assert.deepEqual(
			[version.value, commit.value, bootTime.value],
			["2.5.0", "a1b2c3d", at(1000)],
		);
		t.clock.advance(1000);
		assert.deepEqual(await reportBoot(), ACCEPTED);
		assert.equal((await shown()).agentMeta.bootTime.value, at(2000));

		assert.deepEqual(await announceShutdown({ note: "moving" }), ACCEPTED);
		assert.partialDeepStrictEqual(await newestEvent(), {
			action: "script.shutdown",
			data: { note: "moving" },
		});
		assert.deepEqual(await announceShutdown(), ACCEPTED);
	});

	test("that is refused says why", async () => {
		const { error, ...unknown } = await reporter().reportBoot();
		assert.deepEqual(unknown, { ok: false, status: 404, frozen: false });
		assert.equal(error?.code, "unknown_endpoint");
		assert.match(error?.message ?? "", new RegExp(ID));

		const refusal = await reporter().register({ colour: "red" });
		assert.deepEqual([refusal.status, refusal.error?.code], [400, "unknown_field"]);

		const { token: readOnly } = await addAgent(t, "read");
		assert.equal((await reporter({ token: readOnly }).register()).status, 403);
		assert.equal((await reporter({ token: "" }).register()).status, 401);
	});

	test("finds a rollcall below a mount path, and an id in need of encoding", async () => {
		await t.rollcall.close();
		await start({ ...PEOPLE, mountPath: "/tools" });
		for (const url of [`${ORIGIN}/tools`, `${ORIGIN}/tools/`]) {
			assert.equal((await reporter({ url }).register()).ok, true);
		}
		const url = `${ORIGIN}/tools`;
		const { status, error } = await reporter({ url, id: "a/../b" }).register();
		assert.deepEqual([status, error?.code], [400, "bad_id"]);
	});

	test("needs no token when nobody signs in to rollcall", async () => {
		await t.rollcall.close();
		await start({});
		const { register, setAgentMeta, guard } = reporter({ token: undefined });
		assert.equal((await register()).ok, true);
		assert.deepEqual(await setAgentMeta({ runtime: "node 26" }), ACCEPTED);
		assert.deepEqual(await guard(), ACCEPTED);
		assert.equal((await shown()).agentMeta.runtime.value, "node 26");
	});

	test("goes over HTTP with the global fetch", async () => {
		const server = await startServer(t.rollcall, { host: "127.0.0.1", port: 0 });
		const { register, guard } = reporter({ url: server.url, fetch: undefined });
		assert.deepEqual(await register({ name: "Šéf" }), { ...ACCEPTED, status: 201 });
		assert.equal((await shown()).name, "Šéf");
		assert.deepEqual(await guard(), ACCEPTED);
		await server.close();
	});
});

describe("on a frozen endpoint", () => {
	beforeEach(async () => {
		await start();
		await reporter().register();
		await freeze();
	});

	test("asking, a deploy and a shutdown say that it is frozen, and why", async () => {
		const { guard, announceDeploy, announceShutdown } = reporter();
		for (const ask of [guard, announceDeploy, announceShutdown]) {
			const { error, ...result } = await ask();
			assert.deepEqual(result, { ok: false, status: 423, frozen: true });
			assert.equal(error?.code, "frozen");
			assert.match(error?.message ?? "", /for Jana: demo$/);
			assert.partialDeepStrictEqual(error?.details, {
				until: at(5 * HOUR),
				by: [{ forWhom: "Jana", reason: "demo", via: null }],
			});
		}
	});

	test("a deploy and a shutdown with an override go through", async () => {
		const { announceDeploy, announceShutdown } = reporter();
		for (const announce of [announceDeploy, announceShutdown]) {
			assert.deepEqual(await announce({ override: "it is on fire" }), ACCEPTED);
			assert.partialDeepStrictEqual(await newestEvent(), {
				action: "script.override",
				actor: "write-bot",
				data: { override: "it is on fire" },
			});
		}
	});

	test("a boot is a fact, and accepted", async () => {
		assert.deepEqual(await reporter().reportBoot({ version: "2.5.0" }), ACCEPTED);
		const { version, bootTime } = (await shown()).agentMeta;
		assert.deepEqual([version.value, bootTime.value], ["2.5.0", at(0)]);
	});
});

describe("whatever goes wrong, a report resolves", () => {
	beforeEach(() => start());

	/** Starts one report of each kind. */
	const all = (options: Partial<ReporterOptions>) => {
		const r = reporter(options);
		return [
			r.register({}),
			r.setAgentMeta({}),
			r.declareDependencies([]),
			r.guard(),
			r.announceDeploy(),
			r.reportBoot(),
			r.announceShutdown(),
		];
	};

	/** Checks that the report is there once `ms` have passed and not before. */
	async function assertEndsAfter(
		c: TestContext,
		ms: number,
		report: Promise<unknown>,
	): Promise<void> {
		let ended = false;
		report.finally(() => {
			ended = true;
		});
		c.mock.timers.tick(ms - 1);
		await setImmediate();
		assert.equal(ended, false);
		c.mock.timers.tick(1);
		assert.deepEqual(await report, NO_ANSWER);
	}

	test("at the time limit when the server hangs, and lets go of it", async (c) => {
		const server = createServer(() => {}).listen(0, "127.0.0.1");
		c.after(() => server.close());
		await once(server, "listening");
		const { port } = server.address() as AddressInfo;

		c.mock.timers.enable({ apis: ["setTimeout"] });
		const asked = once(server, "request");
		const url = `http://127.0.0.1:${port}`;
		const report = reporter({ url, fetch: undefined }).guard();
		const [request] = await asked;
		const letGo = once(request.socket, "close");
		await assertEndsAfter(c, 3000, report);
		await letGo;
	});

	test("at the time limit when a fetch does not listen to the signal", async (c) => {
		c.mock.timers.enable({ apis: ["setTimeout"] });
		const hang = () => new Promise<Response>(() => {});
		await assertEndsAfter(c, 500, reporter({ fetch: hang, timeoutMs: 500 }).guard());
	});

	test("at the time limit when the answer never ends", async (c) => {
		c.mock.timers.enable({ apis: ["setTimeout"] });
		const endless = async () => new Response(new ReadableStream());
		await assertEndsAfter(c, 3000, reporter({ fetch: endless }).guard());
	});

	test("at once when nothing listens there", async (c) => {
		const { url, close } = await startServer(t.rollcall, {
			host: "127.0.0.1",
			port: 0,
		});
		await close();
		// the limit is never reached: its timer stands still
		c.mock.timers.enable({ apis: ["setTimeout"] });
		for (const report of all({ url, fetch: undefined })) {
			assert.deepEqual(await report, NO_ANSWER);
		}
	});

	test("when a request cannot even be made", async () => {
		const broken = () => {
			throw new Error("broken");
		};
		const missing = undefined as unknown as string;
		for (const options of [{ fetch: broken }, { url: "" }, { url: missing }]) {
			for (const report of all({ fetch: undefined, ...options })) {
				assert.deepEqual(await report, NO_ANSWER);
			}
		}
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		assert.deepEqual(await reporter().register(circular), NO_ANSWER);
	});

	test("when something else answers", async () => {
		const answering = (body: string, status: number) =>
			reporter({ fetch: async () => new Response(body, { status }) }).guard();
		const failed = { ok: false, frozen: false };
		// a page to sign in on is not a permission to go on
		for (const body of ["<h1>Sign in</h1>", "", "null", '"ok"']) {
			assert.deepEqual(await answering(body, 200), { ...failed, status: 200 });
		}
		for (const body of ["<h1>Bad gateway</h1>", '{"error":"bad gateway"}']) {
			assert.deepEqual(await answering(body, 502), { ...failed, status: 502 });
		}
	});
});

test("the kit imports nothing", () => {
	const source = readFileSync(join(import.meta.dirname, "../src/kit.ts"), "utf8");
	assert.doesNotMatch(source, /^\s*import\b/m);
	assert.doesNotMatch(source, /\bfrom\s*["']/);
	assert.doesNotMatch(source, /\b(import|require)\s*\(/);
});
