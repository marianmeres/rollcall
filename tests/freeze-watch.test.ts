// What is told of the freezes. The writes go through the functions the routes use, and time
// moves by `pass`: from timer to timer, so that nothing happens here that no timer or event
// has caused.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import type { Driver } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import { HEALTH_CHECK } from "../src/actor.ts";
import { createFreezeWatch, type FreezeWatch } from "../src/alerts/freeze-watch.ts";
import type { Message } from "../src/alerts/messages.ts";
import { putDependency } from "../src/db/dependencies.ts";
import { deleteEndpoint, getEndpoint, upsertEndpoint } from "../src/db/endpoints.ts";
import {
	createFreeze,
	endFreeze,
	type NewFreeze,
	updateFreeze,
} from "../src/db/freezes.ts";
import type { Timers } from "../src/options.ts";
import { reportEvent } from "../src/script-events.ts";
import { makeApp, START, type TestApp } from "./helpers.ts";

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;
const BOT = {
	kind: "agent",
	name: "deploy-bot",
	source: "api",
	access: "write",
} as const;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const at = (ms: number): string => new Date(START + ms).toISOString();

interface FakeTimer {
	fn: () => void;
	at: number;
	unrefs: number;
}

/** One rollcall with its watch. Only that sets timers, because the app is not started. */
interface Instance extends TestApp {
	watch: FreezeWatch;
	waiting: Set<FakeTimer>;
	messages: Message[];
}

let db: Driver;
let t: Instance;

/** On the database of the test, at that time after the first one. */
async function open(ms = 0): Promise<void> {
	const waiting = new Set<FakeTimer>();
	const timers: Timers = {
		setTimeout(fn, ms) {
			const due = app.clock() + ms;
			const timer = { fn, at: due, unrefs: 0, unref: () => void timer.unrefs++ };
			waiting.add(timer);
			return timer;
		},
		clearTimeout: (timer) => void waiting.delete(timer as FakeTimer),
	};
	const app = await makeApp({ db, timers });
	app.clock.advance(ms);
	const messages: Message[] = [];
	app.ctx.dispatch = (message) => void messages.push(message);
	t = { ...app, watch: createFreezeWatch(app.ctx), waiting, messages };
	t.watch.start();
	await idle();
}

async function close(): Promise<void> {
	await t.watch.stop();
	await t.rollcall.close();
	assert.deepEqual(
		t.logs.filter(({ level }) => level === "error"),
		[],
	);
}

/** The process ends, and starts again at that time after the first start. */
async function restart(ms: number): Promise<void> {
	await close();
	await open(ms);
}

// deck requires api, which requires db
beforeEach(async () => {
	db = openSqlite();
	await open();
	const { ctx } = t;
	await upsertEndpoint(db, ctx, JANA, "api", { name: "Orders" });
	await upsertEndpoint(db, ctx, JANA, "db", { name: "Database" });
	await upsertEndpoint(db, ctx, JANA, "deck", { name: "Deck" });
	await putDependency(db, ctx, JANA, "deck", "api");
	await putDependency(db, ctx, JANA, "api", "db");
});

afterEach(async () => {
	await close();
	await db.close();
});

const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Waits until the watch has looked: it sets its timer after that. */
async function idle(): Promise<void> {
	for (let turns = 0; t.waiting.size === 0; turns++) {
		assert.ok(turns < 1000, "the watch did not set its timer");
		await turn();
	}
	assert.equal(t.waiting.size, 1);
	// what an event or a start has caused is put together beside it
	for (let turns = 0; turns < 20; turns++) await turn();
}

/** Lets time go by, with every timer at its moment. */
async function pass(ms: number): Promise<void> {
	const end = t.clock() + ms;
	for (;;) {
		await idle();
		const [timer] = t.waiting;
		if (!timer || timer.at > end) break;
		t.clock.advance(timer.at - t.clock());
		t.waiting.delete(timer);
		timer.fn();
	}
	t.clock.advance(end - t.clock());
}

/** What was sent since the last look, in short. */
async function sent(): Promise<string[]> {
	await idle();
	return t.messages.splice(0).map(({ title }) => title);
}

