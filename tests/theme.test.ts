import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { ConfigError, type RollcallOptions } from "../src/options.ts";
import { MAX_THEME_CSS } from "../src/theme.ts";
import { type CallInit, type CallResult, makeApp, PEOPLE } from "./helpers.ts";

/** The stylesheet of a bundled theme, as the package has it. */
const bundled = (name: string): string =>
	readFileSync(
		new URL(import.meta.resolve(`@marianmeres/design-tokens/css/${name}.css`)),
		"utf8",
	);

async function themeOf(
	ui: RollcallOptions["ui"],
	...requests: CallInit[]
): Promise<CallResult[]> {
	const t = await makeApp({ ...PEOPLE, ui });
	try {
		const results = [];
		for (const init of requests.length > 0 ? requests : [{}]) {
			results.push(await t.call("GET", "/theme.css", init));
		}
		return results;
	} finally {
		await t.rollcall.close();
	}
}

async function cssOf(ui?: RollcallOptions["ui"]): Promise<string> {
	const [res] = await themeOf(ui);
	assert.equal(res?.status, 200);
	return res.text;
}

function refuses(ui: RollcallOptions["ui"], option: string, message: RegExp) {
	return assert.rejects(makeApp({ ui }), (e: unknown) => {
		assert.ok(e instanceof ConfigError, `expected a ConfigError, got ${e}`);
		assert.equal(e.option, option);
		assert.match(e.message, message);
		return true;
	});
}

describe("GET /theme.css", () => {
	test("is the zinc theme by default, light and dark, for anyone", async () => {
		const css = await cssOf();
		assert.equal(css, bundled("zinc"));
		assert.match(css, /^:root \{/m);
		assert.match(css, /^:root\.dark \{/m);
	});

	test("is another bundled theme by its name", async () => {
		const css = await cssOf({ theme: "slate-teal-ocean" });
		assert.equal(css, bundled("slate-teal-ocean"));
		assert.notEqual(css, bundled("zinc"));
	});

	test("has the instance's own CSS after the theme, so that it wins", async () => {
		const themeCss = ":root { --stuic-color-primary: #c0ffee; } /* žltá */";
		const css = await cssOf({ theme: "stone", themeCss });
		assert.ok(css.startsWith(bundled("stone")));
		assert.equal(css.slice(bundled("stone").length).trim(), themeCss);
	});

	test("is a stylesheet that a browser asks for again, and gets when it has changed", async () => {
		const [first] = await themeOf({});
		const etag = first?.headers.get("etag") ?? "";
		assert.equal(first?.headers.get("content-type"), "text/css; charset=utf-8");
		assert.equal(first?.headers.get("cache-control"), "no-cache");
		assert.match(etag, /^"[^"]+"$/);

		const held = { headers: { "if-none-match": etag } };
		// another process with the same options answers with the same tag
		const [same] = await themeOf({}, held);
		assert.deepEqual([same?.status, same?.text], [304, ""]);
		const [changed] = await themeOf({ themeCss: ":root{}" }, held);
		assert.equal(changed?.status, 200);
		assert.notEqual(changed?.headers.get("etag"), etag);
	});
});

describe("a theme that cannot be used is refused at the start", () => {
	test("a name that no bundled theme has", () =>
		refuses({ theme: "nope" }, "ui.theme", /^ui\.theme: .*"nope"/));

	for (const theme of ["../css/zinc", "css/zinc", "/etc/passwd"]) {
		test(`a name with a slash: ${theme}`, () =>
			refuses({ theme }, "ui.theme", /^ui\.theme: /));
	}

	test("own CSS over the limit, counted in bytes", async () => {
		const longest = "ž".repeat(MAX_THEME_CSS / 2);
		assert.ok((await cssOf({ themeCss: longest })).includes(longest));
		await refuses({ themeCss: `${longest}x` }, "ui.themeCss", /^ui\.themeCss: /);
	});
});
