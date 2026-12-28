/**
 * The client's build and its dev server.
 *
 * Every address in the build is relative (`base: "./"`), so one build works under any mount
 * path. What differs from one instance to another, the theme too, comes from the server when
 * the page runs.
 *
 * @module
 */

import { fileURLToPath } from "node:url";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

/** Where `node src/main.ts` listens when nothing else is said. */
const SERVER = "http://127.0.0.1:21480";

/** What the server answers also in development. */
const SERVER_PATHS = ["/api", "/health", "/id", "/theme.css"];

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
	base: "./",
	plugins: [svelte(), tailwindcss()],
	build: {
		outDir: here("../dist/client"),
		// it is outside this package, where Vite would leave old files alone
		emptyOutDir: true,
	},
	server: {
		port: 21481,
		// the server has to know this address (PUBLIC_URL), so another port would not do
		strictPort: true,
		proxy: Object.fromEntries(SERVER_PATHS.map((path) => [path, SERVER])),
		fs: {
			// this package, what it shares with the server, and the installed packages
			allow: [here("./"), here("../src"), here("../node_modules")],
		},
	},
});
