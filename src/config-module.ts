/**
 * The config module: a JavaScript file that default-exports the options, or a function
 * that receives the options read from the environment and returns the final ones. It can
 * hold functions, which is how a custom check adapter reaches the stock image.
 *
 * @module
 */

import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ConfigError, type RollcallOptions } from "./options.ts";

/** The sections merged one level deep; every other key replaces. */
const NESTED = ["idgate", "probe", "alerts", "freeze", "retention", "ui"] as const;

/**
 * Loads the config module at `path` and merges its options over `fromEnv`.
 *
 * Top-level keys replace, `idgate`, `probe`, `alerts`, `freeze`, `retention` and `ui` merge
 * one level deep, and a key whose value is `undefined` changes nothing, at either level.
 * With no path (or an empty one) there is no config module and `fromEnv` comes back as it
 * is. A relative path is resolved against the working directory.
 *
 * @throws {ConfigError} when the path is set and the file does not exist, when the module
 *   does not load, or when its default export is neither an options object nor a function
 *   returning one.
 */
export async function loadConfigModule(
	path: string | null | undefined,
	fromEnv: RollcallOptions,
): Promise<RollcallOptions> {
	if (path === undefined || path === null || path.trim() === "") return { ...fromEnv };

	const file = resolve(path.trim());
	const found = await stat(file).catch(() => null);
	if (!found?.isFile()) {
		throw new ConfigError(
			`the config module does not exist or is not a file: ${file}`,
			"ROLLCALL_CONFIG",
		);
	}

	let mod: { default?: unknown };
	try {
		mod = await import(pathToFileURL(file).href);
	} catch (e) {
		const reason = e instanceof Error ? e.message : String(e);
		throw new ConfigError(
			`the config module failed to load (${file}): ${reason}`,
			"ROLLCALL_CONFIG",
		);
	}

	let exported = mod.default;
	if (typeof exported === "function") exported = await exported({ ...fromEnv });
	if (!isPlainObject(exported)) {
		throw new ConfigError(
			`the config module must default-export an options object, ` +
				`or a function that returns one (${file})`,
			"ROLLCALL_CONFIG",
		);
	}
	return mergeOptions(fromEnv, exported as RollcallOptions);
}

/** Merges `over` onto `base` the way the config module is merged over the environment. */
export function mergeOptions(
	base: RollcallOptions,
	over: RollcallOptions,
): RollcallOptions {
	const out: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(over)) {
		if (value === undefined) continue;
		const prev = out[key];
		out[key] =
			(NESTED as readonly string[]).includes(key) &&
			isPlainObject(prev) &&
			isPlainObject(value)
				? { ...prev, ...withoutUndefined(value) }
				: value;
	}
	return out as RollcallOptions;
}

function withoutUndefined(value: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
