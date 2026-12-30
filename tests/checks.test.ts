import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Row, sql } from "@marianmeres/sqlkit";
import type { BusEvents } from "../src/bus.ts";
import { type Check, getCheck, listChecks, setCheck } from "../src/db/checks.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import type { CheckAdapter, RollcallOptions } from "../src/options.ts";
import {
	addAgent,
	type CallInit,
	type CallResult,
	makeApp,
	ORIGIN,
	PEOPLE,
	START,
	signIn,
	type TestApp,
} from "./helpers.ts";

const AT = new Date(START).toISOString();
const URL_A = "https://shop.acme.example/up";

/** What a new endpoint with a URL gets. */
const PLAIN: Check = {
	adapter: "http",
	settings: {},
	intervalSec: null,
	timeoutSec: null,
	downAfter: null,
};

/** Not the defaults of the options, so that a number written into the code would be found. */
const DEFAULTS = { intervalSec: 90, timeoutSec: 12, downAfter: 4 };

/** The time limit each run of the custom adapter below was given. */
const timeouts: number[] = [];

/** Says what it was given. It wants `word`, and passes unless that is "no". */
const echo: CheckAdapter = {
	label: "Echo",
	fields: [{ key: "word", label: "Word", type: "text", required: true }],
	validate: ({ word }) => (typeof word === "string" ? null : "word is needed"),
	async run({ endpoint, settings, timeoutMs }) {
		timeouts.push(timeoutMs);
		return {
			ok: settings.word !== "no",
			message: `${endpoint.id} at ${endpoint.url} says ${settings.word}`,
		};
	},
};

let t: TestApp;
/** What jana, a person, sends along. */
let person: CallInit;
/** What `write-bot`, an agent with write access, sends along. */
let agent: CallInit;
let published: BusEvents["check.changed"][];
/** The URLs that were requested, and what answers them. */
let requested: string[];
let answer: () => Response | Promise<Response>;

async function start(options: RollcallOptions = {}): Promise<void> {
	t = await makeApp({
		...PEOPLE,
		probe: DEFAULTS,
		adapters: { echo },
		lookup: async () => ["203.0.113.7"],
		fetch: async (input) => {
			requested.push(input instanceof Request ? input.url : String(input));
			return await answer();
		},
		...options,
	});
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write")).token };
	t.ctx.bus.subscribe("check.changed", (event) => published.push(event));
}

beforeEach(async () => {
	published = [];
	requested = [];
	timeouts.length = 0;
	answer = () => new Response("ok");
	await start();
});

afterEach(() => t.rollcall.close());

const create = async (id: string, fields: Record<string, unknown> = {}) => {
	const { status } = await t.call("PUT", `/api/endpoints/${id}`, {
		...agent,
		body: fields,
	});
	assert.ok(status === 200 || status === 201, `${id} was answered ${status}`);
};

const put = (body: unknown, id = "shop", who = agent) =>
	t.call("PUT", `/api/endpoints/${id}/check`, { ...who, body });

const remove = (id = "shop", who = agent) =>
	t.call("DELETE", `/api/endpoints/${id}/check`, who);

const tryOut = (body: unknown, id = "shop", who = agent) =>
	t.call("POST", `/api/endpoints/${id}/check/test`, { ...who, body });

/** The `check` of an endpoint as every read shows it. */
const shown = async (id = "shop") => {
	const { status, json } = await t.call("GET", `/api/endpoints/${id}`, agent);
	assert.equal(status, 200);
	return json.check;
};

const stored = (id = "shop") => getCheck(t.ctx.db, id);

const table = async (): Promise<Row[]> =>
	(await t.ctx.db.query(sql`select * from check_config order by endpoint_id`)).rows;

/** The log rows about checks, newest first. */
const logged = async (): Promise<LogEntry[]> =>
	(await queryLog(t.ctx.db, { action: "check." })).items;

const refused = ({ status, json }: CallResult) => [
	status,
	json.error?.code,
	json.error?.details?.field,
];

