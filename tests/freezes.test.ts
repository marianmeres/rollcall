import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import { type Actor, ROLLCALL } from "../src/actor.ts";
import { type Bus, type BusEvents, createBus } from "../src/bus.ts";
import { deleteEndpoint, upsertEndpoint } from "../src/db/endpoints.ts";
import {
	createFreeze,
	endFreeze,
	type Freeze,
	type FreezePatch,
	listFreezes,
	type NewFreeze,
	updateFreeze,
} from "../src/db/freezes.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { type OpenedDatabase, openDatabase } from "../src/db/open.ts";
import { ApiError } from "../src/errors.ts";
import { type ResolvedOptions, resolveOptions } from "../src/options.ts";

const ANNA: Actor = { kind: "user", name: "anna", source: "ui", access: "write" };
const BOT: Actor = { kind: "agent", name: "deploy-bot", source: "api", access: "write" };

const HOUR = 60 * 60 * 1000;
const NOON = Date.UTC(2026, 4, 14, 12);
/** An hour of that day, as it is stored. */
const at = (hour: number) => new Date(NOON + (hour - 12) * HOUR).toISOString();

let opened: OpenedDatabase;
let db: Driver;
let options: ResolvedOptions;
let bus: Bus;
let time = NOON;
let published: BusEvents["freeze.changed"][];

const ctx = {
	now: () => time,
	get options() {
		return options;
	},
	get bus() {
		return bus;
	},
};

beforeEach(async () => {
	time = NOON;
	options = resolveOptions({ now: () => time });
	opened = await openDatabase(options);
	db = opened.db;
	bus = createBus(createNoopClog());
	for (const id of ["api", "db", "deck"]) await upsertEndpoint(db, ctx, ANNA, id, {});
	published = [];
	bus.subscribe("freeze.changed", (event) => published.push(event));
});

afterEach(() => opened.close());

const create = (input: Partial<NewFreeze> = {}, actor: Readonly<Actor> = ANNA) =>
	createFreeze(db, ctx, actor, { endpoints: ["deck"], to: at(17), ...input });

const change = (id: string, patch: FreezePatch, actor: Readonly<Actor> = ANNA) =>
	updateFreeze(db, ctx, actor, id, patch);

const end = (id: string, actor: Readonly<Actor> = ANNA) => endFreeze(db, ctx, actor, id);

/** The log rows about freezes, newest first. */
const logged = async (): Promise<LogEntry[]> =>
	(await queryLog(db, { action: "freeze." })).items;

/** The one stored freeze. */
async function stored(): Promise<Freeze> {
	const [freeze, ...rest] = await listFreezes(db);
	assert.ok(freeze);
	assert.deepEqual(rest, []);
	return freeze;
}

const refusal =
	(status: number, code: string, details?: unknown) =>
	(e: unknown): boolean => {
		assert.ok(e instanceof ApiError, `expected an ApiError, got ${String(e)}`);
		assert.deepEqual([e.status, e.code], [status, code]);
		if (details !== undefined) assert.deepEqual(e.details, details);
		return true;
	};

/** The create is refused, and nothing is written, logged or published. */
async function refusesNew(input: unknown, code: string, details?: unknown) {
	const attempt = create(input as Partial<NewFreeze>);
	await assert.rejects(attempt, refusal(400, code, details), JSON.stringify(input));
	assert.deepEqual(await listFreezes(db), []);
	assert.deepEqual(await logged(), []);
	assert.deepEqual(published, []);
}

/** The write is refused, and the one freeze, the log and the bus are as they were. */
async function refuses(
	write: () => Promise<unknown>,
	...expected: Parameters<typeof refusal>
) {
	const before = [await stored(), await logged(), [...published]];
	await assert.rejects(write(), refusal(...expected));
	assert.deepEqual([await stored(), await logged(), published], before);
}

