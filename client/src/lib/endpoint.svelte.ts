/**
 * The endpoint whose page is open, as the API last told it. The parts of the page read it
 * from here, and call `refresh` after a write.
 *
 * @module
 */

import { HTTP_ERROR } from "@marianmeres/http-utils";
import { api, errorText } from "./api.ts";
import { type Poll, startPoll } from "./poll.ts";
import type { EndpointAnswer } from "./types.ts";

class OpenEndpoint {
	/** `null` until the first answer, and when there is no such endpoint. */
	current: EndpointAnswer | null = $state.raw(null);
	/** There is no endpoint with that id. */
	isMissing = $state(false);
	/** Why the last request failed. What is shown is then older than it should be. */
	error: string | null = $state(null);

	#poll: Poll | null = null;

	/** Asks now and then every `refreshSec`, while the page is visible. */
	start(id: string, refreshSec: number): void {
		this.stop();
		this.#poll = startPoll(
			(signal) => this.#load(id, signal),
			refreshSec * 1000,
			document,
		);
	}

	/** Asks no more, and forgets what it knows. */
	stop(): void {
		this.#poll?.stop();
		this.#poll = null;
		this.current = null;
		this.isMissing = false;
		this.error = null;
	}

	/** Asks now. It is done when the answer to this very request is here. */
	async refresh(): Promise<void> {
		await this.#poll?.refresh();
	}

	async #load(id: string, signal: AbortSignal): Promise<void> {
		try {
			const answer = await api.get<EndpointAnswer>(
				`api/endpoints/${encodeURIComponent(id)}`,
				{ signal },
			);
			if (signal.aborted) return;
			this.current = answer;
			this.error = null;
		} catch (e) {
			if (signal.aborted) return;
			if (e instanceof HTTP_ERROR.NotFound) {
				// asking on would only fill the console
				this.stop();
				this.isMissing = true;
			} else {
				this.error = errorText(e);
			}
		}
	}
}

export const endpoint = new OpenEndpoint();
