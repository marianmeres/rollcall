/**
 * The screen that is shown. It follows the address bar, so a link is a plain `<a href>`.
 *
 * @module
 */

import { parseHash, type Route, withQuery } from "./routes.ts";

/** A browser refuses to have the address changed at every key, so it waits for a pause. */
const PAUSE_MS = 200;

class CurrentRoute {
	current: Route = $state.raw(parseHash(location.hash));

	#pause: ReturnType<typeof setTimeout> | undefined;

	constructor() {
		addEventListener("hashchange", () => {
			clearTimeout(this.#pause);
			this.current = parseHash(location.hash);
		});
	}

	/**
	 * Changes filters of the screen that is shown: `route.setQuery({ q: "acme" })`. An empty
	 * value removes one. `current` has it at once and the address bar after a pause, without
	 * a step in the history.
	 */
	setQuery(changes: Record<string, string>): void {
		const hash = withQuery(location.hash, { ...this.current.query, ...changes });
		this.current = parseHash(hash);
		const before = location.hash;
		clearTimeout(this.#pause);
		this.#pause = setTimeout(() => {
			// a link may have been followed, and its event is still to come
			if (location.hash === before) history.replaceState(history.state, "", hash);
		}, PAUSE_MS);
	}
}

export const route = new CurrentRoute();
