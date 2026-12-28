import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Actor, HEALTH_CHECK } from "../src/actor.ts";
import { person } from "../src/auth/guard.ts";
import { appendLog, type LogEntry, type NewLogEntry } from "../src/db/log.ts";
import { rememberPerson } from "../src/db/people.ts";
import * as people from "./helpers.ts";
import { addAgent, makeApp, PEOPLE, START, type TestApp } from "./helpers.ts";

const JANA = person(people.JANA.id, "ui");
const BOT: Actor = { kind: "agent", name: "deploy-bot", source: "api", access: "write" };

let t: TestApp;
let token: string;

beforeEach(async () => {
	t = await makeApp(PEOPLE);
	// its own row is the oldest in every log below
	token = (await addAgent(t, "read", "reader")).token;
});

afterEach(() => t.rollcall.close());

/** Adds a row one second after the last one. */
async function add(
	summary: string,
	actor: Readonly<Actor> = JANA,
	entry: Partial<NewLogEntry> = {},
): Promise<Omit<LogEntry, "actorName">> {
	t.clock.advance(1000);
	const row = { action: "endpoint.updated", ...entry, summary };
	return await appendLog(t.ctx.db, t.clock, actor, row);
}

/** One page of the log, as a reading agent gets it. */
async function page(
	query: Record<string, string> = {},
): Promise<{ items: LogEntry[]; nextBefore: string | null }> {
	const search = new URLSearchParams(query);
	const { status, json } = await t.call("GET", `/api/log?${search}`, { token });
	assert.equal(status, 200);
	return json;
}

const find = async (query?: Record<string, string>): Promise<string[]> =>
	(await page(query)).items.map(({ summary }) => summary);

describe("GET /api/log", () => {
	test("answers whole rows, newest first", async () => {
		await rememberPerson(t.ctx.db, people.JANA);
		const data = { name: { before: null, after: "Shop" } };
		const row = await add("Changed shop: name", JANA, { endpointId: "shop", data });
		const { items, nextBefore } = await page();
		assert.equal(nextBefore, null);
		assert.equal(items.length, 2);
		assert.deepEqual(items[0], {
			id: row.id,
			at: new Date(START + 1000).toISOString(),
			actorKind: "user",
			actor: "jana",
			actorName: "Jana Nová",
			source: "ui",
			action: "endpoint.updated",
			endpointId: "shop",
			summary: "Changed shop: name",
			data,
		});
		assert.equal(items[1]?.action, "agent.created");
	});

	test("a change made through the API is in it, in the name of who made it", async () => {
		const { token } = await addAgent(t, "write");
		await t.call("PUT", "/api/endpoints/shop", { token, body: { name: "Shop" } });
		const { items } = await page({ endpoint: "shop" });
		assert.deepEqual(
			items.map(({ action, actor, source }) => [action, actor, source]),
			[["endpoint.created", "write-bot", "api"]],
		);
	});

	describe("filters", () => {
		beforeEach(async () => {
			await add("one", JANA, { action: "endpoint.created", endpointId: "shop" });
			await add("two", BOT, { action: "endpoint.updated", endpointId: "shop" });
			await add("three", BOT, { action: "meta.set", endpointId: "shop-api" });
			await add("four: 100% up & running", HEALTH_CHECK, { action: "meta.set" });
		});

		test("actor is the whole name", async () => {
			assert.deepEqual(await find({ actor: "deploy-bot" }), ["three", "two"]);
			assert.deepEqual(await find({ actor: "health check" }), [
				"four: 100% up & running",
			]);
			assert.deepEqual(await find({ actor: "deploy" }), []);
		});

		test("action is the start of one", async () => {
			assert.deepEqual(await find({ action: "endpoint." }), ["two", "one"]);
			assert.deepEqual(await find({ action: "endpoint.created" }), ["one"]);
		});

		test("group is the name of one", async () => {
			await add("five", BOT, { action: "script.deploy", endpointId: "shop" });
			await add("six", JANA, { action: "check.set", endpointId: "shop" });
			await add("seven", HEALTH_CHECK, { action: "check.run" });
			assert.deepEqual(await find({ group: "Scripts" }), ["five"]);
			assert.deepEqual(await find({ group: "Catalog", endpoint: "shop" }), [
				"six",
				"two",
				"one",
			]);
			// two groups have actions about a check
			assert.deepEqual(await find({ group: "Health" }), ["seven"]);
			assert.deepEqual(await find({ group: "Nothing" }), []);
		});

		test("endpoint is the whole id", async () => {
			assert.deepEqual(await find({ endpoint: "shop" }), ["two", "one"]);
		});

		test("q is text to find", async () => {
			assert.deepEqual(await find({ q: "THREE" }), ["three"]);
			assert.deepEqual(await find({ q: "shop-" }), ["three"]);
			assert.deepEqual(await find({ q: "0% up & r" }), ["four: 100% up & running"]);
		});

		test("they combine", async () => {
			const query = { actor: "deploy-bot", action: "endpoint.", endpoint: "shop" };
			assert.deepEqual(await find(query), ["two"]);
			assert.deepEqual(await find({ ...query, q: "one" }), []);
		});

		test("one that is empty does not filter", async () => {
			const names = [
				"actor",
				"action",
				"group",
				"endpoint",
				"q",
				"before",
				"limit",
			];
			const empty = Object.fromEntries(names.map((name) => [name, ""]));
			assert.deepEqual(await page(empty), await page());
			assert.equal((await page(empty)).items.length, 5);
		});
	});

	test("before takes the next page, until there is none", async () => {
		for (let i = 1; i <= 5; i++) await add(`row ${i}`);
		await add("another", BOT);

		const pages: string[][] = [];
		let before = "";
		do {
			const { items, nextBefore } = await page({
				actor: "jana",
				limit: "2",
				before,
			});
			pages.push(items.map(({ summary }) => summary));
			before = nextBefore ?? "";
		} while (before && pages.length < 10);

		assert.deepEqual(pages, [
			["row 5", "row 4"],
			["row 3", "row 2"],
			// the row about the agent, which addAgent writes as jana
			["row 1", "Created the agent reader with read access"],
		]);
	});

	test("a page has 50 rows unless limit says otherwise, and at most 200", async () => {
		await t.ctx.db.transaction(async () => {
			for (let i = 0; i < 205; i++) await add(`row ${i}`);
		});
		const sizes: [limit: string, size: number][] = [
			["", 50],
			["120", 120],
			["1000", 200],
			["0", 1],
			["many", 50],
		];
		for (const [limit, size] of sizes) {
			assert.equal((await page({ limit })).items.length, size, limit);
		}
	});
});

test("the log has a route to read it and no other", () => {
	const routes = t.ctx.routes.filter(({ path }) => /^\/api\/log(\/|$)/.test(path));
	assert.deepEqual(
		routes.map(({ method, path }) => `${method} ${path}`),
		["GET /api/log"],
	);
});
