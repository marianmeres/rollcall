// The loop that runs the checks, driven by hand: a test moves the clock and calls `tick`. The
// network is a function that answers by URL, and nothing waits in real time.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Driver, type Row, sql } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import type { BusEvents } from "../src/bus.ts";
import { queryLog } from "../src/db/log.ts";
import { getMetadata, setMetadata } from "../src/db/metadata.ts";
import { type CheckState, getCheckState, ownStates } from "../src/health.ts";
import type { CheckAdapter, RollcallOptions, Timers } from "../src/options.ts";
import {
	addAgent,
	type CallInit,
	makeApp,
	ORIGIN,
	PEOPLE,
	START,
	signIn,
	type TestApp,
} from "./helpers.ts";

const SECOND = 1000;

/** Not the defaults of the options, so that a number written into the code would be found. */
const PROBE = { intervalSec: 90, timeoutSec: 12, downAfter: 4, concurrency: 3 };

const at = (ms: number): string => new Date(START + ms).toISOString();

interface HandTimer {
	fn: () => void;
	ms: number;
	unrefs: number;
}

let t: TestApp;
/** What jana, a person, sends along. */
let person: CallInit;
/** What `write-bot`, an agent with write access, sends along. */
let agent: CallInit;
let changes: BusEvents["health.changed"][];
/** The URLs that were requested, and what answers them. */
let requested: string[];
let answer: (url: string) => Response | Promise<Response>;
/** The timers that are set and have not run. */
let waiting: Set<HandTimer>;

const timers: Timers = {
	setTimeout(fn, ms) {
		const timer = { fn, ms, unrefs: 0, unref: () => void timer.unrefs++ };
		waiting.add(timer);
		return timer;
	},
	clearTimeout: (timer) => void waiting.delete(timer as HandTimer),
};

/** The timers of the loop itself, without the time limits of the runs. */
const loop = (): HandTimer[] => [...waiting].filter(({ ms }) => ms === SECOND);

function fire(timer: HandTimer | undefined): void {
	assert.ok(timer);
	waiting.delete(timer);
	timer.fn();
}

const app = (options: RollcallOptions = {}): Promise<TestApp> =>
	makeApp({
		...PEOPLE,
		probe: PROBE,
		timers,
		lookup: async () => ["203.0.113.7"],
		fetch: async (input) => {
			const url = input instanceof Request ? input.url : String(input);
			requested.push(url);
			return await answer(url);
		},
		...options,
	});

async function start(options: RollcallOptions = {}, bot = "write-bot"): Promise<void> {
	t = await app(options);
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write", bot)).token };
	t.ctx.bus.subscribe("health.changed", (change) => changes.push(change));
}

/** The app again, with other options. On a database it had before, the agent is a new one. */
async function restart(options: RollcallOptions, bot?: string): Promise<void> {
	await t.rollcall.close();
	await start(options, bot);
}

beforeEach(async () => {
	changes = [];
	requested = [];
	waiting = new Set();
	answer = () => new Response("ok");
	await start();
});

afterEach(() => t.rollcall.close());

const urlOf = (id: string) => `https://${id}.acme.example/`;

/** An endpoint with a URL, and so with the plain check. */
async function create(...ids: string[]): Promise<void> {
	for (const id of ids) {
		const init = { ...agent, body: { url: urlOf(id) } };
		assert.equal((await t.call("PUT", `/api/endpoints/${id}`, init)).status, 201);
	}
}

async function put(check: object, id = "shop"): Promise<void> {
	const init = { ...agent, body: { adapter: "http", ...check } };
	assert.equal((await t.call("PUT", `/api/endpoints/${id}/check`, init)).status, 200);
}

async function remove(path: string): Promise<void> {
	assert.equal((await t.call("DELETE", path, person)).status, 200);
}

const checkNow = (id = "shop", who = agent) =>
	t.call("POST", `/api/endpoints/${id}/check-now`, who);

const tick = () => t.ctx.scheduler.tick();

