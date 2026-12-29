import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { Driver } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import { ROLLCALL } from "../src/actor.ts";
import { getEndpoint } from "../src/db/endpoints.ts";
import { appendLog, queryLog } from "../src/db/log.ts";
import { migrateDatabase } from "../src/db/migrations.ts";
import { DATABASE_FILE, openDatabase } from "../src/db/open.ts";
import { ConfigError, resolveOptions } from "../src/options.ts";

const now = () => Date.UTC(2026, 0, 2, 3, 4, 5);

let dir = "";

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "rollcall-db-"));
});

after(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
});

async function schemaOf(db: Driver): Promise<string[]> {
	const { rows } = await db.query<{ name: string }>(
		"select name from sqlite_schema where name not like 'sqlite_%' order by name",
	);
	return rows.map((r) => r.name);
}

const refusesDb = (e: unknown): boolean => {
	assert.ok(e instanceof ConfigError, `expected a ConfigError, got ${String(e)}`);
	assert.equal(e.option, "db");
	return true;
};

describe("openDatabase", () => {
	test("with neither db nor dataDir, opens an in-memory database and migrates it", async () => {
		const { db, owned, close } = await openDatabase(resolveOptions());
		assert.equal(owned, true);
		const schema = await schemaOf(db);
		for (const name of ["log", "log_action", "log_at", "log_endpoint"]) {
			assert.ok(schema.includes(name), `${name} is missing from ${schema}`);
		}
		const { rows } = await db.query<{ file: string }>("pragma database_list");
		assert.equal(rows[0]?.file, "");
		await close();
		await assert.rejects(db.query("select 1"));
	});

	test("a second migration run does nothing", async () => {
		const { db, close } = await openDatabase(resolveOptions());
		await appendLog(db, now, ROLLCALL, { action: "test.one", summary: "one" });
		const schema = await schemaOf(db);
		assert.equal(await migrateDatabase(db), 0);
		assert.deepEqual(await schemaOf(db), schema);
		assert.equal((await queryLog(db)).items.length, 1);
		await close();
	});

	test("a group from before version 1.10.0 is the folder", async () => {
		const own = openSqlite();
		await migrateDatabase(own);
		// as it was then
		await own.exec("alter table endpoint rename column folder to grp");
		await own.query("delete from __migrate__ where version = ?", ["1.10.0"]);
		const at = new Date(now()).toISOString();
		await own.query(
			"insert into endpoint (id, grp, created_at, created_by, updated_at, updated_by) " +
				"values ('shop', 'acme', ?, 'anna', ?, 'anna')",
			[at, at],
		);
		assert.equal(await migrateDatabase(own), 1);
		assert.equal((await getEndpoint(own, "shop"))?.folder, "acme");
		await own.close();
	});

	test("dataDir is created, holds the file, and keeps its rows when reopened", async () => {
		const dataDir = join(dir, "nested", "data");
		const first = await openDatabase(resolveOptions({ dataDir }));
		assert.equal(first.owned, true);
		assert.ok((await stat(join(dataDir, DATABASE_FILE))).isFile());
		await appendLog(first.db, now, ROLLCALL, { action: "test.one", summary: "one" });
		await first.close();

		const second = await openDatabase(resolveOptions({ dataDir }));
		const { items } = await queryLog(second.db);
		assert.deepEqual(
			items.map((e) => e.summary),
			["one"],
		);
		await second.close();
	});

	test("a supplied driver is migrated, used as it is, and never closed", async () => {
		const own = openSqlite();
		const { db, owned, close } = await openDatabase(resolveOptions({ db: own }));
		assert.equal(db, own);
		assert.equal(owned, false);
		assert.ok((await schemaOf(own)).includes("log"));
		await close();
		assert.equal((await own.query("select 1 as n")).rows[0]?.n, 1);
		await own.close();
	});

	test("a driver of another dialect is refused before anything runs on it", async () => {
		// what a Postgres driver looks like to rollcall; any statement on it fails the test
		const touched = () => assert.fail("a statement ran on the refused driver");
		const pg: Driver = {
			dialect: "pg",
			adapter: "pg",
			capabilities: {
				sync: false,
				concurrentWriters: true,
				crossProcessLock: true,
			},
			query: touched,
			exec: touched,
			transaction: touched,
			savepoint: touched,
			exclusive: touched,
			close: touched,
		};
		await assert.rejects(openDatabase(resolveOptions({ db: pg })), refusesDb);
	});

	test("something that is not a driver is refused", async () => {
		const db = { dialect: "sqlite" } as unknown as Driver;
		await assert.rejects(openDatabase(resolveOptions({ db })), refusesDb);
	});

	test("a database upgraded by a newer version is refused", async () => {
		const own = openSqlite();
		await migrateDatabase(own);
		await own.query("insert into __migrate__ (version) values (?)", ["999.0.0"]);
		await assert.rejects(openDatabase(resolveOptions({ db: own })), /999\.0\.0/);
		await own.close();
	});
});
