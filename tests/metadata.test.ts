import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import { type Actor, HEALTH_CHECK } from "../src/actor.ts";
import { createBus } from "../src/bus.ts";
import { deleteEndpoint, upsertEndpoint } from "../src/db/endpoints.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import {
	getMetadata,
	listMetadata,
	type MetaLevel,
	setMetadata,
} from "../src/db/metadata.ts";
import { type OpenedDatabase, openDatabase } from "../src/db/open.ts";
import { ApiError } from "../src/errors.ts";
import { resolveOptions } from "../src/options.ts";

const ANNA: Actor = { kind: "user", name: "anna", source: "ui", access: "write" };
const BOT: Actor = { kind: "agent", name: "deploy-bot", source: "api", access: "write" };

const START = Date.UTC(2026, 0, 2, 3, 4, 5);
const AT = "2026-01-02T03:04:05.000Z";
const LATER = "2026-01-02T03:04:06.000Z";

let opened: OpenedDatabase;
let db: Driver;
let time = START;
const ctx = {
	now: () => time,
	options: resolveOptions(),
	bus: createBus(createNoopClog()),
};

beforeEach(async () => {
	time = START;
	opened = await openDatabase(resolveOptions());
	db = opened.db;
	await upsertEndpoint(db, ctx, ANNA, "shop", {});
});

afterEach(() => opened.close());

const set = (
	level: MetaLevel,
	changes: Record<string, string | null>,
	actor: Readonly<Actor> = level === "people" ? ANNA : BOT,
	opts?: { confirmed?: boolean },
) => setMetadata(db, ctx, actor, "shop", level, changes, opts);

/** The rows this module wrote, newest first. */
const logRows = async (): Promise<LogEntry[]> =>
	(await queryLog(db)).items.filter((row) => row.action.includes("meta."));

const refusal =
	(status: number, code: string, details?: unknown) =>
	(e: unknown): boolean => {
		assert.ok(e instanceof ApiError, `expected an ApiError, got ${String(e)}`);
		assert.equal(e.status, status);
		assert.equal(e.code, code);
		if (details !== undefined) assert.deepEqual(e.details, details);
		return true;
	};

const NONE = { meta: {}, agentMeta: {} };

/** What a request body can hold, whatever the type says. Nothing may be written. */
async function refuses(changes: unknown, code: string, details?: unknown): Promise<void> {
	await assert.rejects(
		set("people", changes as Record<string, string>),
		refusal(400, code, details),
	);
	assert.deepEqual(await getMetadata(db, "shop"), NONE);
	assert.deepEqual(await logRows(), []);
}

