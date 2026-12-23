import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { putDependency } from "../src/db/dependencies.ts";
import { upsertEndpoint } from "../src/db/endpoints.ts";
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

const HOUR = 60 * 60 * 1000;
/** That many hours after the app was made. */
const inHours = (hours: number) => new Date(START + hours * HOUR).toISOString();

let t: TestApp;
/** What jana, a person, sends along. */
let person: CallInit;
/** What `write-bot`, an agent with write access, sends along. */
let agent: CallInit;

// deck requires api, which requires db; the mail is optional
beforeEach(async () => {
	t = await makeApp(PEOPLE);
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write")).token };
	const jana = { kind: "user", name: "jana", source: "ui", access: "write" } as const;
	const { db, options } = t.ctx;
	for (const id of ["api", "db", "deck", "mail"]) {
		await upsertEndpoint(db, options, jana, id, {});
	}
	await putDependency(db, t.ctx, jana, "deck", "api");
	await putDependency(db, t.ctx, jana, "api", "db");
	await putDependency(db, t.ctx, jana, "deck", "mail", false);
});

afterEach(() => t.rollcall.close());

const post = (body: unknown, who: CallInit = agent) =>
	t.call("POST", "/api/freezes", { ...who, body });

const patch = (id: string, body: unknown, who: CallInit = agent) =>
	t.call("PATCH", `/api/freezes/${id}`, { ...who, body });

const end = (id: string, who: CallInit = person) =>
	t.call("POST", `/api/freezes/${id}/end`, who);

/** Creates a freeze of the deck and returns its id. */
async function freeze(fields: Record<string, unknown> = {}): Promise<string> {
	const { status, json } = await post({
		endpoints: ["deck"],
		to: inHours(5),
		...fields,
	});
	assert.equal(status, 201);
	return json.freeze.id;
}

const read = async (path: string) => {
	const { status, json } = await t.call("GET", path, agent);
	assert.equal(status, 200, path);
	return json;
};

/** The ids of the freezes in each of the three lists. */
async function lists(): Promise<Record<string, string[]>> {
	const groups: [string, { id: string }[]][] = Object.entries(
		await read("/api/freezes"),
	);
	return Object.fromEntries(groups.map(([name, all]) => [name, all.map((f) => f.id)]));
}

/** The `frozen` field of every endpoint in the list. */
async function frozen(): Promise<Record<string, unknown>> {
	const items: { id: string; frozen: unknown }[] = (await read("/api/endpoints")).items;
	return Object.fromEntries(items.map((item) => [item.id, item.frozen]));
}

const refused = ({ status, json }: CallResult) => [status, json.error?.code];

describe("POST /api/freezes", () => {
	test("an agent creates one, and the answer is the freeze", async () => {
		const { status, json } = await post({
			endpoints: ["deck"],
			to: inHours(5),
			forWhom: "Jana",
			reason: "demo",
		});
		assert.equal(status, 201);
		assert.deepEqual(json.freeze, {
			id: json.freeze.id,
			endpoints: ["deck"],
			from: inHours(0),
			to: inHours(5),
			forWhom: "Jana",
			reason: "demo",
			createdAt: inHours(0),
			createdBy: "write-bot",
			createdByKind: "agent",
			endedAt: null,
			endedBy: null,
		});
	});

	test("a refusal says what is wrong", async () => {
		const unknown = await post({ endpoints: ["web"], to: inHours(5) });
		assert.deepEqual(refused(unknown), [400, "unknown_endpoint"]);
		assert.deepEqual(unknown.json.error.details.missing, ["web"]);
		const noOffset = await post({ endpoints: ["deck"], to: "2026-01-02T17:00:00" });
		assert.deepEqual(refused(noOffset), [400, "bad_time"]);
		assert.deepEqual(refused(await post({})), [400, "bad_value"]);
	});
});

describe("PATCH /api/freezes/[id]", () => {
	test("an agent extends a freeze, and only a person shortens it", async () => {
		const id = await freeze();
		const extended = await patch(id, { to: inHours(6) });
		assert.equal(extended.status, 200);
		assert.equal(extended.json.freeze.to, inHours(6));

		const shorter = { to: inHours(4) };
		assert.deepEqual(refused(await patch(id, shorter)), [403, "person_only"]);
		const { status, json } = await patch(id, shorter, person);
		assert.deepEqual([status, json.freeze.to], [200, inHours(4)]);
	});

	test("an unknown freeze is a 404, and one that has ended a 409", async () => {
		assert.deepEqual(refused(await patch("nope", {})), [404, "unknown_freeze"]);
		const id = await freeze();
		await end(id);
		const answer = await patch(id, { to: inHours(6) });
		assert.deepEqual(refused(answer), [409, "freeze_ended"]);
	});
});

