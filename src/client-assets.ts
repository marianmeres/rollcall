/**
 * The built client: one page and the files it loads, for anyone who asks. What the page
 * shows comes from the API, which knows who may see it.
 *
 * These are the only routes outside the manifest. There is no catch-all among them, so an
 * unknown path of the API stays its 404, and a wrong method its 405.
 *
 * @module
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type Demino,
	type DeminoContext,
	type ServeStaticOptions,
	serveStatic,
} from "@marianmeres/demino";
import { createHttpError } from "@marianmeres/http-utils";
import type { AppContext } from "./context.ts";
import { notFound } from "./errors.ts";

/** What the page may load and do. The UI library sets inline styles; no script is inline. */
export const CONTENT_SECURITY_POLICY = [
	"default-src 'self'",
	"script-src 'self'",
	"style-src 'self' 'unsafe-inline'",
	"img-src 'self' data:",
	"font-src 'self' data:",
	"connect-src 'self'",
	"object-src 'none'",
	"base-uri 'self'",
	"form-action 'self'",
	"frame-ancestors 'none'",
].join("; ");

/**
 * Adds the page and its files. They go after every other route, because the first route
 * that matches a path answers it.
 *
 * Without a build the API works all the same: the page is a 404 `client_missing`, and the
 * start logs a warning.
 */
export function registerClientRoutes(
	app: Demino,
	{ options, logger, onStart }: Pick<AppContext, "options" | "logger" | "onStart">,
): void {
	const { clientDir, mountPath } = options;

	onStart(() => {
		const page = join(clientDir, "index.html");
		if (existsSync(page)) return;
		logger.warn(`there is no web UI, only the API: ${page} does not exist`);
	});

	/** The files at the top keep their names from one build to the next. */
	const top: ServeStaticOptions = {
		fsRoot: clientDir,
		urlRoot: mountPath,
		headers: {
			// on all of them, because the page answers to `/index.html` too
			"content-security-policy": CONTENT_SECURITY_POLICY,
			"cache-control": "no-cache",
		},
	};

	/** These have a hash of their content in the name. */
	const assets: ServeStaticOptions = {
		fsRoot: join(clientDir, "assets"),
		urlRoot: `${mountPath}/assets`,
		headers: { "cache-control": "public, max-age=31536000, immutable" },
	};

	// it also redirects the mount path without the final slash, which the page's links need
	app.get("/", async (req, _info, c) => {
		const response = await serve(req, c, top);
		if (response.status === 404) {
			throw notFound(
				"client_missing",
				"The web UI is not built, only the API is here",
			);
		}
		return orThrow(response);
	});
	app.get("/assets/*", (req, _info, c) => serveFile(req, c, assets));
	app.get("/[file(.+\\..+)]", (req, _info, c) => serveFile(req, c, top));
}

function serve(
	req: Request,
	c: DeminoContext,
	options: ServeStaticOptions,
): Promise<Response> {
	// a cache may keep the answer for others, so it must not renew the caller's session
	c.headers.delete("set-cookie");
	return serveStatic(req, options);
}

async function serveFile(
	req: Request,
	c: DeminoContext,
	options: ServeStaticOptions,
): Promise<Response> {
	const response = await serve(req, c, options);
	// It would lead to the same path without its `..` or to a directory. Neither is a file.
	if (response.status === 301) throw createHttpError(404);
	return orThrow(response);
}

/** The refusals are plain text; thrown, they get the shape of every other error. */
function orThrow(response: Response): Response {
	if (response.status >= 400) throw createHttpError(response.status);
	return response;
}
