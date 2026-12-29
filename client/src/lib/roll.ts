/**
 * The roll in a sentence: how many of the endpoints are up, and what the others are.
 *
 * @module
 */

import type { Health } from "./types.ts";

/** What is not up, the worst first, each as it reads after its count. */
const OTHERS = [
	["down", "down"],
	["impaired", "impaired"],
	["unknown", "with no result yet"],
	["none", "not monitored"],
] as const satisfies [Health, string][];

/** `7 of 9 endpoints are up: 1 down, 1 not monitored.` Empty when there is no endpoint. */
export function rollOf(items: readonly { health: { state: Health } }[]): string {
	const total = items.length;
	if (total === 0) return "";
	const count = (state: Health) =>
		items.filter(({ health }) => health.state === state).length;
	const up = count("up");
	if (up === total) {
		return total === 1 ? "The one endpoint is up." : `All ${total} endpoints are up.`;
	}
	const others = OTHERS.map(([state, words]) => ({ n: count(state), words }))
		.filter(({ n }) => n > 0)
		.map(({ n, words }) => `${n} ${words}`);
	const are = total === 1 ? "endpoint is" : "endpoints are";
	return `${up} of ${total} ${are} up: ${others.join(", ")}.`;
}
