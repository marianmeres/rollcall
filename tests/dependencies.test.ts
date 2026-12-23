import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import { type Actor, ROLLCALL } from "../src/actor.ts";
import { createBus } from "../src/bus.ts";
import {
	type DeclaredDependency,
	declareDependencies,
	listEdges,
	putDependency,
	removeDependency,
} from "../src/db/dependencies.ts";
import { deleteEndpoint, upsertEndpoint } from "../src/db/endpoints.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { type OpenedDatabase, openDatabase } from "../src/db/open.ts";
import { ApiError } from "../src/errors.ts";
import { resolveOptions } from "../src/options.ts";

const ANNA: Actor = { kind: "user", name: "anna", source: "ui", access: "write" };
const BOB: Actor = { kind: "user", name: "bob", source: "ui", access: "write" };
const BOT: Actor = { kind: "agent", name: "deploy-bot", source: "api", access: "write" };
const CI: Actor = { kind: "agent", name: "ci", source: "api", access: "write" };

const START = Date.UTC(2026, 0, 2, 3, 4, 5);
const AT = "2026-01-02T03:04:05.000Z";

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
	await upsertEndpoint(db, ctx, ANNA, "shop", { url: "https://shop.example.com/app" });
});

afterEach(() => opened.close());

const put = (to: string, required?: boolean, actor: Readonly<Actor> = ANNA) =>
	putDependency(db, ctx, actor, "shop", to, required);

const declare = (list: DeclaredDependency[], actor: Readonly<Actor> = BOT) =>
	declareDependencies(db, ctx, actor, "shop", list);

/** The rows this module wrote, newest first. */
const logRows = async (): Promise<LogEntry[]> =>
	(await queryLog(db, { action: "dependency." })).items;

/** The edges in short: `db! user` is a required one that a person added. */
const edges = async (): Promise<string[]> =>
	(await listEdges(db)).map((e) => `${e.to}${e.required ? "!" : "?"} ${e.source}`);

const refusal =
	(status: number, code: string, details?: unknown) =>
	(e: unknown): boolean => {
		assert.ok(e instanceof ApiError, `expected an ApiError, got ${String(e)}`);
		assert.equal(e.status, status);
		assert.equal(e.code, code);
		if (details !== undefined) assert.deepEqual(e.details, details);
		return true;
	};

describe("putDependency", () => {
	test("adds an edge, required unless said otherwise", async () => {
		const edge = await put("db");
		assert.deepEqual(edge, {
			from: "shop",
			to: "db",
			required: true,
			source: "user",
			createdBy: "anna",
			createdAt: AT,
		});
		const optional = await put("cache", false, BOT);
		assert.equal(optional.required, false);
		assert.equal(optional.source, "agent");
		assert.deepEqual(await listEdges(db), [optional, edge]);

		const [second, first, ...rest] = await logRows();
		assert.equal(rest.length, 0);
		assert.equal(first?.action, "dependency.added");
		assert.equal(first?.endpointId, "shop");
		assert.equal(first?.actor, "anna");
		assert.deepEqual(first?.data, { to: "db", required: true });
		assert.equal(second?.actorKind, "agent");
		assert.deepEqual(second?.data, { to: "cache", required: false });
	});

	test("changes an edge and keeps who added it", async () => {
		const edge = await put("db", true, BOT);
		time += 1000;
		assert.deepEqual(await put("db", false, ANNA), { ...edge, required: false });
		assert.deepEqual(await listEdges(db), [{ ...edge, required: false }]);
		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 1);
		assert.equal(row?.action, "dependency.updated");
		assert.equal(row?.actor, "anna");
		assert.deepEqual(row?.data, {
			to: "db",
			required: { before: true, after: false },
		});
	});

	test("takes who added it from the caller, also for an edge that is there", async () => {
		const add = (required: boolean, source?: "user" | "agent") =>
			putDependency(db, ctx, ANNA, "shop", "db", required, { source });

		assert.equal((await add(true, "agent")).source, "agent");
		assert.equal((await add(false)).source, "agent");
		assert.equal((await add(false, "user")).source, "user");
		await add(false, "user");
		assert.deepEqual(await edges(), ["db? user"]);

		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 2);
		assert.equal(row?.action, "dependency.updated");
		assert.match(row?.summary ?? "", /, as added by a person$/);
		assert.deepEqual(row?.data, {
			to: "db",
			source: { before: "agent", after: "user" },
		});
	});

	test("the same edge again writes nothing, whoever sends it", async () => {
		const edge = await put("db");
		const log = await logRows();
		time += 1000;
		assert.deepEqual(await put("db", true, BOT), edge);
		assert.deepEqual(await listEdges(db), [edge]);
		assert.deepEqual(await logRows(), log);
	});

	test("an endpoint that is not there is refused", async () => {
		await assert.rejects(
			putDependency(db, ctx, ANNA, "nope", "db", true),
			refusal(404, "unknown_endpoint", { id: "nope" }),
		);
		assert.deepEqual(await listEdges(db), []);
	});

	test("required is a boolean", async () => {
		for (const required of ["true", 1, null]) {
			await assert.rejects(
				put("db", required as unknown as boolean),
				refusal(400, "bad_value", { field: "required" }),
			);
		}
		assert.deepEqual(await listEdges(db), []);
	});
});

