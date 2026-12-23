// Health as the API shows it: what the checks found, what follows from the dependencies, the
// flags, the counts and the statistics. The checks are run by hand against a network that
// answers by the name of the endpoint.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { RollcallOptions } from "../src/options.ts";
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

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const at = (ms: number): string => new Date(START + ms).toISOString();

let t: TestApp;
let person: CallInit;
let agent: CallInit;
/** The endpoints that answer 503, by id. */
let broken: Set<string>;
/** How long an answer takes. */
let takes: number;

async function start(options: RollcallOptions = {}): Promise<void> {
	t = await makeApp({
		...PEOPLE,
		probe: { downAfter: 1 },
		lookup: async () => ["203.0.113.7"],
		fetch: async (input) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			const id = url.hostname.split(".")[0] ?? "";
			t.clock.advance(takes);
			return new Response("ok", { status: broken.has(id) ? 503 : 200 });
		},
		...options,
	});
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write")).token };
}

beforeEach(async () => {
	broken = new Set();
	takes = 0;
	await start();
});

afterEach(() => t.rollcall.close());

async function send(method: string, path: string, body?: unknown, who = agent) {
	const { status, json } = await t.call(method, path, { ...who, body });
	assert.ok(status < 300, `${method} ${path}: ${JSON.stringify(json)}`);
	return json;
}

const put = (path: string, body: object = {}) =>
	send("PUT", `/api/endpoints/${path}`, body);

/** Endpoints with a URL, and so with the plain check. */
async function monitored(...ids: string[]): Promise<void> {
	for (const id of ids) await put(id, { url: `https://${id}.acme.example/` });
}

/** Runs the check of each. */
async function check(...ids: string[]): Promise<void> {
	for (const id of ids) await send("POST", `/api/endpoints/${id}/check-now`);
}

const list = () => send("GET", "/api/endpoints");

const read = (id: string) => send("GET", `/api/endpoints/${id}`);

/** `{ shop: "impaired by db" }`, for every endpoint. */
async function health(): Promise<Record<string, string>> {
	const { items } = await list();
	const entries: [string, string][] = [];
	for (const { id, health } of items) {
		const { state, rootCauses } = health;
		const by = rootCauses.length > 0 ? ` by ${rootCauses.join(" ")}` : "";
		entries.push([id, state + by]);
	}
	return Object.fromEntries(entries);
}

describe("the health of an endpoint", () => {
	test("is what its check found, with the newest result", async () => {
		await monitored("shop");
		const { health: before } = await read("shop");
		assert.deepEqual(before, {
			state: "unknown",
			own: "unknown",
			since: at(0),
			rootCauses: [],
			last: null,
			flags: [],
		});

		takes = 120;
		await check("shop");
		takes = 80;
		await check("shop");
		const { health } = await read("shop");
		assert.deepEqual(health, {
			state: "up",
			own: "up",
			since: at(120),
			rootCauses: [],
			last: { at: at(200), ok: true, status: 200, ms: 80, message: "HTTP 200" },
			flags: [],
		});
	});

	test("a down one is its own root cause", async () => {
		await monitored("shop");
		broken.add("shop");
		await check("shop");
		const { health } = await read("shop");
		assert.deepEqual(
			[health.state, health.own, health.rootCauses, health.last.message],
			["down", "down", ["shop"], "HTTP 503"],
		);
	});

	test("is impaired by a required dependency that is down, which is named", async () => {
		await monitored("deck", "shop", "db");
		await put("deck/dependencies/shop");
		await put("shop/dependencies/db");
		broken.add("db");
		await check("deck", "shop", "db");
		assert.deepEqual(await health(), {
			db: "down by db",
			deck: "impaired by db",
			shop: "impaired by db",
		});
		const { health: shop } = await read("shop");
		assert.deepEqual([shop.own, shop.last.ok], ["up", true]);

		broken.clear();
		await check("db");
		assert.deepEqual(await health(), { db: "up", deck: "up", shop: "up" });
	});

	test("an optional dependency that is down changes nothing", async () => {
		await monitored("shop", "db");
		await put("shop/dependencies/db", { required: false });
		broken.add("db");
		await check("shop", "db");
		assert.deepEqual(await health(), { db: "down by db", shop: "up" });
	});

	test("one that is not monitored, has no result or is not there impairs nothing", async () => {
		await monitored("shop", "new");
		await put("db");
		for (const to of ["db", "new", "gone"]) await put(`shop/dependencies/${to}`);
		await check("shop");
		assert.deepEqual(await health(), { db: "none", new: "unknown", shop: "up" });
	});

	test("has nothing left of a check that was removed", async () => {
		await monitored("shop");
		await check("shop");
		await send("DELETE", "/api/endpoints/shop/check");
		const { check: removed, health } = await read("shop");
		assert.equal(removed, null);
		assert.deepEqual(health, {
			state: "none",
			own: "none",
			since: null,
			rootCauses: [],
			last: null,
			flags: [],
		});
	});

	test("has the flags of the newest result", async () => {
		await t.rollcall.close();
		const flags = ["id_mismatch"];
		await start({ adapters: { odd: { run: async () => ({ ok: true, flags }) } } });
		await put("shop");
		await put("shop/check", { adapter: "odd" });
		await check("shop");
		assert.deepEqual((await read("shop")).health.flags, flags);
	});
});

