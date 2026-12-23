/**
 * The freezes: "someone is presenting on this, do not touch it", from one moment to another.
 *
 * An agent may make a freeze larger and never smaller. That rule is kept here, not only in
 * the routes, so that no caller can go around it.
 *
 * @module
 */

import {
	type Driver,
	decode,
	decodeRow,
	deleteFrom,
	inList,
	insert,
	type Row,
	type Sql,
	sql,
	update,
} from "@marianmeres/sqlkit";
import { uuidv7 } from "@marianmeres/uid";
import type { Actor } from "../actor.ts";
import type { Bus } from "../bus.ts";
import { type ApiError, conflict, forbidden, invalid, notFound } from "../errors.ts";
import { phase } from "../freeze-state.ts";
import { diffFields } from "./diff.ts";
import { appendLog } from "./log.ts";

export interface Freeze {
	id: string;
	/** The listed endpoints, by id. Empty when all of them were deleted since. */
	endpoints: string[];
	/** An ISO string in UTC, as every time here. */
	from: string;
	to: string;
	forWhom: string | null;
	reason: string | null;
	createdAt: string;
	/** The actor's name, as in `endedBy`. */
	createdBy: string;
	createdByKind: Actor["kind"];
	/** When a person ended or cancelled it. `null` on one that ran to its end. */
	endedAt: string | null;
	endedBy: string | null;
}

/** The fields a write can set, in the order they are logged. */
const FIELDS = ["endpoints", "from", "to", "forWhom", "reason"] as const;

type Fields = Pick<Freeze, (typeof FIELDS)[number]>;

export interface NewFreeze {
	endpoints: string[];
	/** An ISO date-time with an offset or `Z`, as `to`. Now, when it is left out. */
	from?: string;
	to: string;
	forWhom?: string | null;
	reason?: string | null;
}

/** Only the fields that are there change. `endpoints` is the whole new list. */
export type FreezePatch = Partial<NewFreeze>;

/** What a write needs besides the database. The app's context is one. */
export interface FreezeContext {
	now: () => number;
	/**
	 * Gets `freeze.changed` once the write is done. A caller with a transaction of its own
	 * passes a bus that holds the events back until that has committed.
	 */
	bus: Pick<Bus, "publish">;
}

const MAX_LENGTH = { forWhom: 200, reason: 1000 } as const;

/** The date, the time to the minute or finer, and the offset. */
const DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Creates a freeze. Its start may be in the past, its end may not.
 *
 * @param opts.id the id it has in another instance: a UUID that no freeze here has.
 * @throws {ApiError} `bad_time`, `unknown_endpoint` with the `missing` ids, `bad_value`,
 *   `value_too_long`, `unknown_field`.
 */
export async function createFreeze(
	db: Driver,
	ctx: FreezeContext,
	actor: Readonly<Actor>,
	input: NewFreeze,
	opts: { id?: string } = {},
): Promise<Freeze> {
	const sent = checkFields(input);
	const { endpoints, to, forWhom = null, reason = null } = sent;
	if (endpoints === undefined) throw noEndpoints();
	if (to === undefined) throw badTime("to");

	const freeze = await db.savepoint(async (tx) => {
		const time = ctx.now();
		const at = new Date(time).toISOString();
		const from = sent.from ?? at;
		const freeze: Freeze = {
			id: opts.id ?? uuidv7(time),
			endpoints,
			from,
			to,
			forWhom,
			reason,
			createdAt: at,
			createdBy: actor.name,
			createdByKind: actor.kind,
			endedAt: null,
			endedBy: null,
		};
		assertOrder(freeze);
		if (to <= at) {
			throw invalid("bad_time", "The end of a new freeze must be in the future", {
				field: "to",
			});
		}
		await assertEndpointsExist(tx, endpoints);

		await tx.query(
			insert("freeze", {
				id: freeze.id,
				...toColumns(freeze),
				created_at: freeze.createdAt,
				created_by_kind: freeze.createdByKind,
				created_by: freeze.createdBy,
			}),
		);
		await insertEndpoints(tx, freeze);
		await appendLog(tx, () => time, actor, {
			action: "freeze.created",
			endpointId: onlyEndpoint(freeze),
			summary: `Froze ${names(freeze)} ${span(freeze, at)}`,
			data: { id: freeze.id, endpoints, from, to, forWhom, reason },
		});
		return freeze;
	});
	ctx.bus.publish("freeze.changed", { change: "created", freeze });
	return freeze;
}