describe("setting", () => {
	test("the same key at both levels is two values", async () => {
		assert.deepEqual(await set("people", { version: "ours" }), ["version"]);
		time += 1000;
		assert.deepEqual(await set("agents", { version: "1.2.3" }), ["version"]);
		assert.deepEqual(await getMetadata(db, "shop"), {
			meta: {
				version: {
					value: "ours",
					updatedAt: AT,
					updatedBy: "anna",
					updatedByKind: "user",
				},
			},
			agentMeta: {
				version: {
					value: "1.2.3",
					updatedAt: LATER,
					updatedBy: "deploy-bot",
					updatedByKind: "agent",
				},
			},
		});

		await set("agents", { version: null });
		const { meta, agentMeta } = await getMetadata(db, "shop");
		assert.equal(meta.version?.value, "ours");
		assert.deepEqual(agentMeta, {});
	});

	test("one call writes one log row, with before and after for each key", async () => {
		await set("people", { a: "1", b: "2", c: "3" });
		time += 1000;
		assert.deepEqual(await set("people", { a: "1", b: "two", c: null, d: "4" }), [
			"b",
			"c",
			"d",
		]);
		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 1);
		assert.equal(row?.action, "meta.set");
		assert.equal(row?.endpointId, "shop");
		assert.equal(row?.actor, "anna");
		assert.equal(row?.at, LATER);
		assert.deepEqual(row?.data, {
			changes: {
				b: { before: "2", after: "two" },
				c: { before: "3", after: null },
				d: { before: null, after: "4" },
			},
		});
	});

	test("only a key that changed has a new writer and time", async () => {
		await set("agents", { version: "1", commit: "abc" });
		time += 1000;
		await set("agents", { version: "2", commit: "abc" }, HEALTH_CHECK);
		const { agentMeta } = await getMetadata(db, "shop");
		assert.deepEqual(agentMeta, {
			commit: {
				value: "abc",
				updatedAt: AT,
				updatedBy: "deploy-bot",
				updatedByKind: "agent",
			},
			version: {
				value: "2",
				updatedAt: LATER,
				updatedBy: "health check",
				updatedByKind: "system",
			},
		});
		assert.equal((await logRows())[0]?.action, "agentmeta.set");
		assert.equal((await logRows())[0]?.actor, "health check");
	});

	test("null removes the key, and one that is not there changes nothing", async () => {
		await set("people", { a: "1", b: "2" });
		assert.deepEqual(await set("people", { a: null }), ["a"]);
		assert.deepEqual(Object.keys((await getMetadata(db, "shop")).meta), ["b"]);
		const log = await logRows();
		assert.deepEqual(await set("people", { a: null, nope: null }), []);
		assert.deepEqual(await logRows(), log);
	});

	test("a call that changes nothing writes nothing", async () => {
		await set("agents", { version: "1" });
		const before = await getMetadata(db, "shop");
		const log = await logRows();
		time += 1000;
		assert.deepEqual(await set("agents", { version: "1" }, HEALTH_CHECK), []);
		assert.deepEqual(await set("agents", {}), []);
		assert.deepEqual(await getMetadata(db, "shop"), before);
		assert.deepEqual(await logRows(), log);
	});

	test("a confirmed change says so in the log, beside a key of that name", async () => {
		await set("agents", { confirmed: "no" }, ANNA, { confirmed: true });
		await set("agents", { confirmed: "yes" }, ANNA, { confirmed: false });
		const [second, first] = await logRows();
		assert.equal(first?.action, "agentmeta.set");
		assert.deepEqual(first?.data, {
			changes: { confirmed: { before: null, after: "no" } },
			confirmed: true,
		});
		assert.deepEqual(second?.data, {
			changes: { confirmed: { before: "no", after: "yes" } },
		});
	});

	test("a value is kept as written, and an empty one is a value", async () => {
		await set("people", { a: "  two\nlines ", b: "" });
		const { meta } = await getMetadata(db, "shop");
		assert.equal(meta.a?.value, "  two\nlines ");
		assert.equal(meta.b?.value, "");
	});

	test("an endpoint that is not there is refused", async () => {
		await assert.rejects(
			setMetadata(db, ctx, ANNA, "nope", "people", { a: "1" }),
			refusal(404, "unknown_endpoint", { id: "nope" }),
		);
		assert.deepEqual(await listMetadata(db), new Map());
		assert.deepEqual(await logRows(), []);
	});
});

