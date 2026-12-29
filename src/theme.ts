/**
 * The colours of the web UI, as a stylesheet that the page loads: a bundled theme by its
 * name, then the instance's own CSS. Another theme needs no other build of the client.
 *
 * A person can have another one of the themes that the instance offers. Which one is in a
 * cookie that the page sets, so the right colours are there from the first paint, and nobody
 * has to be asked who the person is.
 *
 * @module
 */

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type Demino, parseCookies, withETag } from "@marianmeres/demino";
import type { AppContext } from "./context.ts";
import { ConfigError, publicAddress, type ResolvedOptions } from "./options.ts";
import { register } from "./routes/registry.ts";

const THEMES = "@marianmeres/design-tokens";

/** The most bytes `ui.themeCss` may have. */
export const MAX_THEME_CSS = 100_000;

export interface Stylesheets {
	/** The instance's theme with its own CSS: what everyone has who chose nothing. */
	own: string;
	/** The others that can be chosen, by name. */
	others: ReadonlyMap<string, string>;
}

/**
 * Puts the stylesheets together. The own CSS is only in the instance's: it is written for the
 * colours of that theme, and over those of another one it could not be read.
 *
 * @throws {ConfigError} when no bundled theme has a name, or the own CSS is too long.
 */
export async function buildThemes({
	theme,
	themes,
	themeCss,
}: Pick<ResolvedOptions["ui"], "theme" | "themes" | "themeCss">): Promise<Stylesheets> {
	const size = Buffer.byteLength(themeCss ?? "");
	if (size > MAX_THEME_CSS) {
		throw new ConfigError(
			`must have at most ${MAX_THEME_CSS} bytes (got ${size})`,
			"ui.themeCss",
		);
	}
	const bundled = await readBundled(theme, "ui.theme");
	const others = new Map<string, string>();
	for (const name of themes) {
		if (name !== theme) others.set(name, await readBundled(name, "ui.themes"));
	}
	return {
		own: themeCss === null ? bundled : `${bundled}\n${themeCss}\n`,
		others,
	};
}

/**
 * The name of the cookie with the theme a person chose. It is made from the instance's
 * address, because a browser gives a cookie to every port of a host, and two instances on
 * one host are two choices.
 */
export function themeCookieName(
	options: Pick<ResolvedOptions, "publicUrl" | "mountPath">,
): string {
	const address = publicAddress(options) ?? "";
	const id = createHash("sha256").update(address).digest("hex").slice(0, 8);
	return `rollcall_theme_${id}`;
}

async function readBundled(theme: string, option: string): Promise<string> {
	// the options let only letters, digits and dashes through, so it stays in the directory
	const file = new URL(import.meta.resolve(`${THEMES}/css/${theme}.css`));
	try {
		return await readFile(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		throw new ConfigError(`${THEMES} has no theme "${theme}"`, option);
	}
}

/** @param styles what `buildThemes` made. */
export function registerThemeRoute(
	app: Demino,
	ctx: AppContext,
	{ own, others }: Stylesheets,
): void {
	const cookieName = themeCookieName(ctx.options);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/theme.css",
			needs: "none",
			summary: "The colours of the web UI, light and dark, as a stylesheet",
		},
		withETag((req) => {
			const chosen = parseCookies(req.headers.get("cookie"))[cookieName] ?? "";
			// one that is no longer offered counts as none
			return new Response(others.get(chosen) ?? own, {
				headers: {
					"content-type": "text/css; charset=utf-8",
					// so every use asks here, and the tag is that of the chosen one
					"cache-control": "no-cache",
				},
			});
		}),
	);
}