describe("creating a freeze", () => {
	test("stores, logs and publishes it", async () => {
		const input = {
			endpoints: ["deck", "api", "deck"],
			from: at(14),
			to: at(17),
			forWhom: "  Jana (sales) ",
			reason: "client demo",
		};
		const freeze = await create(input, BOT);
		assert.match(freeze.id, /^[0-9a-f-]{36}$/);
		assert.deepEqual(freeze, {
			id: freeze.id,
			endpoints: ["api", "deck"],
			from: at(14),
			to: at(17),
			forWhom: "Jana (sales)",
			reason: "client demo",
			createdAt: at(12),
			createdBy: "deploy-bot",
			createdByKind: "agent",
			endedAt: null,
			endedBy: null,
		});
		assert.deepEqual(await stored(), freeze);

		const [row, ...rest] = await logged();
		assert.deepEqual(rest, []);
		assert.deepEqual([row?.action, row?.actor], ["freeze.created", "deploy-bot"]);
		assert.equal(row?.endpointId, null);
		assert.equal(
			row?.summary,
			`Froze api, deck from ${at(14)} until ${at(17)}, for Jana (sales)`,
		);
		const { id, endpoints, from, to, forWhom, reason } = freeze;
		assert.deepEqual(row?.data, { id, endpoints, from, to, forWhom, reason });

		assert.deepEqual(published, [{ change: "created", freeze }]);
	});

	test("an endpoint and an end are enough: it starts now", async () => {
		const freeze = await create();
		assert.deepEqual(
			[freeze.from, freeze.to, freeze.forWhom, freeze.reason],
			[at(12), at(17), null, null],
		);
		const [row] = await logged();
		// with one endpoint the row belongs to it, so its page shows the row
		assert.equal(row?.endpointId, "deck");
		assert.equal(row?.summary, `Froze deck until ${at(17)}`);
	});

	test("needs at least one endpoint id", async () => {
		const details = { field: "endpoints" };
		for (const endpoints of [undefined, null, [], "deck", [1], ["deck", null]]) {
			await refusesNew({ endpoints }, "bad_value", details);
		}
	});

	test("names every endpoint that does not exist", async () => {
		await refusesNew({ endpoints: ["web", "deck", "cache"] }, "unknown_endpoint", {
			field: "endpoints",
			missing: ["cache", "web"],
		});
	});

	test("refuses a key that is no field", async () => {
		await refusesNew({ until: at(18) }, "unknown_field");
	});
});

describe("the times", () => {
	test("are taken with Z or an offset, and stored in UTC", async () => {
		const { from, to } = await create({
			from: "2026-05-14T15:00+02:00",
			to: "2026-05-14T12:30:00.5-05:00",
		});
		assert.deepEqual(
			[from, to],
			["2026-05-14T13:00:00.000Z", "2026-05-14T17:30:00.500Z"],
		);
	});

	const BAD = [
		"2026-05-14T17:00:00",
		"2026-05-14T17:00",
		"2026-05-14",
		"2026-05-14 17:00:00Z",
		"May 14, 2026 17:00 GMT",
		"2026-05-14T17:00:00+99:00",
		"2026-05-14T25:00:00Z",
		// no such day, which Date reads as March 2nd
		"2027-02-30T10:00:00Z",
		"2026-13-01T10:00:00Z",
		// in UTC this is the year 10000, which does not compare as text
		"9999-12-31T23:59:59-10:00",
		"",
		null,
		Date.UTC(2026, 4, 14, 17),
	];

	test("without an offset, or not a real time, are refused", async () => {
		for (const time of BAD) {
			await refusesNew({ to: time }, "bad_time", { field: "to" });
			await refusesNew({ from: time }, "bad_time", { field: "from" });
		}
		await refusesNew({ to: undefined }, "bad_time", { field: "to" });
	});

	test("are refused in a change too", async () => {
		const { id } = await create();
		for (const time of BAD) {
			const patch = { to: time } as unknown as FreezePatch;
			await refuses(() => change(id, patch), 400, "bad_time", { field: "to" });
		}
	});

	test("the end is after the start", async () => {
		await refusesNew({ from: at(15), to: at(15) }, "bad_time", { field: "to" });
		await refusesNew({ from: at(15), to: at(14) }, "bad_time", { field: "to" });
		const { id } = await create();
		await refuses(() => change(id, { from: at(17) }), 400, "bad_time");
		await refuses(() => change(id, { to: at(12) }), 400, "bad_time");
	});

	test("a new freeze may start in the past and must end in the future", async () => {
		await refusesNew({ from: at(8), to: at(11) }, "bad_time", { field: "to" });
		await refusesNew({ from: at(8), to: at(12) }, "bad_time", { field: "to" });
		assert.equal((await create({ from: at(8) })).from, at(8));
	});
});

