/**
 * What keeps the one database file in order: old check results are removed, and copies of
 * the file are kept beside it.
 *
 * @module
 */

import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { type Driver, quoteLiteral, sql } from "@marianmeres/sqlkit";

/** Fixed in width, so that the names sort as the times do. */
const BACKUP_NAME = /^rollcall-\d{8}-\d{6}\.sqlite$/;

/** What a copy is called until it is complete. */
const UNFINISHED = "unfinished.sqlite";

/**
 * Removes the single check results from before a moment. The changes of state are kept.
 *
 * @returns how many it removed.
 */
export async function pruneSamples(db: Driver, beforeIso: string): Promise<number> {
	const { rowCount } = await db.query(sql`delete from sample where at < ${beforeIso}`);
	return rowCount;
}

/**
 * Writes a consistent copy of the database into a directory, which is created when it is not
 * there, and then removes all but the newest `keep` copies. Other files stay as they are.
 *
 * Call it outside a transaction: SQLite refuses it inside one.
 *
 * @returns the path of the copy.
 * @throws when the copy cannot be written, or an old one cannot be removed.
 */
export async function backupDatabase(
	db: Driver,
	dir: string,
	nowMs: number,
	keep: number,
): Promise<string> {
	const name = backupName(nowMs);
	const file = join(dir, name);
	const unfinished = join(dir, UNFINISHED);

	await mkdir(dir, { recursive: true });
	// a process that ended while it wrote one has left it, and SQLite writes over no file
	await rm(unfinished, { force: true });
	try {
		await db.exec(`vacuum into ${quoteLiteral(unfinished)}`);
		await rename(unfinished, file);
	} catch (e) {
		await rm(unfinished, { force: true }).catch(() => {});
		throw e;
	}

	// The new one always stays, also when the clock was set back and others look newer.
	const others = (await backupNames(dir)).filter((other) => other !== name);
	const surplus = Math.max(0, others.length + 1 - keep);
	for (const old of others.slice(0, surplus)) await rm(join(dir, old));
	return file;
}

/**
 * Whether the directory has a copy that is newer than a moment. One from the future does not
 * count: the clock was wrong when it was written, and would hold up the next one for long.
 */
export async function hasBackupAfter(
	dir: string,
	afterMs: number,
	nowMs: number,
): Promise<boolean> {
	const after = backupName(afterMs);
	const now = backupName(nowMs);
	return (await backupNames(dir)).some((name) => name > after && name <= now);
}

/** The copies in the directory, oldest first. None when there is no such directory. */
async function backupNames(dir: string): Promise<string[]> {
	try {
		return (await readdir(dir)).filter((name) => BACKUP_NAME.test(name)).sort();
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw e;
	}
}

/** `rollcall-20260102-030405.sqlite`, in UTC. */
function backupName(time: number): string {
	const [day, clock] = new Date(time).toISOString().slice(0, 19).split("T");
	return `rollcall-${day?.replaceAll("-", "")}-${clock?.replaceAll(":", "")}.sqlite`;
}
