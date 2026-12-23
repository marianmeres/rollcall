import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

/** Read by the build's Svelte plugin and by svelte-check. */
export default {
	preprocess: vitePreprocess(),
};
