/**
 * What a deploy script or an app asks before it touches an endpoint, and what it reports.
 *
 * rollcall cannot stop a deploy. It refuses the announcement of one on a frozen endpoint, so
 * that a script which stops on a failed call stops, and it records what happened anyway,
 * also when only a health check gives it away.
 *
 * @module
 */

import { type Driver, insert, sql } from "@marianmeres/sqlkit";
import { uuidv7 } from "@marianmeres/uid";
import { type Actor, HEALTH_CHECK } from "./actor.ts";
import type { BusEvents } from "./bus.ts";
import type { AppContext } from "./context.ts";
import { listEdges } from "./db/dependencies.ts";
import { type Endpoint, listEndpoints, unknownEndpoint } from "./db/endpoints.ts";
import { listFreezes } from "./db/freezes.ts";
import { appendLog } from "./db/log.ts";
import { MAX_VALUE_LENGTH, setMetadata } from "./db/metadata.ts";
import { type ApiError, invalid, locked } from "./errors.ts";
import { type Frozen, type FrozenBy, frozenNow, frozenState } from "./freeze-state.ts";
import { buildGraph } from "./graph.ts";

const TYPES = ["deploy", "boot", "shutdown"] as const;

/**
 * `deploy` and `shutdown` are sent before the endpoint is touched and can be refused. `boot`
 * is sent after the start, so it is a fact and always accepted.
 */
export type ScriptEventType = (typeof TYPES)[number];

export interface NewScriptEvent {
	type: ScriptEventType;
	version?: string | null;
	commit?: string | null;
	note?: string | null;
	/** Why a frozen endpoint is touched all the same. A `boot` has no use for it. */
	override?: string | null;
}

/** The answer to an event that was not refused. */
export interface AcceptedEvent {
	accepted: true;
	frozen: Frozen | false;
	/** It went ahead on a frozen endpoint, with a reason. */
	override: boolean;
	/** It is a boot on a frozen endpoint with no accepted deploy shortly before. */
	violation: boolean;
}

type Outcome = "accepted" | "refused" | "override" | "violation";

const FIELDS = ["type", "version", "commit", "note", "override"] as const;

/** An event as it is stored. */
type CheckedEvent = Record<Exclude<(typeof FIELDS)[number], "type">, string | null> & {
	type: ScriptEventType;
};

/** Of the note and of the reason for an override. */
const MAX_TEXT_LENGTH = 500;

/** The keys of the agents' metadata that have another value after a restart or a deploy. */
const RESTART_KEYS = ["bootTime", "version", "commit"] as const;

/** What a check changed in the agents' metadata. `null` stands for no value. */
export type ReadChanges = Record<string, { before: string | null; after: string | null }>;

/**
 * "May I touch this?" Writes nothing and logs nothing.
 *
 * @throws {ApiError} `frozen` (423) with the freezes in its details, `unknown_endpoint`.
 */
export async function guard(
	ctx: Pick<AppContext, "db" | "now">,
	endpointId: string,
): Promise<{ frozen: false }> {
	const at = new Date(ctx.now()).toISOString();
	const { frozen } = await readTarget(ctx.db, endpointId, at);
	if (frozen) throw frozenError(endpointId, frozen);
	return { frozen: false };
}

/**
 * Records what a script is about to do or what an app has just done, and decides whether a
 * freeze is in the way. A refusal is recorded too, so the log shows who tried.
 *
 * The version, the commit and the time of a boot go into the agents' metadata, in the name
 * of the actor.
 *
 * @throws {ApiError} `frozen` (423) as `guard` does, `unknown_endpoint`, `bad_value`,
 *   `value_too_long`, `unknown_field`, and `too_many_keys` when the agents' metadata has no
 *   room. All but `frozen` leave nothing behind.
 */
export async function reportEvent(
	ctx: Pick<AppContext, "db" | "options" | "now" | "bus">,
	actor: Readonly<Actor>,
	endpointId: string,
	input: NewScriptEvent,
): Promise<AcceptedEvent> {
	const event = checkEvent(input);

	const { endpoint, frozen, outcome } = await ctx.db.savepoint(async (tx) => {
		const time = ctx.now();
		const at = new Date(time).toISOString();
		const { endpoint, frozen } = await readTarget(tx, endpointId, at);
		const outcome = frozen
			? await decideFrozen(tx, ctx.options.freeze.graceSec, endpointId, event, time)
			: "accepted";

		await saveEvent(tx, time, actor, endpointId, event, outcome, frozen);
		await logEvent(tx, time, actor, endpointId, event, outcome, frozen);
		if (outcome !== "refused") {
			const values = metadataOf(event, at);
			await setMetadata(
				tx,
				{ now: () => time },
				actor,
				endpointId,
				"agents",
				values,
			);
		}
		return { endpoint, frozen, outcome };
	});

	// after the commit: the record of a refusal stays, and a subscriber finds what it is told
	if (frozen) {
		if (outcome === "refused") throw frozenError(endpointId, frozen);
		if (outcome === "violation") {
			ctx.bus.publish("freeze.violation", { endpoint, actor, frozen });
		}
		const { type, override: reason } = event;
		if (type !== "boot" && reason !== null) {
			ctx.bus.publish("freeze.override", { endpoint, actor, frozen, type, reason });
		}
	}
	return {
		accepted: true,
		frozen: frozen ?? false,
		override: outcome === "override",
		violation: outcome === "violation",
	};
}

