/**
 * The colour of what is around the page: the status bar of a phone, and the title bar of the
 * window when rollcall is installed as an app. It is the page's own background, so the two
 * look like one.
 *
 * @module
 */

/** Tells the browser the background that the page has now. */
export function matchWindow(): void {
	let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
	if (!meta) {
		meta = document.createElement("meta");
		meta.name = "theme-color";
		document.head.append(meta);
	}
	// a value, because a variable of the theme would not count here
	meta.content = getComputedStyle(document.body).backgroundColor;
}

/** Does it now, and whenever the page turns light or dark, whoever turned it. */
export function followScheme(): void {
	matchWindow();
	new MutationObserver(matchWindow).observe(document.documentElement, {
		attributeFilter: ["class"],
	});
}
