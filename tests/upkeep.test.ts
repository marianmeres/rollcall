// The database's own upkeep, on real files in a temporary directory. The clock and the timers
// are the test's, so nothing here waits an hour.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { type Driver, insert } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import { listEndpoints, upsertEndpoint } from "../src/db/endpoints.ts";
import { queryLog } from "../src/db/log.ts";
import { hasBackupAfter } from "../src/db/maintenance.ts";
import type { RollcallOptions, Timers } from "../src/options.ts";
import { BACKUP_DIR, createUpkeep, type Upkeep } from "../src/upkeep.ts";
import { type LogLine, makeApp, START, type TestApp } from "./helpers.ts";

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Not the defaults of the options, so that a number written into the code would be found. */
const BACKUP = { everyHours: 5, keep: 3 };
const RETENTION = { sampleDays: 10 };

/** The backup made at the start of the clock, 2026-01-02 03:04:05 UTC. */
const FIRST = "rollcall-20260102-030405.sqlite";

interface FakeTimer {
	fn: () => void;
	ms: number;
	unrefs: number;
}

interface Instance extends TestApp {
	upkeep: Upkeep;
	/** The timers that are set and have not run. */
	waiting: Set<FakeTimer>;
}

/** Of all tests, and of the one that runs. */
let root = "";
let dataDir = "";
let open: Instance[] = [];

before(async () => {
	root = await mkdtemp(join(tmpdir(), "rollcall-upkeep-"));
});

after(() => rm(root, { recursive: true, force: true }));

beforeEach(async () => {
	dataDir = await mkdtemp(join(root, "data-"));
});

afterEach(async () => {
	for (const t of open) await t.rollcall.close();
	open = [];
});

/** An app that is not started, with an upkeep of its own: only that sets timers. */
async function make(options: RollcallOptions = { dataDir }): Promise<Instance> {
	const waiting = new Set<FakeTimer>();
	const timers: Timers = {
		setTimeout(fn, ms) {
			const timer = { fn, ms, unrefs: 0, unref: () => void timer.unrefs++ };
			waiting.add(timer);
			return timer;
		},
		clearTimeout: (timer) => void waiting.delete(timer as FakeTimer),
	};
	const app = await makeApp({
		backup: BACKUP,
		retention: RETENTION,
		timers,
		...options,
	});
	const t = { ...app, upkeep: createUpkeep(app.ctx), waiting };
	open.push(t);
	return t;
}

async function addEndpoints(t: TestApp, ...ids: string[]): Promise<void> {
	for (const id of ids) await upsertEndpoint(t.ctx.db, t.ctx, JANA, id, {});
}

/** Everything in the backups' directory, by name. */
const files = async (): Promise<string[]> =>
	(await readdir(join(dataDir, BACKUP_DIR))).sort();

async function endpointsIn(file: string): Promise<string[]> {
	const db = openSqlite(join(dataDir, BACKUP_DIR, file));
	try {
		return (await listEndpoints(db)).map(({ id }) => id);
	} finally {
		await db.close();
	}
}

const linesOf = (t: TestApp, level: LogLine["level"]): string[] =>
	t.logs.filter((line) => line.level === level).map(({ args }) => String(args[0]));

const failures = async (t: TestApp) =>
	(await queryLog(t.ctx.db, { action: "backup.failed" })).items;

