/**
 * Who uses the page. The session itself is a cookie that the page cannot read; what is known
 * of it is what `GET /api/boot` answers. People sign in on a page of idgate, which is another
 * document: this one leaves for it, and is loaded anew after that.
 *
 * @module
 */

import { loginAddress, signOut } from "@marianmeres/idgate/kit";
import { api, errorText } from "./api.ts";
import type { Boot } from "./types.ts";

class Session {
	/** `null` until the first answer. */
	boot: Boot | null = $state.raw(null);
	/** Why there is no first answer. */
	error: string | null = $state(null);

	/** `null` when nobody is signed in, or somebody who may not use rollcall. */
	readonly actor = $derived(this.boot?.actor ?? null);
	/** The lists that forms and filters offer. `null` without an actor. */
	readonly options = $derived(this.boot?.options ?? null);

	readonly #names = $derived(
		new Map(this.boot?.people?.map(({ id, name }) => [id, name])),
	);

	constructor() {
		// the cookie has run out, or the person is no longer on the list
		api.onResponse(({ status }) => {
			if (status === 401 && this.actor) this.#toSignIn();
		});
	}

	/** Asks who is signed in, and leaves to sign in when it is nobody. The page starts with it. */
	async start(): Promise<void> {
		this.error = null;
		try {
			this.boot = await api.get<Boot>("api/boot");
			if (!this.boot.actor && !this.boot.refused) this.#toSignIn();
		} catch (e) {
			this.error = errorText(e);
		}
	}

	/** Rejects when it was not confirmed: the session may go on, and so does the page. */
	async signOut(): Promise<void> {
		const { loginUrl, logoutUrl } = this.boot ?? {};
		if (!loginUrl || !logoutUrl) return;
		if (new URL(logoutUrl).origin !== location.origin) {
			// no request of this page may go there, but idgate's own page has a button for it
			location.assign(loginUrl);
			return;
		}
		if (!(await signOut(logoutUrl))) {
			throw new Error("Signing out did not work. Try again in a moment");
		}
		this.#toSignIn();
	}

	/** What an action of the log is called, for a person to read. */
	actionLabel(action: string): string {
		const known = this.options?.logActions.find((one) => one.action === action);
		return known?.label ?? action;
	}

	/** What to call whom a `createdBy` names: a person by name, and an agent as it is. */
	nameOf(who: string): string {
		return this.#names.get(who) ?? who;
	}

	/**
	 * Leaves for the page to sign in at, which leads back to the same screen. For somebody who
	 * is signed in there, that is at once. idgate does it only once in a row, so when such a
	 * session does not count here, the browser does not go back and forth for ever.
	 */
	#toSignIn(): void {
		if (!this.boot?.loginUrl) return;
		const { instanceName, auth, loginUrl, logoutUrl } = this.boot;
		this.boot = { instanceName, auth, loginUrl, logoutUrl };
		// not one more step in the history, which would only lead forward again
		location.replace(loginAddress(loginUrl, location.href));
	}
}

export const session = new Session();
