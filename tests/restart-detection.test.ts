// A restart that no script announced, seen in what the health check reads. A test moves the
// clock and calls `tick`, and the endpoints' answers are objects it changes in between.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Row, sql } from "@marianmeres/sqlkit";
import type { Message } from "../src/alerts/messages.ts";
import type { BusEvents } from "../src/bus.ts";
import { putDependency } from "../src/db/dependencies.ts";
import { createFreeze } from "../src/db/freezes.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { getMetadata, setMetadata } from "../src/db/metadata.ts";
import { getCheckState } from "../src/health.ts";
import { reportEvent } from "../src/script-events.ts";
import { addAgent, makeApp, START, type TestApp } from "./helpers.ts";

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;
const BOT = { kind: "agent", name: "bot", source: "api", access: "write" } as const;

const SECOND = 1000;
const HOUR = 3600 * SECOND;
/** Not the defaults, so that a number written into the code would be found. */
const INTERVAL_SEC = 90;
const GRACE_SEC = 600;

const at = (ms: number): string => new Date(START + ms).toISOString();

const FIRST = { bootTime: "2026-01-01T08:00:00Z", version: "2.4.1", commit: "a1b2c3d" };
const RESTARTED = { ...FIRST, bootTime: "2026-01-02T03:05:00Z" };

let t: TestApp;
/** What each endpoint answers beside its status, by id. */
let bodies: Record<string, object>;
let violations: BusEvents["freeze.violation"][];

// deck requires api
beforeEach(async () => {
	bodies = {};
	violations = [];
	t = await makeApp({
		probe: { intervalSec: INTERVAL_SEC },
		freeze: { graceSec: GRACE_SEC },
		// no request here takes long enough for a time limit
		timers: { setTimeout: () => null, clearTimeout: () => {} },
		lookup: async () => ["203.0.113.7"],
		fetch: async (input) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			const id = url.hostname.split(".")[0] ?? "";
			return Response.json({ status: "ok", ...bodies[id] });
		},
	});
	const { db, bus } = t.ctx;
	const { token } = await addAgent(t, "write");
	const settings = { contract: true };
	for (const id of ["api", "deck"]) {
		const path = `/api/endpoints/${id}`;
		const body = { url: `https://${id}.acme.example/` };
		assert.equal((await t.call("PUT", path, { token, body })).status, 201);
		const check = { token, body: { adapter: "json", settings } };
		assert.equal((await t.call("PUT", `${path}/check`, check)).status, 200);
	}
	await putDependency(db, t.ctx, JANA, "deck", "api");
	bus.subscribe("freeze.violation", (event) => violations.push(event));
});

afterEach(() => t.rollcall.close());

const freeze = (...endpoints: string[]) =>
	createFreeze(t.ctx.db, t.ctx, JANA, {
		endpoints,
		to: at(5 * HOUR),
		forWhom: "Jana (sales)",
		reason: "client demo",
	});

const deploy = (id = "api", override?: string) =>
	reportEvent(t.ctx, BOT, id, { type: "deploy", override });

/** The api answers so from now on, and every check runs once. */
async function check(body: object): Promise<void> {
	bodies.api = body;
	await t.ctx.scheduler.tick();
	t.clock.advance(INTERVAL_SEC * SECOND);
}

/** The stored violations, oldest first. */
const events = async (): Promise<Row[]> =>
	(
		await t.ctx.db.query(
			sql`select * from script_event where outcome = 'violation' order by at, rowid`,
		)
	).rows;

const logged = async (): Promise<LogEntry[]> =>
	(await queryLog(t.ctx.db, { action: "script.violation" })).items;

/** How often a violation was stored, logged and published. */
const counts = async () => [
	(await events()).length,
	(await logged()).length,
	violations.length,
];

const NONE = [0, 0, 0];
const ONE = [1, 1, 1];

const agentMeta = async () => (await getMetadata(t.ctx.db, "api")).agentMeta;

