/**
 * The free keys and values of an endpoint, in two separate sets: one that people keep and
 * one that agents and the health check keep.
 *
 * Who may write which set is not decided here. This module stores, validates and logs.
 *
 * @module
 */

import { type Driver, deleteFrom, type Row, sql, upsert } from "@marianmeres/sqlkit";
import type { Actor } from "../actor.ts";
import { invalid } from "../errors.ts";
import type { FieldChanges } from "./diff.ts";
import { type CatalogContext, requireEndpoint } from "./endpoints.ts";
import { appendLog } from "./log.ts";

/** Whose set it is. The same key may be in both. */
export type MetaLevel = "people" | "agents";

export interface MetaValue {
	value: string;
	updatedAt: string;
	/** The actor's name. */
	updatedBy: string;
	updatedByKind: Actor["kind"];
}

/** Both sets of one endpoint, each by key. */
export interface EndpointMetadata {
	/** The people's. */
	meta: Record<string, MetaValue>;
	/** The agents'. */
	agentMeta: Record<string, MetaValue>;
}

/** What a key looks like. */
export const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** The most characters a value has. */
export const MAX_VALUE_LENGTH = 4000;
const MAX_KEYS = 100;

/** What each set is called outside this module, such as in a refusal. */
const FIELD = { people: "meta", agents: "agentMeta" } as const;

/**
 * Sets the given keys of one set, and removes those whose value is `null`. Keys that are
 * not given stay. A value is kept as written, and an empty one is a value.
 *
 * One call writes one log row, and none when it changes nothing. The row's data is
 * `{ changes, confirmed? }`: the flag is beside the keys, because a key may have its name.
 *
 * @param opts.confirmed the person was told that agents keep these values, and went on.
 * @returns the keys that changed.
 * @throws {ApiError} `unknown_endpoint`, or for a key or a value that breaks a limit. Then
 *   nothing is written.
 */
export async function setMetadata(
	db: Driver,
	ctx: Pick<CatalogContext, "now">,
	actor: Readonly<Actor>,
	endpointId: string,
	level: MetaLevel,
	changes: Record<string, string | null>,
	opts: { confirmed?: boolean } = {},
): Promise<string[]> {
	const sent = checkChanges(level, changes);

	return await db.savepoint(async (tx) => {
		await requireEndpoint(tx, endpointId);
		const time = ctx.now();
		const { rows } = await tx.query<{ key: string; value: string }>(
			sql`select key, value from metadata
				where endpoint_id = ${endpointId} and level = ${level}`,
		);
		const values = new Map(rows.map((row) => [row.key, row.value]));

		const diff: FieldChanges = {};
		for (const [key, value] of sent) {
			const before = values.get(key) ?? null;
			if (value === before) continue;
			diff[key] = { before, after: value };
			if (value === null) {
				values.delete(key);
				await tx.query(
					deleteFrom("metadata", { endpoint_id: endpointId, level, key }),
				);
			} else {
				values.set(key, value);
				await tx.query(
					upsert(
						"metadata",
						{
							endpoint_id: endpointId,
							level,
							key,
							value,
							updated_at: new Date(time).toISOString(),
							updated_by_kind: actor.kind,
							updated_by: actor.name,
						},
						{ conflict: ["endpoint_id", "level", "key"] },
					),
				);
			}
		}
		if (values.size > MAX_KEYS) {
			throw invalid(
				"too_many_keys",
				`An endpoint has up to ${MAX_KEYS} keys in ${FIELD[level]}`,
				{ field: FIELD[level] },
			);
		}

		const changed = Object.keys(diff);
		if (changed.length === 0) return changed;

		const data = opts.confirmed
			? { changes: diff, confirmed: true }
			: { changes: diff };
		if (level === "people") {
			await appendLog(tx, () => time, actor, {
				action: "meta.set",
				endpointId,
				summary: `Changed metadata of ${endpointId}: ${changed.join(", ")}`,
				data,
			});
		} else {
			await appendLog(tx, () => time, actor, {
				action: "agentmeta.set",
				endpointId,
				summary: `Changed agents' metadata of ${endpointId}: ${changed.join(", ")}`,
				data,
			});
		}
		return changed;
	});
}

/** Both sets of the endpoint, the keys in order. Both are empty when it has none. */
export async function getMetadata(
	db: Driver,
	endpointId: string,
): Promise<EndpointMetadata> {
	const { rows } = await db.query(
		sql`select * from metadata where endpoint_id = ${endpointId} order by key`,
	);
	return byEndpoint(rows).get(endpointId) ?? { meta: {}, agentMeta: {} };
}

/** Both sets of every endpoint, by its id. One without any metadata is not in the map. */
export async function listMetadata(db: Driver): Promise<Map<string, EndpointMetadata>> {
	const { rows } = await db.query(
		sql`select * from metadata order by endpoint_id, key`,
	);
	return byEndpoint(rows);
}

function byEndpoint(rows: Row[]): Map<string, EndpointMetadata> {
	const out = new Map<string, EndpointMetadata>();
	for (const row of rows) {
		const id = row.endpoint_id as string;
		const both = out.get(id) ?? { meta: {}, agentMeta: {} };
		out.set(id, both);
		both[FIELD[row.level as MetaLevel]][row.key as string] = {
			value: row.value as string,
			updatedAt: row.updated_at as string,
			updatedBy: row.updated_by as string,
			updatedByKind: row.updated_by_kind as Actor["kind"],
		};
	}
	return out;
}

/** The changes come from a request body, so the types are checked too. */
function checkChanges(level: MetaLevel, changes: unknown): [string, string | null][] {
	const field = FIELD[level];
	if (typeof changes !== "object" || changes === null || Array.isArray(changes)) {
		throw invalid("bad_value", `${field} must be an object of keys and values`, {
			field,
		});
	}
	const out: [string, string | null][] = [];
	for (const [key, value] of Object.entries(changes)) {
		if (!KEY.test(key)) {
			throw invalid(
				"bad_key",
				"A key is 1 to 64 letters, digits, dots, underscores and dashes, " +
					"and starts with a letter or a digit",
				{ field, key },
			);
		}
		if (value === undefined) continue;
		if (value !== null && typeof value !== "string") {
			throw invalid("bad_value", `The value of ${key} must be text or null`, {
				field,
				key,
			});
		}
		if (value !== null && value.length > MAX_VALUE_LENGTH) {
			throw invalid(
				"value_too_long",
				`The value of ${key} has more than ${MAX_VALUE_LENGTH} characters`,
				{ field, key },
			);
		}
		out.push([key, value]);
	}
	return out;
}
