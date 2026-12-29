import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { ConfigError, type RollcallOptions } from "../src/options.ts";
import { MAX_THEME_CSS, themeCookieName } from "../src/theme.ts";
import { type CallInit, type CallResult, makeApp, ORIGIN, PEOPLE } from "./helpers.ts";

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

describe("a theme that a person chose", () => {
	const ui = { theme: "stone", themes: ["mist", "zinc"], themeCss: ":root{}" };
	const name = themeCookieName({ publicUrl: ORIGIN, mountPath: "" });
	const chosen = (theme: string) => ({ cookie: `a=1; ${name}=${theme}; b=2` });

	test("is what their browser gets, without the instance's own CSS", async () => {
		const [mist, zinc] = await themeOf(ui, chosen("mist"), chosen("zinc"));
		assert.equal(mist?.text, bundled("mist"));
		assert.equal(zinc?.text, bundled("zinc"));
	});

	for (const theme of ["stone", "mauve", "nope", "../css/mist", "", "%"]) {
		test(`counts as none when it is no other one on the list: "${theme}"`, async () => {
			const [plain, res] = await themeOf(ui, {}, chosen(theme));
			assert.equal(res?.status, 200);
			assert.equal(res.text, plain?.text);
			assert.ok(res.text.startsWith(bundled("stone")));
		});
	}

	test("is asked for with the tag of another one, and comes", async () => {
		const [plain] = await themeOf(ui);
		const held = { "if-none-match": plain?.headers.get("etag") ?? "" };
		const [same, other] = await themeOf(
			ui,
			{ headers: held },
			{ ...chosen("mist"), headers: held },
		);
		assert.equal(same?.status, 304);
		assert.equal(other?.status, 200);
	});

	test("is kept apart for each instance on a host", () => {
		const nameAt = (publicUrl: string | null, mountPath = "") =>
			themeCookieName({ publicUrl, mountPath });
		const names = [
			nameAt(null),
			nameAt("http://localhost:3000"),
			nameAt("http://localhost:3001"),
			nameAt("http://localhost:3000", "/tools"),
		];
		assert.equal(new Set(names).size, names.length);
		for (const one of names) assert.match(one, /^rollcall_theme_[0-9a-f]{8}$/);
		assert.equal(nameAt("http://localhost:3000/tools", "/tools"), names[3]);
	});

	test("the page learns what there is to choose, and where to keep it", async () => {
		const t = await makeApp({ publicUrl: ORIGIN, ui });
		try {
			const { options } = (await t.call("GET", "/api/boot")).json;
			assert.deepEqual(options.themes, ["stone", "mist", "zinc"]);
			assert.equal(options.themeCookie, name);
		} finally {
			await t.rollcall.close();
		}
	});
});

describe("a theme that cannot be used is refused at the start", () => {
	test("a name that no bundled theme has", () =>
		refuses({ theme: "nope" }, "ui.theme", /^ui\.theme: .*"nope"/));

	test("such a name among those to choose from", () =>
		refuses({ themes: ["mist", "nope"] }, "ui.themes", /^ui\.themes: .*"nope"/));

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
