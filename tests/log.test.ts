import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Driver } from "@marianmeres/sqlkit";
import { type Actor, HEALTH_CHECK, ROLLCALL } from "../src/actor.ts";
import * as log from "../src/db/log.ts";
import { type OpenedDatabase, openDatabase } from "../src/db/open.ts";
import { rememberPerson } from "../src/db/people.ts";
import { resolveOptions } from "../src/options.ts";

const { appendLog, queryLog } = log;

const ANNA: Actor = { kind: "user", name: "anna", source: "ui", access: "write" };
const BOT: Actor = { kind: "agent", name: "deploy-bot", source: "api", access: "write" };

const START = Date.UTC(2026, 0, 2, 3, 4, 5);

let opened: OpenedDatabase;
let db: Driver;
let time = START;
const now = () => time;

beforeEach(async () => {
	time = START;
	opened = await openDatabase(resolveOptions());
	db = opened.db;
});

afterEach(() => opened.close());

/** Adds a row one second after the last one. */
async function add(
	summary: string,
	entry: Partial<log.NewLogEntry> = {},
	actor: Readonly<Actor> = ANNA,
): Promise<Omit<log.LogEntry, "actorName">> {
	time += 1000;
	return await appendLog(db, now, actor, { action: "test.row", ...entry, summary });
}

async function find(filter?: log.LogFilter): Promise<string[]> {
	return (await queryLog(db, filter)).items.map((e) => e.summary);
}

describe("appendLog", () => {
	test("returns the row it wrote, and the query reads the same back", async () => {
		const entry = await appendLog(db, now, BOT, {
			action: "endpoint.updated",
			endpointId: "shop-api",
			summary: "Changed the name",
			data: { name: { before: null, after: "Shop" }, tags: ["a", "b"] },
		});
		assert.match(entry.id, /^[0-9a-f-]{36}$/);
		assert.deepEqual(entry, {
			id: entry.id,
			at: "2026-01-02T03:04:05.000Z",
			actorKind: "agent",
			actor: "deploy-bot",
			source: "api",
			action: "endpoint.updated",
			endpointId: "shop-api",
			summary: "Changed the name",
			data: { name: { before: null, after: "Shop" }, tags: ["a", "b"] },
		});
		const read = (await queryLog(db)).items;
		assert.deepEqual(read, [{ ...entry, actorName: "deploy-bot" }]);
	});

	test("the endpoint and the data may be left out", async () => {
		const entry = await appendLog(db, now, HEALTH_CHECK, {
			action: "backup.failed",
			summary: "No space left",
		});
		assert.equal(entry.endpointId, null);
		assert.equal(entry.data, null);
		assert.equal(entry.actorKind, "system");
		assert.equal(entry.actor, "health check");
		assert.equal(entry.source, "system");
	});

	test("the row goes with the transaction it was written in", async () => {
		await assert.rejects(
			db.transaction(async (tx) => {
				await appendLog(tx, now, ANNA, { action: "test.row", summary: "lost" });
				throw new Error("the change failed");
			}),
			/the change failed/,
		);
		assert.deepEqual(await find(), []);
	});
});

