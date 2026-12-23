/**
 * Every endpoint, as the API last told it. The screens read it from here, and call `refresh`
 * after a write.
 *
 * @module
 */

import { api, errorText } from "./api.ts";
import { type Poll, startPoll } from "./poll.ts";
import type { CatalogAnswer, CatalogCounts, CatalogItem } from "./types.ts";

class Catalog {
	items: CatalogItem[] = $state.raw([]);
	/** `null` until the first answer. */
	counts: CatalogCounts | null = $state.raw(null);
	/** Why the last request failed. What is shown is then older than it should be. */
	error: string | null = $state(null);

	#poll: Poll | null = null;

	/** Asks now and then every `refreshSec`, while the page is visible. */
	start(refreshSec: number): void {
		this.stop();
		this.#poll = startPoll(
			(signal) => this.#load(signal),
			refreshSec * 1000,
			document,
		);
	}

	/** Asks no more, and forgets what it knows. */
	stop(): void {
		this.#poll?.stop();
		this.#poll = null;
		this.items = [];
		this.counts = null;
		this.error = null;
	}

	/** Asks now. It is done when the answer to this very request is here. */
	async refresh(): Promise<void> {
		await this.#poll?.refresh();
	}

	async #load(signal: AbortSignal): Promise<void> {
		try {
			const { items, counts } = await api.get<CatalogAnswer>("api/endpoints", {
				signal,
			});
			if (signal.aborted) return;
			this.items = items;
			this.counts = counts;
			this.error = null;
		} catch (e) {
			if (!signal.aborted) this.error = errorText(e);
		}
	}
}

export const catalog = new Catalog();