describe("the target", () => {
	test("an id is trimmed and lower-cased, a URL is trimmed and kept as written", async () => {
		assert.equal((await put(" DB.Main ")).to, "db.main");
		const url = "HTTPS://Api.example.com/V1/?a=1";
		assert.equal((await put(` ${url} `)).to, url);
		assert.deepEqual(await edges(), [`${url}! user`, "db.main! user"]);
	});

	test("anything else is refused", async () => {
		for (const to of [
			"",
			" ",
			"a b",
			"-db",
			"ftp://example.com",
			"localhost:3000",
			undefined,
			7,
			null,
		]) {
			await assert.rejects(put(to as string), refusal(400, "bad_dependency"));
			await assert.rejects(
				declare([{ to: "db" }, { to: to as string }]),
				refusal(400, "bad_dependency"),
			);
		}
		assert.deepEqual(await listEdges(db), []);
		assert.deepEqual(await logRows(), []);
	});

	test("an endpoint cannot depend on itself, by its id or by its URL", async () => {
		for (const to of [
			"shop",
			" Shop ",
			"https://shop.example.com/app",
			"https://SHOP.example.com:443/app/",
		]) {
			await assert.rejects(put(to), refusal(400, "self_dependency"));
			await assert.rejects(
				declare([{ to: "db" }, { to }]),
				refusal(400, "self_dependency"),
			);
		}
		assert.deepEqual(await listEdges(db), []);
		assert.deepEqual(await logRows(), []);
		// another path on the same host is another endpoint
		assert.equal((await put("https://shop.example.com/")).required, true);
	});
});

describe("removeDependency", () => {
	const remove = (to: string, actor: Readonly<Actor> = ANNA) =>
		removeDependency(db, ctx, actor, "shop", to);

	test("removes an edge whoever added it, and the log keeps it", async () => {
		await put("db", false, BOT);
		await put("https://api.example.com/");
		assert.equal(await remove(" DB "), true);
		assert.deepEqual(await edges(), ["https://api.example.com/! user"]);
		const [row] = await logRows();
		assert.equal(row?.action, "dependency.removed");
		assert.equal(row?.endpointId, "shop");
		assert.equal(row?.actor, "anna");
		assert.deepEqual(row?.data, { to: "db", required: false, source: "agent" });
		assert.equal(await remove("https://api.example.com/", BOT), true);
		assert.deepEqual(await listEdges(db), []);
	});

	test("an edge that is not there gives false and no log row", async () => {
		assert.equal(await remove("db"), false);
		assert.equal(await removeDependency(db, ctx, ANNA, "nope", "db"), false);
		assert.deepEqual(await logRows(), []);
	});
});