describe("a backup", () => {
	test("is a database with what this one held, and can be made while it is in use", async () => {
		const t = await make();
		await addEndpoints(t, "one", "two", "three");
		const logged = (await queryLog(t.ctx.db)).items.length;

		// a write and a read are under way
		await Promise.all([
			addEndpoints(t, "four"),
			t.upkeep.run(),
			listEndpoints(t.ctx.db),
		]);
		await addEndpoints(t, "five");

		assert.deepEqual(await files(), [FIRST]);
		const held = await endpointsIn(FIRST);
		assert.deepEqual(
			held.filter((id) => id !== "four"),
			["one", "three", "two"],
		);
		assert.equal((await listEndpoints(t.ctx.db)).length, 5);

		// it is told to the logger, and is no row of the log
		const written = join(dataDir, BACKUP_DIR, FIRST);
		assert.deepEqual(linesOf(t, "log"), [`backup written: ${written}`]);
		assert.deepEqual(linesOf(t, "error"), []);
		assert.equal((await queryLog(t.ctx.db)).items.length, logged + 2);
	});

	test("opens as the database of another rollcall", async () => {
		const t = await make();
		await addEndpoints(t, "one", "two");
		await t.upkeep.run();

		const db = openSqlite(join(dataDir, BACKUP_DIR, FIRST));
		const restored = await make({ db });
		const count = async ({ ctx }: TestApp) => (await listEndpoints(ctx.db)).length;
		assert.equal(await count(restored), await count(t));
		await restored.rollcall.close();
		await db.close();
	});

	test("goes into a directory with a quote in its name", async () => {
		dataDir = join(dataDir, "jana's '' data");
		const t = await make();
		await addEndpoints(t, "one");
		await t.upkeep.run();
		assert.deepEqual(await files(), [FIRST]);
		assert.deepEqual(await endpointsIn(FIRST), ["one"]);
	});

	test("is not made again inside the interval, also not after a restart", async () => {
		const first = await make();
		await first.upkeep.run();
		await first.upkeep.run();
		first.clock.advance(5 * HOUR - SECOND);
		await first.upkeep.run();
		assert.deepEqual(await files(), [FIRST]);
		await first.rollcall.close();

		const second = await make();
		second.clock.advance(5 * HOUR - SECOND);
		await second.upkeep.run();
		assert.deepEqual(await files(), [FIRST]);

		second.clock.advance(SECOND);
		await second.upkeep.run();
		assert.deepEqual(await files(), [FIRST, "rollcall-20260102-080405.sqlite"]);
	});

	test("stays with the newest others, and files of another name are left alone", async () => {
		const others = [
			"notes.txt",
			"rollcall-20200101-000000.sqlite.gz",
			"rollcall-before-upgrade.sqlite",
			"my-rollcall-20200101-000000.sqlite",
		];
		await mkdir(join(dataDir, BACKUP_DIR));
		for (const name of others) await writeFile(join(dataDir, BACKUP_DIR, name), "x");

		const t = await make();
		const backups = async () =>
			(await files()).filter((name) => !others.includes(name));
		const counts: number[] = [];
		for (let i = 0; i < 5; i++) {
			await addEndpoints(t, `endpoint-${i}`);
			await t.upkeep.run();
			counts.push((await backups()).length);
			t.clock.advance(5 * HOUR);
		}

		assert.deepEqual(counts, [1, 2, 3, 3, 3]);
		assert.deepEqual(await backups(), [
			"rollcall-20260102-130405.sqlite",
			"rollcall-20260102-180405.sqlite",
			"rollcall-20260102-230405.sqlite",
		]);
		assert.equal((await endpointsIn("rollcall-20260102-230405.sqlite")).length, 5);
		for (const name of others) assert.ok((await files()).includes(name), name);
	});

	test("is made and kept when one from the future is there", async () => {
		const future = "rollcall-20310101-000000.sqlite";
		await mkdir(join(dataDir, BACKUP_DIR));
		await writeFile(join(dataDir, BACKUP_DIR, future), "x");

		const t = await make({ dataDir, backup: { everyHours: 5, keep: 1 } });
		await t.upkeep.run();
		assert.deepEqual(await files(), [FIRST]);
	});

	test("replaces what an interrupted one left behind", async () => {
		await mkdir(join(dataDir, BACKUP_DIR));
		await writeFile(join(dataDir, BACKUP_DIR, "unfinished.sqlite"), "half a copy");
		const t = await make();
		await addEndpoints(t, "one");
		await t.upkeep.run();
		assert.deepEqual(await files(), [FIRST]);
		assert.deepEqual(await endpointsIn(FIRST), ["one"]);
	});

	test("is due by its name and not by the time of the file", async () => {
		const dir = join(dataDir, BACKUP_DIR);
		assert.equal(await hasBackupAfter(dir, 0, START), false);
		await mkdir(dir);
		await writeFile(join(dir, FIRST), "x");
		assert.equal(await hasBackupAfter(dir, START - SECOND, START), true);
		assert.equal(await hasBackupAfter(dir, START, START + HOUR), false);
		assert.equal(await hasBackupAfter(dir, 0, START - SECOND), false);
	});
});