describe("the texts", () => {
	test("have a longest length", async () => {
		const forWhom = "x".repeat(200);
		const reason = "x".repeat(1000);
		await refusesNew({ forWhom: `${forWhom}x` }, "value_too_long", {
			field: "forWhom",
		});
		await refusesNew({ reason: `${reason}x` }, "value_too_long", { field: "reason" });
		await refusesNew({ reason: 1 }, "bad_value", { field: "reason" });
		const freeze = await create({ forWhom, reason });
		assert.deepEqual([freeze.forWhom, freeze.reason], [forWhom, reason]);
	});

	test("null and blank text clear one", async () => {
		const { id } = await create({ forWhom: "Jana", reason: "demo" });
		const { forWhom, reason } = await change(id, { forWhom: null, reason: " " });
		assert.deepEqual([forWhom, reason], [null, null]);
	});
});

describe("changing a freeze", () => {
	test("changes only what is sent, and logs before and after", async () => {
		const created = await create({ forWhom: "Jana", reason: "demo" });
		time += HOUR;
		const freeze = await change(created.id, {
			endpoints: ["deck", "api"],
			to: at(18),
			forWhom: "Petr",
		});
		assert.deepEqual(freeze, {
			...created,
			endpoints: ["api", "deck"],
			to: at(18),
			forWhom: "Petr",
		});
		assert.deepEqual(await stored(), freeze);

		const [row] = await logged();
		assert.deepEqual([row?.action, row?.actor], ["freeze.updated", "anna"]);
		assert.deepEqual(row?.data, {
			id: created.id,
			endpoints: { before: ["deck"], after: ["api", "deck"] },
			to: { before: at(17), after: at(18) },
			forWhom: { before: "Jana", after: "Petr" },
		});
		assert.deepEqual(published.at(-1), { change: "updated", freeze });
	});

	test("the same again writes, logs and publishes nothing", async () => {
		const freeze = await create({ endpoints: ["deck", "api"], reason: "demo" });
		const same = {
			endpoints: ["deck", "api"],
			to: "2026-05-14T19:00:00+02:00",
			reason: "demo ",
		};
		assert.deepEqual(await change(freeze.id, same, BOT), freeze);
		assert.deepEqual(await change(freeze.id, {}, BOT), freeze);
		assert.equal((await logged()).length, 1);
		assert.equal(published.length, 1);
	});

	test("refuses an unknown endpoint, an empty list and a key that is no field", async () => {
		const { id } = await create();
		const patches: [unknown, string][] = [
			[{ endpoints: ["deck", "web"] }, "unknown_endpoint"],
			[{ endpoints: [] }, "bad_value"],
			[{ endedAt: null }, "unknown_field"],
		];
		for (const [patch, code] of patches) {
			await refuses(() => change(id, patch as FreezePatch), 400, code);
		}
	});

	test("an id that is not there is a 404", async () => {
		await assert.rejects(change("nope", {}), refusal(404, "unknown_freeze"));
		await assert.rejects(end("nope"), refusal(404, "unknown_freeze"));
	});
});

describe("what only a person may do", () => {
	/** An upcoming freeze of two endpoints, from 14 to 17. */
	const upcoming = () => create({ endpoints: ["deck", "api"], from: at(14) });

	const SMALLER: [string, FreezePatch, field: string][] = [
		["move the end earlier", { to: at(16) }, "to"],
		["move the start later", { from: at(15) }, "from"],
		["remove an endpoint", { endpoints: ["deck"] }, "endpoints"],
		["swap an endpoint for another", { endpoints: ["deck", "db"] }, "endpoints"],
		// what makes it larger does not make up for it
		["move both times earlier", { from: at(13), to: at(16) }, "to"],
		["move both times later", { from: at(15), to: at(18) }, "from"],
	];

	for (const [what, patch, field] of SMALLER) {
		test(what, async () => {
			const { id } = await upcoming();
			for (const actor of [BOT, ROLLCALL]) {
				const attempt = () => change(id, patch, actor);
				await refuses(attempt, 403, "person_only", { field });
			}
			const freeze = await change(id, patch, ANNA);
			assert.partialDeepStrictEqual(freeze, {
				...patch,
				...(patch.endpoints && { endpoints: [...patch.endpoints].sort() }),
			});
			assert.deepEqual(await stored(), freeze);
		});
	}

	test("one hidden among changes that are allowed is refused with all of them", async () => {
		const { id } = await upcoming();
		const patch = { to: at(18), reason: "demo", endpoints: ["api", "db"] };
		await refuses(() => change(id, patch, BOT), 403, "person_only");
	});

	test("end a running freeze", async () => {
		const { id } = await create();
		await refuses(() => end(id, BOT), 403, "person_only");
		await refuses(() => end(id, ROLLCALL), 403, "person_only");
		assert.equal((await end(id)).endedAt, at(12));
	});

	test("cancel an upcoming freeze", async () => {
		const { id } = await upcoming();
		await refuses(() => end(id, BOT), 403, "person_only");
		assert.equal((await end(id)).endedAt, at(12));
	});

	test("an agent may make it larger and change its texts, also a person's", async () => {
		const { id } = await upcoming();
		await change(id, { to: at(18) }, BOT);
		await change(id, { from: at(13) }, BOT);
		await change(id, { endpoints: ["api", "db", "deck"] }, BOT);
		await change(id, { forWhom: "Jana", reason: "demo" }, BOT);
		assert.partialDeepStrictEqual(await stored(), {
			endpoints: ["api", "db", "deck"],
			from: at(13),
			to: at(18),
			forWhom: "Jana",
			reason: "demo",
			createdBy: "anna",
		});
	});
});

