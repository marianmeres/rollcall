import type { Page } from "@playwright/test";
import type { Boot } from "../src/lib/types.ts";
import {
	expect,
	expectDark,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, BACKGROUND } from "./instance.ts";

const choice = (page: Page, name: string) =>
	page.getByRole("main").getByRole("radio", { name, exact: true });

const themes = (page: Page) => page.getByRole("combobox", { name: "Theme" });

/** The background is the instance's own CSS, which is only in its own theme. */
const expectOwnTheme = (page: Page, yes = true) => {
	const body = expect(page.locator("body"));
	return (yes ? body : body.not).toHaveCSS("background-color", BACKGROUND);
};

const stylesheets = (page: Page) => page.locator('link[href*="theme.css"]');

test("the account's menu leads to the settings", async ({ page }) => {
	await signIn(page);
	await page.getByRole("button", { name: `Account of ${ANNA.name}` }).click();
	await page.getByRole("menuitem", { name: "Settings" }).click();
	await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
	await expect(page.getByRole("menu")).toHaveCount(0);
	await expect(page).toHaveTitle("Settings · rollcall");
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	// the three are in one line, also on a phone
	const tops = await page
		.getByRole("radiogroup", { name: "Color scheme" })
		.getByRole("radio")
		.evaluateAll((radios) => radios.map((el) => el.getBoundingClientRect().top));
	expect(tops).toHaveLength(3);
	expect(new Set(tops).size).toBe(1);
	await shot(page, "settings");
});

test("without a sign-in the menu has the settings, and no way out", async ({ page }) => {
	await page.route("**/api/boot", async (route) => {
		const response = await route.fetch();
		const boot: Boot = await response.json();
		const actor = { ...boot.actor, name: "local", displayName: null, email: null };
		const open = { ...boot, auth: "open", loginUrl: null, logoutUrl: null, actor };
		await route.fulfill({ response, json: open });
	});
	await signIn(page, "#/", "local");
	await page.getByRole("button", { name: "Account of local" }).click();
	await expect(page.getByRole("menuitem")).toHaveText(["Settings"]);
});

test("dark is kept over a reload", async ({ page }) => {
	await signIn(page, "#/settings");
	await expect(choice(page, "System")).toBeChecked();
	await expectDark(page, false);

	await choice(page, "Dark").click();
	await expectDark(page);
	await expectReadable(page);
	await shot(page, "settings-dark");

	await page.reload();
	await expect(choice(page, "Dark")).toBeChecked();
	await expectDark(page);
});

test("system follows the system", async ({ page }) => {
	await signIn(page, "#/settings");
	await choice(page, "Dark").click();
	await expectDark(page);

	await choice(page, "System").click();
	await expectDark(page, false);
	await page.emulateMedia({ colorScheme: "dark" });
	await expectDark(page);

	// also from the first paint
	await page.reload();
	await expect(choice(page, "System")).toBeChecked();
	await expectDark(page);
	await page.emulateMedia({ colorScheme: "light" });
	await expectDark(page, false);
});

test("another theme comes at once, and is kept over a reload", async ({
	page,
	pageErrors,
}) => {
	// the scripts that it stops
	pageErrors.allow(/assets\/.*\.js/);
	await signIn(page, "#/settings");
	await expect(themes(page).getByRole("option")).toHaveText([
		"Zinc",
		"Monokai pink",
		"Slate teal ocean",
		"Stone orange earth",
	]);
	await expect(themes(page)).toHaveValue("zinc");
	await expectOwnTheme(page);

	await themes(page).selectOption("Monokai pink");
	await expect(themes(page)).toHaveValue("monokai-pink");
	await expectOwnTheme(page, false);
	await expect(stylesheets(page)).toHaveCount(1);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "settings-theme");
	await choice(page, "Dark").click();
	await expectDark(page);
	await shot(page, "settings-theme-dark");
	await choice(page, "Light").click();

	// before any script of the app: the stylesheet itself is the chosen one
	await page.route("**/assets/*.js", (route) => route.abort());
	await page.reload({ waitUntil: "commit" });
	await expectOwnTheme(page, false);
	await page.unroute("**/assets/*.js");
	await page.reload();
	await expect(themes(page)).toHaveValue("monokai-pink");
	await expectOwnTheme(page, false);

	await themes(page).selectOption("Zinc");
	await expectOwnTheme(page);
	await expect(stylesheets(page)).toHaveCount(1);
	const cookies = await page.context().cookies();
	expect(cookies.filter(({ name }) => name.startsWith("rollcall_theme"))).toEqual([]);
});

test("the last of several quick choices is the one that stays", async ({ page }) => {
	await signIn(page, "#/settings");
	for (const name of ["Monokai pink", "Zinc", "Slate teal ocean", "Zinc"]) {
		await themes(page).selectOption(name);
	}
	await expect(stylesheets(page)).toHaveCount(1);
	await expect(themes(page)).toHaveValue("zinc");
	await expectOwnTheme(page);
});

test("a theme that does not come changes nothing", async ({ page, pageErrors }) => {
	pageErrors.allow(/theme\.css/);
	await signIn(page, "#/settings");
	await page.route("**/theme.css?*", (route) => route.abort());
	await themes(page).selectOption("Monokai pink");
	await expect(page.getByText("The theme could not be loaded")).toBeVisible();
	await expect(themes(page)).toHaveValue("zinc");
	await expectOwnTheme(page);
	await expect(stylesheets(page)).toHaveCount(1);
	await page.reload();
	await expect(themes(page)).toHaveValue("zinc");
});

test("with one theme only there is nothing to choose", async ({ page }) => {
	await page.route("**/api/boot", async (route) => {
		const response = await route.fetch();
		const boot: Boot = await response.json();
		if (boot.options) boot.options.themes = ["zinc"];
		await route.fulfill({ response, json: boot });
	});
	await signIn(page, "#/settings");
	await expect(choice(page, "System")).toBeChecked();
	await expect(themes(page)).toHaveCount(0);
});
