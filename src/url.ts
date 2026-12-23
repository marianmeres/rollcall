/**
 * What makes two URLs the same endpoint.
 *
 * This file imports nothing: the graph functions use it, and the client bundles those.
 *
 * @module
 */

/** The text as a URL when it is one with a listed scheme (`"https:"`), else `null`. */
export function parseUrl(text: string, schemes: readonly string[]): URL | null {
	if (!URL.canParse(text)) return null;
	const url = new URL(text);
	return schemes.includes(url.protocol) ? url : null;
}

/**
 * The key two URLs share when they point at the same place: the origin in lower case,
 * without the default port, and the path without a trailing slash. The query and the
 * fragment do not count; the case of the path does.
 *
 * A text that is not an `http` or `https` URL is its own key, which no URL has.
 */
export function urlKey(url: string): string {
	const parsed = parseUrl(url, ["http:", "https:"]);
	if (!parsed) return url;
	// the parser has lower-cased the origin and dropped the default port
	return parsed.origin + parsed.pathname.replace(/\/$/, "");
}
