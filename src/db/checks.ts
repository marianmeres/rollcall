/**
 * How each endpoint is checked: an adapter, its settings and three timings. An endpoint has
 * one check or none.
 *
 * This is only what is configured. What the checks found is kept elsewhere.
 *
 * @module
 */

import {
	type Driver,
	decode,
	decodeRow,
	deleteFrom,
	json,
	type Row,
	sql,
	upsert,
} from "@marianmeres/sqlkit";
import type { Actor } from "../actor.ts";
import type { Bus } from "../bus.ts";
import { invalid } from "../errors.ts";
import type { ResolvedOptions } from "../options.ts";
import { resolveAdapters } from "../probe/adapters.ts";
import type { CheckAdapter } from "../probe/types.ts";
import { diffFields } from "./diff.ts";
import { requireEndpoint } from "./endpoints.ts";
import { appendLog } from "./log.ts";

/** A check as it is stored. A timing that is `null` follows the instance default. */
export interface Check {
	/** The name of a built-in adapter or of a custom one. */
	adapter: string;
	/** What they mean is for the adapter to say. */
	settings: Record<string, unknown>;
	intervalSec: number | null;
	timeoutSec: number | null;
	/** How many failures in a row mean "down". */
	downAfter: number | null;
}

/** A check with a number for every timing: its own, or the instance default. */
export interface AppliedCheck extends Check {
	intervalSec: number;
	timeoutSec: number;
	downAfter: number;
}

/** A check as a caller sends it. What is left out is empty, or follows the default. */
export type NewCheck = Pick<Check, "adapter"> & Partial<Check>;

/** What a write needs besides the database. The app's context is one. */
export interface CheckWriteContext {
	now: () => number;
	options: Pick<ResolvedOptions, "adapters" | "probe">;
	/**
	 * Gets `check.changed` once the write is done. A caller with a transaction of its own
	 * passes a bus that holds the events back: see `holdBack`.
	 */
	bus: Pick<Bus, "publish">;
}

const FIELDS = ["adapter", "settings", "intervalSec", "timeoutSec", "downAfter"] as const;

/** The smallest and the largest value of each timing. */
const LIMITS = {
	intervalSec: [10, 86_400],
	timeoutSec: [1, 60],
	downAfter: [1, 10],
} as const;

/**
 * Sets the whole check of an endpoint, in place of the one it has. One that is the same as
 * before writes and publishes nothing.
 *
 * @returns the check as it is stored.
 * @throws {ApiError} `unknown_endpoint`, and as `validateCheck` does.
 */
export async function setCheck(
	db: Driver,
	ctx: CheckWriteContext,
	actor: Readonly<Actor>,
	endpointId: string,
	input: NewCheck,
): Promise<Check> {
	const check = validateCheck(ctx.options, input);

	const isChanged = await db.savepoint(async (tx) => {
		await requireEndpoint(tx, endpointId);
		const before = await getCheck(tx, endpointId);
		const changed = before ? Object.keys(diffFields(before, check, FIELDS)) : FIELDS;
		if (changed.length === 0) return false;

		const time = ctx.now();
		await tx.query(
			upsert(
				"check_config",
				{
					endpoint_id: endpointId,
					adapter: check.adapter,
					settings: json(check.settings),
					interval_sec: check.intervalSec,
					timeout_sec: check.timeoutSec,
					down_after: check.downAfter,
					updated_at: new Date(time).toISOString(),
					updated_by: actor.name,
				},
				{ conflict: ["endpoint_id"] },
			),
		);
		await appendLog(tx, () => time, actor, {
			action: "check.set",
			endpointId,
			summary: before
				? `Changed the check of ${endpointId}: ${changed.join(", ")}`
				: `Set the check of ${endpointId}: ${check.adapter}`,
			data: { before, after: check },
		});
		return true;
	});
	if (isChanged) ctx.bus.publish("check.changed", { endpointId, check });
	return check;
}

/**
 * Removes the check, so that the endpoint is not monitored.
 *
 * @returns whether there was one.
 */
export async function removeCheck(
	db: Driver,
	ctx: Pick<CheckWriteContext, "now" | "bus">,
	actor: Readonly<Actor>,
	endpointId: string,
): Promise<boolean> {
	const removed = await db.savepoint(async (tx) => {
		const before = await getCheck(tx, endpointId);
		if (!before) return false;
		await tx.query(deleteFrom("check_config", { endpoint_id: endpointId }));
		await appendLog(tx, ctx.now, actor, {
			action: "check.removed",
			endpointId,
			summary: `Removed the check of ${endpointId}: ${before.adapter}`,
			data: { before, after: null },
		});
		return true;
	});
	if (removed) ctx.bus.publish("check.changed", { endpointId, check: null });
	return removed;
}

