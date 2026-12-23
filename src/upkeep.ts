/**
 * What rollcall does for its own database now and then: it removes the check results that
 * are past their time, and writes a backup when one is due.
 *
 * @module
 */

import { join } from "node:path";
import { ROLLCALL } from "./actor.ts";
import type { AppContext } from "./context.ts";
import { appendLog } from "./db/log.ts";
import { backupDatabase, hasBackupAfter, pruneSamples } from "./db/maintenance.ts";
import { oneLine } from "./text.ts";
import type { TimerHandle } from "./time.ts";

export interface Upkeep {
	/** Runs a minute from now, and then every hour. */
	start(): void;
	/** Runs no more, and waits for the run that is out. */
	stop(): Promise<void>;
	/**
	 * Does at once what is due. A call during a run waits for that run.
	 *
	 * @returns when it is done. What fails is logged, and the next run tries it again.
	 */
	run(): Promise<void>;
}

/** The backups' directory inside `dataDir`. */
export const BACKUP_DIR = "backups";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function createUpkeep(
	ctx: Pick<AppContext, "db" | "options" | "now" | "logger">,
): Upkeep {
	const { db, options, now, logger } = ctx;
	const { timers, dataDir, backup, retention } = options;

	let running: Promise<void> | null = null;
	let timer: TimerHandle = null;
	let stopped = false;

	function run(): Promise<void> {
		if (stopped) return running ?? Promise.resolve();
		running ??= work().finally(() => {
			running = null;
		});
		return running;
	}

	async function work(): Promise<void> {
		const time = now();
		try {
			const before = ago(time, retention.sampleDays * DAY_MS);
			await pruneSamples(db, new Date(before).toISOString());
		} catch (e) {
			logger.error("the old check results could not be removed", e);
		}
		// without a directory the database is in memory, or the host's to look after
		if (dataDir === null || backup === false) return;
		try {
			const dir = join(dataDir, BACKUP_DIR);
			const after = ago(time, backup.everyHours * HOUR_MS);
			if (await hasBackupAfter(dir, after, time)) return;
			const file = await backupDatabase(db, dir, time, backup.keep);
			logger.log(`backup written: ${file}`);
		} catch (e) {
			await reportFailure(e);
		}
	}

	async function reportFailure(e: unknown): Promise<void> {
		logger.error("the backup failed", e);
		const error = oneLine(e instanceof Error ? e.message : String(e));
		try {
			await appendLog(db, now, ROLLCALL, {
				action: "backup.failed",
				summary: `Backup failed: ${error}`,
				data: { error },
			});
		} catch (e) {
			// a full disk, for one, takes no row either
			logger.error("the failed backup could not be logged", e);
		}
	}

	function arm(ms: number): void {
		timer = timers.setTimeout(() => {
			arm(HOUR_MS);
			void run();
		}, ms);
		// the upkeep alone is no reason for the process to go on
		(timer as { unref?: () => void } | null)?.unref?.();
	}

	return {
		start() {
			if (timer === null && !stopped) arm(MINUTE_MS);
		},

		async stop() {
			stopped = true;
			if (timer !== null) timers.clearTimeout(timer);
			await running;
		},

		run,
	};
}

/** A length of time before a moment, but no earlier than 1970: a limit can be any number. */
const ago = (time: number, ms: number): number => Math.max(0, time - ms);
