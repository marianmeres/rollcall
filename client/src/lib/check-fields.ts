/**
 * A check as a form holds it, and what of it a write has to send. The fields of the settings
 * are the ones that the adapter describes, also for an adapter that this file knows nothing
 * of.
 *
 * @module
 */

import { addEntries } from "./entries.ts";
import { filledRows, type MetaRow, repeatedAt, rowsOf } from "./metadata-rows.ts";
import type {
	AdapterDescription,
	AdapterField,
	AdaptersAnswer,
	AppliedCheck,
	CheckTest,
	NewCheck,
} from "./types.ts";

const TIMINGS = ["intervalSec", "timeoutSec", "downAfter"] as const;

export type Timing = (typeof TIMINGS)[number];

type Settings = Record<string, unknown>;

/** What is typed for a setting: a text, also of a number, or what else its type needs. */
export type SettingValue = string | boolean | string[] | MetaRow[];

export interface CheckForm {
	/** `undefined` when the check uses an adapter that is no longer there. */
	adapter: string | undefined;
	/** By `slotOf` of the field. There is one for every field of every adapter. */
	values: Record<string, SettingValue>;
	/** By the name of an adapter: its settings as JSON, for when they have no fields. */
	json: Record<string, string>;
	/** One that follows the default of the instance is empty. */
	timings: Record<Timing, string>;
}

/**
 * Where the form keeps the value of a field. Adapters share it when both have such a field,
 * so that a URL is not typed again after another adapter was chosen.
 */
export const slotOf = ({ type, key }: AdapterField): string => `${type} ${key}`;

/**
 * The form of a check, or of a new one. The API answers a number for every timing and not
 * whether it is the check's own, so one that is the same as the default counts as following it.
 */
export function formOf(
	{ items, defaults }: AdaptersAnswer,
	check: AppliedCheck | null,
): CheckForm {
	const values: CheckForm["values"] = {};
	const json: CheckForm["json"] = {};
	for (const { name, fields } of items) {
		for (const field of fields) values[slotOf(field)] ??= typedOf(field, undefined);
		json[name] = "{}";
	}
	const used = check && items.find(({ name }) => name === check.adapter);
	if (used) {
		for (const field of used.fields) {
			values[slotOf(field)] = typedOf(field, check.settings[field.key]);
		}
		json[used.name] = JSON.stringify(check.settings, null, 2);
	}
	const timings = Object.fromEntries(
		TIMINGS.map((timing) => {
			const isDefault = !check || check[timing] === defaults[timing];
			return [timing, isDefault ? "" : String(check[timing])];
		}),
	) as CheckForm["timings"];
	return { adapter: check ? used?.name : items[0]?.name, values, json, timings };
}

/**
 * Whether the settings are typed as JSON: the adapter describes no fields, or the check that
 * is stored has settings that the fields would not show, and that would be lost.
 */
export function isTypedAsJson(
	{ name, fields }: AdapterDescription,
	stored: Pick<AppliedCheck, "adapter" | "settings"> | null,
): boolean {
	if (fields.length === 0) return true;
	if (stored?.adapter !== name) return false;
	return !Object.entries(stored.settings).every(([key, value]) =>
		fields.some((field) => field.key === key && FITS[field.type](value)),
	);
}

/** What the form says, or why it says nothing that could be sent. */
export type Draft = { check: NewCheck; problem: null } | { check: null; problem: string };

/** @param stored the check that the form was made of. */
export function draftOf(
	{ items }: AdaptersAnswer,
	form: Readonly<CheckForm>,
	stored: AppliedCheck | null,
): Draft {
	const adapter = items.find(({ name }) => name === form.adapter);
	if (!adapter) {
		const isGone = stored && !items.some(({ name }) => name === stored.adapter);
		return problem(
			`Choose an adapter${isGone ? `. There is no ${stored.adapter} any more` : ""}`,
		);
	}

	let settings: Settings | null;
	if (isTypedAsJson(adapter, stored)) {
		settings = parseSettings(form.json[adapter.name] ?? "");
		if (!settings)
			return problem('The settings must be a JSON object, such as {"a": 1}');
	} else {
		for (const field of adapter.fields) {
			const wrong = problemOf(field, form.values[slotOf(field)]);
			if (wrong) return problem(`${field.label}: ${wrong}`);
		}
		const before = stored?.adapter === adapter.name ? stored.settings : {};
		settings = settingsOf(adapter.fields, form.values, before);
	}
	const timings = Object.fromEntries(
		TIMINGS.map((timing) => [timing, timingOf(form.timings[timing])]),
	);
	return { check: { adapter: adapter.name, settings, ...timings }, problem: null };
}