/**
 * Changes the fields the patch has. One that changes nothing writes and publishes nothing.
 *
 * What makes the freeze smaller is for a person only: an earlier end, a later start, an
 * endpoint fewer.
 *
 * @returns the freeze as it is now.
 * @throws {ApiError} as `createFreeze` does, and `unknown_freeze`, `freeze_ended`,
 *   `person_only`.
 */
export async function updateFreeze(
	db: Driver,
	ctx: FreezeContext,
	actor: Readonly<Actor>,
	id: string,
	patch: FreezePatch,
): Promise<Freeze> {
	const sent = checkFields(patch);

	const { freeze, changed } = await db.savepoint(async (tx) => {
		const time = ctx.now();
		const at = new Date(time).toISOString();
		const before = await requireOpenFreeze(tx, id, at);
		const freeze: Freeze = { ...before, ...sent };
		const changes = diffFields(before, freeze, FIELDS);
		const changed = FIELDS.filter((field) => field in changes);
		if (changed.length === 0) return { freeze: before, changed };

		if (actor.kind !== "user") assertNotSmaller(before, freeze);
		assertOrder(freeze);
		if (changes.endpoints) await assertEndpointsExist(tx, freeze.endpoints);

		await tx.query(update("freeze", toColumns(freeze), { id }));
		if (changes.endpoints) {
			await tx.query(deleteFrom("freeze_endpoint", { freeze_id: id }));
			await insertEndpoints(tx, freeze);
		}
		await appendLog(tx, () => time, actor, {
			action: "freeze.updated",
			endpointId: onlyEndpoint(freeze),
			summary:
				`Changed the freeze of ${names(freeze)}: ${changed.join(", ")}; ` +
				`now ${span(freeze, at)}`,
			data: { id, ...changes },
		});
		return { freeze, changed };
	});
	if (changed.length > 0) {
		ctx.bus.publish("freeze.changed", { change: "updated", freeze });
	}
	return freeze;
}

/**
 * Ends a freeze now. One that has not started is cancelled by it. Only a person may.
 *
 * @returns the freeze as it is now.
 * @throws {ApiError} `person_only`, `unknown_freeze`, `freeze_ended`.
 */
export async function endFreeze(
	db: Driver,
	ctx: FreezeContext,
	actor: Readonly<Actor>,
	id: string,
): Promise<Freeze> {
	if (actor.kind !== "user") throw personOnly("end or cancel a freeze");

	const freeze = await db.savepoint(async (tx) => {
		const time = ctx.now();
		const at = new Date(time).toISOString();
		const before = await requireOpenFreeze(tx, id, at);
		const cancelled = phase(before, at) === "upcoming";
		const freeze: Freeze = { ...before, endedAt: at, endedBy: actor.name };
		await tx.query(update("freeze", { ended_at: at, ended_by: actor.name }, { id }));
		await appendLog(tx, () => time, actor, {
			action: "freeze.ended",
			endpointId: onlyEndpoint(freeze),
			summary: cancelled
				? `Cancelled the freeze of ${names(freeze)} before it started`
				: `Ended the freeze of ${names(freeze)}`,
			data: {
				id,
				endpoints: freeze.endpoints,
				from: freeze.from,
				to: freeze.to,
				cancelled,
			},
		});
		return freeze;
	});
	ctx.bus.publish("freeze.changed", { change: "ended", freeze });
	return freeze;
}