describe("a check on a frozen endpoint", () => {
	test("that reads a new boot time records one violation", async () => {
		await check(FIRST);
		const { id } = await freeze("api");
		await check(FIRST);
		assert.deepEqual(await counts(), NONE);

		await check(RESTARTED);
		assert.deepEqual(await counts(), ONE);
		const when = at(2 * INTERVAL_SEC * SECOND);
		const { id: eventId, ...event } = (await events())[0] as Row;
		assert.match(String(eventId), /^[0-9a-f-]{36}$/);
		assert.deepEqual(event, {
			endpoint_id: "api",
			type: "boot",
			at: when,
			actor_kind: "system",
			actor: "health check",
			version: null,
			commit_hash: null,
			note: null,
			outcome: "violation",
			freeze_id: id,
			override_reason: null,
		});

		const by = {
			freezeId: id,
			until: at(5 * HOUR),
			forWhom: "Jana (sales)",
			reason: "client demo",
			via: null,
		};
		const frozen = { until: at(5 * HOUR), by: [by] };
		const row = (await logged())[0] ?? assert.fail();
		assert.deepEqual(
			[row.at, row.actorKind, row.actor, row.endpointId, row.summary],
			[
				when,
				"system",
				"health check",
				"api",
				"New bootTime of api without an announced deploy: frozen until " +
					"2026-01-02T08:04:05Z for Jana (sales): client demo",
			],
		);
		assert.deepEqual(row.data, {
			type: "boot",
			version: null,
			commit: null,
			note: null,
			frozen,
			changes: {
				bootTime: { before: FIRST.bootTime, after: RESTARTED.bootTime },
			},
		});

		const { endpoint, actor, ...rest } = violations[0] ?? assert.fail();
		assert.deepEqual([endpoint.id, actor.name], ["api", "health check"]);
		assert.deepEqual(rest, { frozen });

		// the new values are the known ones from here on
		assert.equal((await agentMeta()).bootTime?.value, RESTARTED.bootTime);
		await check(RESTARTED);
		assert.deepEqual(await counts(), ONE);
	});

	for (const key of ["version", "commit"] as const) {
		test(`that reads a new ${key} alone records one violation`, async () => {
			await check(FIRST);
			await freeze("api");
			await check({ ...FIRST, [key]: "new" });
			assert.deepEqual(await counts(), ONE);
			const [event] = await events();
			assert.equal(event?.[key === "commit" ? "commit_hash" : key], "new");
			assert.deepEqual((await logged())[0]?.summary.split(" of ")[0], `New ${key}`);
		});
	}

	test("that reads several new values records one violation with all of them", async () => {
		await check(FIRST);
		await freeze("api");
		await check({ ...RESTARTED, version: "2.5.0" });
		assert.deepEqual(await counts(), ONE);
		const row = (await logged())[0] ?? assert.fail();
		assert.match(row.summary, /^New bootTime, version of api without/);
		assert.deepEqual((row.data as { changes: unknown }).changes, {
			bootTime: { before: FIRST.bootTime, after: RESTARTED.bootTime },
			version: { before: "2.4.1", after: "2.5.0" },
		});
	});

	test("records each restart", async () => {
		await check(FIRST);
		await freeze("api");
		await check(RESTARTED);
		await check({ ...FIRST, bootTime: "2026-01-02T03:07:00Z" });
		assert.deepEqual(await counts(), [2, 2, 2]);
	});

	test("records it also when the check fails", async () => {
		await check(FIRST);
		await freeze("api");
		await check({ ...RESTARTED, status: "starting" });
		assert.equal((await getCheckState(t.ctx.db, "api"))?.last?.ok, false);
		assert.deepEqual(await counts(), ONE);
	});

	test("finds nothing in a first value", async () => {
		await freeze("api");
		await check({ version: "2.4.1" });
		await check(FIRST);
		assert.equal((await agentMeta()).bootTime?.value, FIRST.bootTime);
		assert.deepEqual(await counts(), NONE);
	});

	test("finds nothing in a value that is gone from the body", async () => {
		await check(FIRST);
		await freeze("api");
		await check({});
		await check(FIRST);
		assert.deepEqual(await counts(), NONE);
	});
});

describe("an endpoint that is frozen through a dependency", () => {
	test("counts as frozen", async () => {
		await check(FIRST);
		await freeze("deck");
		await check(RESTARTED);
		assert.deepEqual(await counts(), ONE);
		assert.equal(violations[0]?.endpoint.id, "api");
		assert.equal(violations[0]?.frozen.by[0]?.via, "deck");
	});
});

