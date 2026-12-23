/**
 * The screen that is shown. It follows the address bar, so a link is a plain `<a href>`.
 *
 * @module
 */

import { parseHash, type Route } from "./routes.ts";

class CurrentRoute {
	current: Route = $state.raw(parseHash(location.hash));

	constructor() {
		addEventListener("hashchange", () => {
			this.current = parseHash(location.hash);
		});
	}
}

export const route = new CurrentRoute();