describe("the flag zombie", () => {
	const zombies = async (): Promise<string[]> =>
		(await list()).items
			.filter((item: { flags: { zombie: boolean } }) => item.flags.zombie)
			.map((item: { id: string }) => item.id);

	test("is on a retired endpoint that is up", async () => {
		await monitored("gone", "old", "quiet", "shop", "tired", "untriaged");
		for (const id of ["gone", "old", "quiet"])
			await put(id, { lifecycle: "retired" });
		await put("shop", { lifecycle: "live" });
		await put("tired", { lifecycle: "retiring" });
		broken.add("gone");
		// `quiet` has no result yet
		await check("gone", "old", "shop", "tired", "untriaged");
		assert.deepEqual(await zombies(), ["old"]);
		await put("old", { lifecycle: "live" });
		assert.deepEqual(await zombies(), []);
	});

	test("looks at the endpoint's own state, so an impaired one is one too", async () => {
		await monitored("old", "db");
		await put("old", { lifecycle: "retired" });
		await put("old/dependencies/db");
		broken.add("db");
		await check("old", "db");
		assert.equal((await read("old")).health.state, "impaired");
		assert.deepEqual(await zombies(), ["old"]);
	});

	test("goes by what the options say of a state, not by its name", async () => {
		await t.rollcall.close();
		const quiet = { alertWhenDown: false };
		await start({
			lifecycleStates: [
				{ name: "retired", ...quiet, zombieWhenUp: false },
				{ name: "ended", ...quiet, zombieWhenUp: true },
			],
		});
		await monitored("a", "b");
		await put("a", { lifecycle: "retired" });
		await put("b", { lifecycle: "ended" });
		await check("a", "b");
		assert.deepEqual(await zombies(), ["b"]);
	});
});

