// What a message says, and what it must not say. The words of the two messages of an alert
// are tested with the alert engine.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { sql } from "@marianmeres/sqlkit";
import {
	freezeNotice,
	type Message,
	overrideMessage,
	violationMessage,
} from "../src/alerts/messages.ts";
import { setCheck } from "../src/db/checks.ts";
import { putDependency } from "../src/db/dependencies.ts";
import { upsertEndpoint } from "../src/db/endpoints.ts";
import { createFreeze } from "../src/db/freezes.ts";
import { setMetadata } from "../src/db/metadata.ts";
import { recordResult } from "../src/health.ts";
import { resolveOptions, type Timers } from "../src/options.ts";
import { reportEvent } from "../src/script-events.ts";
import { makeApp, START, type TestApp } from "./helpers.ts";

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;
const BOT = {
	kind: "agent",
	name: "deploy-bot",
	source: "api",
	access: "write",
} as const;

const options = resolveOptions({
	publicUrl: "https://rc.example",
	alerts: {
		email: {
			transport: { name: "none", send: async () => assert.fail("a mail was sent") },
			from: "rollcall@acme.example",
			to: ["ops@acme.example"],
		},
	},
});

const API = {
	id: "api",
	name: "Orders",
	deployOwners: ["jana", "petr@acme.example", "Ops@acme.example"],
};
const DECK = { id: "deck", name: null };
const DB = { id: "db", name: "Data\nbase" };

/** For one day, created on the evening before. */
const FREEZE = {
	from: "2026-05-14T08:00:30.000Z",
	to: "2026-05-14T15:00:00.000Z",
	forWhom: "Jana (sales)",
	createdAt: "2026-05-13T18:00:00.000Z",
};
/** The same, created at the moment it starts. */
const NOW = { ...FREEZE, createdAt: FREEZE.from };

describe("a freeze notice", () => {
	test("of a freeze that is still to come", () => {
		assert.deepEqual(freezeNotice(options, "created", FREEZE, [API], [DB]), {
			kind: "freeze_notice",
			title: "Orders will be frozen",
			text:
				"Orders (api) will be frozen for Jana (sales) " +
				"from 2026-05-14 08:00 UTC until 2026-05-14 15:00 UTC.\n" +
				"Protected with it: Data base (db).",
			priority: "default",
			endpointId: "api",
			link: "https://rc.example/#/freezes",
			// the global list only, whoever owns the endpoint
			mailTo: ["ops@acme.example"],
		});
	});

	test("of one that runs from its creation", () => {
		const { title, text } = freezeNotice(options, "created", NOW, [API], []);
		assert.equal(title, "Orders is frozen");
		assert.equal(
			text,
			"Orders (api) is frozen for Jana (sales) until 2026-05-14 15:00 UTC.",
		);
	});

	test("of one that has started", () => {
		const { title, text } = freezeNotice(options, "started", FREEZE, [API], []);
		assert.equal(title, "Orders is now frozen");
		assert.equal(
			text,
			"Orders (api) is now frozen for Jana (sales) until 2026-05-14 15:00 UTC.",
		);
	});

	test("of several endpoints, for nobody in particular", () => {
		const freeze = { ...NOW, forWhom: null };
		const message = freezeNotice(options, "created", freeze, [API, DECK], []);
		assert.equal(message.title, "2 endpoints are frozen");
		assert.equal(
			message.text,
			"Orders (api), deck are frozen until 2026-05-14 15:00 UTC.",
		);
		assert.equal(message.endpointId, null);
	});
});

describe("a message about what was done to a frozen endpoint", () => {
	const touch = { affected: [DECK], frozenFor: ["Jana\n(sales)", "Petr"], by: "bot" };
	const untold = { affected: [], frozenFor: [], by: "the health check" };

	test("an override", () => {
		assert.deepEqual(overrideMessage(options, API, "deploy", touch), {
			kind: "freeze_override",
			title: "Deploy of Orders while frozen",
			text:
				"bot overrode a freeze for a deploy of Orders (api).\n" +
				"Affected: deck.\n" +
				"It is frozen for Jana (sales), Petr.",
			priority: "high",
			endpointId: "api",
			link: "https://rc.example/#/endpoints/api",
			mailTo: ["petr@acme.example", "Ops@acme.example"],
		});
		const { title, text } = overrideMessage(options, API, "shutdown", untold);
		assert.equal(title, "Shutdown of Orders while frozen");
		assert.match(text, /for a shutdown of Orders \(api\)\.\nIt is frozen\.$/);
	});

	test("a violation", () => {
		assert.deepEqual(violationMessage(options, API, touch), {
			kind: "freeze_violation",
			title: "Unannounced restart or change of Orders while frozen",
			text:
				"Orders (api) was restarted or changed without an announced deploy.\n" +
				"Affected: deck.\n" +
				"It is frozen for Jana (sales), Petr.\n" +
				"Reported by bot.",
			priority: "urgent",
			endpointId: "api",
			link: "https://rc.example/#/endpoints/api",
			mailTo: ["petr@acme.example", "Ops@acme.example"],
		});
		const { text } = violationMessage(options, API, untold);
		assert.match(text, /\nIt is frozen\.\nReported by the health check\.$/);
	});
});

