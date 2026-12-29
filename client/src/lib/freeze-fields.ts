/**
 * A freeze as a form holds it, and what of it a write has to send. Days and times are typed
 * in the browser's time zone, and sent with their offset.
 *
 * @module
 */

import { addEntries } from "./entries.ts";
import { type Graph, protectedBy } from "./graph.ts";
import type { Freeze, FreezePatch, NewFreeze } from "./types.ts";

/** What a form is for: a new freeze, one with a later end, or all of one but its times. */
export type FreezeTask =
	{ does: "create"; endpoints: string[] } | { does: "extend" | "edit"; freeze: Freeze };

export interface FreezeFields {
	/** Ids. The last one may be typed only in part. */
	endpoints: string[];
	/** The freeze is from the start of `fromDay` to the end of `toDay`, and has no times. */
	wholeDays: boolean;
	/** `2026-12-24`, or empty. */
	fromDay: string;
	/** `17:00`, or empty, as a time field has it. */
	fromTime: string;
	/** Empty as well while a range is picked and has only its first day. */
	toDay: string;
	toTime: string;
	forWhom: string;
	reason: string;
}

/** What to send, or why there is nothing to send. */
export type FreezeWrite =
	| { body: NewFreeze | FreezePatch; problem: null }
	| { body: null; problem: { field: "from" | "to"; message: string } };

/** What the form starts with. A new freeze is for the whole of today. */
export function fieldsFor(task: FreezeTask, now: Date): FreezeFields {
	const today = dayOf(now);
	const fields: FreezeFields = {
		endpoints: [],
		wholeDays: true,
		fromDay: today,
		fromTime: "08:00",
		toDay: today,
		toTime: "17:00",
		forWhom: "",
		reason: "",
	};
	if (task.does === "create") return { ...fields, endpoints: [...task.endpoints] };

	const { endpoints, from, to, forWhom, reason } = task.freeze;
	const start = new Date(from);
	const end = new Date(to);
	Object.assign(fields, {
		endpoints: [...endpoints],
		fromDay: dayOf(start),
		fromTime: timeOf(start),
		forWhom: forWhom ?? "",
		reason: reason ?? "",
	});
	if (timeOf(end) === MIDNIGHT) {
		// it is the end of the day before
		end.setDate(end.getDate() - 1);
		return { ...fields, toDay: dayOf(end) };
	}
	return { ...fields, wholeDays: false, toDay: dayOf(end), toTime: timeOf(end) };
}

/** The two moments that are typed. One that is not complete is `null`. */
export function momentsOf(fields: FreezeFields): { from: Date | null; to: Date | null } {
	const { wholeDays, fromDay, fromTime, toDay, toTime } = fields;
	if (!wholeDays) return { from: moment(fromDay, fromTime), to: moment(toDay, toTime) };
	const to = moment(toDay, MIDNIGHT);
	// the last day belongs to the freeze, and the moment it ends at does not
	to?.setDate(to.getDate() + 1);
	return { from: moment(fromDay, MIDNIGHT), to };
}

/** Of a freeze that is there, only what is different. That can be nothing. */
export function writeOf(task: FreezeTask, fields: FreezeFields): FreezeWrite {
	const { from, to } = momentsOf(fields);
	const incomplete = `Choose a day${fields.wholeDays ? "" : " and a time"}`;
	const texts = {
		endpoints: addEntries([], fields.endpoints),
		forWhom: fields.forWhom.trim() || null,
		reason: fields.reason.trim() || null,
	};

	if (task.does === "edit")
		return { body: changesOf(task.freeze, texts), problem: null };

	if (task.does === "extend") {
		if (!to) return refuse("to", incomplete);
		if (to.getTime() <= Date.parse(task.freeze.to)) {
			return refuse("to", "The new end must be later than the present one");
		}
		return { body: { to: withOffset(to) }, problem: null };
	}

	if (!from) return refuse("from", incomplete);
	if (!to) return refuse("to", incomplete);
	const body = { ...texts, from: withOffset(from), to: withOffset(to) };
	return { body, problem: null };
}

/** What a freeze of these endpoints protects besides them, because one of them requires it. */
export function alsoProtected(graph: Graph, endpoints: string[]): string[] {
	const covered = [...protectedBy(graph, endpoints).keys()];
	return covered.filter((id) => !endpoints.includes(id));
}

/** The moment as the API takes it, on the browser's clock: `2026-12-24T17:00:00+01:00`. */
export function withOffset(date: Date): string {
	const minutes = -date.getTimezoneOffset();
	const local = new Date(date.getTime() + minutes * 60_000).toISOString().slice(0, 19);
	const [hour, minute] = [Math.trunc(Math.abs(minutes) / 60), Math.abs(minutes) % 60];
	const offset = [hour, minute].map((part) => String(part).padStart(2, "0")).join(":");
	return `${local}${minutes < 0 ? "-" : "+"}${offset}`;
}

const MIDNIGHT = "00:00";

const dayOf = (date: Date): string => withOffset(date).slice(0, 10);

const timeOf = (date: Date): string => withOffset(date).slice(11, 16);

function moment(day: string, time: string): Date | null {
	// without an offset it is read in the browser's zone
	const date = new Date(`${day}T${time}`);
	return Number.isNaN(date.getTime()) ? null : date;
}

function changesOf(
	freeze: Freeze,
	after: Pick<Freeze, "endpoints" | "forWhom" | "reason">,
): FreezePatch {
	const patch: FreezePatch = {};
	const isSameSet =
		after.endpoints.length === freeze.endpoints.length &&
		after.endpoints.every((id) => freeze.endpoints.includes(id));
	if (!isSameSet) patch.endpoints = after.endpoints;
	if (after.forWhom !== freeze.forWhom) patch.forWhom = after.forWhom;
	if (after.reason !== freeze.reason) patch.reason = after.reason;
	return patch;
}

function refuse(field: "from" | "to", message: string): FreezeWrite {
	return { body: null, problem: { field, message } };
}
