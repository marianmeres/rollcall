/**
 * The figures made from what the checks found: how much of the time an endpoint was up, and
 * how long it took to answer. Pure functions over the stored changes and results.
 *
 * @module
 */

import type { OwnState } from "./graph.ts";
import type { Sample } from "./health.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** A day of response times has at most one point for each of these: 288 of them. */
const SLOT_MS = 5 * 60 * 1000;

/** One point of the response-time line. */
export type ResponseTime = Pick<Sample, "at" | "ms" | "ok">;

/**
 * The share of a window, from 0 to 1, that was spent `up`, out of the time spent `up` or
 * `down`. The rest of the time says nothing: there was no result yet, or no check.
 *
 * @param changes oldest first. Those before the window only tell the state it begins in, so
 *   one list serves several windows that end at the same time.
 * @param stateAtStart the state before the first of the changes.
 * @returns `null` when no time was spent in either.
 */
export function uptime(
	changes: { at: string; to: OwnState }[],
	stateAtStart: OwnState,
	fromMs: number,
	toMs: number,
): number | null {
	const spent: Record<OwnState, number> = { up: 0, down: 0, unknown: 0, none: 0 };
	let state = stateAtStart;
	let since = fromMs;
	for (const { at, to } of changes) {
		const until = Math.min(Math.max(Date.parse(at), since), toMs);
		spent[state] += until - since;
		state = to;
		since = until;
	}
	spent[state] += toMs - since;
	const known = spent.up + spent.down;
	return known > 0 ? spent.up / known : null;
}

/**
 * The response times of the 24 hours up to a moment: of every 5 minutes, counted back from
 * it, the slowest result, passed or failed.
 *
 * @param samples oldest first, and so is what is returned.
 */
export function responseTimes(samples: Sample[], toMs: number): ResponseTime[] {
	const slowest = new Map<number, ResponseTime>();
	for (const { at, ms, ok } of samples) {
		const age = toMs - Date.parse(at);
		if (age < 0 || age >= DAY_MS) continue;
		const slot = Math.floor(age / SLOT_MS);
		const kept = slowest.get(slot);
		if (!kept || ms > kept.ms) slowest.set(slot, { at, ms, ok });
	}
	return [...slowest.values()];
}