/** What a test found besides whether it passed: `HTTP 200`, `182 ms`, and why it failed. */
export function findingsOf({
	status,
	elapsedMs,
	message,
}: Pick<CheckTest, "status" | "elapsedMs" | "message">): string[] {
	const answered = status === null ? [] : [`HTTP ${status}`];
	const time = `${Math.round(elapsedMs)} ms`;
	// for many results the status is all there is to say
	const more = message && !answered.includes(message) ? [message] : [];
	return [...answered, time, ...more];
}

const problem = (text: string): Draft => ({ check: null, problem: text });

const isObject = (value: unknown): value is Settings =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a field of that type shows all there is to a stored value. */
const FITS: Record<AdapterField["type"], (value: unknown) => boolean> = {
	text: (value) => typeof value === "string",
	number: (value) => typeof value === "number",
	boolean: (value) => typeof value === "boolean",
	list: (value) =>
		Array.isArray(value) &&
		value.every((entry) => ["string", "number"].includes(typeof entry)),
	map: (value) =>
		isObject(value) &&
		Object.values(value).every((entry) => typeof entry === "string"),
};

/** A stored setting as the form holds it. One that does not fit counts as not set. */
function typedOf({ type }: AdapterField, stored: unknown): SettingValue {
	const value = FITS[type](stored) ? stored : undefined;
	if (type === "boolean") return value === true;
	if (type === "list") return ((value ?? []) as unknown[]).map(String);
	if (type === "map") {
		const entries = Object.entries((value ?? {}) as Record<string, string>);
		return rowsOf(
			Object.fromEntries(entries.map(([key, value]) => [key, { value }])),
		);
	}
	return String(value ?? "");
}

/** What the API could not tell, because it would not get what was typed. */
function problemOf({ type }: AdapterField, value: SettingValue | undefined) {
	if (type === "number" && Number.isNaN(Number(value))) return "this must be a number";
	if (type === "map") {
		const rows = filledRows(value as MetaRow[]);
		const repeated = rows[repeatedAt(rows)];
		if (repeated) return `two rows have the key "${repeated.key}"`;
	}
	return null;
}

/** The settings in the order they are stored in, so that the log shows only a real change. */
function settingsOf(
	fields: readonly AdapterField[],
	values: CheckForm["values"],
	stored: Settings,
): Settings {
	const typed = new Map(
		fields.map((field) => [
			field.key,
			settingOf(field, values[slotOf(field)], stored[field.key]),
		]),
	);
	const keys = new Set([...Object.keys(stored), ...typed.keys()]);
	return Object.fromEntries(
		[...keys]
			.map((key) => [key, typed.get(key)] as const)
			.filter(([, value]) => value !== undefined),
	);
}

/** What is sent for a field. `undefined` is nothing, as for every field that is empty. */
function settingOf(
	{ type, required }: AdapterField,
	value: SettingValue | undefined,
	stored: unknown,
): unknown {
	if (type === "boolean") {
		// "no" is said only where a "yes" or a "no" was
		return value === true || required || stored !== undefined
			? value === true
			: undefined;
	}
	if (type === "list") {
		const entries = addEntries([], value as string[]).map(
			// a status that is stored as a number stays one
			(text) =>
				(stored as unknown[] | undefined)?.find((was) => String(was) === text) ??
				text,
		);
		return entries.length > 0 ? entries : undefined;
	}
	if (type === "map") {
		const rows = filledRows(value as MetaRow[]);
		if (rows.length === 0) return undefined;
		return Object.fromEntries(rows.map(({ key, value }) => [key, value]));
	}
	const text = value as string;
	if (text.trim() === "") return undefined;
	return type === "number" ? Number(text) : text;
}

function parseSettings(text: string): Settings | null {
	if (text.trim() === "") return {};
	try {
		const value: unknown = JSON.parse(text);
		return isObject(value) ? value : null;
	} catch {
		return null;
	}
}

/** What is no number goes to the API as it is, which refuses it and says what it wants. */
function timingOf(text: string): unknown {
	if (text.trim() === "") return null;
	const number = Number(text);
	return Number.isNaN(number) ? text : number;
}