describe("ending a freeze", () => {
	test("sets when and by whom, logs and publishes it", async () => {
		const created = await create();
		time += HOUR;
		const freeze = await end(created.id);
		assert.deepEqual(freeze, { ...created, endedAt: at(13), endedBy: "anna" });
		assert.deepEqual(await stored(), freeze);
		const [row] = await logged();
		assert.deepEqual([row?.action, row?.endpointId], ["freeze.ended", "deck"]);
		assert.equal(row?.summary, "Ended the freeze of deck");
		assert.partialDeepStrictEqual(row?.data, { id: created.id, cancelled: false });
		assert.deepEqual(published.at(-1), { change: "ended", freeze });
	});

	test("before its start it is a cancel, and the log says so", async () => {
		const { id } = await create({ from: at(14) });
		await end(id);
		const [row] = await logged();
		assert.equal(row?.action, "freeze.ended");
		assert.equal(row?.summary, "Cancelled the freeze of deck before it started");
		assert.partialDeepStrictEqual(row?.data, { id, cancelled: true });
	});

	test("one that has ended cannot be changed or ended again", async () => {
		const { id } = await create();
		await end(id);
		for (const actor of [ANNA, BOT]) {
			const extend = () => change(id, { to: at(20) }, actor);
			await refuses(extend, 409, "freeze_ended");
			await refuses(() => change(id, { reason: "x" }, actor), 409, "freeze_ended");
		}
		await refuses(() => end(id), 409, "freeze_ended");
	});

	test("nor can one whose time is over", async () => {
		const { id } = await create();
		time = NOON + 5 * HOUR;
		await refuses(() => change(id, { to: at(20) }), 409, "freeze_ended");
		await refuses(() => end(id), 409, "freeze_ended");
	});
});

describe("deleting an endpoint", () => {
	test("takes it out of its freezes, which stay", async () => {
		const { id } = await create({ endpoints: ["api", "deck"] });
		await deleteEndpoint(db, ctx, ANNA, "api");
		assert.deepEqual((await stored()).endpoints, ["deck"]);
		await deleteEndpoint(db, ctx, ANNA, "deck");
		assert.deepEqual((await stored()).endpoints, []);

		// it can still be changed, and an endpoint that comes back is not in it
		await upsertEndpoint(db, ctx, ANNA, "deck", {});
		assert.deepEqual((await change(id, { reason: "demo" }, BOT)).endpoints, []);
		assert.deepEqual((await change(id, { endpoints: ["db"] }, BOT)).endpoints, [
			"db",
		]);
	});
});

test("freezes are listed by their start", async () => {
	const starts = [at(15), at(8), at(13)];
	for (const from of starts) await create({ from });
	assert.deepEqual(
		(await listFreezes(db)).map(({ from }) => from),
		[at(8), at(13), at(15)],
	);
});

test("a write whose log row fails is not kept and not published", async () => {
	const { id } = await create();
	const before = await stored();
	await db.exec(
		`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
	);
	await assert.rejects(create(), /log is full/);
	await assert.rejects(change(id, { endpoints: ["api", "deck"] }), /log is full/);
	await assert.rejects(end(id), /log is full/);
	assert.deepEqual(await stored(), before);
	assert.equal(published.length, 1);
});