describe("a change is no violation", () => {
	test("on an endpoint that is not frozen", async () => {
		// what requires the frozen one is not frozen by it
		await freeze("api");
		bodies.deck = FIRST;
		await check(FIRST);
		bodies.deck = RESTARTED;
		await check(FIRST);
		const { agentMeta } = await getMetadata(t.ctx.db, "deck");
		assert.equal(agentMeta.bootTime?.value, RESTARTED.bootTime);
		assert.deepEqual(await counts(), NONE);
	});

	test("when the freeze is over", async () => {
		await check(FIRST);
		await freeze("api");
		t.clock.advance(5 * HOUR);
		await check(RESTARTED);
		assert.deepEqual(await counts(), NONE);
	});

	test("after an accepted deploy, up to the end of the grace time", async () => {
		await check(FIRST);
		await deploy();
		await freeze("api");
		t.clock.advance(GRACE_SEC * SECOND);
		await check(RESTARTED);
		assert.equal((await agentMeta()).bootTime?.value, RESTARTED.bootTime);
		assert.deepEqual(await counts(), NONE);

		// the deploy is too long ago for the next one
		await check(FIRST);
		assert.deepEqual(await counts(), ONE);
	});

	test("after a deploy that went through with an override", async () => {
		await check(FIRST);
		await freeze("api");
		await deploy("api", "hotfix");
		await check(RESTARTED);
		assert.deepEqual(await counts(), NONE);
	});
});

test("a refused deploy, or one of another endpoint, announces nothing", async () => {
	await check(FIRST);
	await freeze("api");
	await assert.rejects(deploy(), { code: "frozen" });
	await deploy("deck");
	await check(RESTARTED);
	assert.deepEqual(await counts(), ONE);
});

test("values that cannot be kept are not reported on every run", async () => {
	await check({ version: "2.4.1" });
	const { db } = t.ctx;
	const others = Array.from({ length: 99 }, (_, i) => [`key${i}`, "x"]);
	await setMetadata(db, t.ctx, BOT, "api", "agents", Object.fromEntries(others));
	await freeze("api");
	// the commit has no room, so the version is lost with it
	await check({ version: "2.5.0", commit: "a1b2c3d" });
	await check({ version: "2.5.0", commit: "a1b2c3d" });
	assert.equal((await agentMeta()).version?.value, "2.4.1");
	assert.deepEqual(await counts(), NONE);
	// and it is found as soon as it can be kept
	await check({ version: "2.5.0" });
	assert.deepEqual(await counts(), ONE);
});

test("the violation is kept with the result or not at all, and told after", async () => {
	await check(FIRST);
	await freeze("api");
	await t.ctx.db.exec(
		`create trigger no_sample before insert on sample
			begin select raise(abort, 'no room'); end`,
	);
	await check(RESTARTED);
	assert.equal((await agentMeta()).bootTime?.value, FIRST.bootTime);
	assert.deepEqual(await counts(), NONE);

	await t.ctx.db.exec("drop trigger no_sample");
	const seen: Promise<number>[] = [];
	t.ctx.bus.subscribe("freeze.violation", () => {
		seen.push(events().then((rows) => rows.length));
	});
	await check(RESTARTED);
	assert.deepEqual(await Promise.all(seen), [1]);
	assert.deepEqual(await counts(), ONE);
});

test("people are told of one that a check still finds while rollcall closes", async () => {
	await check(FIRST);
	await freeze("api");
	const messages: Message[] = [];
	t.ctx.dispatch = (message) => void messages.push(message);
	t.rollcall.start();

	const asked = Promise.withResolvers<void>();
	bodies.api = {
		...RESTARTED,
		get status() {
			asked.resolve();
			return "ok";
		},
	};
	const run = t.ctx.scheduler.runNow("api");
	await Promise.race([asked.promise, run]);
	await t.rollcall.close();
	await run;
	assert.deepEqual(
		messages.map(({ kind, text }) => [kind, text.split("\n").at(-1)]),
		[["freeze_violation", "Reported by the health check."]],
	);
});
