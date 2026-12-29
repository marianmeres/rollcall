/**
 * The addresses of the screens. They are in the hash of the page's address, so that the
 * build works under any mount path, and so are a screen's filters: `#/log?actor=jana`.
 *
 * @module
 */

import { SimpleRouter } from "@marianmeres/simple-router";

export type Screen =
	| "overview"
	| "add"
	| "endpoint"
	| "dependencies"
	| "freezes"
	| "log"
	| "agents"
	| "transfer"
	| "settings"
	/** An address that leads to no screen. */
	| "unknown";

export interface Route {
	screen: Screen;
	/** The endpoint it is about, on the two screens that have one. */
	id: string | null;
	/** What follows the `?`, decoded. */
	query: Record<string, string>;
}

const to = (screen: Screen) => (params: Record<string, string> | null) => ({
	screen,
	id: params?.id ?? null,
});

const router = new SimpleRouter<Omit<Route, "query">>({
	"/": to("overview"),
	"/add": to("add"),
	"/endpoints/[id]": to("endpoint"),
	"/dependencies/[id]?": to("dependencies"),
	"/freezes": to("freezes"),
	"/log": to("log"),
	"/agents": to("agents"),
	"/transfer": to("transfer"),
	"/settings": to("settings"),
});

/** @param hash `location.hash`. An empty one is the overview. */
export function parseHash(hash: string): Route {
	const address = hash.replace(/^#/, "");
	const at = address.indexOf("?");
	const path = at < 0 ? address : address.slice(0, at);
	const query = at < 0 ? "" : address.slice(at + 1);
	return {
		...(router.exec(path || "/") || to("unknown")(null)),
		query: Object.fromEntries(new URLSearchParams(query)),
	};
}

/** The address with another query. A value that is empty is left out. */
export function withQuery(hash: string, query: Record<string, string>): string {
	const [path] = hash.split("?", 1);
	const filled = Object.entries(query).filter(([, value]) => value !== "");
	const text = new URLSearchParams(filled).toString();
	return `${path || "#/"}${text && `?${text}`}`;
}