/** Freezes the deck from that time on, for five hours. */
const freeze = (from: number, fields: Partial<NewFreeze> = {}) =>
	createFreeze(db, t.ctx, JANA, {
		endpoints: ["deck"],
		from: at(from),
		to: at(from + 5 * HOUR),
		forWhom: "Jana (sales)",
		reason: "client demo",
		...fields,
	});

describe("a freeze", () => {
	test("that is created gives a notice at once, with all that it protects", async () => {
		await freeze(0);
		await idle();
		assert.deepEqual(t.messages, [
			{
				kind: "freeze_notice",
				title: "Deck is frozen",
				text:
					"Deck (deck) is frozen for Jana (sales) until 2026-01-02 08:04 UTC.\n" +
					"Protected with it: Orders (api), Database (db).",
				priority: "default",
				endpointId: "deck",
				link: null,
				mailTo: [],
			},
		]);
	});

	test("that is created for later gives a second one when it starts, and no third", async () => {
		await freeze(2 * HOUR);
		assert.deepEqual(await sent(), ["Deck will be frozen"]);
		await pass(2 * HOUR - 1);
		assert.deepEqual(await sent(), []);
		await pass(MINUTE);
		assert.deepEqual(await sent(), ["Deck is now frozen"]);
		await pass(6 * HOUR);
		assert.deepEqual(await sent(), []);
	});

	test("counts as created for later only when that is more than an hour", async () => {
		await freeze(HOUR);
		await freeze(HOUR + 1, { endpoints: ["api"] });
		await freeze(-HOUR, { endpoints: ["db"] });
		assert.equal((await sent()).length, 3);
		await pass(2 * HOUR);
		assert.deepEqual(await sent(), ["Orders is now frozen"]);
	});

	test("that is changed or ended gives none", async () => {
		const { id } = await freeze(0);
		await sent();
		await updateFreeze(db, t.ctx, JANA, id, { to: at(9 * HOUR) });
		await endFreeze(db, t.ctx, JANA, id);
		await pass(HOUR);
		assert.deepEqual(await sent(), []);
	});

	test("that was cancelled or has lost its endpoints does not start", async () => {
		const { id } = await freeze(2 * HOUR);
		await freeze(2 * HOUR, { endpoints: ["db"] });
		await sent();
		await endFreeze(db, t.ctx, JANA, id);
		await deleteEndpoint(db, t.ctx, JANA, "db");
		await pass(3 * HOUR);
		assert.deepEqual(await sent(), []);
	});

	test("that was moved starts at its new time", async () => {
		const { id } = await freeze(2 * HOUR);
		await updateFreeze(db, t.ctx, JANA, id, { from: at(4 * HOUR) });
		await sent();
		await pass(4 * HOUR - 1);
		assert.deepEqual(await sent(), []);
		await pass(MINUTE);
		assert.deepEqual(await sent(), ["Deck is now frozen"]);
	});
});

describe("a restart", () => {
	beforeEach(async () => {
		await freeze(2 * HOUR);
		await sent();
	});

	test("does not tell again that a freeze has started", async () => {
		await pass(2 * HOUR);
		assert.deepEqual(await sent(), ["Deck is now frozen"]);
		await restart(3 * HOUR);
		await pass(HOUR);
		assert.deepEqual(await sent(), []);
	});

	test("tells at once of a freeze that started while rollcall was away", async () => {
		await restart(3 * HOUR);
		assert.deepEqual(await sent(), ["Deck is now frozen"]);
	});

	test("does not tell of one that is over by then", async () => {
		await restart(8 * HOUR);
		await pass(HOUR);
		assert.deepEqual(await sent(), []);
	});
});