/** Lets an interval pass, and runs what is due then. */
async function next(seconds = PROBE.intervalSec): Promise<void> {
	t.clock.advance(seconds * SECOND);
	await tick();
}

async function stateOf(id = "shop"): Promise<CheckState> {
	const state = await getCheckState(t.ctx.db, id);
	assert.ok(state, `${id} has no state`);
	return state;
}

const own = async () => Object.fromEntries(await ownStates(t.ctx.db));

const rows = async (
	table: "sample" | "health_change" | "check_state",
): Promise<Row[]> => {
	const statements = {
		sample: sql`select * from sample order by rowid`,
		health_change: sql`select * from health_change order by rowid`,
		check_state: sql`select * from check_state order by endpoint_id`,
	};
	return (await t.ctx.db.query(statements[table])).rows;
};

/** The log rows whose action starts so, newest first. */
const logged = async (action: string) => (await queryLog(t.ctx.db, { action })).items;

const passes = () => new Response("ok");
const fails = () => new Response("", { status: 503 });

/** What the logger got, without what a library notes now and then for debugging. */
const said = () => t.logs.filter(({ level }) => level !== "debug");

/** Lets everything that waits for nothing but its turn go on. */
async function until(isDone: () => boolean): Promise<void> {
	for (let turns = 0; !isDone(); turns++) {
		assert.ok(turns < 1000, "it never happened");
		await new Promise((resolve) => setImmediate(resolve));
	}
}

const aWhile = async () => {
	let turns = 0;
	await until(() => turns++ > 20);
};

/** From now on every request hangs until its URL is answered. */
function hang(): (id: string, response?: Response) => void {
	const open = new Map<string, (response: Response) => void>();
	answer = (url) => new Promise((resolve) => open.set(url, resolve));
	return (id, response = passes()) => {
		const resolve = open.get(urlOf(id));
		assert.ok(resolve, `nothing asks ${id}`);
		open.delete(urlOf(id));
		resolve(response);
	};
}