describe("a new endpoint", () => {
	test("with a URL gets a plain http check, logged as automatic", async () => {
		await create("shop", { url: URL_A });
		assert.deepEqual(await stored(), PLAIN);
		assert.deepEqual(await shown(), { ...PLAIN, ...DEFAULTS });
		const [row, ...rest] = await logged();
		assert.deepEqual(rest, []);
		assert.deepEqual(
			[row?.action, row?.endpointId, row?.actor],
			["check.set", "shop", "write-bot"],
		);
		assert.deepEqual(row?.data, { before: null, after: PLAIN, auto: true });
		assert.deepEqual(published, [{ endpointId: "shop", check: PLAIN }]);
	});

	test("without one gets none, also when the URL comes later", async () => {
		await create("shop", { name: "Shop" });
		assert.equal(await shown(), null);
		await create("shop", { url: URL_A });
		assert.equal(await shown(), null);
		assert.deepEqual(await logged(), []);
		assert.deepEqual(published, []);
	});

	test("whose check was changed or removed gets no second one by an update", async () => {
		await create("shop", { url: URL_A });
		await put({ adapter: "json" });
		await create("shop", { name: "Shop" });
		assert.equal((await stored())?.adapter, "json");
		await remove();
		await create("shop", { name: "The shop", url: `${URL_A}/v2` });
		assert.equal(await stored(), null);
	});

	test("is not kept when its check cannot be written", async () => {
		await t.ctx.db.exec("drop table check_config");
		const url = { ...agent, body: { url: URL_A } };
		assert.equal((await t.call("PUT", "/api/endpoints/shop", url)).status, 500);
		const { rows } = await t.ctx.db.query(sql`select id from endpoint`);
		assert.deepEqual(rows, []);
		assert.deepEqual(published, []);
	});
});

