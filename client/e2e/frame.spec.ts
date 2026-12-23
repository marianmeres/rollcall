import type { Locator, Page } from "@playwright/test";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { BACKGROUND } from "./instance.ts";

/** The six links, each with the heading it leads to. */
const LINKS = [
	["Overview", "Overview"],
	["Dependencies", "Dependencies"],
	["Freezes", "Freezes"],
	["Log", "Log"],
	["Agents", "Agents"],
	["Import / export", "Import and export"],
] as const;

/** Opens the menu that the links are in on a phone. */
async function linksOf(page: Page): Promise<(name: string) => Locator> {
	const isPhone = test.info().project.name === "phone";
	const menu = page.getByRole("button", { name: "Open menu" });
	if (isPhone) await menu.click();
	else await expect(menu).toHaveCount(0);
	const role = isPhone ? "menuitem" : "link";
	return (name) => page.getByRole(role, { name, exact: true });
}

test("the frame has the six links", async ({ page }) => {
	await signIn(page);
	const link = await linksOf(page);
	for (const [name] of LINKS) await expect(link(name)).toBeVisible();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "frame");
});

test("each link opens a screen that can be read and does not scroll sideways", async ({
	page,
}) => {
	await signIn(page);
	for (const [name, heading] of LINKS) {
		const link = await linksOf(page);
		await link(name).click();
		await expect(
			page.getByRole("heading", { name: heading, level: 1 }),
		).toBeVisible();
		await expectReadable(page);
		await expectNoSidewaysScroll(page);
	}
});

const expectDark = (page: Page, yes = true) => {
	const root = expect(page.locator("html"));
	return yes ? root.toContainClass("dark") : root.not.toContainClass("dark");
};

test("dark is kept over a reload", async ({ page }) => {
	await signIn(page);
	await expectDark(page, false);

	await page.getByRole("radio", { name: "Dark mode" }).click();
	await expectDark(page);
	await shot(page, "frame-dark");

	await page.reload();
	await expect(page.getByRole("radio", { name: "Dark mode" })).toBeChecked();
	await expectDark(page);
});

test("system follows the system", async ({ page }) => {
	await signIn(page);
	await page.getByRole("radio", { name: "Dark mode" }).click();
	await expectDark(page);

	await page.getByRole("radio", { name: "System" }).click();
	await expectDark(page, false);
	await page.emulateMedia({ colorScheme: "dark" });
	await expectDark(page);

	// also from the first paint
	await page.reload();
	await expect(page.getByRole("radio", { name: "System" })).toBeChecked();
	await expectDark(page);
	await page.emulateMedia({ colorScheme: "light" });
	await expectDark(page, false);
});

test("the server's theme wins over the bundled one", async ({ page }) => {
	await signIn(page);
	await expectDark(page, false);
	await expect(page.locator("body")).toHaveCSS("background-color", BACKGROUND);
});
