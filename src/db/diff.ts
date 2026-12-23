/**
 * What a change changed, in the shape the log stores.
 *
 * @module
 */

/** The value before and after, for each field that changed. */
export type FieldChanges<K extends string = string> = {
	[P in K]?: { before: unknown; after: unknown };
};

/**
 * Compares the named fields of two objects by their JSON.
 *
 * A missing field and `undefined` count as `null`, so the result keeps both sides when it
 * is written as JSON. An empty result means that nothing changed.
 */
export function diffFields<T extends object, K extends keyof T & string>(
	before: T,
	after: T,
	keys: readonly K[],
): FieldChanges<K> {
	const changes: FieldChanges<K> = {};
	for (const key of keys) {
		const was = before[key] ?? null;
		const is = after[key] ?? null;
		if (JSON.stringify(was) !== JSON.stringify(is)) {
			changes[key] = { before: was, after: is };
		}
	}
	return changes;
}
