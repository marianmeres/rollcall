/**
 * Who uses the page. The session itself is a cookie that the page cannot read; what is known
 * of it is what `GET /api/boot` answers.
 *
 * @module
 */

import { api, errorText } from "./api.ts";
import type { Boot } from "./types.ts";

class Session {
	/** `null` until the first answer. */
	boot: Boot | null = $state.raw(null);
	/** Why there is no first answer. */
	error: string | null = $state(null);

	/** `null` when nobody is signed in. */
	readonly actor = $derived(this.boot?.actor ?? null);
	/** The lists that forms and filters offer. `null` when nobody is signed in. */
	readonly options = $derived(this.boot?.options ?? null);

	constructor() {
		// the cookie has run out, or the person is no longer on the list
		api.onResponse(({ status }) => {
			if (status === 401 && this.actor) this.#end();
		});
	}

	/** Asks who is signed in. The page starts with it. */
	async start(): Promise<void> {
		this.error = null;
		try {
			await this.#load();
		} catch (e) {
			this.error = errorText(e);
		}
	}

	/** Rejects when the API refuses. */
	async signIn(login: string, password: string): Promise<void> {
		await api.post("api/login", { login, password });
		await this.#load();
	}

	/** Rejects when the API did not confirm it: the session may go on, and so does the page. */
	async signOut(): Promise<void> {
		await api.post("api/logout");
		this.#end();
	}

	/** What an action of the log is called, for a person to read. */
	actionLabel(action: string): string {
		const known = this.options?.logActions.find((one) => one.action === action);
		return known?.label ?? action;
	}

	async #load(): Promise<void> {
		this.boot = await api.get<Boot>("api/boot");
	}

	/** The address stays, so that signing in again leads to the same screen. */
	#end(): void {
		if (!this.boot) return;
		const { instanceName, auth } = this.boot;
		this.boot = { instanceName, auth };
	}
}

export const session = new Session();