describe("a frozen endpoint", () => {
	beforeEach(async () => {
		await upsertEndpoint(db, t.ctx, JANA, "api", {
			deployOwners: ["a@acme.example"],
		});
		await freeze(0);
		await freeze(0, { endpoints: ["api"], forWhom: "Petr" });
		await freeze(0, { endpoints: ["api"], forWhom: "Petr" });
		await sent();
	});

	test("gives one message when a script overrides the freeze", async () => {
		await reportEvent(t.ctx, BOT, "api", { type: "deploy", override: "a hotfix" });
		await idle();
		assert.deepEqual(t.messages, [
			{
				kind: "freeze_override",
				title: "Deploy of Orders while frozen",
				text:
					"deploy-bot overrode a freeze for a deploy of Orders (api).\n" +
					"Affected: Deck (deck).\n" +
					"It is frozen for Petr, Jana (sales).",
				priority: "high",
				endpointId: "api",
				link: null,
				mailTo: ["a@acme.example"],
			},
		]);
	});

	test("gives one message when it was started and nobody had said so", async () => {
		await reportEvent(t.ctx, BOT, "api", { type: "boot" });
		await idle();
		assert.deepEqual(t.messages, [
			{
				kind: "freeze_violation",
				title: "Unannounced restart or change of Orders while frozen",
				text:
					"Orders (api) was restarted or changed without an announced deploy.\n" +
					"Affected: Deck (deck).\n" +
					"It is frozen for Petr, Jana (sales).\n" +
					"Reported by deploy-bot.",
				priority: "urgent",
				endpointId: "api",
				link: null,
				mailTo: ["a@acme.example"],
			},
		]);
	});

	test("gives none for a refused deploy, nor for what is not frozen", async () => {
		const deploy = reportEvent(t.ctx, BOT, "api", { type: "deploy" });
		await assert.rejects(deploy, { code: "frozen" });
		await upsertEndpoint(db, t.ctx, JANA, "loose", {});
		await reportEvent(t.ctx, BOT, "loose", { type: "deploy", override: "a hotfix" });
		await reportEvent(t.ctx, BOT, "loose", { type: "boot" });
		assert.deepEqual(await sent(), []);
	});

	test("says when it was a health check that noticed", async () => {
		const endpoint = await getEndpoint(db, "api");
		assert.ok(endpoint);
		const until = at(5 * HOUR);
		const by = [{ freezeId: "1", until, forWhom: null, reason: null, via: null }];
		const frozen = { until, by };
		t.ctx.bus.publish("freeze.violation", { endpoint, actor: HEALTH_CHECK, frozen });
		await idle();
		assert.match(
			String(t.messages[0]?.text),
			/\nIt is frozen\.\nReported by the health check\.$/,
		);
	});
});

describe("the watch", () => {
	test("does not keep the process alive, and looks every minute", async () => {
		const [timer] = t.waiting;
		assert.equal(timer?.unrefs, 1);
		assert.equal(timer?.at, START + MINUTE);
	});

	test("ends the message it is at when it stops, and then sends none", async () => {
		await freeze(2 * HOUR);
		await t.watch.stop();
		assert.equal(t.messages.length, 1);
		assert.equal(t.waiting.size, 0);
		await freeze(0);
		t.watch.start();
		for (let turns = 0; turns < 20; turns++) await turn();
		assert.equal(t.messages.length, 1);
		assert.equal(t.waiting.size, 0);
	});

	test("logs a look that fails, and makes up for it", async () => {
		await freeze(2 * HOUR);
		await sent();
		await db.exec("alter table freeze rename to hidden");
		await pass(2 * HOUR);
		await idle();
		const errors = t.logs.filter(({ level }) => level === "error");
		assert.match(String(errors[0]?.args), /no such table: freeze/);
		t.logs.length = 0;

		await db.exec("alter table hidden rename to freeze");
		await pass(MINUTE);
		assert.deepEqual(await sent(), ["Deck is now frozen"]);
	});
});

test("the app runs the watch from its start to its close", async () => {
	await t.watch.stop();
	const { rollcall, clock, waiting } = t;
	await freeze(2 * HOUR);
	clock.advance(3 * HOUR);
	for (let turns = 0; turns < 20; turns++) await turn();
	assert.deepEqual(t.messages, []);

	rollcall.start();
	await freeze(3 * HOUR, { endpoints: ["db"] });
	// the messages that are being put together go out before it has closed
	await rollcall.close();
	assert.deepEqual(t.messages.map(({ title }) => title).sort(), [
		"Database is frozen",
		"Deck is now frozen",
	]);
	assert.equal(waiting.size, 0);
});
