/**
 * The client's build and its dev server.
 *
 * Every address in the build is relative (`base: "./"`), so one build works under any mount
 * path. What differs from one instance to another, the theme too, comes from the server when
 * the page runs.
 *
 * Several dev servers can run at once, each for an instance of its own: `ROLLCALL_DEV_PORT` is
 * where this one listens, and `ROLLCALL_DEV_SERVER` the instance that it is for.
 *
 * @module
 */

import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import manifest from "./package.json" with { type: "json" };

/** Where the instance listens: by default, where `node src/main.ts` does. */
const SERVER = process.env.ROLLCALL_DEV_SERVER || "http://127.0.0.1:21480";

/** Where this dev server listens. */
const DEV_PORT = Number(process.env.ROLLCALL_DEV_PORT || 21481);

/** What the server answers also in development. */
const SERVER_PATHS = ["/api", "/health", "/id", "/theme.css", "/manifest.json"];

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

/** Puts the version next to the page, for those that are open: `src/lib/version.svelte.ts`. */
const versionFile: Plugin = {
	name: "rollcall:version",
	apply: "build",
	generateBundle() {
		const source = JSON.stringify({ version: manifest.version });
		this.emitFile({ type: "asset", fileName: "version.json", source });
	},
};

export default defineConfig({
	base: "./",
	// one for each dev server: Vite allows only one at a time in the same directory
	cacheDir: here(`./node_modules/.vite/${DEV_PORT}`),
	plugins: [svelte(), tailwindcss(), versionFile],
	build: {
		outDir: here("../dist/client"),
		// it is outside this package, where Vite would leave old files alone
		emptyOutDir: true,
	},
	server: {
		port: DEV_PORT,
		// the server has to know this address (PUBLIC_URL), so another port would not do
		strictPort: true,
		proxy: Object.fromEntries(SERVER_PATHS.map((path) => [path, SERVER])),
		fs: {
			// this package, what it shares with the server, and the installed packages
			allow: [here("./"), here("../src"), here("../node_modules")],
		},
	},
});
