import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Row, sql } from "@marianmeres/sqlkit";
import type { BusEvents } from "../src/bus.ts";
import { putDependency } from "../src/db/dependencies.ts";
import { upsertEndpoint } from "../src/db/endpoints.ts";
import { createFreeze, endFreeze, type NewFreeze } from "../src/db/freezes.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { getMetadata } from "../src/db/metadata.ts";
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

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;

const SECOND = 1000;
const HOUR = 3600 * SECOND;
/** That many hours after the app was made. */
const inHours = (hours: number) => new Date(START + hours * HOUR).toISOString();

/** Not the default, so that a number written into the code would be found. */
const GRACE_SEC = 600;

let t: TestApp;
/** What jana, a person, sends along. */
let person: CallInit;
/** What `write-bot`, an agent with write access, sends along. */
let agent: CallInit;
let overrides: BusEvents["freeze.override"][];
let violations: BusEvents["freeze.violation"][];

// deck requires api, which requires db
beforeEach(async () => {
	t = await makeApp({ ...PEOPLE, freeze: { graceSec: GRACE_SEC } });
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write")).token };
	const { db, options, bus } = t.ctx;
	for (const id of ["api", "db", "deck"]) {
		await upsertEndpoint(db, options, JANA, id, {});
	}
	await putDependency(db, t.ctx, JANA, "deck", "api");
	await putDependency(db, t.ctx, JANA, "api", "db");
	overrides = [];
	violations = [];
	bus.subscribe("freeze.override", (event) => overrides.push(event));
	bus.subscribe("freeze.violation", (event) => violations.push(event));
});

afterEach(() => t.rollcall.close());

const report = (body: unknown, id = "api", who: CallInit = agent) =>
	t.call("POST", `/api/endpoints/${id}/events`, { ...who, body });

const ask = (id = "api", who: CallInit = agent) =>
	t.call("GET", `/api/endpoints/${id}/guard`, who);

/** Freezes the api for five hours. */
const freeze = (fields: Partial<NewFreeze> = {}) =>
	createFreeze(t.ctx.db, t.ctx, JANA, {
		endpoints: ["api"],
		to: inHours(5),
		forWhom: "Jana (sales)",
		reason: "client demo",
		...fields,
	});

const refused = ({ status, json }: CallResult) => [status, json.error?.code];

/** The stored events, oldest first. */
const events = async (): Promise<Row[]> =>
	(await t.ctx.db.query(sql`select * from script_event order by at, rowid`)).rows;

/** The log rows of the events, oldest first. */
const logged = async (): Promise<LogEntry[]> =>
	(await queryLog(t.ctx.db, { action: "script." })).items.reverse();

const agentMeta = async (id = "api") => (await getMetadata(t.ctx.db, id)).agentMeta;

/** What the newest event left behind. */
async function newest() {
	const [event, row] = [(await events()).at(-1), (await logged()).at(-1)];
	assert.ok(event && row);
	return { event, row };
}

/** Every table that an event or a question could write to. */
async function everything(): Promise<Row[][]> {
	const out: Row[][] = [];
	for (const query of [
		sql`select * from script_event`,
		sql`select * from log`,
		sql`select * from metadata`,
		sql`select * from freeze`,
	]) {
		out.push((await t.ctx.db.query(query)).rows);
	}
	return out;
}

describe("an event on an endpoint that is not frozen", () => {
	for (const type of ["deploy", "shutdown", "boot"]) {
		test(`a ${type} is accepted`, async () => {
			const { status, json } = await report({ type });
			assert.equal(status, 200);
			assert.deepEqual(json, {
				accepted: true,
				frozen: false,
				override: false,
				violation: false,
			});
			const { event, row } = await newest();
			assert.deepEqual(
				[event.type, event.outcome, event.freeze_id],
				[type, "accepted", null],
			);
			assert.deepEqual([row.action, row.endpointId], [`script.${type}`, "api"]);
			assert.deepEqual([overrides, violations], [[], []]);
		});
	}

	test("an override has nothing to override", async () => {
		const { json } = await report({ type: "deploy", override: "hotfix" });
		assert.equal(json.override, false);
		const { event, row } = await newest();
		assert.deepEqual([event.outcome, event.override_reason], ["accepted", null]);
		assert.equal(row.action, "script.deploy");
		assert.deepEqual(overrides, []);
	});

	test("an upcoming, a past and an ended freeze are not in the way", async () => {
		const { id } = await freeze();
		await endFreeze(t.ctx.db, t.ctx, JANA, id);
		await freeze({ to: inHours(1) });
		await freeze({ from: inHours(2) });
		t.clock.advance(HOUR);
		assert.equal((await report({ type: "deploy" })).status, 200);
		assert.equal((await ask()).status, 200);
	});
});