describe("the limits", () => {
	const numbered = (n: number, value: string | null = "x", from = 0) =>
		Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${from + i}`, value]));

	test("a key starts with a letter or digit and has up to 64 characters", async () => {
		const good = ["a", "7", "bootTime", "a.b_c-d", "constructor", "x".repeat(64)];
		const changes = Object.fromEntries(good.map((key) => [key, "v"]));
		assert.deepEqual((await set("people", changes)).sort(), [...good].sort());
		const { meta } = await getMetadata(db, "shop");
		assert.deepEqual(Object.keys(meta).sort(), [...good].sort());
	});

	test("any other key is refused, also to remove it", async () => {
		for (const key of ["", "-a", ".a", "_a", "a b", "a/b", "é", "x".repeat(65)]) {
			await refuses({ ok: "1", [key]: "v" }, "bad_key", { field: "meta", key });
			await refuses({ [key]: null }, "bad_key");
		}
		await refuses(JSON.parse(`{ "__proto__": "v" }`), "bad_key");
	});

	test("a value has up to 4000 characters", async () => {
		await refuses({ ok: "1", a: "x".repeat(4001) }, "value_too_long", {
			field: "meta",
			key: "a",
		});
		assert.deepEqual(await set("people", { a: "x".repeat(4000) }), ["a"]);
	});

	test("a level has up to 100 keys, counted after the whole call", async () => {
		await refuses(numbered(101), "too_many_keys", { field: "meta" });

		await set("people", numbered(100));
		await assert.rejects(
			set("people", { k0: "changed", extra: "1" }),
			refusal(400, "too_many_keys"),
		);
		assert.equal((await getMetadata(db, "shop")).meta.k0?.value, "x");
		assert.equal((await logRows()).length, 1);

		// the other level has its own hundred
		assert.equal((await set("agents", numbered(100))).length, 100);
		await assert.rejects(
			set("agents", { extra: "1" }),
			refusal(400, "too_many_keys", { field: "agentMeta" }),
		);
		// a key may take the place of one that goes in the same call
		assert.deepEqual(await set("people", { extra: "1", k0: null }), ["extra", "k0"]);
	});

	test("anything but text or null is refused", async () => {
		for (const value of [7, true, ["a"], { a: 1 }]) {
			await refuses({ a: value }, "bad_value", { field: "meta", key: "a" });
		}
		for (const changes of [null, "text", ["a"], undefined]) {
			await refuses(changes, "bad_value", { field: "meta" });
		}
	});
});

describe("reading", () => {
	test("an endpoint without metadata has two empty sets", async () => {
		assert.deepEqual(await getMetadata(db, "shop"), NONE);
	});

	test("listMetadata has each endpoint that has any, as getMetadata gives it", async () => {
		assert.deepEqual(await listMetadata(db), new Map());
		await upsertEndpoint(db, ctx, ANNA, "api", {});
		await upsertEndpoint(db, ctx, ANNA, "bare", {});
		await set("people", { b: "1", a: "2" });
		await set("agents", { version: "1" });
		await setMetadata(db, ctx, BOT, "api", "agents", { version: "2" });

		const all = await listMetadata(db);
		assert.deepEqual([...all.keys()], ["api", "shop"]);
		assert.deepEqual(all.get("api"), await getMetadata(db, "api"));
		assert.deepEqual(all.get("shop"), await getMetadata(db, "shop"));
		assert.deepEqual(Object.keys(all.get("shop")?.meta ?? {}), ["a", "b"]);
		assert.equal(all.get("shop")?.agentMeta.version?.value, "1");
	});
});

test("deleting the endpoint removes both levels, and no other endpoint's", async () => {
	await upsertEndpoint(db, ctx, ANNA, "api", {});
	await setMetadata(db, ctx, ANNA, "api", "people", { a: "1" });
	await set("people", { a: "1" });
	await set("agents", { version: "1" });
	await deleteEndpoint(db, ctx, ANNA, "shop");
	assert.deepEqual([...(await listMetadata(db)).keys()], ["api"]);

	// an endpoint that takes the id later starts empty
	await upsertEndpoint(db, ctx, ANNA, "shop", {});
	assert.deepEqual(await getMetadata(db, "shop"), NONE);
});

test("a write whose log row fails is not kept", async () => {
	await set("people", { a: "1" });
	const before = await getMetadata(db, "shop");
	await db.exec(
		`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
	);
	await assert.rejects(set("people", { a: null, b: "2" }), /log is full/);
	await assert.rejects(deleteEndpoint(db, ctx, ANNA, "shop"), /log is full/);
	assert.deepEqual(await getMetadata(db, "shop"), before);
});
