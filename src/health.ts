/**
 * What the checks found: the own state of every checked endpoint, each single result, and
 * each change of state. It is all stored, so a restart goes on where the last run ended.
 *
 * An own state says what the endpoint's own check says. What follows from the endpoints it
 * depends on is for `effectiveHealth` to tell.
 *
 * @module
 */

import { createHash } from "node:crypto";
import {
	type Driver,
	decode,
	decodeRow,
	deleteFrom,
	insert,
	json,
	type Row,
	sql,
	update,
	upsert,
} from "@marianmeres/sqlkit";
import { uuidv7 } from "@marianmeres/uid";
import { HEALTH_CHECK } from "./actor.ts";
import { type AppliedCheck, applyDefaults, getCheck, listChecks } from "./db/checks.ts";
import { appendLog } from "./db/log.ts";
import type { OwnState } from "./graph.ts";

/** What is known about an endpoint that has a check. */
export interface CheckState {
	/** `unknown` until the first pass, or until enough failures in a row. */
	state: Exclude<OwnState, "none">;
	/** Since when it is in that state. */
	since: string;
	/** How many runs have failed in a row, up to now. */
	fails: number;
	/** The newest result, or `null` before the first one. */
	last: Sample | null;
	/** What the newest result flagged, such as `id_mismatch`. */
	flags: string[];
	/** When the next run is due. */
	nextAt: string;
}

/** One result as it is kept. */
export interface Sample {
	at: string;
	ok: boolean;
	/** The HTTP status, or `null` when there was no response. */
	status: number | null;
	ms: number;
	message: string | null;
}

/** An endpoint went from one own state to another. */
export interface HealthChange {
	endpointId: string;
	from: OwnState;
	/** `unknown` when its check was changed, `none` when it was removed. */
	to: OwnState;
	/** Why: the message of the result, for the most part. */
	message: string | null;
}

/** A change as it is kept. */
export type PastChange = Omit<HealthChange, "endpointId"> & { at: string };

/** What a run of a check gives to be recorded. */
export type NewSample = Omit<Sample, "at"> & { flags: string[] };

/** The own state of every endpoint, by id. */
export async function ownStates(db: Driver): Promise<Map<string, OwnState>> {
	const { rows } = await db.query<{ id: string; state: OwnState }>(
		sql`select e.id, case when c.endpoint_id is null then 'none'
				else coalesce(s.state, 'unknown') end as state
			from endpoint e
			left join check_config c on c.endpoint_id = e.id
			left join check_state s on s.endpoint_id = e.id
			order by e.id`,
	);
	return new Map(rows.map(({ id, state }) => [id, state]));
}

/** `null` when nothing is known: there is no check, or it was set a moment ago. */
export async function getCheckState(
	db: Driver,
	endpointId: string,
): Promise<CheckState | null> {
	const { rows } = await db.query(
		sql`select * from check_state where endpoint_id = ${endpointId}`,
	);
	return rows[0] ? toCheckState(rows[0]) : null;
}

/** What is known about every endpoint that has a check, by id. */
export async function listCheckStates(db: Driver): Promise<Map<string, CheckState>> {
	// a check that was just removed can still have its state for a moment
	const { rows } = await db.query(
		sql`select s.* from check_state s
			join check_config c on c.endpoint_id = s.endpoint_id
			order by s.endpoint_id`,
	);
	return new Map(rows.map((row) => [row.endpoint_id as string, toCheckState(row)]));
}

/** The results of an endpoint after a moment, oldest first. */
export async function samplesAfter(
	db: Driver,
	endpointId: string,
	time: number,
): Promise<Sample[]> {
	const { rows } = await db.query<Sample>(
		sql`select at, ok, status, ms, message from sample
			where endpoint_id = ${endpointId} and at > ${iso(time)}
			order by at, rowid`,
	);
	return rows.map((row) => ({ ...row, ok: Boolean(row.ok) }));
}

/** The changes of state of an endpoint after a moment, oldest first. */
export async function changesAfter(
	db: Driver,
	endpointId: string,
	time: number,
): Promise<PastChange[]> {
	const { rows } = await db.query<PastChange>(
		sql`select ${CHANGE_COLUMNS} from health_change
			where endpoint_id = ${endpointId} and at > ${iso(time)}
			order by at, rowid`,
	);
	return rows;
}

/** The last changes of state of an endpoint, newest first. */
export async function newestChanges(
	db: Driver,
	endpointId: string,
	limit: number,
): Promise<PastChange[]> {
	const { rows } = await db.query<PastChange>(
		sql`select ${CHANGE_COLUMNS} from health_change
			where endpoint_id = ${endpointId}
			order by at desc, rowid desc limit ${limit}`,
	);
	return rows;
}

const CHANGE_COLUMNS = sql`at, from_state as "from", to_state as "to", message`;

/** The endpoints whose check is due, the one that waits longest first. */
export async function listDue(db: Driver, time: number): Promise<string[]> {
	const { rows } = await db.query<{ id: string }>(
		sql`select c.endpoint_id as id from check_config c
			left join check_state s on s.endpoint_id = c.endpoint_id
			where s.next_at is null or s.next_at <= ${iso(time)}
			order by s.next_at, c.endpoint_id`,
	);
	return rows.map(({ id }) => id);
}

/**
 * Stores the result of a run, and what it makes of the state: a pass is `up` at once, and
 * `down` takes as many failures in a row as the check says. The next run is due an interval
 * from `time`.
 *
 * Call it inside a transaction, and publish the change after it.
 */