describe("a deploy and a shutdown on a frozen endpoint", () => {
	for (const type of ["deploy", "shutdown"]) {
		test(`a ${type} is refused, and leaves its two rows`, async () => {
			const { id } = await freeze();
			const before = await agentMeta();
			const answer = await report({ type, version: "2.4.1", note: "by hand" });
			assert.deepEqual(refused(answer), [423, "frozen"]);
			assert.deepEqual(answer.json, (await ask()).json);

			const all = await events();
			assert.equal(all.length, 1);
			const { id: eventId, ...event } = all[0] as Row;
			assert.match(String(eventId), /^[0-9a-f-]{36}$/);
			assert.deepEqual(event, {
				endpoint_id: "api",
				type,
				at: inHours(0),
				actor_kind: "agent",
				actor: "write-bot",
				version: "2.4.1",
				commit_hash: null,
				note: "by hand",
				outcome: "refused",
				freeze_id: id,
				override_reason: null,
			});

			const rows = await logged();
			assert.deepEqual(
				rows.map((row) => [row.action, row.actor, row.endpointId, row.summary]),
				[
					[
						"script.refused",
						"write-bot",
						"api",
						`Refused a ${type} of api, version 2.4.1: frozen until ` +
							"2026-01-02T08:04:05Z for Jana (sales): client demo",
					],
				],
			);
			assert.deepEqual(await agentMeta(), before);
			assert.deepEqual([overrides, violations], [[], []]);
		});

		test(`a ${type} with a reason goes through as an override`, async () => {
			const { id } = await freeze();
			const { status, json } = await report({ type, override: " hotfix\nnow " });
			assert.equal(status, 200);
			const by = {
				freezeId: id,
				until: inHours(5),
				forWhom: "Jana (sales)",
				reason: "client demo",
				via: null,
			};
			const frozen = { until: inHours(5), by: [by] };
			assert.deepEqual(json, {
				accepted: true,
				frozen,
				override: true,
				violation: false,
			});

			const { event, row } = await newest();
			assert.deepEqual(
				[event.type, event.outcome, event.freeze_id, event.override_reason],
				[type, "override", id, "hotfix\nnow"],
			);
			assert.equal((await logged()).length, 1);
			assert.equal(row.action, "script.override");
			assert.equal(
				row.summary,
				`Overrode the freeze for a ${type} of api: hotfix now`,
			);
			assert.deepEqual(row.data, {
				type,
				version: null,
				commit: null,
				note: null,
				frozen,
				override: "hotfix\nnow",
			});

			assert.equal(overrides.length, 1);
			const { endpoint, actor, ...rest } = overrides[0] ?? assert.fail();
			assert.deepEqual([endpoint.id, actor.name], ["api", "write-bot"]);
			assert.deepEqual(rest, { frozen, type, reason: "hotfix\nnow" });
			assert.deepEqual(violations, []);
		});
	}

	test("an override needs a reason, frozen or not", async () => {
		const attempts = ["", "  \n", true, 1, "x".repeat(501)];
		const tryAll = async () => {
			const before = await everything();
			for (const override of attempts) {
				const { status } = await report({ type: "deploy", override });
				assert.equal(status, 400, JSON.stringify(override));
			}
			assert.deepEqual(await everything(), before);
		};
		await tryAll();
		await freeze();
		await tryAll();
		// no override at all, as a script sends it that has no reason to give
		const answer = await report({ type: "deploy", override: null });
		assert.deepEqual(refused(answer), [423, "frozen"]);
		assert.deepEqual(overrides, []);
	});
});

