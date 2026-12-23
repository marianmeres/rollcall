/**
 * What is frozen at a moment, and through what. Pure functions over the stored freezes and
 * the dependency graph.
 *
 * @module
 */

import type { Freeze } from "./db/freezes.ts";
import { type Graph, protectedBy } from "./graph.ts";

/** One reason an endpoint is frozen. */
export interface FrozenBy {
	freezeId: string;
	until: string;
	forWhom: string | null;
	reason: string | null;
	/** The listed endpoint that requires this one, or `null` when this one is listed. */
	via: string | null;
}

export interface Frozen {
	/** The latest end of the freezes that cover the endpoint. */
	until: string;
	/** Never empty. The freezes that list the endpoint itself come first. */
	by: FrozenBy[];
}

/** A freeze with all that it covers. */
export interface CoveringFreeze extends Freeze {
	/** What it protects besides the listed endpoints, because one of them requires it. */
	protects: string[];
}

/**
 * Where a freeze stands. Its start belongs to it and its end does not. One that was ended
 * or cancelled is past, whatever its times say.
 *
 * @param nowIso the moment, as the times are stored: an ISO string in UTC.
 */
export function phase(freeze: Freeze, nowIso: string): "running" | "upcoming" | "past" {
	if (freeze.endedAt !== null || freeze.to <= nowIso) return "past";
	return freeze.from <= nowIso ? "running" : "upcoming";
}

/**
 * Every endpoint that a running freeze covers: the listed ones, and everything they require
 * as the dependencies are now. An endpoint that is not frozen is not in the map.
 */
export function frozenNow(
	freezes: Freeze[],
	graph: Graph,
	nowIso: string,
): Map<string, FrozenBy[]> {
	const out = new Map<string, FrozenBy[]>();
	for (const freeze of freezes) {
		if (phase(freeze, nowIso) !== "running") continue;
		for (const [id, through] of protectedBy(graph, freeze.endpoints)) {
			const by = out.get(id) ?? [];
			out.set(id, by);
			for (const listed of through) {
				by.push({
					freezeId: freeze.id,
					until: freeze.to,
					forWhom: freeze.forWhom,
					reason: freeze.reason,
					via: listed === id ? null : listed,
				});
			}
		}
	}
	for (const by of out.values()) {
		by.sort((a, b) => Number(a.via !== null) - Number(b.via !== null));
	}
	return out;
}

/** Adds what the freeze protects, as the dependencies are now. */
export function withProtects(freeze: Freeze, graph: Graph): CoveringFreeze {
	const covered = [...protectedBy(graph, freeze.endpoints).keys()];
	const protects = covered.filter((id) => !freeze.endpoints.includes(id));
	return { ...freeze, protects };
}

/** The freeze state of one endpoint, from its entry in `frozenNow`. */
export function frozenState(by: FrozenBy[] = []): Frozen | null {
	const until = by
		.map((entry) => entry.until)
		.sort()
		.at(-1);
	return until === undefined ? null : { until, by };
}
