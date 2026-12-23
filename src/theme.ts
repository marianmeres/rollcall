/**
 * The colours of the web UI, as a stylesheet that the page loads: a bundled theme by its
 * name, then the instance's own CSS. Another theme needs no other build of the client.
 *
 * @module
 */

import { readFile } from "node:fs/promises";
import { type Demino, withETag } from "@marianmeres/demino";
import type { AppContext } from "./context.ts";
import { ConfigError, type ResolvedOptions } from "./options.ts";
import { register } from "./routes/registry.ts";

const THEMES = "@marianmeres/design-tokens";

/** The most bytes `ui.themeCss` may have. */
export const MAX_THEME_CSS = 100_000;

/**
 * Puts the stylesheet together.
 *
 * @throws {ConfigError} when no bundled theme has the name, or the own CSS is too long.
 */
export async function buildTheme({
	theme,
	themeCss,
}: Pick<ResolvedOptions["ui"], "theme" | "themeCss">): Promise<string> {
	const size = Buffer.byteLength(themeCss ?? "");
	if (size > MAX_THEME_CSS) {
		throw new ConfigError(
			`must have at most ${MAX_THEME_CSS} bytes (got ${size})`,
			"ui.themeCss",
		);
	}
	const bundled = await readBundled(theme);
	return themeCss === null ? bundled : `${bundled}\n${themeCss}\n`;
}

async function readBundled(theme: string): Promise<string> {
	// the options let only letters, digits and dashes through, so it stays in the directory
	const file = new URL(import.meta.resolve(`${THEMES}/css/${theme}.css`));
	try {
		return await readFile(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		throw new ConfigError(`${THEMES} has no theme "${theme}"`, "ui.theme");
	}
}

/** @param css what `buildTheme` made. */
export function registerThemeRoute(app: Demino, ctx: AppContext, css: string): void {
	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/theme.css",
			needs: "none",
			summary: "The colours of the web UI, light and dark, as a stylesheet",
		},
		withETag((_req, _info, c) => {
			// a cache may keep the answer for others, so it must not renew the caller's session
			c.headers.delete("set-cookie");
			return new Response(css, {
				headers: {
					"content-type": "text/css; charset=utf-8",
					"cache-control": "no-cache",
				},
			});
		}),
	);
}
