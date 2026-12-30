/**
 * What a phone or a computer needs to install the web UI as an app: its name, its icons, and
 * that it opens in a window of its own. The format is the W3C's web app manifest. It has
 * nothing to do with the manifest of the routes.
 *
 * The server makes it, because the name is the instance's: somebody can have two instances on
 * one phone. The icons are files of the client, and the same for all.
 *
 * There is no service worker with it. An installed app needs none, and a copy of the page that
 * opens without the server would show a state of health that is no longer true.
 *
 * @module
 */

import { type Demino, withETag } from "@marianmeres/demino";
import type { AppContext } from "./context.ts";
import { register } from "./routes/registry.ts";

/**
 * The ground of the icons, `client/public/favicon.svg`. It is what there is to see until the
 * page is loaded, which then says its own colour: `client/src/lib/window-color.ts`.
 */
const ICON_GROUND = "#27272a";

/** Every address in it is relative to its own, so it is right under any mount path. */
export function webManifest(instanceName: string) {
	return {
		// There is no `id`, which is then `start_url`. A relative one would not count from the
		// mount path, but from the root of the host, and be the same for all instances on it.
		name: instanceName,
		description: "What is deployed, whether it is up, and what is frozen",
		start_url: "./",
		scope: "./",
		display: "standalone",
		background_color: ICON_GROUND,
		theme_color: ICON_GROUND,
		icons: [
			{ src: "./icon-192.png", sizes: "192x192", type: "image/png" },
			{ src: "./icon-512.png", sizes: "512x512", type: "image/png" },
			// a phone cuts it into the shape that all of its icons have
			{
				src: "./icon-maskable-512.png",
				sizes: "512x512",
				type: "image/png",
				purpose: "maskable",
			},
		],
	};
}

export function registerWebManifestRoute(app: Demino, ctx: AppContext): void {
	const body = JSON.stringify(webManifest(ctx.options.instanceName));

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/manifest.json",
			// a browser asks for it without the cookie
			needs: "none",
			summary:
				"The name and the icons of the web UI, for who installs it as an app",
		},
		withETag(
			() =>
				new Response(body, {
					headers: {
						"content-type": "application/manifest+json",
						// the name can be another one after a restart
						"cache-control": "no-cache",
					},
				}),
		),
	);
}