describe("there is no backup", () => {
	/** An upkeep that has nothing to do leaves no trace. */
	async function runsWithoutOne(options: RollcallOptions): Promise<void> {
		const t = await make(options);
		await t.upkeep.run();
		t.clock.advance(30 * DAY);
		await t.upkeep.run();
		assert.deepEqual(t.logs, []);
		assert.deepEqual(await failures(t), []);
		const names = await readdir(dataDir);
		assert.ok(!names.includes(BACKUP_DIR), String(names));
	}

	test("of an in-memory database", () => runsWithoutOne({}));

	test("of a database the host supplied", async () => {
		const db: Driver = openSqlite(join(dataDir, "host.sqlite"));
		await runsWithoutOne({ db });
		await db.close();
	});

	test("when it is switched off", () => runsWithoutOne({ dataDir, backup: false }));
});

describe("a backup that fails", () => {
	test("in an unwritable directory is logged, and tried again by the next run", {
		skip: process.getuid?.() === 0 && "nothing is unwritable for root",
	}, async () => {
		const t = await make();
		const dir = join(dataDir, BACKUP_DIR);
		await mkdir(dir);
		await chmod(dir, 0o500);
		try {
			await t.upkeep.run();
		} finally {
			await chmod(dir, 0o700);
		}

		const [row, ...more] = await failures(t);
		assert.ok(row);
		assert.deepEqual(more, []);
		const { actorKind, actor, source, endpointId, summary, data } = row;
		assert.deepEqual(
			{ actorKind, actor, source, endpointId },
			{
				actorKind: "system",
				actor: "rollcall",
				source: "system",
				endpointId: null,
			},
		);
		assert.match(summary, /^Backup failed: unable to open database/);
		assert.deepEqual(data, { error: summary.replace("Backup failed: ", "") });
		assert.deepEqual(linesOf(t, "error"), ["the backup failed"]);
		assert.deepEqual(linesOf(t, "log"), []);
		assert.deepEqual(await files(), []);

		t.clock.advance(HOUR);
		await t.upkeep.run();
		assert.deepEqual(await files(), ["rollcall-20260102-040405.sqlite"]);
		assert.equal((await failures(t)).length, 1);
	});

	test("for want of a directory is logged too", async () => {
		const t = await make();
		await writeFile(join(dataDir, BACKUP_DIR), "a file where the directory would be");
		await t.upkeep.run();
		assert.equal((await failures(t)).length, 1);
		assert.deepEqual(linesOf(t, "error"), ["the backup failed"]);
	});

	test("does not throw either when the log takes no row", async () => {
		const t = await make();
		await writeFile(join(dataDir, BACKUP_DIR), "a file where the directory would be");
		await t.ctx.db.exec("drop table log");
		await t.upkeep.run();
		assert.deepEqual(linesOf(t, "error"), [
			"the backup failed",
			"the failed backup could not be logged",
		]);
	});
});

