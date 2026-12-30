/**
 * Starts the page.
 *
 * @module
 */

import "./app.css";
import { ColorScheme } from "@marianmeres/stuic";
import { mount } from "svelte";
import App from "./App.svelte";
import { session } from "./lib/session.svelte.ts";
import { theme } from "./lib/theme.svelte.ts";
import { version } from "./lib/version.svelte.ts";
import { followScheme } from "./lib/window-color.ts";

// In this order. `scheme.js` has set the class already, and only the second line tells the
// library: without it a stored choice counts as applied while it is not.
ColorScheme.configure({ key: "rollcall:color-scheme" });
ColorScheme.syncFromDom();
ColorScheme.configure({ followSystem: true });
followScheme();

const target = document.getElementById("app");
if (!target) throw new Error("the page has no #app");

mount(App, { target });
void session.start().then(() => theme.renew());
// the dev server has no such file, and changes the page by itself
if (import.meta.env.PROD) version.start();