/** Every freeze, also the past ones, by its start. */
export async function listFreezes(db: Driver): Promise<Freeze[]> {
	const { rows } = await db.query(
		sql`${SELECT} order by freeze.starts_at, freeze.created_at, freeze.id`,
	);
	return rows.map(toFreeze);
}

/**
 * The freezes whose start has come since the last call, each one once, by their start. It
 * keeps that they were taken, so a freeze that is over by now or was cancelled is among them
 * too.
 */
export async function takeStarted(db: Driver, at: string): Promise<Freeze[]> {
	const isNew = sql`start_notified = 0 and starts_at <= ${at}`;
	return await db.savepoint(async (tx) => {
		const { rows } = await tx.query(
			sql`${SELECT} where ${isNew} order by starts_at, created_at, id`,
		);
		if (rows.length > 0) {
			await tx.query(sql`update freeze set start_notified = 1 where ${isNew}`);
		}
		return rows.map(toFreeze);
	});
}

const SELECT: Sql = sql`select freeze.*, (
		select json_group_array(endpoint_id order by endpoint_id)
		from freeze_endpoint where freeze_id = freeze.id
	) as endpoints from freeze`;

/** The freeze, for a write to it. What is over stays as it was. */
async function requireOpenFreeze(db: Driver, id: string, at: string): Promise<Freeze> {
	const { rows } = await db.query(sql`${SELECT} where freeze.id = ${id}`);
	if (!rows[0]) throw notFound("unknown_freeze", `There is no freeze ${id}`, { id });
	const freeze = toFreeze(rows[0]);
	if (phase(freeze, at) === "past") {
		throw conflict("freeze_ended", "The freeze has ended and cannot be changed", {
			id,
		});
	}
	return freeze;
}

async function insertEndpoints(db: Driver, { id, endpoints }: Freeze): Promise<void> {
	await db.query(
		insert(
			"freeze_endpoint",
			endpoints.map((endpoint) => ({ freeze_id: id, endpoint_id: endpoint })),
		),
	);
}

async function assertEndpointsExist(db: Driver, ids: string[]): Promise<void> {
	const { rows } = await db.query<{ id: string }>(
		sql`select id from endpoint where id in ${inList(ids)}`,
	);
	const known = new Set(rows.map(({ id }) => id));
	const missing = ids.filter((id) => !known.has(id));
	if (missing.length > 0) {
		throw invalid("unknown_endpoint", `There is no endpoint ${missing.join(", ")}`, {
			field: "endpoints",
			missing,
		});
	}
}

function assertOrder({ from, to }: Freeze): void {
	if (from < to) return;
	throw invalid("bad_time", "A freeze must end after it starts", { field: "to" });
}

/** These three are all that makes the protected time or the protected set smaller. */
function assertNotSmaller(before: Freeze, after: Freeze): void {
	if (after.to < before.to) throw personOnly("move the end earlier", "to");
	if (after.from > before.from) throw personOnly("move the start later", "from");
	if (before.endpoints.some((id) => !after.endpoints.includes(id))) {
		throw personOnly("take an endpoint out of a freeze", "endpoints");
	}
}

function personOnly(what: string, field?: keyof Fields): ApiError {
	return forbidden(
		"person_only",
		`Only a person may ${what}`,
		field ? { field } : null,
	);
}

function toColumns(fields: Fields): Record<string, unknown> {
	return {
		starts_at: fields.from,
		ends_at: fields.to,
		for_whom: fields.forWhom,
		reason: fields.reason,
	};
}

function toFreeze(row: Row): Freeze {
	const r = decodeRow(row, { endpoints: decode.json });
	return {
		id: r.id as string,
		endpoints: r.endpoints as string[],
		from: r.starts_at as string,
		to: r.ends_at as string,
		forWhom: r.for_whom as string | null,
		reason: r.reason as string | null,
		createdAt: r.created_at as string,
		createdBy: r.created_by as string,
		createdByKind: r.created_by_kind as Actor["kind"],
		endedAt: r.ended_at as string | null,
		endedBy: r.ended_by as string | null,
	};
}

