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
import { ANNA } from "./instance.ts";

const choice = (page: Page, name: string) =>
	page.getByRole("main").getByRole("radio", { name, exact: true });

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
		.getByRole("main")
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
