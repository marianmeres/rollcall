import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cookieValue, themeCookie, themeLabel } from "../client/src/lib/themes.ts";

describe("cookieValue", () => {
	const cases: [cookies: string, value: string | null][] = [
		["", null],
		["theme=stone", "stone"],
		["a=1; theme=stone; b=2", "stone"],
		["my_theme=stone; themes=stone", null],
		["theme=", ""],
		["theme=a=b", "a=b"],
		["theme", ""],
	];
	for (const [cookies, value] of cases) {
		test(`"${cookies}" has ${JSON.stringify(value)}`, () => {
			assert.equal(cookieValue(cookies, "theme"), value);
		});
	}
});

describe("themeCookie", () => {
	test("is for the instance's own path only, and for a year", () => {
		assert.equal(
			themeCookie(
				"t",
				"stone",
				"http://localhost:3000/rc/index.html?a=/b#/settings",
			),
			"t=stone; Path=/rc/; Max-Age=31536000; SameSite=Lax",
		);
	});

	test("goes only over https when the page came that way", () => {
		assert.equal(
			themeCookie("t", "stone", "https://ops.example.com/#/settings"),
			"t=stone; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
		);
	});

	test("is taken back at the same path", () => {
		assert.equal(
			themeCookie("t", null, "http://localhost:3000/rc/#/settings"),
			"t=; Path=/rc/; Max-Age=0; SameSite=Lax",
		);
	});
});

test("a theme is shown as words", () => {
	assert.equal(themeLabel("zinc"), "Zinc");
	assert.equal(themeLabel("stone-teal-oasis"), "Stone teal oasis");
});