describe("queryLog", () => {
	test("newest first", async () => {
		for (const s of ["one", "two", "three"]) await add(s);
		assert.deepEqual(await find(), ["three", "two", "one"]);
	});

	test("rows of the same millisecond keep the order they were written in", async () => {
		const written = Array.from({ length: 20 }, (_, i) => `row ${i}`);
		for (const summary of written) {
			await appendLog(db, now, ANNA, { action: "test.row", summary });
		}
		assert.deepEqual(await find(), written.toReversed());
	});

	test("actor matches the whole name", async () => {
		await add("by anna");
		await add("by the bot", {}, BOT);
		await add("by rollcall", {}, ROLLCALL);
		assert.deepEqual(await find({ actor: "deploy-bot" }), ["by the bot"]);
		assert.deepEqual(await find({ actor: "deploy" }), []);
	});

	test("a person has the name they have now, and is found by it", async () => {
		await add("by anna");
		await rememberPerson(db, { id: "anna", name: "Anna", email: "a@example.com" });
		await rememberPerson(db, { id: "anna", name: "Anna Malá", email: null });
		// an agent and a person can have one name, and are two all the same
		await add("by a bot called anna", {}, { ...BOT, name: "anna" });
		await add("by one nobody knows", {}, { ...ANNA, name: "p-2" });
		const { items } = await queryLog(db);
		assert.deepEqual(
			items.map(({ actor, actorName }) => [actor, actorName]),
			[
				["p-2", "p-2"],
				["anna", "anna"],
				["anna", "Anna Malá"],
			],
		);
		assert.deepEqual(await find({ actor: "Anna Malá" }), ["by anna"]);
		assert.deepEqual(await find({ actor: "Anna" }), []);
		assert.deepEqual(await find({ q: "malá" }), ["by anna"]);
	});

	test("action matches as a prefix", async () => {
		await add("created", { action: "freeze.created" });
		await add("ended", { action: "freeze.ended" });
		await add("look-alike", { action: "freezer.created" });
		await add("inside", { action: "un.freeze.created" });
		assert.deepEqual(await find({ action: "freeze." }), ["ended", "created"]);
		assert.deepEqual(await find({ action: "freeze.ended" }), ["ended"]);
		assert.deepEqual(await find({ action: "%created" }), []);
		assert.deepEqual(await find({ action: "freeze_" }), []);
	});

	test("actions match as whole ones, any of them", async () => {
		await add("set", { action: "check.set" });
		await add("run", { action: "check.run" });
		await add("changed", { action: "health.changed" });
		await add("look-alike", { action: "check.run.twice" });
		const actions = ["health.changed", "check.run"];
		assert.deepEqual(await find({ actions }), ["changed", "run"]);
		assert.deepEqual(await find({ actions, action: "check." }), ["run"]);
		assert.deepEqual(await find({ actions: [] }), []);
	});

	test("endpoint matches the whole id", async () => {
		await add("api", { endpointId: "shop-api" });
		await add("shop", { endpointId: "shop" });
		await add("none");
		assert.deepEqual(await find({ endpoint: "shop" }), ["shop"]);
	});

	test("q looks in the summary, the actor, the action and the endpoint id", async () => {
		await add("in the summary: Needle");
		await add("actor", {}, { ...ANNA, name: "needle@example.com" });
		await add("action", { action: "needle.found" });
		await add("endpoint", { endpointId: "needle-api" });
		await add("only in the data", { data: { text: "needle" } });
		assert.deepEqual(await find({ q: "NEEDLE" }), [
			"endpoint",
			"action",
			"actor",
			"in the summary: Needle",
		]);
	});

	test("%, _ and \\ in q are plain characters", async () => {
		for (const s of ["50% done", "50 done", "a_b", "axb", "c:\\dir", "c:dir"]) {
			await add(s);
		}
		assert.deepEqual(await find({ q: "0%" }), ["50% done"]);
		assert.deepEqual(await find({ q: "%" }), ["50% done"]);
		assert.deepEqual(await find({ q: "a_b" }), ["a_b"]);
		assert.deepEqual(await find({ q: "\\" }), ["c:\\dir"]);
	});

	test("filters combine, and an empty one does not filter", async () => {
		await add("a", { action: "freeze.created", endpointId: "shop" });
		await add("b", { action: "freeze.created", endpointId: "shop" }, BOT);
		await add("c", { action: "freeze.created" }, BOT);
		await add("d", { action: "check.set", endpointId: "shop" }, BOT);
		assert.deepEqual(
			await find({ actor: "deploy-bot", action: "freeze.", endpoint: "shop" }),
			["b"],
		);
		assert.equal(
			(await find({ actor: "", action: "", endpoint: "", q: "", before: "" }))
				.length,
			4,
		);
	});

	test("pages through every row once, also within one millisecond", async () => {
		for (let i = 0; i < 7; i++) {
			// the clock moves only on every third row
			if (i % 3 === 0) time += 1000;
			await appendLog(db, now, ANNA, { action: "test.row", summary: `row ${i}` });
		}
		const pages: string[][] = [];
		let before: string | undefined;
		do {
			const page = await queryLog(db, { limit: 3, before });
			pages.push(page.items.map((e) => e.summary));
			before = page.nextBefore ?? undefined;
		} while (before && pages.length < 10);
		assert.deepEqual(pages, [
			["row 6", "row 5", "row 4"],
			["row 3", "row 2", "row 1"],
			["row 0"],
		]);
	});

	test("the last page has no next one, also when it is full", async () => {
		assert.deepEqual(await queryLog(db), { items: [], nextBefore: null });
		await add("one");
		await add("two");
		assert.equal((await queryLog(db, { limit: 2 })).nextBefore, null);
	});

	test("paging keeps the filter, and a new row does not shift the pages", async () => {
		for (const s of ["one", "two", "three"]) {
			await add(s, { endpointId: "shop" });
			await add(`other ${s}`);
		}
		const first = await queryLog(db, { endpoint: "shop", limit: 2 });
		assert.deepEqual(
			first.items.map((e) => e.summary),
			["three", "two"],
		);
		await add("four", { endpointId: "shop" });
		assert.ok(first.nextBefore);
		assert.deepEqual(await find({ endpoint: "shop", before: first.nextBefore }), [
			"one",
		]);
	});

	test("before an id that no row has finds nothing", async () => {
		await add("one");
		assert.deepEqual(await find({ before: "nope" }), []);
	});

	test("limit defaults to 50 and stays within 1 and 200", async () => {
		await db.transaction(async () => {
			for (let i = 0; i < 205; i++) await add(`row ${i}`);
		});
		assert.equal((await find()).length, 50);
		assert.equal((await find({ limit: 120 })).length, 120);
		assert.equal((await find({ limit: 1000 })).length, 200);
		assert.equal((await find({ limit: 0 })).length, 1);
		assert.equal((await find({ limit: -5 })).length, 1);
		assert.equal((await find({ limit: 2.9 })).length, 2);
		assert.equal((await find({ limit: Number.NaN })).length, 50);
	});
});

test("the module exports nothing that changes or removes a row", () => {
	assert.deepEqual(Object.keys(log).sort(), ["appendLog", "newestLogId", "queryLog"]);
});
