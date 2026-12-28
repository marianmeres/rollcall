/**
 * The log: one row for everything that changes or happens, kept for good.
 *
 * Rows are only ever added. This module has no function that changes or removes one, and
 * no other module may write to the table.
 *
 * @module
 */

import {
	and,
	bind,
	type Driver,
	decode,
	decodeRow,
	EMPTY,
	ident,
	inList,
	insert,
	json,
	or,
	type Row,
	type Sql,
	sql,
} from "@marianmeres/sqlkit";
import { uuidv7 } from "@marianmeres/uid";
import type { Actor } from "../actor.ts";

export interface LogEntry {
	id: string;
	/** When, as an ISO string in UTC. */
	at: string;
	actorKind: Actor["kind"];
	/** A person's id, an agent's name, or the part of rollcall that acted. */
	actor: string;
	/** What to call the actor: a person's name as it is now, and else the same as `actor`. */
	actorName: string;
	source: Actor["source"];
	action: string;
	endpointId: string | null;
	/** One line for a person to read. */
	summary: string;
	/** What the action adds, such as the values before and after. `null` when nothing. */
	data: unknown;
}

/** What a caller says about the row; the time and the actor are given beside it. */
export interface NewLogEntry {
	action: string;
	endpointId?: string | null;
	summary: string;
	/** Anything JSON can hold. */
	data?: unknown;
}

/** Every key narrows the result. One that is missing or empty does not. */
export interface LogFilter {
	/** The exact `actor`, or the exact name of a person. */
	actor?: string;
	/** The start of the action: `freeze.` finds every freeze action. */
	action?: string;
	/** Any of these actions, each as a whole. Here an empty list finds nothing. */
	actions?: readonly string[];
	/** The exact endpoint id. */
	endpoint?: string;
	/** Text to find in the summary, the actor and their name, the action or the endpoint id. */
	q?: string;
	/** The id of a row: only rows older than it. An id no row has finds nothing. */
	before?: string;
	/** 1 to 200, default 50. A number outside is moved to the nearer end. */
	limit?: number;
}

export interface LogPage {
	/** Newest first. */
	items: LogEntry[];
	/** Pass it as `before` to get the next page. `null` on the last one. */
	nextBefore: string | null;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const COLUMNS = sql`log.id, at, actor_kind, actor, person.name as actor_name, source, action,
	endpoint_id, summary, data`;

/** The log with the names of people. An agent can be called what a person has as an id. */
const NAMED_LOG = sql`log left join person on person.id = actor and actor_kind = 'user'`;

/**
 * Adds one row and returns it, without the name of the actor.
 *
 * Call it inside the transaction of the change it records, so that neither is kept
 * without the other.
 */
export async function appendLog(
	db: Driver,
	now: () => number,
	actor: Readonly<Actor>,
	entry: NewLogEntry,
): Promise<Omit<LogEntry, "actorName">> {
	const time = now();
	const { rows } = await db.query(
		insert(
			"log",
			{
				id: uuidv7(time),
				at: new Date(time).toISOString(),
				actor_kind: actor.kind,
				actor: actor.name,
				source: actor.source,
				action: entry.action,
				endpoint_id: entry.endpointId ?? null,
				summary: entry.summary,
				data: json(entry.data),
			},
			{ returning: "*" },
		),
	);
	return toEntry(rows[0] as Row);
}

/** Reads the log, newest first, one page at a time. */
export async function queryLog(db: Driver, filter: LogFilter = {}): Promise<LogPage> {
	const limit = clampLimit(filter.limit);
	const where = and(
		filter.actor
			? or(sql`actor = ${filter.actor}`, sql`person.name = ${filter.actor}`)
			: EMPTY,
		filter.action ? startsWith("action", filter.action) : EMPTY,
		filter.actions ? isOneOf("action", filter.actions) : EMPTY,
		filter.endpoint ? sql`endpoint_id = ${filter.endpoint}` : EMPTY,
		filter.q
			? contains(["summary", "actor", "name", "action", "endpoint_id"], filter.q)
			: EMPTY,
		// the row's place, not its id: ids made in the same millisecond have no order
		filter.before
			? sql`(at, log.rowid) <
				(select at, rowid from log where id = ${filter.before})`
			: EMPTY,
	);
	// One row more than the page tells whether there is a next one. `rowid` puts rows of
	// the same millisecond in the order they were written.
	const { rows } = await db.query(
		sql`select ${COLUMNS} from ${NAMED_LOG}
			${where === EMPTY ? EMPTY : sql`where ${where}`}
			order by at desc, log.rowid desc limit ${limit + 1}`,
	);
	const items = rows.slice(0, limit).map((row) => ({
		...toEntry(row),
		actorName: (row.actor_name ?? row.actor) as string,
	}));
	return {
		items,
		nextBefore: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
	};
}

/**
 * The id of the row that was written last, or `null` in an empty log. Every change writes a
 * row in its own transaction, so while this id stays the same, nothing has changed.
 */
export async function newestLogId(db: Driver): Promise<string | null> {
	// by `rowid` and not by time, because the clock of a machine can be set back
	const { rows } = await db.query<{ id: string }>(
		sql`select id from log order by rowid desc limit 1`,
	);
	return rows[0]?.id ?? null;
}

function toEntry(row: Row): Omit<LogEntry, "actorName"> {
	const r = decodeRow(row, { data: decode.json });
	return {
		id: r.id as string,
		at: r.at as string,
		actorKind: r.actor_kind as LogEntry["actorKind"],
		actor: r.actor as string,
		source: r.source as LogEntry["source"],
		action: r.action as string,
		endpointId: r.endpoint_id as string | null,
		summary: r.summary as string,
		data: r.data,
	};
}

function clampLimit(limit: number | undefined): number {
	if (limit === undefined || Number.isNaN(limit)) return DEFAULT_LIMIT;
	return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

/** A prefix match as a range, which can use an index and has no wildcards to escape. */
function startsWith(column: string, prefix: string): Sql {
	const col = ident(column);
	return sql`${col} >= ${prefix} and ${col} < ${`${prefix}\u{10FFFF}`}`;
}

function isOneOf(column: string, values: readonly string[]): Sql {
	if (values.length === 0) return sql`1 = 0`;
	return sql`${ident(column)} in ${inList([...values])}`;
}

/** The text anywhere in one of the columns, ignoring the case of ASCII letters. */
function contains(columns: string[], text: string): Sql {
	const pattern = bind(`%${text.replace(/[\\%_]/g, "\\$&")}%`);
	return or(...columns.map((c) => sql`${ident(c)} like ${pattern} escape '\\'`));
}
