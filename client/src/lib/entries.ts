/**
 * What is typed as a list: short texts such as tags and owners, one after the other in one
 * field, and endpoints, one per line.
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