describe("declareDependencies", () => {
	test("an agent's list replaces the agents' edges and leaves the people's", async () => {
		await put("host", true, ANNA);
		await put("old", true, CI);
		await put("db", true, BOT);
		time += 1000;
		assert.deepEqual(
			await declare([{ to: "db" }, { to: "cache", required: false }]),
			{
				added: ["cache"],
				removed: ["old"],
			},
		);
		assert.deepEqual(await edges(), ["cache? agent", "db! agent", "host! user"]);
		// an edge that stays is the one it was
		const kept = (await listEdges(db)).find((e) => e.to === "db");
		assert.equal(kept?.createdAt, AT);

		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 3);
		assert.equal(row?.action, "dependency.declared");
		assert.equal(row?.endpointId, "shop");
		assert.equal(row?.actor, "deploy-bot");
		assert.deepEqual(row?.data, {
			before: [
				{ to: "db", required: true },
				{ to: "old", required: true },
			],
			after: [
				{ to: "cache", required: false },
				{ to: "db", required: true },
			],
		});
	});

	test("a person's list replaces the people's edges and leaves the agents'", async () => {
		await put("host", true, BOT);
		await put("old", true, BOB);
		await put("db", true, ANNA);
		assert.deepEqual(await declare([{ to: "db" }, { to: "cache" }], ANNA), {
			added: ["cache"],
			removed: ["old"],
		});
		assert.deepEqual(await edges(), ["cache! user", "db! user", "host! agent"]);
	});

	test("an edge the other kind added stays theirs, as it is", async () => {
		const edge = await put("db", false, ANNA);
		const log = await logRows();
		assert.deepEqual(await declare([{ to: "DB", required: true }]), {
			added: [],
			removed: [],
		});
		assert.deepEqual(await listEdges(db), [edge]);
		assert.deepEqual(await logRows(), log);
		// and it stays when the next list no longer has it
		await declare([{ to: "cache" }]);
		await declare([]);
		assert.deepEqual(await listEdges(db), [edge]);
	});

	test("a list that changes only whether an edge is required is logged", async () => {
		await declare([{ to: "db" }]);
		assert.deepEqual(await declare([{ to: "db", required: false }]), {
			added: [],
			removed: [],
		});
		assert.deepEqual(await edges(), ["db? agent"]);
		assert.deepEqual((await logRows())[0]?.data, {
			before: [{ to: "db", required: true }],
			after: [{ to: "db", required: false }],
		});
	});

	test("the same list again writes nothing", async () => {
		const list = [{ to: "db" }, { to: "https://api.example.com" }];
		await declare(list);
		const [before, log] = [await listEdges(db), await logRows()];
		time += 1000;
		assert.deepEqual(await declare(list, CI), { added: [], removed: [] });
		assert.deepEqual(await listEdges(db), before);
		assert.deepEqual(await logRows(), log);
	});

	test("of a target that is there twice, the last entry counts", async () => {
		const list = [{ to: "db" }, { to: " DB ", required: false }];
		assert.deepEqual(await declare(list), { added: ["db"], removed: [] });
		assert.deepEqual(await edges(), ["db? agent"]);
	});

	test("it is one endpoint's list", async () => {
		await upsertEndpoint(db, ctx, ANNA, "api", {});
		const other = await putDependency(db, ctx, BOT, "api", "db", true);
		await declare([{ to: "db" }]);
		await declare([]);
		assert.deepEqual(await listEdges(db), [other]);
	});

	test("a list that cannot be used is refused whole", async () => {
		await declare([{ to: "db" }]);
		const log = await logRows();
		const bad: [unknown, string][] = [
			["db", "bad_value"],
			[null, "bad_value"],
			[["db"], "bad_dependency"],
			[[null], "bad_dependency"],
			[[{ to: "cache" }, { to: "api", required: "yes" }], "bad_value"],
		];
		for (const [list, code] of bad) {
			await assert.rejects(
				declare(list as DeclaredDependency[]),
				refusal(400, code),
			);
		}
		await assert.rejects(
			declareDependencies(db, ctx, BOT, "nope", [{ to: "db" }]),
			refusal(404, "unknown_endpoint"),
		);
		assert.deepEqual(await edges(), ["db! agent"]);
		assert.deepEqual(await logRows(), log);
	});
});

test("rollcall itself adds no edge", async () => {
	await assert.rejects(declare([], ROLLCALL), refusal(403, "system_actor"));
	await assert.rejects(put("db", true, ROLLCALL), refusal(403, "system_actor"));
	assert.deepEqual(await listEdges(db), []);
});

test("deleting an endpoint removes the edges it has and keeps those that point at it", async () => {
	await upsertEndpoint(db, ctx, ANNA, "api", {});
	const byId = await putDependency(db, ctx, ANNA, "api", "shop", true);
	const byUrl = await putDependency(
		db,
		ctx,
		BOT,
		"api",
		"https://shop.example.com/app",
		false,
	);
	await put("db", true, ANNA);
	await put("cache", true, BOT);
	assert.equal(await deleteEndpoint(db, ctx, ANNA, "shop"), true);
	assert.deepEqual(await listEdges(db), [byUrl, byId]);
});

test("a write whose log row fails is not kept", async () => {
	const edge = await put("db", true, BOT);
	await db.exec(
		`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
	);
	await assert.rejects(put("cache"), /log is full/);
	await assert.rejects(put("db", false), /log is full/);
	await assert.rejects(removeDependency(db, ctx, ANNA, "shop", "db"), /log is full/);
	await assert.rejects(declare([{ to: "cache" }]), /log is full/);
	await assert.rejects(deleteEndpoint(db, ctx, ANNA, "shop"), /log is full/);
	assert.deepEqual(await listEdges(db), [edge]);
});
