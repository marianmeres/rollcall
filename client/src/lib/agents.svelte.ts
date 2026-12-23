/**
 * The agents, as the API last told them, for the screen that shows them all. It calls
 * `refresh` after a write.
 *
 * @module
 */

import { api, errorText } from "./api.ts";
import { type Poll, startPoll } from "./poll.ts";
import type { Agent, AgentsAnswer } from "./types.ts";

class Agents {
	/** `null` until the first answer. */
	items: Agent[] | null = $state.raw(null);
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
		this.items = null;
		this.error = null;
	}

	/** Asks now. It is done when the answer to this very request is here. */
	async refresh(): Promise<void> {
		await this.#poll?.refresh();
	}

	async #load(signal: AbortSignal): Promise<void> {
		try {
			const { items } = await api.get<AgentsAnswer>("api/agents", { signal });
			if (signal.aborted) return;
			this.items = items;
			this.error = null;
		} catch (e) {
			if (!signal.aborted) this.error = errorText(e);
		}
	}
}

export const agents = new Agents();
