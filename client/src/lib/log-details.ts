/**
 * What an entry of the log holds beside its summary: the values before and after, wherever
 * its action keeps them, and everything else.
 *
 * @module
 */

import type { LogEntry } from "./types.ts";

export interface LoggedChange {
	/** `null` when the values are not of one field, as those of a whole list. */
	field: string | null;
	before: unknown;
	after: unknown;
}

export interface LogDetails {
	changes: LoggedChange[];
	/** What is not a change, by its name. */
	rest: [name: string, value: unknown][];
}

type Fields = Record<string, unknown>;
type Values = Pick<LoggedChange, "before" | "after">;

export function detailsOf({
	action,
	data,
}: Pick<LogEntry, "action" | "data">): LogDetails {
	if (data === null || data === undefined) return { changes: [], rest: [] };
	if (!isFields(data)) return { changes: [], rest: [["data", data]] };
	if (action === "health.changed") {
		const { from, to, ...rest } = data;
		const changes = [{ field: "state", before: from, after: to }];
		return { changes, rest: Object.entries(rest) };
	}
	if ("before" in data && "after" in data) {
		const { before, after, ...rest } = data;
		const whole = changesOfWhole({ before, after });
		return { ...whole, rest: [...whole.rest, ...Object.entries(rest)] };
	}

	const details: LogDetails = { changes: [], rest: [] };
	for (const [name, value] of Object.entries(data)) {
		// first, because the keys in it are anybody's, and can be "before" and "after" too
		if (name === "changes" && isFields(value)) {
			for (const [field, values] of Object.entries(value)) {
				if (isValues(values)) details.changes.push({ field, ...values });
				else details.rest.push([field, values]);
			}
		} else if (isValues(value)) {
			details.changes.push({ field: name, ...value });
		} else {
			details.rest.push([name, value]);
		}
	}
	return details;
}

/** The value as text. Empty when there is none. */
export function valueText(value: unknown): string {
	if (value === null || value === undefined) return "";
	// an empty text is a value too
	if (typeof value === "string") return value || '""';
	if (typeof value !== "object") return String(value);
	const isList = Array.isArray(value) && value.every((one) => typeof one === "string");
	return isList ? value.join(", ") : JSON.stringify(value, null, 2);
}

/** Of a thing with fields, such as a check, each field that differs is a change. */
function changesOfWhole({ before, after }: Values): LogDetails {
	const isThing =
		(isFields(before) || before === null) && (isFields(after) || after === null);
	if (!isThing || (before === null && after === null)) {
		return { changes: [{ field: null, before, after }], rest: [] };
	}
	const was: Fields = before ?? {};
	const is: Fields = after ?? {};
	const details: LogDetails = { changes: [], rest: [] };
	for (const field of new Set([...Object.keys(was), ...Object.keys(is)])) {
		const values = { before: was[field] ?? null, after: is[field] ?? null };
		const isSame = JSON.stringify(values.before) === JSON.stringify(values.after);
		if (isSame) details.rest.push([field, values.after]);
		else details.changes.push({ field, ...values });
	}
	return details;
}

function isFields(value: unknown): value is Fields {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValues(value: unknown): value is Values {
	if (!isFields(value)) return false;
	return Object.keys(value).length === 2 && "before" in value && "after" in value;
}
