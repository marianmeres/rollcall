/**
 * One set of an endpoint's metadata as a form holds it: rows of a key and a value, and what
 * of them a write has to send.
 *
 * @module
 */

import type { MetaValue } from "./types.ts";

export interface MetaRow {
	key: string;
	value: string;
}

/** A copy, so that the form can change it. */
export function rowsOf(values: Record<string, Pick<MetaValue, "value">>): MetaRow[] {
	return Object.entries(values).map(([key, { value }]) => ({ key, value }));
}

/**
 * The rows without those that nothing was typed into. A value stays as it was typed, and an
 * empty one is a value when it has a key.
 */
export function filledRows(rows: readonly MetaRow[]): MetaRow[] {
	return rows
		.map(({ key, value }) => ({ key: key.trim(), value }))
		.filter(({ key, value }) => key !== "" || value.trim() !== "");
}

/** Where a key is that an earlier row has too, or -1. Only one of the two could be sent. */
export function repeatedAt(rows: readonly MetaRow[]): number {
	return rows.findIndex(({ key }, i) => rows.findIndex((row) => row.key === key) < i);
}

/**
 * Only the keys that are different, so that a write leaves alone what somebody else has set
 * in the meantime. A key that is gone is `null`, which removes it.
 */
export function rowChanges(
	before: readonly MetaRow[],
	after: readonly MetaRow[],
): Record<string, string | null> {
	const [stored, wanted] = [before, after].map(
		(rows) => new Map(filledRows(rows).map(({ key, value }) => [key, value])),
	) as [Map<string, string>, Map<string, string>];
	// not by assignment, which for a key such as `__proto__` does something else
	return Object.fromEntries([
		...[...wanted].filter(([key, value]) => stored.get(key) !== value),
		...[...stored.keys()].filter((key) => !wanted.has(key)).map((key) => [key, null]),
	]);
}