export async function recordResult(
	tx: Driver,
	time: number,
	endpointId: string,
	check: Pick<AppliedCheck, "intervalSec" | "downAfter">,
	{ flags, ...found }: NewSample,
): Promise<{ state: CheckState; change: HealthChange | null }> {
	const at = iso(time);
	const before = (await getCheckState(tx, endpointId)) ?? newState(time);
	const fails = found.ok ? 0 : before.fails + 1;
	const isDown = fails >= check.downAfter;
	const own = found.ok ? "up" : isDown ? "down" : before.state;
	const state: CheckState = {
		state: own,
		since: own === before.state ? before.since : at,
		fails,
		last: { at, ...found },
		flags,
		nextAt: iso(time + check.intervalSec * 1000),
	};
	await saveState(tx, endpointId, state);
	await tx.query(insert("sample", { endpoint_id: endpointId, at, ...found }));
	const change = { endpointId, from: before.state, to: own, message: found.message };
	return { state, change: await recordChange(tx, time, change) };
}

/**
 * Makes the state follow a check that was set, changed or removed. What the check before it
 * found says nothing about the new one, so the state starts again, and a run is due at once.
 * Without a check there is no state. The results and the changes are kept.
 *
 * @returns the change to publish, or `null` when there was no result yet.
 */
export async function restartState(
	db: Driver,
	now: () => number,
	endpointId: string,
): Promise<HealthChange | null> {
	return await db.savepoint(async (tx) => {
		const time = now();
		const from = (await getCheckState(tx, endpointId))?.state ?? "unknown";
		// the check as it is now, which can be newer than the one the caller was told about
		const hasCheck = (await getCheck(tx, endpointId)) !== null;
		if (hasCheck) await saveState(tx, endpointId, newState(time));
		else await tx.query(deleteFrom("check_state", { endpoint_id: endpointId }));
		if (from === "unknown") return null;
		// it is a change like any other: the time from here on is neither up nor down
		return await recordChange(tx, time, {
			endpointId,
			from,
			to: hasCheck ? "unknown" : "none",
			message: `the check was ${hasCheck ? "changed" : "removed"}`,
		});
	});
}

/**
 * Makes the stored states ready for a scheduler that starts. No state changes. A check
 * without one gets it, and a run that is overdue is moved into the interval that begins now,
 * each endpoint's to a place of its own, so that a restart does not ask all of them at once.
 *
 * @param defaults the `probe` part of the options.
 */
export async function prepareStates(
	db: Driver,
	now: () => number,
	defaults: Parameters<typeof applyDefaults>[1],
): Promise<void> {
	await db.savepoint(async (tx) => {
		const time = now();
		const { rows } = await tx.query<{ endpoint_id: string; next_at: string }>(
			sql`select endpoint_id, next_at from check_state`,
		);
		const due = new Map(rows.map((row) => [row.endpoint_id, row.next_at]));
		for (const [id, check] of await listChecks(tx)) {
			const interval = applyDefaults(check, defaults).intervalSec * 1000;
			const nextAt = iso(time + Math.floor(placeOf(id) * interval));
			const before = due.get(id);
			if (before === undefined) {
				await saveState(tx, id, { ...newState(time), nextAt });
			} else if (before <= iso(time) || before > iso(time + interval)) {
				// further away than an interval: the default was longer before the restart
				await tx.query(
					update("check_state", { next_at: nextAt }, { endpoint_id: id }),
				);
			}
		}
	});
}

/** A state before the first result. */
function newState(time: number): CheckState {
	const at = iso(time);
	return { state: "unknown", since: at, fails: 0, last: null, flags: [], nextAt: at };
}

async function saveState(
	db: Driver,
	endpointId: string,
	{ state, since, fails, last, flags, nextAt }: CheckState,
): Promise<void> {
	await db.query(
		upsert(
			"check_state",
			{
				endpoint_id: endpointId,
				state,
				since,
				fails,
				last_at: last?.at ?? null,
				last_ok: last?.ok ?? null,
				last_status: last?.status ?? null,
				last_ms: last?.ms ?? null,
				last_message: last?.message ?? null,
				flags: json(flags),
				next_at: nextAt,
			},
			{ conflict: ["endpoint_id"] },
		),
	);
}

/** Keeps and logs the change, when it is one. */
async function recordChange(
	tx: Driver,
	time: number,
	change: HealthChange,
): Promise<HealthChange | null> {
	const { endpointId, from, to, message } = change;
	if (from === to) return null;
	await tx.query(
		insert("health_change", {
			id: uuidv7(time),
			endpoint_id: endpointId,
			at: iso(time),
			from_state: from,
			to_state: to,
			message,
		}),
	);
	const why = message === null ? "" : `: ${message}`;
	await appendLog(tx, () => time, HEALTH_CHECK, {
		action: "health.changed",
		endpointId,
		summary: `${endpointId} ${WORDS[to]}${why}`,
		data: { from, to, message },
	});
	return change;
}

const WORDS: Record<OwnState, string> = {
	up: "is up",
	down: "is down",
	unknown: "has no result yet",
	none: "is not monitored",
};

function toCheckState(row: Row): CheckState {
	const r = decodeRow(row, { flags: decode.json });
	const last = {
		at: r.last_at as string,
		ok: Boolean(r.last_ok),
		status: r.last_status as number | null,
		ms: r.last_ms as number,
		message: r.last_message as string | null,
	};
	return {
		state: r.state as CheckState["state"],
		since: r.since as string,
		fails: r.fails as number,
		last: r.last_at === null ? null : last,
		flags: r.flags as string[],
		nextAt: r.next_at as string,
	};
}

/** From 0 up to 1, always the same for one id and spread evenly over many. */
function placeOf(id: string): number {
	return createHash("sha256").update(id).digest().readUInt32BE() / 2 ** 32;
}

const iso = (time: number): string => new Date(time).toISOString();
