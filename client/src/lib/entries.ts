/**
 * What is typed as a list: short texts such as owners, one after the other in one field, and
 * endpoints, one per line. And what is picked from a list, such as tags.
 *
 * @module
 */

/** Something to choose instead of typing it. */
export interface Suggestion {
	/** What the field gets. */
	value: string;
	/** What is shown for it. The value, when it is missing. */
	label?: string;
}

/** More suggestions than these are no help. */
const MAX_SUGGESTIONS = 8;

const fold = (text: string): string => text.trim().toLowerCase();

/** The list with more at its end. An entry that is there already, in any case, is left out. */
export function addEntries(list: readonly string[], texts: readonly string[]): string[] {
	const entries = new Map(list.map((entry) => [fold(entry), entry]));
	for (const text of texts) {
		const entry = text.replace(/\s+/g, " ").trim();
		if (entry !== "" && !entries.has(fold(entry))) entries.set(fold(entry), entry);
	}
	return [...entries.values()];
}

/** Cuts a typed text at its commas. Only what is after the last one is still being typed. */
export function splitTyped(text: string): { complete: string[]; rest: string } {
	const complete = text.split(",");
	const rest = complete.pop() ?? "";
	return { complete, rest: rest.trimStart() };
}

/** Those that have the text in them, without what is taken. Every one has an empty text. */
export function suggest(
	all: readonly Suggestion[],
	text: string,
	taken: readonly string[],
): Suggestion[] {
	const wanted = fold(text);
	const without = new Set(taken.map(fold));
	return all
		.filter(({ value, label = "" }) => {
			if (without.has(fold(value))) return false;
			return [value, label].some((shown) => fold(shown).includes(wanted));
		})
		.slice(0, MAX_SUGGESTIONS);
}

/** Each text once, whatever its case, as it is written first. Empty ones are left out. */
export function distinct(texts: readonly string[]): string[] {
	const found = new Map<string, string>();
	for (const text of texts) {
		if (fold(text) !== "" && !found.has(fold(text)))
			found.set(fold(text), text.trim());
	}
	return [...found.values()];
}

/** An option of the UI library's picker. Its id is all there is to it. */
export interface PickerItem {
	id: string;
}

/** What is picked, as the library's picker holds it: `[{"id":"demo"}]`. */
export function toPicked(texts: readonly string[]): string {
	return JSON.stringify(texts.map((id): PickerItem => ({ id })));
}

/**
 * The other way. The library sorts what is picked, and here the order stays as it was with new
 * ones at the end, so that nothing has changed when nothing else was picked. A text that was
 * added there can have white space around it.
 */
export function fromPicked(picked: string, before: readonly string[]): string[] {
	const items = JSON.parse(picked || "[]") as PickerItem[];
	const texts = distinct(items.map(({ id }) => id));
	const kept = before.filter((text) => texts.includes(text));
	return [...kept, ...texts.filter((text) => !kept.includes(text))];
}

/**
 * The options that have the text in them. What is picked is among them although nothing
 * else has it yet, so that it can be taken back and is not offered as a new one.
 */
export function optionsFor(
	text: string,
	all: readonly string[],
	picked: readonly PickerItem[],
): PickerItem[] {
	return distinct([...picked.map(({ id }) => id), ...all])
		.filter((option) => fold(option).includes(fold(text)))
		.map((id) => ({ id }));
}

/** A line that is not empty. */
export interface TypedLine {
	line: string;
	/** Tells it from the others, also from an equal one, wherever it moves to. */
	key: string;
}

export function linesOf(text: string): TypedLine[] {
	const counts = new Map<string, number>();
	const lines = text.split(/\r?\n/).map((line) => line.trim());
	return lines
		.filter((line) => line !== "")
		.map((line) => {
			const count = (counts.get(line) ?? 0) + 1;
			counts.set(line, count);
			return { line, key: `${count} ${line}` };
		});
}