describe("whatever happens", () => {
	const SECOND = 1000;
	const HOUR = 3600 * SECOND;
	/** Nothing else sets a timer for so long. */
	const SETTLE = 20 * SECOND;
	/** In every value that must stay here. In lower case, as tags are. */
	const MARKER = "zq-marker";

	let t: TestApp;
	let messages: Message[];
	/** The timers that are set, with the time each is due. */
	let waiting: Map<object, { fn: () => void; at: number }>;

	const timers: Timers = {
		setTimeout(fn, ms) {
			const handle = {};
			waiting.set(handle, { fn, at: t.clock() + ms });
			return handle;
		},
		clearTimeout: (handle) => void waiting.delete(handle as object),
	};

	beforeEach(async () => {
		messages = [];
		waiting = new Map();
		t = await makeApp({
			timers,
			publicUrl: "https://rc.example",
			alerts: { settleSec: SETTLE / SECOND },
		});
		t.ctx.dispatch = (message) => void messages.push(message);
	});

	afterEach(() => t.rollcall.close());

	/** Runs what falls due until it is so. */
	async function until(isSo: () => boolean): Promise<void> {
		for (let turns = 0; !isSo(); turns++) {
			assert.ok(turns < 2000, "it never happened");
			for (const [handle, { fn, at }] of [...waiting]) {
				if (at > t.clock()) continue;
				waiting.delete(handle);
				fn();
			}
			await new Promise((resolve) => setImmediate(resolve));
		}
	}

	const sent = (kind: Message["kind"], count = 1) =>
		until(() => messages.filter((message) => message.kind === kind).length === count);

	async function find(ok: boolean): Promise<void> {
		const check = { intervalSec: 9 * 3600, downAfter: 1 };
		const sample = { ok, status: 500, ms: 1, message: MARKER, flags: [MARKER] };
		const { change } = await t.ctx.db.transaction((tx) =>
			recordResult(tx, t.clock(), "api", check, sample),
		);
		if (change) t.ctx.bus.publish("health.changed", change);
	}

	test("no message holds a URL, notes, hosting, metadata or another text", async () => {
		const { ctx, clock } = t;
		const { db } = ctx;
		for (const id of ["api", "deck", "db"]) {
			await upsertEndpoint(db, ctx, JANA, id, {
				name: id.toUpperCase(),
				url: `https://${MARKER}.${id}.example/${MARKER}?${MARKER}`,
				kind: MARKER,
				lifecycle: "live",
				folder: MARKER,
				tags: [MARKER],
				appOwners: [`${MARKER}@acme.example`],
				deployOwners: [MARKER],
				hosting: MARKER,
				links: [{ label: MARKER, url: `https://${MARKER}.example/` }],
				notes: MARKER,
			});
			const settings = { url: `https://${MARKER}.example/health` };
			await setCheck(db, ctx, JANA, id, { adapter: "http", settings });
			await setMetadata(db, ctx, JANA, id, "people", { [MARKER]: MARKER });
			await setMetadata(db, ctx, BOT, id, "agents", { version: MARKER });
		}
		await putDependency(db, ctx, JANA, "deck", "api");
		await putDependency(db, ctx, JANA, "api", "db");
		await putDependency(db, ctx, JANA, "deck", `https://${MARKER}.example/other`);
		// the results are written here, and the checks are not run
		await db.exec("update check_state set next_at = '2030-01-01T00:00:00.000Z'");
		t.rollcall.start();

		await createFreeze(db, ctx, JANA, {
			endpoints: ["deck"],
			from: new Date(START + 2 * HOUR).toISOString(),
			to: new Date(START + 9 * HOUR).toISOString(),
			forWhom: "Jana",
			reason: MARKER,
		});
		await sent("freeze_notice");
		clock.advance(2 * HOUR);
		await sent("freeze_notice", 2);

		const event = { version: MARKER, commit: MARKER, note: MARKER };
		await reportEvent(ctx, BOT, "api", { type: "boot", ...event });
		await sent("freeze_violation");
		await reportEvent(ctx, BOT, "api", {
			type: "deploy",
			...event,
			override: MARKER,
		});
		await sent("freeze_override");

		await find(false);
		await until(() =>
			[...waiting.values()].some(({ at }) => at === clock() + SETTLE),
		);
		clock.advance(SETTLE);
		await sent("down");
		await find(true);
		await sent("recovered");

		const kinds = new Set(messages.map(({ kind }) => kind));
		assert.equal(kinds.size, 5);
		assert.ok(!JSON.stringify(messages).includes(MARKER));
		assert.deepEqual(
			messages.map(({ title }) => /API|DECK/.exec(title)?.[0]),
			["DECK", "DECK", "API", "API", "API", "API"],
		);

		// the marker is where a message could have taken it from
		const { rows } = await db.query(
			sql`select (select count(*) from freeze where reason = ${MARKER}) as freezes,
				(select count(*) from script_event where note = ${MARKER}) as events,
				(select count(*) from sample where message = ${MARKER}) as samples`,
		);
		assert.deepEqual({ ...rows[0] }, { freezes: 1, events: 2, samples: 2 });
	});
});
