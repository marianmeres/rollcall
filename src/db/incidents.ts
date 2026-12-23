/**
 * The incidents. One is an alert and, later, its end: it opens when an endpoint that is down
 * is worth an alert, and closes when that endpoint is not down any more.
 *
 * It also keeps whether each of its two messages went out, so that a restart sends none
 * again.
 *
 * @module
 */

import {
	type Driver,
	decode,
	decodeRow,
	insert,
	json,
	type Row,
	sql,
	update,
} from "@marianmeres/sqlkit";
import { uuidv7 } from "@marianmeres/uid";
import { ROLLCALL } from "../actor.ts";
import { appendLog } from "./log.ts";

export interface Incident {
	id: string;
	/** The endpoint that is down and is the cause. */
	rootId: string;
	openedAt: string;
	closedAt: string | null;
	/** The ids of the endpoints that were down or impaired through it when it opened. */
	affected: string[];
	/** Whether its endpoint was frozen when it opened. */
	frozen: boolean;
	openNotified: boolean;
	closeNotified: boolean;
}

/**
 * The incidents with something left to do: those that are open, and those that closed and
 * whose end was not told yet. When nobody was told of the start, nobody is told of the end.
 */
export async function listCurrentIncidents(db: Driver): Promise<Incident[]> {
	const { rows } = await db.query(
		sql`select * from incident
			where closed_at is null or (open_notified = 1 and close_notified = 0)
			order by opened_at, rowid`,
	);
	return rows.map(toIncident);
}

/** Call it inside a transaction. An endpoint has one open incident at most. */
export async function openIncident(
	tx: Driver,
	time: number,
	{ rootId, affected, frozen }: Pick<Incident, "rootId" | "affected" | "frozen">,
): Promise<Incident> {
	const incident: Incident = {
		id: uuidv7(time),
		rootId,
		openedAt: new Date(time).toISOString(),
		closedAt: null,
		affected,
		frozen,
		openNotified: false,
		closeNotified: false,
	};
	await tx.query(
		insert("incident", {
			id: incident.id,
			root_id: rootId,
			opened_at: incident.openedAt,
			affected: json(affected),
			frozen,
		}),
	);
	const others = affected.length > 0 ? `, which affects ${affected.join(", ")}` : "";
	await appendLog(tx, () => time, ROLLCALL, {
		action: "incident.opened",
		endpointId: rootId,
		summary: `Alert: ${rootId} is down${frozen ? " while frozen" : ""}${others}`,
		data: { id: incident.id, root: rootId, affected, frozen },
	});
	return incident;
}

/**
 * Call it inside a transaction.
 *
 * @param why what became of the endpoint, to follow its id.
 * @returns the incident as it is now.
 */
export async function closeIncident(
	tx: Driver,
	time: number,
	incident: Incident,
	why: string,
): Promise<Incident> {
	const { id, rootId, affected, frozen } = incident;
	const closedAt = new Date(time).toISOString();
	await tx.query(update("incident", { closed_at: closedAt }, { id }));
	await appendLog(tx, () => time, ROLLCALL, {
		action: "incident.closed",
		endpointId: rootId,
		summary: `End of alert: ${rootId} ${why}`,
		data: { id, root: rootId, affected, frozen },
	});
	return { ...incident, closedAt };
}

/** Keeps that a message of the incident went out: the alert, or its end. */
export async function markNotified(
	db: Driver,
	id: string,
	which: "open" | "close",
): Promise<void> {
	const column = which === "open" ? "open_notified" : "close_notified";
	await db.query(update("incident", { [column]: true }, { id }));
}

function toIncident(row: Row): Incident {
	const r = decodeRow(row, { affected: decode.json });
	return {
		id: r.id as string,
		rootId: r.root_id as string,
		openedAt: r.opened_at as string,
		closedAt: r.closed_at as string | null,
		affected: r.affected as string[],
		frozen: Boolean(r.frozen),
		openNotified: Boolean(r.open_notified),
		closeNotified: Boolean(r.close_notified),
	};
}
