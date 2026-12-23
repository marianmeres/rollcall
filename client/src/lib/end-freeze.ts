/**
 * Ending a freeze, which the page of an endpoint offers and the screen of the freezes.
 *
 * @module
 */

import { api } from "./api.ts";
import { catalog } from "./catalog.svelte.ts";
import { endpoint } from "./endpoint.svelte.ts";
import { freezes } from "./freezes.svelte.ts";
import { confirm, noticeError, notices } from "./notices.ts";

/** Gets everything again that a freeze shows in. */
export async function refreshFrozen(): Promise<void> {
	await Promise.all([freezes.refresh(), endpoint.refresh(), catalog.refresh()]);
}

/**
 * Asks, and then ends the freeze now. One that has not started is cancelled by it.
 *
 * @param covers every endpoint that it protects, listed or not.
 */
export async function endFreeze(
	id: string,
	covers: string[],
	isUpcoming = false,
): Promise<void> {
	const isWanted = await (isUpcoming
		? confirm(
				`It will not protect ${inWords(covers)}. It stays in the list of the past ones.`,
				"Cancel this freeze?",
				"Cancel the freeze",
				"Keep it",
			)
		: confirm(
				`It then no longer protects ${inWords(covers)}. ` +
					"It stays in the list of the past ones.",
				"End this freeze now?",
				"End the freeze",
			));
	if (!isWanted) return;
	try {
		await api.post(`api/freezes/${encodeURIComponent(id)}/end`);
		notices.success(isUpcoming ? "The freeze is cancelled" : "The freeze has ended");
	} catch (e) {
		noticeError(e);
	}
	// also after a refusal, because then it is not as the page shows it
	await refreshFrozen();
}

/** `acme-api, acme-db and acme-deck` */
function inWords(ids: string[]): string {
	const last = ids.at(-1) ?? "any endpoint";
	return ids.length > 1 ? `${ids.slice(0, -1).join(", ")} and ${last}` : last;
}
