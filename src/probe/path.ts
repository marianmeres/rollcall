/**
 * Reads one value out of a parsed JSON body.
 *
 * @module
 */

/**
 * The value at a path such as `db.status` or `nodes.0.version`, or `undefined` when there is
 * none. Only what the body itself holds is found, never what every object inherits. A key
 * that contains a dot cannot be reached.
 */
export function valueAt(body: unknown, path: string): unknown {
	let value = body;
	for (const key of path.split(".")) {
		if (typeof value !== "object" || value === null) return undefined;
		if (!Object.hasOwn(value, key)) return undefined;
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}