/**
 * Records a violation when a check read another boot time, version or commit than the one
 * before, the endpoint is frozen, and no deploy was accepted shortly before. However many of
 * them changed, it is one violation. A first value is no change.
 *
 * Call it inside the transaction that stores what the check read.
 *
 * @returns what to publish as `freeze.violation` after the commit, or `null`.
 */
export async function recordRestart(
	tx: Driver,
	time: number,
	endpointId: string,
	read: ReadChanges,
	graceSec: number,
): Promise<BusEvents["freeze.violation"] | null> {
	const changes: ReadChanges = {};
	for (const key of RESTART_KEYS) {
		const change = read[key];
		if (!change || change.before === null || change.after === null) continue;
		changes[key] = change;
	}
	const keys = Object.keys(changes);
	if (keys.length === 0) return null;

	const at = new Date(time).toISOString();
	const { endpoint, frozen } = await readTarget(tx, endpointId, at);
	if (!frozen) return null;
	const event: CheckedEvent = {
		type: "boot",
		version: changes.version?.after ?? null,
		commit: changes.commit?.after ?? null,
		note: null,
		override: null,
	};
	const outcome = await decideFrozen(tx, graceSec, endpointId, event, time);
	if (outcome !== "violation") return null;

	const actor = HEALTH_CHECK;
	await saveEvent(tx, time, actor, endpointId, event, outcome, frozen);
	const { type, version, commit, note } = event;
	await appendLog(tx, () => time, actor, {
		action: "script.violation",
		endpointId,
		summary:
			`New ${keys.join(", ")} of ${endpointId} without an announced deploy: ` +
			describe(frozen),
		data: { type, version, commit, note, frozen, changes },
	});
	return { endpoint, actor, frozen };
}

/** The endpoint, and whether it is frozen at that moment. */
async function readTarget(
	db: Driver,
	id: string,
	at: string,
): Promise<{ endpoint: Endpoint; frozen: Frozen | null }> {
	const endpoints = await listEndpoints(db);
	const endpoint = endpoints.find((endpoint) => endpoint.id === id);
	if (!endpoint) throw unknownEndpoint(id);
	const graph = buildGraph({ endpoints, edges: await listEdges(db) });
	const by = frozenNow(await listFreezes(db), graph, at).get(id);
	return { endpoint, frozen: frozenState(by) };
}

/** What becomes of an event on a frozen endpoint. */
async function decideFrozen(
	db: Driver,
	graceSec: number,
	id: string,
	{ type, override }: CheckedEvent,
	time: number,
): Promise<Outcome> {
	if (type !== "boot") return override === null ? "refused" : "override";
	const deployedAt = await lastDeploy(db, id, new Date(time).toISOString());
	const isAnnounced = deployedAt !== null && time - deployedAt <= graceSec * 1000;
	return isAnnounced ? "accepted" : "violation";
}

/** When a deploy of the endpoint was last let through, with or without an override. */
async function lastDeploy(db: Driver, id: string, at: string): Promise<number | null> {
	const { rows } = await db.query<{ at: string | null }>(
		sql`select max(at) as at from script_event
			where endpoint_id = ${id} and at <= ${at}
				and type = 'deploy' and outcome in ('accepted', 'override')`,
	);
	const last = rows[0]?.at ?? null;
	return last === null ? null : Date.parse(last);
}

/** What the event says about the endpoint itself. A shutdown says nothing. */
function metadataOf(
	{ type, version, commit }: CheckedEvent,
	at: string,
): Record<string, string> {
	const values: Record<string, string> = {};
	if (type === "shutdown") return values;
	if (version !== null) values.version = version;
	if (commit !== null) values.commit = commit;
	if (type === "boot") values.bootTime = at;
	return values;
}