describe("the counts", () => {
	test("of an empty catalog are all 0", async () => {
		assert.deepEqual((await list()).counts, {
			down: 0,
			impaired: 0,
			zombie: 0,
			notTriaged: 0,
			noOwner: 0,
			frozen: 0,
			total: 0,
		});
	});

	test("add up", async () => {
		await monitored("api", "cache", "db", "old", "shop");
		await put("notes");
		await put("api/dependencies/db");
		await put("shop/dependencies/db");
		await put("shop/dependencies/cache", { required: false });
		await put("shop", { lifecycle: "live", appOwners: ["jana"] });
		await put("db", { lifecycle: "live", deployOwners: ["ops@acme.example"] });
		await put("old", { lifecycle: "retired" });
		broken.add("db").add("cache");
		await check("api", "cache", "db", "old", "shop");
		// it covers `db` too, which `shop` requires
		await send("POST", "/api/freezes", { endpoints: ["shop"], to: at(HOUR) }, person);

		const { counts, items } = await list();
		assert.deepEqual(counts, {
			down: 2, // cache, db
			impaired: 2, // api, shop
			zombie: 1, // old
			notTriaged: 3, // api, cache, notes
			noOwner: 4, // api, cache, notes, old
			frozen: 2, // db, shop
			total: 6,
		});
		assert.equal(items.length, counts.total);
	});
});

describe("the statistics of an endpoint", () => {
	test("are there, and empty, before the first result", async () => {
		await monitored("shop");
		await put("notes");
		for (const id of ["shop", "notes"]) {
			assert.deepEqual((await read(id)).stats, {
				uptime: { day: null, week: null, month: null },
				responseTimes: [],
				changes: [],
			});
		}
	});

	test("have the uptime of the last day, week and month", async () => {
		await monitored("shop");
		// 24 days up, then 3 down, then 3 up, the last of them without a check
		await check("shop");
		t.clock.advance(24 * DAY);
		broken.add("shop");
		await check("shop");
		t.clock.advance(3 * DAY);
		broken.clear();
		await check("shop");
		t.clock.advance(2 * DAY);
		await send("DELETE", "/api/endpoints/shop/check");
		assert.deepEqual((await read("shop")).stats.uptime, {
			day: 1,
			week: 4 / 7,
			month: 26 / 29,
		});
		t.clock.advance(DAY);
		assert.deepEqual((await read("shop")).stats.uptime, {
			day: null,
			week: 3 / 6,
			month: 26 / 29,
		});
	});

	test("know the state a window begins in, however long ago it changed", async () => {
		await monitored("shop");
		await check("shop");
		t.clock.advance(100 * DAY);
		const { stats } = await read("shop");
		assert.deepEqual(stats.uptime, { day: 1, week: 1, month: 1 });
		assert.deepEqual(stats.responseTimes, []);
		assert.equal(stats.changes.length, 1);

		broken.add("shop");
		await check("shop");
		t.clock.advance(12 * HOUR);
		assert.equal((await read("shop")).stats.uptime.day, 0.5);
	});

	test("have the slowest result of every 5 minutes of the last day", async () => {
		await monitored("shop", "other");
		await check("shop");
		t.clock.advance(2 * DAY);
		for (const ms of [70, 300, 90]) {
			takes = ms;
			await check("shop");
		}
		takes = 500;
		await check("other");
		t.clock.advance(10 * MINUTE);
		broken.add("shop");
		takes = 40;
		await check("shop");
		const { responseTimes } = (await read("shop")).stats;
		assert.deepEqual(responseTimes, [
			{ at: at(2 * DAY + 370), ms: 300, ok: true },
			{ at: at(2 * DAY + 10 * MINUTE + 1000), ms: 40, ok: false },
		]);
	});

	test("have the newest 20 changes, the newest first", async () => {
		await monitored("shop", "other");
		await check("other");
		// up, down, up and so on, a minute apart
		for (let n = 0; n < 22; n++) {
			if (n % 2 === 1) broken.add("shop");
			else broken.clear();
			await check("shop");
			t.clock.advance(MINUTE);
		}
		const { changes } = (await read("shop")).stats;
		assert.equal(changes.length, 20);
		assert.deepEqual(changes.slice(0, 2), [
			{ at: at(21 * MINUTE), from: "up", to: "down", message: "HTTP 503" },
			{ at: at(20 * MINUTE), from: "down", to: "up", message: "HTTP 200" },
		]);
		assert.equal(changes.at(-1).at, at(2 * MINUTE));
	});
});