describe("check results", () => {
	const at = (ms: number): string => new Date(START + ms).toISOString();

	async function addResult(db: Driver, ms: number): Promise<void> {
		const row = { endpoint_id: "one", at: at(ms) };
		await db.query(insert("sample", { ...row, ok: true, status: 200, ms: 12 }));
		await db.query(
			insert("health_change", {
				...row,
				id: `change ${ms}`,
				from_state: "down",
				to_state: "up",
			}),
		);
	}

	const timesIn = async (db: Driver, table: "sample" | "health_change") => {
		const text = `select at from ${table} order by at`;
		return (await db.query<{ at: string }>(text)).rows.map((row) => row.at);
	};

	const AGES = [-400 * DAY, -10 * DAY - 1, -10 * DAY, -9 * DAY, 0];

	test("go when they are older than the limit; changes of state stay", async () => {
		// it needs no directory
		const t = await make({});
		const { db } = t.ctx;
		for (const ms of AGES) await addResult(db, ms);

		await t.upkeep.run();
		assert.deepEqual(await timesIn(db, "sample"), AGES.slice(2).map(at));
		assert.deepEqual(await timesIn(db, "health_change"), AGES.map(at));

		t.clock.advance(9 * DAY);
		await t.upkeep.run();
		assert.deepEqual(await timesIn(db, "sample"), [at(0)]);
		assert.deepEqual(await timesIn(db, "health_change"), AGES.map(at));
		assert.deepEqual(linesOf(t, "error"), []);
	});

	test("all stay under a limit longer than there are dates", async () => {
		const t = await make({ retention: { sampleDays: 1e12 } });
		for (const ms of AGES) await addResult(t.ctx.db, ms);
		await t.upkeep.run();
		assert.deepEqual(await timesIn(t.ctx.db, "sample"), AGES.map(at));
		assert.deepEqual(linesOf(t, "error"), []);
	});

	test("that cannot be removed hold up no backup", async () => {
		const t = await make();
		await t.ctx.db.exec("drop table sample");
		await t.upkeep.run();
		const errors = linesOf(t, "error");
		assert.deepEqual(errors, ["the old check results could not be removed"]);
		assert.deepEqual(await files(), [FIRST]);
	});
});

describe("the timer", () => {
	/** Lets the time of the one timer pass, and waits for the run it starts. */
	async function pass(t: Instance): Promise<number> {
		const [timer, ...more] = t.waiting;
		assert.ok(timer);
		assert.deepEqual(more, []);
		assert.equal(timer.unrefs, 1);
		t.waiting.delete(timer);
		t.clock.advance(timer.ms);
		timer.fn();
		// the same run, or one that finds nothing to do
		await t.upkeep.run();
		return timer.ms;
	}

	test("runs it a minute after the start, and then every hour", async () => {
		const t = await make();
		assert.equal(t.waiting.size, 0);
		t.upkeep.start();
		t.upkeep.start();
		assert.equal(t.waiting.size, 1);

		const waits: number[] = [];
		for (let i = 0; i < 7; i++) waits.push(await pass(t));
		assert.deepEqual(waits, [MINUTE, ...Array(6).fill(HOUR)]);
		assert.deepEqual(await files(), [
			"rollcall-20260102-030505.sqlite",
			"rollcall-20260102-080505.sqlite",
		]);
	});

	test("is gone after a stop, which waits for the run that is out", async () => {
		const t = await make();
		t.upkeep.start();
		const run = t.upkeep.run();
		await t.upkeep.stop();
		assert.deepEqual(await files(), [FIRST]);
		await run;

		assert.equal(t.waiting.size, 0);
		t.upkeep.start();
		assert.equal(t.waiting.size, 0);
		t.clock.advance(DAY);
		await t.upkeep.run();
		assert.deepEqual(await files(), [FIRST]);
	});

	test("is set by an app that starts, and by none that does not", async () => {
		const t = await make();
		await addEndpoints(t, "one");
		assert.equal(t.waiting.size, 0);
		t.rollcall.start();
		t.clock.advance(MINUTE);
		for (const timer of [...t.waiting]) {
			if (timer.ms !== MINUTE) continue;
			t.waiting.delete(timer);
			timer.fn();
		}
		// closing waits for the backup before it closes the database
		await t.rollcall.close();
		assert.deepEqual(await files(), ["rollcall-20260102-030505.sqlite"]);
		assert.equal(t.waiting.size, 0);
		assert.deepEqual(linesOf(t, "error"), []);
	});
});
