/**
 * The theme that a person chose, as the browser keeps it: in a cookie, which the server reads
 * when the page asks for its colours (`src/theme.ts`).
 *
 * @module
 */

const YEAR_SEC = 365 * 24 * 60 * 60;

/** The value of a cookie, or `null` without one. `cookies` is `document.cookie`. */
export function cookieValue(cookies: string, name: string): string | null {
	for (const pair of cookies.split(";")) {
		const [key = "", ...value] = pair.trim().split("=");
		if (key === name) return value.join("=");
	}
	return null;
}

/**
 * What to give to `document.cookie` to keep a theme, or with `null` to forget it.
 *
 * @param href the address of the page. The cookie is for all that is below it.
 */
export function themeCookie(name: string, theme: string | null, href: string): string {
	const { pathname, protocol } = new URL("./", href);
	return [
		`${name}=${theme ?? ""}`,
		`Path=${pathname}`,
		`Max-Age=${theme === null ? 0 : YEAR_SEC}`,
		"SameSite=Lax",
		...(protocol === "https:" ? ["Secure"] : []),
	].join("; ");
}

/** A theme's name for a person to read: `stone-teal-oasis` is "Stone teal oasis". */
export function themeLabel(name: string): string {
	const words = name.replaceAll("-", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}