describe("setting a check", () => {
	beforeEach(() => create("shop"));

	test("stores it, and the answer and every read have it", async () => {
		const check = {
			adapter: "json",
			settings: { path: "db.status", equals: "ok", read: { version: "v" } },
			intervalSec: 30,
			timeoutSec: 5,
			downAfter: 2,
		};
		const { status, json } = await put(check);
		assert.equal(status, 200);
		assert.deepEqual(json, { check });
		assert.deepEqual(await stored(), check);
		assert.deepEqual(await shown(), check);
		const { items } = (await t.call("GET", "/api/endpoints", agent)).json;
		assert.deepEqual(items[0].check, check);
		assert.deepEqual([...(await listChecks(t.ctx.db))], [["shop", check]]);
		const [row] = await table();
		assert.deepEqual([row?.updated_at, row?.updated_by], [AT, "write-bot"]);
	});

	test("replaces the whole check, and the log has it before and after", async () => {
		await put({ adapter: "http", settings: { expectStatus: [401] }, downAfter: 2 });
		await put({ adapter: "http", intervalSec: 30 }, "shop", person);
		const before = { ...PLAIN, settings: { expectStatus: [401] }, downAfter: 2 };
		const after = { ...PLAIN, intervalSec: 30 };
		assert.deepEqual(await stored(), after);

		const [second, first, ...rest] = await logged();
		assert.deepEqual(rest, []);
		assert.deepEqual([first?.action, first?.actor], ["check.set", "write-bot"]);
		assert.deepEqual(first?.data, { before: null, after: before });
		assert.deepEqual([second?.action, second?.actor], ["check.set", "jana"]);
		assert.deepEqual(second?.data, { before, after });
		assert.equal(
			second?.summary,
			"Changed the check of shop: settings, intervalSec, downAfter",
		);
		assert.deepEqual(published, [
			{ endpointId: "shop", check: before },
			{ endpointId: "shop", check: after },
		]);
	});

	test("the same again writes, logs and publishes nothing", async () => {
		const check = { adapter: "html", settings: { contains: "Shop" }, timeoutSec: 5 };
		await put(check);
		const before = await table();
		t.clock.advance(1000);
		const { status, json } = await put({ ...check, downAfter: null }, "shop", person);
		assert.equal(status, 200);
		assert.deepEqual(json.check, { ...PLAIN, ...DEFAULTS, ...check });
		assert.deepEqual(await table(), before);
		assert.equal((await logged()).length, 1);
		assert.equal(published.length, 1);
	});

	test("a timing that is left out follows the instance default", async () => {
		await put({ adapter: "http", downAfter: 1 });
		assert.deepEqual(await stored(), { ...PLAIN, downAfter: 1 });
		assert.deepEqual(await shown(), { ...PLAIN, ...DEFAULTS, downAfter: 1 });
		// the same database under other defaults
		const probe = { ...DEFAULTS, intervalSec: 300 };
		const other = await makeApp({ ...PEOPLE, db: t.ctx.db, probe });
		const { token } = await addAgent(other, "read", "reader");
		const { json } = await other.call("GET", "/api/endpoints/shop", { token });
		await other.rollcall.close();
		assert.deepEqual(json.check, {
			...PLAIN,
			...DEFAULTS,
			intervalSec: 300,
			downAfter: 1,
		});
	});

	test("the adapter must be one there is", async () => {
		for (const adapter of ["ping", "none", "constructor", "", 5, null, undefined]) {
			const answer = await put({ adapter });
			assert.deepEqual(refused(answer), [400, "unknown_adapter", "adapter"]);
			const { allowed } = answer.json.error.details;
			assert.deepEqual(allowed, ["http", "json", "html", "grpc", "echo"]);
		}
		assert.equal(await stored(), null);
	});

	test("the settings must be an object that the adapter takes", async () => {
		for (const settings of [[], "x", 5, true]) {
			const answer = await put({ adapter: "http", settings });
			assert.deepEqual(refused(answer), [400, "bad_value", "settings"]);
		}
		const cases: [adapter: string, settings: unknown, message: RegExp][] = [
			["http", { expect: 200 }, /"expect" is not a setting/],
			["http", { url: "ftp://acme.example" }, /http or https/],
			["html", undefined, /selector or contains is needed/],
			["echo", null, /^word is needed$/],
		];
		for (const [adapter, settings, message] of cases) {
			const answer = await put({ adapter, settings });
			assert.deepEqual(refused(answer), [400, "bad_settings", "settings"]);
			assert.match(answer.json.error.message, message);
		}
		assert.equal(await stored(), null);
	});

	test("each timing has its limits", async () => {
		const limits: [field: string, min: number, max: number, rest: object][] = [
			["intervalSec", 10, 86_400, { timeoutSec: 1 }],
			["timeoutSec", 1, 60, {}],
			["downAfter", 1, 10, {}],
		];
		for (const [field, min, max, rest] of limits) {
			for (const value of [min, max]) {
				const { status } = await put({
					adapter: "http",
					...rest,
					[field]: value,
				});
				assert.equal(status, 200, `${field} ${value}`);
			}
			const before = await stored();
			for (const value of [min - 1, max + 1, min + 0.5, -min, String(min), true]) {
				const answer = await put({ adapter: "http", ...rest, [field]: value });
				assert.deepEqual(refused(answer), [400, "bad_value", field]);
			}
			assert.deepEqual(await stored(), before);
		}
	});

	test("the time limit is below the interval, a default among them too", async () => {
		const bad: [timings: object, field: string][] = [
			[{ intervalSec: 30, timeoutSec: 30 }, "timeoutSec"],
			[{ intervalSec: 30, timeoutSec: 40 }, "timeoutSec"],
			// the default time limit is 12
			[{ intervalSec: 12 }, "intervalSec"],
		];
		for (const [timings, field] of bad) {
			const answer = await put({ adapter: "http", ...timings });
			assert.deepEqual(refused(answer), [400, "bad_value", field]);
		}
		assert.equal((await put({ adapter: "http", intervalSec: 13 })).status, 200);
	});

	test("two defaults that do not fit together refuse no check without timings", async () => {
		await t.rollcall.close();
		await start({ probe: { intervalSec: 5, timeoutSec: 10 } });
		await create("shop");
		assert.equal((await put({ adapter: "http" })).status, 200);
	});

	test("a field that is none, and an endpoint nobody has, are refused", async () => {
		const typo = await put({ adapter: "http", interval: 30 });
		assert.deepEqual(refused(typo), [400, "unknown_field", "interval"]);
		const nowhere = await put({ adapter: "http" }, "till");
		assert.deepEqual(refused(nowhere).slice(0, 2), [404, "unknown_endpoint"]);
		assert.deepEqual(await table(), []);
		assert.deepEqual(await logged(), []);
		assert.deepEqual(published, []);
	});

	test("a write whose log row fails is not kept and not published", async () => {
		await put({ adapter: "http" });
		await t.ctx.db.exec(
			`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
		);
		const jana = {
			kind: "user",
			name: "jana",
			source: "ui",
			access: "write",
		} as const;
		await assert.rejects(
			setCheck(t.ctx.db, t.ctx, jana, "shop", { adapter: "json" }),
			/log is full/,
		);
		assert.equal((await remove()).status, 500);
		assert.deepEqual(await stored(), PLAIN);
		assert.equal(published.length, 1);
	});
});

describe("removing a check", () => {
	test("leaves the endpoint not monitored, and is logged once", async () => {
		await create("shop", { url: URL_A });
		const { status, json } = await remove("shop", person);
		assert.deepEqual([status, json], [200, { removed: true }]);
		assert.equal(await shown(), null);
		assert.deepEqual((await remove()).json, { removed: false });

		const [row, ...rest] = await logged();
		assert.equal(rest.length, 1);
		assert.deepEqual([row?.action, row?.actor], ["check.removed", "jana"]);
		assert.deepEqual(row?.data, { before: PLAIN, after: null });
		assert.deepEqual(published.slice(1), [{ endpointId: "shop", check: null }]);
	});

	test("happens with the endpoint, and an id that comes back starts without it", async () => {
		await create("shop", { url: URL_A });
		await create("till", { url: "https://till.acme.example" });
		await create("db");
		for (const id of ["shop", "db"]) {
			const { status } = await t.call("DELETE", `/api/endpoints/${id}`, person);
			assert.equal(status, 200);
		}
		assert.deepEqual([...(await listChecks(t.ctx.db)).keys()], ["till"]);
		assert.deepEqual(published.slice(2), [{ endpointId: "shop", check: null }]);
		await create("shop");
		assert.equal(await shown(), null);
	});
});

describe("testing a check", () => {
	const BODY = { status: "ok", id: "till", version: "2.4.1", commit: "a1b2c3d" };

	test("answers the result with what it would read, and saves nothing", async () => {
		await create("shop", { url: URL_A });
		const before = await table();
		answer = () => Response.json(BODY);
		published = [];

		const check = { adapter: "json", settings: { contract: true }, timeoutSec: 5 };
		const { status, json } = await tryOut(check, "shop", person);
		assert.equal(status, 200);
		const result = {
			ok: true,
			status: 200,
			elapsedMs: 0,
			message: "HTTP 200",
			flags: ["id_mismatch"],
		};
		const declared = { version: "2.4.1", commit: "a1b2c3d" };
		assert.deepEqual(json, { result: { ...result, declared } });
		assert.deepEqual(requested, [URL_A]);

		assert.deepEqual(await table(), before);
		assert.deepEqual(published, []);
		const { json: endpoint } = await t.call("GET", "/api/endpoints/shop", agent);
		assert.deepEqual(endpoint.agentMeta, {});

		const [row, ...rest] = await logged();
		assert.equal(rest.length, 1);
		assert.deepEqual(
			[row?.action, row?.endpointId, row?.actor],
			["check.tested", "shop", "jana"],
		);
		assert.equal(row?.summary, "Tested a check of shop (json): passed, HTTP 200");
		assert.deepEqual(row?.data, { check: { ...PLAIN, ...check }, result });
	});

	test("one that fails is an answer too, and is logged as such", async () => {
		await create("shop", { url: URL_A });
		answer = () => new Response("", { status: 503 });
		const { status, json } = await tryOut({ adapter: "http" });
		assert.equal(status, 200);
		assert.deepEqual(
			[json.result.ok, json.result.status, json.result.message],
			[false, 503, "HTTP 503"],
		);
		assert.deepEqual(json.result.declared, {});
		const [row] = await logged();
		assert.equal(row?.summary, "Tested a check of shop (http): failed, HTTP 503");
	});

	test("goes through the address rule", async () => {
		await create("shop", { url: URL_A });
		const settings = { url: "http://169.254.169.254/latest" };
		const { json } = await tryOut({ adapter: "http", settings });
		assert.deepEqual([json.result.ok, json.result.status], [false, null]);
		assert.match(json.result.message, /link-local/);
		assert.deepEqual(requested, []);
	});

	test("a gRPC server is asked under it too, here and in a run", async () => {
		await create("shop");
		const check = { adapter: "grpc", settings: { target: "169.254.169.254:80" } };
		assert.equal((await put(check)).status, 200);
		const run = await t.call("POST", "/api/endpoints/shop/check-now", agent);
		for (const { json } of [await tryOut(check), run]) {
			assert.equal(json.result.ok, false);
			assert.equal(json.result.message, "address not allowed (link-local)");
		}
	});

	test("without a URL of its own it follows the endpoint's", async () => {
		await create("shop", { url: URL_A });
		await create("shop", { url: `${URL_A}/v2` });
		assert.deepEqual((await stored())?.settings, {});
		await tryOut({ adapter: "http" });
		const settings = { url: "https://status.acme.example/" };
		await tryOut({ adapter: "http", settings });
		assert.deepEqual(requested, [`${URL_A}/v2`, settings.url]);
	});

	test("a refused check does not run and is not logged", async () => {
		await create("shop", { url: URL_A });
		const before = await logged();
		const cases: [body: unknown, code: string][] = [
			[{ adapter: "ping" }, "unknown_adapter"],
			[{ adapter: "html" }, "bad_settings"],
			[{ adapter: "http", timeoutSec: 61 }, "bad_value"],
			[{ adapter: "http", save: true }, "unknown_field"],
		];
		for (const [body, code] of cases) {
			const { status, json } = await tryOut(body);
			assert.deepEqual([status, json.error.code], [400, code]);
		}
		const nowhere = await tryOut({ adapter: "http" }, "till");
		assert.deepEqual(refused(nowhere).slice(0, 2), [404, "unknown_endpoint"]);
		assert.deepEqual(requested, []);
		assert.deepEqual(await logged(), before);
	});

	test("the database answers while the request is out", async () => {
		await create("shop", { url: URL_A });
		const { promise, resolve } = Promise.withResolvers<Response>();
		answer = () => promise;
		const running = tryOut({ adapter: "http" });
		while (requested.length === 0) await new Promise((next) => setImmediate(next));
		await put({ adapter: "http", downAfter: 1 });
		assert.equal((await shown()).downAfter, 1);
		resolve(new Response("ok"));
		assert.equal((await running).json.result.ok, true);
	});
});

describe("a custom adapter", () => {
	test("is listed after the built-in ones, with the defaults and the mode", async () => {
		const { status, json } = await t.call("GET", "/api/adapters", agent);
		assert.equal(status, 200);
		assert.deepEqual(Object.keys(json), ["items", "defaults", "targets"]);
		assert.deepEqual(
			json.items.map(({ name }: { name: string }) => name),
			["http", "json", "html", "grpc", "echo"],
		);
		assert.deepEqual(json.items[4], {
			name: "echo",
			label: "Echo",
			description: null,
			fields: echo.fields,
		});
		assert.deepEqual(json.defaults, DEFAULTS);
		assert.equal(json.targets, "any");
	});

	test("the mode is the one of the options", async () => {
		await t.rollcall.close();
		await start({ probe: { targets: "public" } });
		const { json } = await t.call("GET", "/api/adapters", agent);
		assert.equal(json.targets, "public");
	});

	test("can be set and tested, within the time limit of the check", async () => {
		await create("shop", { url: URL_A });
		const check = { adapter: "echo", settings: { word: "hi" } };
		assert.equal((await put(check)).status, 200);
		assert.deepEqual(await stored(), { ...PLAIN, ...check });

		const { result } = (await tryOut(check)).json;
		assert.deepEqual(result, {
			ok: true,
			status: null,
			elapsedMs: 0,
			message: `shop at ${URL_A} says hi`,
			flags: [],
			declared: {},
		});
		const no = await tryOut({ ...check, settings: { word: "no" }, timeoutSec: 3 });
		assert.equal(no.json.result.ok, false);
		assert.deepEqual(timeouts, [12_000, 3_000]);
	});
});