describe("POST /api/freezes/[id]/end", () => {
	test("a person ends it, once, and an agent does not", async () => {
		const id = await freeze();
		assert.deepEqual(refused(await end(id, agent)), [403, "person_only"]);
		const { status, json } = await end(id);
		assert.equal(status, 200);
		assert.deepEqual(
			[json.freeze.endedAt, json.freeze.endedBy],
			[inHours(0), "jana"],
		);
		assert.deepEqual(refused(await end(id)), [409, "freeze_ended"]);
	});
});

describe("GET /api/freezes", () => {
	test("a freeze goes from upcoming to running to past", async () => {
		const id = await freeze({ from: inHours(1), to: inHours(2) });
		assert.deepEqual(await lists(), { running: [], upcoming: [id], past: [] });
		t.clock.advance(HOUR);
		assert.deepEqual(await lists(), { running: [id], upcoming: [], past: [] });
		t.clock.advance(HOUR);
		assert.deepEqual(await lists(), { running: [], upcoming: [], past: [id] });
	});

	test("a running and an upcoming one say what they protect as it is now", async () => {
		await freeze();
		await freeze({ endpoints: ["api", "deck"], from: inHours(1) });
		const { running, upcoming } = await read("/api/freezes");
		assert.deepEqual(running[0].endpoints, ["deck"]);
		assert.deepEqual(running[0].protects, ["api", "db"]);
		assert.deepEqual(upcoming[0].endpoints, ["api", "deck"]);
		assert.deepEqual(upcoming[0].protects, ["db"]);

		await t.call("DELETE", "/api/endpoints/api/dependencies/db", person);
		const after = await read("/api/freezes");
		assert.deepEqual(after.running[0].protects, ["api"]);
	});

	test("the past ones are the newest 50, by when they were over", async () => {
		const early = await freeze({ to: inHours(1) });
		const ended = await freeze({ to: inHours(9) });
		const late = await freeze({ to: inHours(3) });
		t.clock.advance(2 * HOUR);
		await end(ended);
		t.clock.advance(2 * HOUR);
		assert.deepEqual((await lists()).past, [late, ended, early]);

		for (let i = 0; i < 49; i++) await end(await freeze({ to: inHours(9) }));
		const { past } = await read("/api/freezes");
		assert.equal(past.length, 50);
		assert.equal(past.at(-1).id, late);
		assert.equal("protects" in past[0], false);
	});
});

describe("the frozen field of an endpoint", () => {
	test("says until when, by which freezes, and through what", async () => {
		const id = await freeze({ forWhom: "Jana", reason: "demo" });
		// it starts first, so it comes first where neither is direct
		const longer = await freeze({
			endpoints: ["api"],
			from: inHours(-1),
			to: inHours(8),
		});
		const byDeck = {
			freezeId: id,
			until: inHours(5),
			forWhom: "Jana",
			reason: "demo",
		};
		const byApi = {
			freezeId: longer,
			until: inHours(8),
			forWhom: null,
			reason: null,
		};
		const state = await frozen();
		assert.deepEqual(state, {
			deck: { until: inHours(5), by: [{ ...byDeck, via: null }] },
			api: {
				until: inHours(8),
				by: [
					{ ...byApi, via: null },
					{ ...byDeck, via: "deck" },
				],
			},
			db: {
				until: inHours(8),
				by: [
					{ ...byApi, via: "api" },
					{ ...byDeck, via: "deck" },
				],
			},
			mail: null,
		});
		assert.deepEqual((await read("/api/endpoints/api")).frozen, state.api);
	});

	test("is there only while the freeze runs", async () => {
		const id = await freeze({ from: inHours(1) });
		assert.equal((await frozen()).deck, null);
		t.clock.advance(HOUR);
		assert.notEqual((await frozen()).deck, null);
		await end(id);
		assert.deepEqual(await frozen(), { api: null, db: null, deck: null, mail: null });
	});
});