async function saveEvent(
	db: Driver,
	time: number,
	actor: Readonly<Actor>,
	endpointId: string,
	event: CheckedEvent,
	outcome: Outcome,
	frozen: Frozen | null,
): Promise<void> {
	await db.query(
		insert("script_event", {
			id: uuidv7(time),
			endpoint_id: endpointId,
			type: event.type,
			at: new Date(time).toISOString(),
			actor_kind: actor.kind,
			actor: actor.name,
			version: event.version,
			commit_hash: event.commit,
			note: event.note,
			outcome,
			freeze_id: frozen ? longest(frozen).freezeId : null,
			override_reason: outcome === "override" ? event.override : null,
		}),
	);
}

/** The one log row of an event. What it changed in the metadata has a row of its own. */
async function logEvent(
	db: Driver,
	time: number,
	actor: Readonly<Actor>,
	endpointId: string,
	event: CheckedEvent,
	outcome: Outcome,
	frozen: Frozen | null,
): Promise<void> {
	const now = () => time;
	const { type, version, commit, note, override } = event;
	const what = version ? `${endpointId}, version ${oneLine(version)}` : endpointId;
	const freeze = frozen ? describe(frozen) : "";
	const row = { endpointId, data: { type, version, commit, note, frozen } };

	if (outcome === "refused") {
		await appendLog(db, now, actor, {
			action: "script.refused",
			summary: `Refused a ${type} of ${what}: ${freeze}`,
			...row,
		});
	} else if (outcome === "override") {
		await appendLog(db, now, actor, {
			action: "script.override",
			summary: `Overrode the freeze for a ${type} of ${what}: ${oneLine(override ?? "")}`,
			...row,
			data: { ...row.data, override },
		});
	} else if (outcome === "violation") {
		await appendLog(db, now, actor, {
			action: "script.violation",
			summary: `Boot of ${what} without an announced deploy: ${freeze}`,
			...row,
		});
	} else if (type === "deploy") {
		await appendLog(db, now, actor, {
			action: "script.deploy",
			summary: `Deploy of ${what}`,
			...row,
		});
	} else if (type === "boot") {
		await appendLog(db, now, actor, {
			action: "script.boot",
			summary: `Boot of ${what}`,
			...row,
		});
	} else {
		await appendLog(db, now, actor, {
			action: "script.shutdown",
			summary: `Shutdown of ${what}`,
			...row,
		});
	}
}

function frozenError(id: string, frozen: Frozen): ApiError {
	return locked("frozen", `${id} is ${describe(frozen)}`, frozen);
}

/** `frozen through acme-api until 2026-12-24T17:00:00Z for Jana: client demo` */
function describe(frozen: Frozen): string {
	const { until, via, forWhom, reason } = longest(frozen);
	const through = via === null ? "" : ` through ${via}`;
	const whom = forWhom === null ? "" : ` for ${oneLine(forWhom)}`;
	const why = reason === null ? "" : `: ${oneLine(reason)}`;
	const end = until.replace(".000Z", "Z");
	return `frozen${through} until ${end}${whom}${why}`;
}

/** The freeze to name when there is room for one: the endpoint is frozen until its end. */
function longest({ until, by }: Frozen): FrozenBy {
	return by.find((entry) => entry.until === until) as FrozenBy;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * The event as it is stored. It comes from a request body, so the types are checked too, and
 * a misspelled name is refused rather than lost.
 */
function checkEvent(sent: NewScriptEvent): CheckedEvent {
	for (const field of Object.keys(sent)) {
		if ((FIELDS as readonly string[]).includes(field)) continue;
		throw invalid(
			"unknown_field",
			`${field} is not one of the fields: ${FIELDS.join(", ")}`,
			{ field, allowed: FIELDS },
		);
	}
	const { type } = sent;
	if (!TYPES.includes(type)) {
		throw invalid("bad_value", `type must be one of ${TYPES.join(", ")}`, {
			field: "type",
			allowed: TYPES,
		});
	}
	return {
		type,
		version: checkText(sent.version, "version", MAX_VALUE_LENGTH),
		commit: checkText(sent.commit, "commit", MAX_VALUE_LENGTH),
		note: checkText(sent.note, "note", MAX_TEXT_LENGTH)?.trim() || null,
		override: type === "boot" ? null : checkOverride(sent.override),
	};
}

/** The reason. One that is blank is refused, also where no freeze is in the way. */
function checkOverride(value: unknown): string | null {
	const reason = checkText(value, "override", MAX_TEXT_LENGTH)?.trim() ?? null;
	if (reason === "") {
		throw invalid("bad_value", "override must be the reason, and it is empty", {
			field: "override",
		});
	}
	return reason;
}

function checkText(value: unknown, field: string, maxLength: number): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw invalid("bad_value", `${field} must be text`, { field });
	}
	if (value.length > maxLength) {
		throw invalid("value_too_long", `${field} has up to ${maxLength} characters`, {
			field,
		});
	}
	return value;
}