/** A log row has room for one endpoint. The summary names them all. */
const onlyEndpoint = ({ endpoints }: Freeze): string | null =>
	endpoints.length === 1 ? (endpoints[0] ?? null) : null;

const names = ({ endpoints }: Freeze): string => endpoints.join(", ") || "no endpoint";

/** `from … until …, for …`. The start is left out when it is not ahead. */
function span({ from, to, forWhom }: Freeze, at: string): string {
	const start = from > at ? `from ${from} ` : "";
	const whom = forWhom === null ? "" : `, for ${forWhom.replace(/\s+/g, " ")}`;
	return `${start}until ${to}${whom}`;
}

/**
 * The fields that were sent, as they are stored. They come from a request body, so the
 * types are checked too, and a misspelled name is refused rather than lost.
 */
function checkFields(sent: FreezePatch): Partial<Fields> {
	for (const field of Object.keys(sent)) {
		if ((FIELDS as readonly string[]).includes(field)) continue;
		throw invalid(
			"unknown_field",
			`${field} is not one of the fields: ${FIELDS.join(", ")}`,
			{ field, allowed: FIELDS },
		);
	}
	const out: Partial<Fields> = {};
	if (sent.endpoints !== undefined) out.endpoints = checkEndpoints(sent.endpoints);
	if (sent.from !== undefined) out.from = checkTime(sent.from, "from");
	if (sent.to !== undefined) out.to = checkTime(sent.to, "to");
	if (sent.forWhom !== undefined) out.forWhom = checkText(sent.forWhom, "forWhom");
	if (sent.reason !== undefined) out.reason = checkText(sent.reason, "reason");
	return out;
}

/** Each id once, in order. */
function checkEndpoints(value: unknown): string[] {
	const isList = Array.isArray(value) && value.every((id) => typeof id === "string");
	if (!isList || value.length === 0) throw noEndpoints();
	return [...new Set<string>(value)].sort();
}

function noEndpoints(): ApiError {
	return invalid("bad_value", "endpoints must be a list of at least one endpoint id", {
		field: "endpoints",
	});
}

/** The moment in UTC, in the one format that the stored times are compared in. */
function checkTime(value: unknown, field: "from" | "to"): string {
	const [text, date] = (typeof value === "string" && DATE_TIME.exec(value)) || [];
	if (text === undefined || date === undefined) throw badTime(field);
	// a day that the month does not have would be read as one of the next month
	const day = new Date(`${date}T00:00:00Z`);
	const time = new Date(text);
	const isReal = !Number.isNaN(day.getTime()) && day.toISOString().startsWith(date);
	if (!isReal || Number.isNaN(time.getTime())) throw badTime(field);
	// an offset can move it out of the years that have four digits
	const iso = time.toISOString();
	if (!/^\d{4}-/.test(iso)) throw badTime(field);
	return iso;
}

function badTime(field: "from" | "to"): ApiError {
	return invalid(
		"bad_time",
		`${field} must be a date and time with an offset or Z, ` +
			"such as 2026-05-14T17:00:00+02:00",
		{ field },
	);
}

/** Trimmed text. Blank text clears the field, as `null` does. */
function checkText(value: unknown, field: keyof typeof MAX_LENGTH): string | null {
	if (value === null) return null;
	if (typeof value !== "string") {
		throw invalid("bad_value", `${field} must be text`, { field });
	}
	const text = value.trim();
	if (text.length > MAX_LENGTH[field]) {
		throw invalid(
			"value_too_long",
			`${field} has up to ${MAX_LENGTH[field]} characters`,
			{ field },
		);
	}
	return text || null;
}
