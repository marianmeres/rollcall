/**
 * Opens the one database rollcall writes to, and brings its schema up to date.
 *
 * @module
 */

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type Driver, isDriver } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import { ConfigError, type ResolvedOptions } from "../options.ts";
import { migrateDatabase } from "./migrations.ts";

/** The database file's name inside `dataDir`. */
export const DATABASE_FILE = "rollcall.sqlite";

export interface OpenedDatabase {
	db: Driver;
	/** Whether rollcall opened the database itself, and so closes it. */
	owned: boolean;
	/** Closes an owned database. Does nothing to one the host supplied. */
	close(): Promise<void>;
}

/**
 * Opens the database the options ask for and runs the migrations: the host's driver
 * (`db`), the file in `dataDir`, or an in-memory database when neither is set.
 *
 * @throws {ConfigError} when `db` is not a SQLite driver.
 */
export async function openDatabase(
	options: Pick<ResolvedOptions, "db" | "dataDir">,
): Promise<OpenedDatabase> {
	if (options.db) {
		const db = assertSqlite(options.db);
		await migrateDatabase(db);
		return { db, owned: false, close: async () => {} };
	}

	const db = await openOwn(options.dataDir);
	try {
		await migrateDatabase(db);
	} catch (e) {
		await db.close();
		throw e;
	}
	return { db, owned: true, close: () => db.close() };
}

async function openOwn(dataDir: string | null): Promise<Driver> {
	if (dataDir === null) return openSqlite();
	await mkdir(dataDir, { recursive: true });
	return openSqlite(join(dataDir, DATABASE_FILE));
}

function assertSqlite(db: Driver): Driver {
	if (!isDriver(db)) throw new ConfigError("must be a SQLite driver", "db");
	if (db.dialect !== "sqlite") {
		throw new ConfigError(`must be a SQLite driver (got "${db.dialect}")`, "db");
	}
	return db;
}