/** The check of the endpoint, or `null` when it has none. */
export async function getCheck(db: Driver, endpointId: string): Promise<Check | null> {
	const { rows } = await db.query(
		sql`select * from check_config where endpoint_id = ${endpointId}`,
	);
	return rows[0] ? toCheck(rows[0]) : null;
}

/** Every check by the id of its endpoint. One without a check is not in the map. */
export async function listChecks(db: Driver): Promise<Map<string, Check>> {
	const { rows } = await db.query(sql`select * from check_config order by endpoint_id`);
	return new Map(rows.map((row) => [row.endpoint_id as string, toCheck(row)]));
}

/** The timings a check really has. `defaults` is the `probe` part of the options. */
export function applyDefaults(
	check: Check,
	defaults: Pick<AppliedCheck, keyof typeof LIMITS>,
): AppliedCheck {
	return {
		...check,
		intervalSec: check.intervalSec ?? defaults.intervalSec,
		timeoutSec: check.timeoutSec ?? defaults.timeoutSec,
		downAfter: check.downAfter ?? defaults.downAfter,
	};
}

/**
 * The adapter with that name.
 *
 * @throws {ApiError} `unknown_adapter` with the names there are as `allowed`.
 */
export function requireAdapter(
	options: Pick<ResolvedOptions, "adapters">,
	name: string,
): CheckAdapter {
	const adapters = resolveAdapters(options);
	const adapter = adapters.get(name);
	if (adapter) return adapter;
	const allowed = [...adapters.keys()];
	throw invalid("unknown_adapter", `The adapter must be one of ${allowed.join(", ")}`, {
		field: "adapter",
		allowed,
	});
}

/**
 * The check as it would be stored. It comes from a request body, so the types are checked
 * too, and a misspelled name is refused rather than lost.
 *
 * @throws {ApiError} `unknown_field`, `unknown_adapter`, `bad_value`, and `bad_settings` with
 *   the words of the adapter.
 */
export function validateCheck(
	options: CheckWriteContext["options"],
	input: NewCheck,
): Check {
	for (const field of Object.keys(input)) {
		if ((FIELDS as readonly string[]).includes(field)) continue;
		throw invalid(
			"unknown_field",
			`${field} is not one of the fields: ${FIELDS.join(", ")}`,
			{ field, allowed: FIELDS },
		);
	}
	const adapter = requireAdapter(options, input.adapter);
	const settings = checkSettings(input.settings);
	const refusal = adapter.validate?.(settings);
	if (refusal) throw invalid("bad_settings", refusal, { field: "settings" });

	const check: Check = {
		adapter: input.adapter,
		settings,
		intervalSec: checkTiming(input.intervalSec, "intervalSec"),
		timeoutSec: checkTiming(input.timeoutSec, "timeoutSec"),
		downAfter: checkTiming(input.downAfter, "downAfter"),
	};
	// two defaults that do not fit together are not the caller's to correct
	if (check.intervalSec !== null || check.timeoutSec !== null) {
		const { intervalSec, timeoutSec } = applyDefaults(check, options.probe);
		if (timeoutSec >= intervalSec) {
			throw invalid(
				"bad_value",
				`The time limit of ${timeoutSec} s is not below the interval of ${intervalSec} s`,
				{ field: check.timeoutSec === null ? "intervalSec" : "timeoutSec" },
			);
		}
	}
	return check;
}

function checkSettings(value: unknown): Record<string, unknown> {
	if (value === undefined || value === null) return {};
	if (typeof value === "object" && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	throw invalid("bad_value", "settings must be an object", { field: "settings" });
}

function checkTiming(value: unknown, field: keyof typeof LIMITS): number | null {
	if (value === undefined || value === null) return null;
	const [min, max] = LIMITS[field];
	if (Number.isInteger(value) && Number(value) >= min && Number(value) <= max) {
		return Number(value);
	}
	throw invalid("bad_value", `${field} must be a whole number from ${min} to ${max}`, {
		field,
		min,
		max,
	});
}

function toCheck(row: Row): Check {
	const r = decodeRow(row, { settings: decode.json });
	return {
		adapter: r.adapter as string,
		settings: r.settings as Record<string, unknown>,
		intervalSec: r.interval_sec as number | null,
		timeoutSec: r.timeout_sec as number | null,
		downAfter: r.down_after as number | null,
	};
}
