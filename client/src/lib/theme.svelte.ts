/**
 * The colours that the page is in, out of those that the instance offers. Light and dark are
 * another choice, which every theme has.
 *
 * @module
 */

import { session } from "./session.svelte.ts";
import { cookieValue, themeCookie } from "./themes.ts";
import { matchWindow } from "./window-color.ts";

class Theme {
	/** What was chosen since the page was loaded. Before that the cookie tells. */
	#chosen: string | null = $state(null);

	/** All to choose from. The first is the instance's own. */
	readonly names = $derived(session.options?.themes ?? []);

	/** The one that is on. One that is no longer offered counts as none, as on the server. */
	readonly current = $derived.by(() => {
		const name =
			this.#chosen ??
			cookieValue(document.cookie, session.options?.themeCookie ?? "");
		return this.names.find((one) => one === name) ?? this.names[0];
	});

	/** Keeps the choice for another year. Safari forgets it a week after the last time. */
	renew(): void {
		if (this.current !== undefined) this.#keep(this.current);
	}

	/** Changes the colours and keeps the choice. Rejects when they did not come. */
	async choose(name: string): Promise<void> {
		const before = this.current;
		if (name === before || before === undefined) return;
		this.#keep(name);
		try {
			await loadStylesheet();
		} catch (e) {
			// unless something else was chosen in the meantime
			if (this.current === name) this.#keep(before);
			throw e;
		}
	}

	#keep(name: string): void {
		const { themeCookie: cookie } = session.options ?? {};
		if (!cookie) return;
		this.#chosen = name;
		// Without a cookie it is the instance's own, also when that is another one some day.
		const theme = name === this.names[0] ? null : name;
		// biome-ignore lint/suspicious/noDocumentCookie: the other way is not in every browser
		document.cookie = themeCookie(cookie, theme, location.href);
	}
}

/**
 * Asks for the theme anew, which the server chooses by the cookie. The old one stays until the
 * new one is there, so the page is never without colours, and the new one is at its place,
 * after the bundled stylesheet.
 */
function loadStylesheet(): Promise<void> {
	const old = document.querySelectorAll<HTMLLinkElement>('link[href^="./theme.css"]');
	const link = document.createElement("link");
	link.rel = "stylesheet";
	// another address each time, or the browser could take what it has
	link.href = `./theme.css?${Date.now()}`;
	return new Promise((resolve, reject) => {
		link.onload = () => {
			for (const one of old) one.remove();
			matchWindow();
			resolve();
		};
		link.onerror = () => {
			link.remove();
			reject(new Error("The theme could not be loaded. Try again in a moment"));
		};
		const last = old[old.length - 1];
		if (last) last.after(link);
		else document.body.prepend(link);
	});
}

export const theme = new Theme();