describe("the state of an endpoint", () => {
	beforeEach(() => create("shop"));

	test("is unknown at first, and up after the first pass", async () => {
		assert.deepEqual(await stateOf(), {
			state: "unknown",
			since: at(0),
			fails: 0,
			last: null,
			flags: [],
			nextAt: at(0),
		});
		t.clock.advance(SECOND);
		await tick();
		const result = { at: at(SECOND), ok: true, status: 200, ms: 0 };
		assert.deepEqual(await stateOf(), {
			state: "up",
			since: at(SECOND),
			fails: 0,
			last: { ...result, message: "HTTP 200" },
			flags: [],
			nextAt: at(91 * SECOND),
		});
		assert.deepEqual(requested, [urlOf("shop")]);
		assert.deepEqual(await rows("sample"), [
			{ endpoint_id: "shop", ...result, ok: 1, message: "HTTP 200" },
		]);
	});

	test("is down only after the configured number of failures in a row", async () => {
		await tick();
		answer = fails;
		for (const count of [1, 2, 3]) {
			await next();
			const { state, fails, last } = await stateOf();
			assert.deepEqual([state, fails, last?.ok], ["up", count, false]);
		}
		await next();
		const down = await stateOf();
		assert.deepEqual([down.state, down.fails, down.since], ["down", 4, at(360_000)]);
		assert.equal(down.last?.message, "HTTP 503");
		await next();
		const still = await stateOf();
		assert.deepEqual(
			[still.state, still.fails, still.since],
			["down", 5, down.since],
		);
		assert.equal((await rows("sample")).length, 6);
	});

	test("starts the count again after a pass in between", async () => {
		await put({ downAfter: 2 });
		await tick();
		for (const respond of [fails, passes, fails]) {
			answer = respond;
			await next();
			assert.equal((await stateOf()).state, "up");
		}
		await next();
		assert.equal((await stateOf()).state, "down");
	});

	test("stays unknown while the first failures are too few", async () => {
		await put({ downAfter: 2 });
		answer = fails;
		await tick();
		assert.equal((await stateOf()).state, "unknown");
		assert.deepEqual(changes, []);
		await next();
		assert.equal((await stateOf()).state, "down");
		assert.deepEqual(changes, [
			{ endpointId: "shop", from: "unknown", to: "down", message: "HTTP 503" },
		]);
	});

	test("every change is kept, logged and published, and nothing else is", async () => {
		await put({ downAfter: 1 });
		await tick();
		answer = fails;
		await next();
		await next();
		answer = passes;
		await next();
		await next();

		const change = { endpointId: "shop", message: "HTTP 200" };
		assert.deepEqual(changes, [
			{ ...change, from: "unknown", to: "up" },
			{ ...change, from: "up", to: "down", message: "HTTP 503" },
			{ ...change, from: "down", to: "up" },
		]);
		assert.deepEqual(
			(await rows("health_change")).map((row) => [
				row.endpoint_id,
				row.at,
				row.from_state,
				row.to_state,
				row.message,
			]),
			[
				["shop", at(0), "unknown", "up", "HTTP 200"],
				["shop", at(90_000), "up", "down", "HTTP 503"],
				["shop", at(270_000), "down", "up", "HTTP 200"],
			],
		);
		const log = await logged("health.");
		assert.deepEqual(
			log.map((row) => [row.action, row.actorKind, row.actor, row.summary]),
			[
				["health.changed", "system", "health check", "shop is up: HTTP 200"],
				["health.changed", "system", "health check", "shop is down: HTTP 503"],
				["health.changed", "system", "health check", "shop is up: HTTP 200"],
			],
		);
		assert.deepEqual(log[1]?.data, { from: "up", to: "down", message: "HTTP 503" });
		assert.equal(log[1]?.endpointId, "shop");
	});

	test("a subscriber finds the state it is told about", async () => {
		const seen: unknown[] = [];
		t.ctx.bus.subscribe("health.changed", async () => seen.push(await own()));
		await tick();
		await until(() => seen.length > 0);
		assert.deepEqual(seen, [{ shop: "up" }]);
	});

	test("a result whose log row fails is not kept and not published", async () => {
		await t.ctx.db.exec(
			`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
		);
		await tick();
		assert.equal((await stateOf()).state, "unknown");
		assert.deepEqual(await rows("sample"), []);
		assert.deepEqual(changes, []);
		const [line] = said();
		assert.equal(line?.level, "error");
		assert.match(String(line?.args), /the check of shop.*log is full/);
	});

	test("ownStates has every endpoint, and none for one without a check", async () => {
		await tick();
		await create("till");
		const init = { ...agent, body: { name: "Database" } };
		await t.call("PUT", "/api/endpoints/db", init);
		assert.deepEqual(await own(), { db: "none", shop: "up", till: "unknown" });
	});
});

describe("when a check is due", () => {
	test("the due time moves by the interval of the check, or the default", async () => {
		await create("shop", "till");
		await put({ intervalSec: 30 });
		await tick();
		assert.equal((await stateOf("shop")).nextAt, at(30_000));
		assert.equal((await stateOf("till")).nextAt, at(90_000));

		requested = [];
		t.clock.advance(30_000 - 1);
		await tick();
		assert.deepEqual(requested, []);
		t.clock.advance(1);
		await tick();
		assert.deepEqual(requested, [urlOf("shop")]);
		assert.equal((await stateOf("shop")).nextAt, at(60_000));
		await tick();
		assert.equal(requested.length, 1);
	});

	test("no more requests are out at once than may be, and the rest wait for a tick", async () => {
		const ids = ["a", "b", "c", "d", "e"];
		await create(...ids);
		const release = hang();
		const first = tick();
		await until(() => requested.length === 3);
		await tick();
		await aWhile();
		assert.deepEqual(requested, ["a", "b", "c"].map(urlOf));

		release("b");
		await until(() => changes.length === 1);
		await aWhile();
		assert.equal(requested.length, 3);
		const second = tick();
		await until(() => requested.length === 4);
		await aWhile();
		assert.deepEqual(requested.slice(3), [urlOf("d")]);

		for (const id of ["a", "c", "d"]) release(id);
		await Promise.all([first, second]);
		const third = tick();
		await until(() => requested.length === 5);
		release("e");
		await third;
		assert.deepEqual(new Set(Object.values(await own())), new Set(["up"]));
	});

	test("the one that waits longest goes first", async () => {
		await create("a", "b", "c", "d");
		await tick();
		await next(1);
		requested = [];
		await next();
		assert.deepEqual(requested, ["a", "b", "c"].map(urlOf));
		await tick();
		assert.deepEqual(requested.slice(3), [urlOf("d")]);
	});

	test("an endpoint whose request is still out is not asked again", async () => {
		await create("shop");
		const release = hang();
		const running = tick();
		await until(() => requested.length === 1);
		for (let i = 0; i < 3; i++) await next();
		assert.equal(requested.length, 1);
		release("shop");
		await running;
		assert.equal((await rows("sample")).length, 1);
	});

	test("ticks at the same moment run a check once", async () => {
		await create("shop");
		await Promise.all([tick(), tick(), tick()]);
		assert.equal(requested.length, 1);
	});

	test("one check that cannot be run does not hold up the others", async () => {
		await create("a", "b");
		await t.ctx.db.exec(
			`create trigger no_a before insert on sample when new.endpoint_id = 'a'
				begin select raise(abort, 'no room'); end`,
		);
		await tick();
		assert.deepEqual(await own(), { a: "unknown", b: "up" });
		assert.match(String(said()[0]?.args), /the check of a .*no room/);
	});
});

describe("while a request is out", () => {
	let release: ReturnType<typeof hang>;
	let running: Promise<void>;

	beforeEach(async () => {
		await create("shop");
		release = hang();
		running = tick();
		await until(() => requested.length === 1);
	});

	test("the API reads and writes", async () => {
		const { status, json } = await t.call("GET", "/api/endpoints", agent);
		assert.equal(status, 200);
		assert.equal(json.items[0].id, "shop");
		await create("till");
		assert.equal((await rows("sample")).length, 0);
		release("shop");
		await running;
		assert.equal((await stateOf()).state, "up");
	});

	const cases: [what: string, change: () => Promise<void>][] = [
		["was changed", () => put({ settings: { expectStatus: [401] } })],
		["was removed", () => remove("/api/endpoints/shop/check")],
		["was removed with its endpoint", () => remove("/api/endpoints/shop")],
	];
	for (const [what, change] of cases) {
		test(`a result is thrown away when the check ${what}`, async () => {
			await change();
			release("shop");
			await running;
			assert.deepEqual(await rows("sample"), []);
			assert.deepEqual(await rows("health_change"), []);
			assert.deepEqual(changes, []);
			assert.deepEqual(said(), []);
		});
	}

	test("a result for the URL the endpoint had before is thrown away", async () => {
		const init = { ...agent, body: { url: urlOf("shop2") } };
		await t.call("PUT", "/api/endpoints/shop", init);
		release("shop");
		await running;
		assert.equal((await stateOf()).last, null);
		answer = passes;
		await tick();
		assert.deepEqual(requested.slice(1), [urlOf("shop2")]);
		assert.equal((await stateOf()).state, "up");
	});

	test("the new check is run as soon as the old one is out of the way", async () => {
		await put({ settings: { url: urlOf("status") } });
		release("shop");
		await running;
		answer = passes;
		await tick();
		assert.deepEqual(requested, [urlOf("shop"), urlOf("status")]);
	});
});

describe("what a check read", () => {
	const contract = { adapter: "json", settings: { contract: true } };
	const body = (values: object = {}) => ({ status: "ok", version: "2.4.1", ...values });

	beforeEach(async () => {
		await create("shop");
		await put(contract);
		answer = () => Response.json(body());
	});

	test("goes into the agents' metadata, in the name of the health check", async () => {
		await tick();
		const { meta, agentMeta } = await getMetadata(t.ctx.db, "shop");
		assert.deepEqual(meta, {});
		assert.deepEqual(agentMeta, {
			version: {
				value: "2.4.1",
				updatedAt: at(0),
				updatedBy: "health check",
				updatedByKind: "system",
			},
		});
		const [row, ...rest] = await logged("agentmeta.");
		assert.deepEqual(rest, []);
		assert.deepEqual([row?.actor, row?.endpointId], ["health check", "shop"]);
	});

	test("is logged only when it changes", async () => {
		await tick();
		const before = await queryLog(t.ctx.db);
		await next();
		await next();
		assert.deepEqual(await queryLog(t.ctx.db), before);
		answer = () => Response.json(body({ version: "2.5.0" }));
		await next();
		const [row] = await logged("agentmeta.");
		assert.deepEqual(row?.data, {
			changes: { version: { before: "2.4.1", after: "2.5.0" } },
		});
	});

	test("is kept with its flags, which the next result replaces", async () => {
		answer = () => Response.json(body({ id: "till" }));
		await tick();
		assert.deepEqual((await stateOf()).flags, ["id_mismatch"]);
		answer = () => Response.json(body({ id: "shop" }));
		await next();
		assert.deepEqual((await stateOf()).flags, []);
	});

	test("does not cost the result when the metadata has no room", async () => {
		const bot = {
			kind: "agent",
			name: "bot",
			source: "api",
			access: "write",
		} as const;
		const full = Object.fromEntries(
			Array.from({ length: 100 }, (_, i) => [`key${i}`, "x"]),
		);
		await setMetadata(t.ctx.db, t.ctx, bot, "shop", "agents", full);
		await tick();
		assert.equal((await stateOf()).state, "up");
		assert.equal((await getMetadata(t.ctx.db, "shop")).agentMeta.version, undefined);
		assert.equal(said()[0]?.level, "warn");
		assert.match(String(said()[0]?.args), /shop read is not kept/);
	});
});

describe("a check that is set, changed or removed", () => {
	beforeEach(async () => {
		await create("shop");
		await tick();
		changes = [];
		t.clock.advance(5000);
	});

	test("starts from no result when it is changed, and is due at once", async () => {
		await put({ intervalSec: 600 });
		assert.deepEqual(await stateOf(), {
			state: "unknown",
			since: at(5000),
			fails: 0,
			last: null,
			flags: [],
			nextAt: at(5000),
		});
		const message = "the check was changed";
		assert.deepEqual(changes, [
			{ endpointId: "shop", from: "up", to: "unknown", message },
		]);
		const [row] = await logged("health.");
		assert.equal(row?.summary, `shop has no result yet: ${message}`);
	});

	test("the failures before the change do not count after it", async () => {
		await put({ downAfter: 2 });
		answer = fails;
		await tick();
		await put({ downAfter: 2, settings: { expectStatus: [401] } });
		await tick();
		const { state, fails: count } = await stateOf();
		assert.deepEqual([state, count], ["unknown", 1]);
	});

	test("has no state once it is removed, and its history stays", async () => {
		await remove("/api/endpoints/shop/check");
		assert.deepEqual(await own(), { shop: "none" });
		assert.deepEqual(await rows("check_state"), []);
		assert.equal((await rows("sample")).length, 1);
		// the time without a check must not count as up
		assert.deepEqual(
			(await rows("health_change")).map((row) => [row.at, row.to_state]),
			[
				[at(0), "up"],
				[at(5000), "none"],
			],
		);
		assert.deepEqual(changes, [
			{
				endpointId: "shop",
				from: "up",
				to: "none",
				message: "the check was removed",
			},
		]);
		await next();
		assert.equal(requested.length, 1);

		await put({});
		assert.deepEqual(await own(), { shop: "unknown" });
		assert.equal(changes.length, 1);
	});

	test("goes with its endpoint, and so does its history", async () => {
		await create("till");
		await tick();
		await remove("/api/endpoints/shop");
		for (const table of ["check_state", "sample", "health_change"] as const) {
			const ids = (await rows(table)).map((row) => row.endpoint_id);
			assert.deepEqual(ids, ["till"], table);
		}
		assert.deepEqual(await own(), { till: "up" });
	});
});

describe("a restart", () => {
	let db: Driver;
	/** A second app on the database of the first. Its clock starts where the other did. */
	let second: TestApp;
	let ofSecond: BusEvents["health.changed"][];

	beforeEach(async () => {
		db = openSqlite();
		await restart({ db });
		ofSecond = [];
	});

	async function startSecond(options: RollcallOptions = {}, after = 0): Promise<void> {
		second = await app({ db, ...options });
		second.ctx.bus.subscribe("health.changed", (change) => ofSecond.push(change));
		second.clock.advance(after);
		second.rollcall.start();
		// waits for what the start prepares
		await second.ctx.scheduler.tick();
	}

	afterEach(() => second.rollcall.close());

	test("keeps every state, records no change and publishes nothing", async () => {
		answer = (url) => (url === urlOf("till") ? fails() : passes());
		await create("shop", "till", "new");
		await put({ downAfter: 1 }, "till");
		await tick();
		// one that has no result yet
		await put({ intervalSec: 600 }, "new");
		const before = await rows("check_state");
		const history = await rows("health_change");
		const log = await queryLog(db);
		changes = [];

		// long enough for everything to be overdue
		await startSecond({}, 3_600_000);
		const without = (all: Row[]) => all.map(({ next_at: _, ...row }) => row);
		assert.deepEqual(without(await rows("check_state")), without(before));
		assert.deepEqual(await rows("health_change"), history);
		assert.deepEqual(await queryLog(db), log);
		assert.deepEqual([...changes, ...ofSecond], []);

		// and when the checks run again with the same results
		second.clock.advance(600_000);
		await second.ctx.scheduler.tick();
		assert.deepEqual(
			ofSecond.map(({ endpointId }) => endpointId),
			["new"],
		);
		assert.deepEqual(await own(), { new: "up", shop: "up", till: "down" });
	});

	test("spreads what is overdue over the next interval, the same way each time", async () => {
		const ids = Array.from({ length: 20 }, (_, i) => `app-${i}`);
		await create(...ids);
		const spread = async () => (await rows("check_state")).map((row) => row.next_at);
		requested = [];
		await startSecond({}, 60_000);
		const first = await spread();
		for (const nextAt of first) {
			assert.ok(String(nextAt) >= at(60_000) && String(nextAt) < at(150_000));
		}
		assert.ok(new Set(first).size > 15);
		assert.ok(requested.length < 3);

		await second.rollcall.close();
		await db.exec(`update check_state set next_at = '${at(0)}'`);
		await startSecond({}, 60_000);
		assert.deepEqual(await spread(), first);
	});

	test("leaves a run that is not due yet where it is", async () => {
		await create("shop");
		await tick();
		await startSecond({}, 5000);
		assert.equal((await stateOf()).nextAt, at(90_000));
	});

	test("does not wait out a default interval that was longer before", async () => {
		await create("shop");
		await restart({ db, probe: { ...PROBE, intervalSec: 86_400 } }, "bot-2");
		await tick();
		assert.equal((await stateOf()).nextAt, at(86_400_000));
		await startSecond();
		assert.ok((await stateOf()).nextAt < at(90_000));
	});

	test("gives a check without a state one", async () => {
		await create("shop");
		await db.exec("delete from check_state");
		assert.deepEqual(await own(), { shop: "unknown" });
		await startSecond();
		assert.equal((await stateOf()).state, "unknown");
		assert.deepEqual(ofSecond, []);
	});
});

describe("check-now", () => {
	beforeEach(() => create("shop"));

	test("runs the check, counts like any run, and is logged for the caller", async () => {
		await tick();
		t.clock.advance(5000);
		answer = fails;
		const { status, json } = await checkNow("shop", person);
		assert.equal(status, 200);
		assert.deepEqual(json.result, {
			ok: false,
			status: 503,
			elapsedMs: 0,
			message: "HTTP 503",
			flags: [],
			declared: {},
		});
		const state = await stateOf();
		assert.deepEqual(json.state, state);
		assert.deepEqual([state.state, state.fails], ["up", 1]);
		assert.equal(state.nextAt, at(95_000));
		assert.equal((await rows("sample")).length, 2);

		const [row, ...rest] = await logged("check.run");
		assert.deepEqual(rest, []);
		assert.deepEqual(
			[row?.actorKind, row?.actor, row?.endpointId],
			["user", "jana", "shop"],
		);
		assert.equal(row?.summary, "Ran the check of shop: failed, HTTP 503");
	});

	test("a change of state it brings is in the name of the health check", async () => {
		await checkNow();
		const [run] = await logged("check.run");
		const [change] = await logged("health.");
		assert.deepEqual([run?.actor, change?.actor], ["write-bot", "health check"]);
		assert.equal(changes.length, 1);
	});

	test("answers what it read, and leaves it out of its log row", async () => {
		await put({ adapter: "json", settings: { read: { build: "build" } } });
		answer = () => Response.json({ build: 7 });
		const { json } = await checkNow();
		assert.deepEqual(json.result.declared, { build: "7" });
		const [row] = await logged("check.run");
		const { declared: _, ...result } = json.result;
		assert.deepEqual(row?.data, { result, state: "up" });
	});

	test("without a check is a 409, and without an endpoint a 404", async () => {
		await remove("/api/endpoints/shop/check");
		const none = await checkNow();
		assert.deepEqual([none.status, none.json.error.code], [409, "no_check"]);
		const nowhere = await checkNow("till");
		assert.deepEqual(
			[nowhere.status, nowhere.json.error.code],
			[404, "unknown_endpoint"],
		);
		assert.deepEqual(requested, []);
		assert.deepEqual(await logged("check.run"), []);
	});

	test("takes the answer of a run that is out already", async () => {
		const release = hang();
		const running = tick();
		await until(() => requested.length === 1);
		// both have to be there before the answer is, and who calls is read from a file first
		const { scheduler } = t.ctx;
		const { runNow } = scheduler;
		const arrived = Promise.withResolvers<void>();
		let calls = 0;
		scheduler.runNow = (id) => {
			if (++calls === 2) arrived.resolve();
			return runNow(id);
		};
		const both = Promise.all([checkNow(), checkNow("shop", person)]);
		await arrived.promise;
		await aWhile();
		release("shop");
		const [one, other] = await both;
		await running;
		assert.equal(one.json.result.ok, true);
		assert.deepEqual(other.json, one.json);
		assert.equal(requested.length, 1);
		assert.equal((await rows("sample")).length, 1);
		assert.equal((await logged("check.run")).length, 2);
	});

	test("asks again when the check is changed while it is out", async () => {
		const release = hang();
		const running = checkNow();
		await until(() => requested.length === 1);
		await put({ settings: { url: urlOf("status") } });
		release("shop", fails());
		await until(() => requested.length === 2);
		release("status");
		const { json } = await running;
		assert.equal(json.result.ok, true);
		assert.deepEqual(requested, [urlOf("shop"), urlOf("status")]);
		assert.equal((await rows("sample")).length, 1);
	});

	test("runs also when as many are out as may be", async () => {
		await create("a", "b", "c");
		await t.ctx.db.exec(
			`update check_state set next_at = '${at(9000)}' where endpoint_id = 'shop'`,
		);
		const release = hang();
		const running = tick();
		await until(() => requested.length === 3);
		const now = checkNow();
		await until(() => requested.length === 4);
		for (const id of ["a", "b", "c", "shop"]) release(id);
		await running;
		assert.equal((await now).json.state.state, "up");
	});
});

describe("the timer", () => {
	test("is not set before the start, then ticks every second", async () => {
		await create("shop");
		assert.equal(waiting.size, 0);
		await aWhile();
		assert.deepEqual(requested, []);

		t.rollcall.start();
		assert.equal(loop().length, 1);
		// waits for what the start prepares
		await tick();
		t.clock.advance(90_000);
		fire(loop()[0]);
		await until(() => changes.length === 1);
		assert.deepEqual(requested, [urlOf("shop")]);
		assert.equal(loop().length, 1);
	});

	test("does not keep the process alive", () => {
		t.rollcall.start();
		assert.equal(loop()[0]?.unrefs, 1);
		fire(loop()[0]);
		assert.equal(loop()[0]?.unrefs, 1);
	});

	test("goes on while a request hangs", async () => {
		t.rollcall.start();
		await create("shop");
		const release = hang();
		fire(loop()[0]);
		await until(() => requested.length === 1);
		await create("till");
		fire(loop()[0]);
		await until(() => requested.length === 2);
		for (const id of ["shop", "till"]) release(id);
		await until(() => changes.length === 2);
	});

	test("a tick that fails is logged, and the next one comes", async () => {
		t.rollcall.start();
		await tick();
		await t.ctx.db.exec("alter table check_state rename to elsewhere");
		fire(loop()[0]);
		await until(() => said().length > 0);
		assert.match(String(said()[0]?.args), /could not be run.*check_state/);
		assert.equal(loop().length, 1);
	});
});

describe("closing", () => {
	test("ends the timer, waits for the run that is out, and keeps its result", async () => {
		const db = openSqlite();
		await restart({ db });
		t.rollcall.start();
		await create("shop", "till");
		await put({ intervalSec: 600 }, "till");
		const release = hang();
		const running = tick();
		await until(() => requested.length === 2);

		let closed = false;
		const closing = t.rollcall.close().then(() => {
			closed = true;
		});
		await until(() => loop().length === 0);
		release("shop");
		await aWhile();
		assert.equal(closed, false);
		release("till");
		await closing;
		await running;
		assert.deepEqual(await own(), { shop: "up", till: "up" });

		requested = [];
		t.clock.advance(3_600_000);
		await tick();
		assert.equal((await checkNow()).status, 500);
		assert.deepEqual(requested, []);
		assert.equal((await rows("sample")).length, 2);
		await db.close();
	});

	test("waits for the state of a check that was just set", async () => {
		await create("shop");
		await t.rollcall.close();
		assert.deepEqual(said(), []);
	});
});

describe("a custom adapter", () => {
	const odd: CheckAdapter = {
		run: async () =>
			({
				ok: true,
				status: "fine",
				elapsedMs: 1.6,
				flags: [1, "b"],
				declared: { "not a key": "x" },
			}) as never,
	};

	test("may return values of the wrong type, and the result is kept", async () => {
		await restart({ adapters: { odd } });
		await create("shop");
		await put({ adapter: "odd" });
		await tick();
		const { state, last, flags } = await stateOf();
		assert.equal(state, "up");
		assert.deepEqual(last, {
			at: at(0),
			ok: true,
			status: null,
			ms: 2,
			message: null,
		});
		assert.deepEqual(flags, ["1", "b"]);
		const { json } = await checkNow();
		assert.equal(json.state.state, "up");
	});

	test("ends at the time limit of the check", async () => {
		await restart({ adapters: { slow: { run: () => new Promise(() => {}) } } });
		await create("shop");
		await put({ adapter: "slow", timeoutSec: 7, downAfter: 1 });
		const running = tick();
		await until(() => waiting.size === 1);
		const [limit] = waiting;
		assert.equal(limit?.ms, 7000);
		fire(limit);
		await running;
		const { state, last } = await stateOf();
		assert.deepEqual([state, last?.message], ["down", "timeout after 7 s"]);
	});

	test("that is gone from the options is a failed check", async () => {
		const db = openSqlite();
		await restart({ db, adapters: { odd } });
		await create("shop");
		await put({ adapter: "odd", downAfter: 1 });
		await restart({ db }, "bot-2");
		await tick();
		const { state, last, nextAt } = await stateOf();
		assert.deepEqual([state, last?.message], ["down", "no adapter odd"]);
		assert.equal(nextAt, at(90_000));
		await t.rollcall.close();
		await db.close();
	});
});