describe("a boot on a frozen endpoint", () => {
	test("is accepted, and a violation when no deploy was announced", async () => {
		const { id } = await freeze();
		const { status, json } = await report({ type: "boot", version: "2.4.1" });
		assert.equal(status, 200);
		assert.deepEqual(
			[json.accepted, json.override, json.violation, json.frozen.until],
			[true, false, true, inHours(5)],
		);

		const { event, row } = await newest();
		assert.deepEqual(
			[event.type, event.outcome, event.freeze_id],
			["boot", "violation", id],
		);
		assert.equal((await logged()).length, 1);
		assert.equal(row.action, "script.violation");
		assert.equal(
			row.summary,
			"Boot of api, version 2.4.1 without an announced deploy: frozen until " +
				"2026-01-02T08:04:05Z for Jana (sales): client demo",
		);
		assert.equal((await agentMeta()).version?.value, "2.4.1");

		assert.equal(violations.length, 1);
		const { endpoint, actor, frozen } = violations[0] ?? assert.fail();
		assert.deepEqual([endpoint.id, actor.name], ["api", "write-bot"]);
		assert.deepEqual(frozen, json.frozen);
		assert.deepEqual(overrides, []);
	});

	test("ignores an override", async () => {
		await freeze();
		for (const override of ["hotfix", ""]) {
			const { status, json } = await report({ type: "boot", override });
			assert.equal(status, 200);
			assert.deepEqual([json.override, json.violation], [false, true]);
			const { event } = await newest();
			assert.deepEqual([event.outcome, event.override_reason], ["violation", null]);
		}
		assert.deepEqual([overrides.length, violations.length], [0, 2]);
	});

	test("is no violation within the grace time after an accepted deploy", async () => {
		await report({ type: "deploy" });
		const { id } = await freeze();
		t.clock.advance(GRACE_SEC * SECOND);
		const inTime = await report({ type: "boot" });
		assert.equal(inTime.json.violation, false);
		assert.equal(inTime.json.frozen.until, inHours(5));
		const { event, row } = await newest();
		assert.deepEqual([event.outcome, event.freeze_id], ["accepted", id]);
		assert.equal(row.action, "script.boot");
		assert.deepEqual(violations, []);

		t.clock.advance(1);
		assert.equal((await report({ type: "boot" })).json.violation, true);
		assert.equal(violations.length, 1);
	});

	test("counts a deploy that went through with an override", async () => {
		await freeze();
		await report({ type: "deploy", override: "hotfix" });
		t.clock.advance(SECOND);
		assert.equal((await report({ type: "boot" })).json.violation, false);
		assert.deepEqual(violations, []);
	});

	test("does not count a refused deploy, a shutdown, or another endpoint", async () => {
		await freeze();
		await report({ type: "deploy" });
		await report({ type: "shutdown", override: "disk full" });
		await report({ type: "deploy" }, "deck");
		t.clock.advance(SECOND);
		assert.equal((await report({ type: "boot" })).json.violation, true);
		assert.equal(violations.length, 1);
	});
});

describe("what an event leaves in the agents' metadata", () => {
	test("version, commit and boot time, with the caller as the writer", async () => {
		await report({ type: "deploy", version: "2.4.1", commit: "a1b2c3d" });
		const byBot = {
			updatedAt: inHours(0),
			updatedBy: "write-bot",
			updatedByKind: "agent",
		};
		assert.deepEqual(await agentMeta(), {
			commit: { value: "a1b2c3d", ...byBot },
			version: { value: "2.4.1", ...byBot },
		});

		// a person needs no confirmation to report an event
		t.clock.advance(HOUR);
		const { status } = await report(
			{ type: "boot", version: "2.4.2" },
			"api",
			person,
		);
		assert.equal(status, 200);
		const byJana = {
			updatedAt: inHours(1),
			updatedBy: "jana",
			updatedByKind: "user",
		};
		assert.deepEqual(await agentMeta(), {
			bootTime: { value: inHours(1), ...byJana },
			commit: { value: "a1b2c3d", ...byBot },
			version: { value: "2.4.2", ...byJana },
		});
		assert.deepEqual((await getMetadata(t.ctx.db, "api")).meta, {});
	});

	test("what is not sent stays as it is, and a shutdown changes nothing", async () => {
		await report({ type: "deploy", version: "2.4.1", commit: "a1b2c3d" });
		const before = await agentMeta();
		await report({ type: "deploy", version: null });
		await report({ type: "shutdown", version: "3.0.0", commit: "fffffff" });
		assert.deepEqual(await agentMeta(), before);
	});
});

describe("the refusal", () => {
	test("says until when, for whom and why", async () => {
		const { id } = await freeze({ to: "2026-01-02T18:00:00+01:00" });
		const { status, json } = await ask();
		assert.equal(status, 423);
		assert.deepEqual(json, {
			error: {
				code: "frozen",
				message:
					"api is frozen until 2026-01-02T17:00:00Z for Jana (sales): client demo",
				details: {
					until: "2026-01-02T17:00:00.000Z",
					by: [
						{
							freezeId: id,
							until: "2026-01-02T17:00:00.000Z",
							forWhom: "Jana (sales)",
							reason: "client demo",
							via: null,
						},
					],
				},
			},
		});
	});

	test("names the endpoint that the freeze reaches through", async () => {
		await freeze({ endpoints: ["deck"], forWhom: null, reason: null });
		for (const { status, json } of [
			await ask("db"),
			await report({ type: "deploy" }, "db"),
		]) {
			assert.equal(status, 423);
			assert.equal(json.error.details.by[0].via, "deck");
			assert.equal(
				json.error.message,
				"db is frozen through deck until 2026-01-02T08:04:05Z",
			);
		}
	});

	test("is worded after the freeze that lasts longest, and holds them all", async () => {
		await freeze();
		const { id } = await freeze({
			endpoints: ["deck"],
			to: inHours(8),
			forWhom: "Petr",
			reason: "a fair\nin Brno",
		});
		const { json } = await report({ type: "deploy" });
		assert.equal(
			json.error.message,
			"api is frozen through deck until 2026-01-02T11:04:05Z for Petr: " +
				"a fair in Brno",
		);
		assert.equal(json.error.details.until, inHours(8));
		assert.equal(json.error.details.by.length, 2);
		assert.equal((await newest()).event.freeze_id, id);
	});
});

describe("GET /api/endpoints/[id]/guard", () => {
	test("answers a reading agent, and writes no row", async () => {
		const reader = { token: (await addAgent(t, "read")).token };
		await ask("api", reader);
		const before = await everything();
		const free = await ask("api", reader);
		assert.deepEqual([free.status, free.json], [200, { frozen: false }]);
		assert.deepEqual(await everything(), before);

		await freeze();
		const frozen = await everything();
		assert.equal((await ask("api", reader)).status, 423);
		assert.deepEqual(await everything(), frozen);
	});

	test("an unknown id is a 404", async () => {
		assert.deepEqual(refused(await ask("web")), [404, "unknown_endpoint"]);
	});
});

describe("POST /api/endpoints/[id]/events", () => {
	/** The call is refused, and nothing is written or published. */
	async function refuses(call: () => Promise<CallResult>, expected: unknown[]) {
		const before = await everything();
		assert.deepEqual(refused(await call()), expected);
		assert.deepEqual(await everything(), before);
		assert.deepEqual([overrides, violations], [[], []]);
	}

	test("a reading agent is refused", async () => {
		const reader = { token: (await addAgent(t, "read")).token };
		const call = () => report({ type: "boot" }, "api", reader);
		await refuses(call, [403, "read_only"]);
	});

	test("an unknown id is a 404", async () => {
		const call = () => report({ type: "deploy" }, "web");
		await refuses(call, [404, "unknown_endpoint"]);
	});

	test("what cannot be used is refused, frozen or not", async () => {
		const cases: [body: Record<string, unknown>, code: string][] = [
			[{}, "bad_value"],
			[{ type: "restart" }, "bad_value"],
			[{ type: "deploy", version: 2 }, "bad_value"],
			[{ type: "deploy", note: ["a"] }, "bad_value"],
			[{ type: "deploy", version: "x".repeat(4001) }, "value_too_long"],
			[{ type: "deploy", commit: "x".repeat(4001) }, "value_too_long"],
			[{ type: "deploy", note: "x".repeat(501) }, "value_too_long"],
			[{ type: "deploy", overide: "hotfix" }, "unknown_field"],
		];
		for (const [body, code] of cases) await refuses(() => report(body), [400, code]);
		await freeze();
		for (const [body, code] of cases) await refuses(() => report(body), [400, code]);
	});

	test("the longest values are taken", async () => {
		const longest = { version: "x".repeat(4000), commit: "y".repeat(4000) };
		const { status } = await report({
			type: "deploy",
			...longest,
			note: "z".repeat(500),
			override: "o".repeat(500),
		});
		assert.equal(status, 200);
		assert.equal((await agentMeta()).commit?.value, longest.commit);
	});

	test("an event is kept as a whole or not at all", async () => {
		const { db } = t.ctx;
		// the last of its writes fails
		await db.exec(`create trigger no_metadata before insert on metadata
			begin select raise(abort, 'no'); end`);
		await freeze();
		const before = await everything();
		assert.equal((await report({ type: "boot" })).status, 500);
		assert.deepEqual(await everything(), before);
		assert.deepEqual(violations, []);
	});

	test("what is published is already committed", async () => {
		await freeze();
		const seen: Promise<number>[] = [];
		t.ctx.bus.subscribe("freeze.violation", () => {
			seen.push(logged().then((rows) => rows.length));
		});
		await report({ type: "boot" });
		assert.deepEqual(await Promise.all(seen), [1]);
	});
});

test("both routes say how a script calls them so that it stops on a refusal", () => {
	const commands = t.ctx.routes
		.filter(({ path }) => /\/(?:guard|events)$/.test(path))
		.map(({ method, curl }) => [method, curl]);
	const curl = 'curl --fail-with-body -sS -H "Authorization: Bearer $ROLLCALL_TOKEN" ';
	assert.deepEqual(commands, [
		["GET", `${curl}"$ROLLCALL_URL/api/endpoints/acme-demo-api/guard"`],
		[
			"POST",
			`${curl}-H "Content-Type: application/json" ` +
				`-d '{"type":"deploy","version":"2.4.1","commit":"a1b2c3d"}' ` +
				'"$ROLLCALL_URL/api/endpoints/acme-demo-api/events"',
		],
	]);
});
