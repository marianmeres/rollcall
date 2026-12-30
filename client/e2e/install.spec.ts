import type { Page } from "@playwright/test";
import { expect, expectDark, signIn, test } from "./helpers.ts";
import { BACKGROUND, MOUNT_PATH, origin } from "./instance.ts";

/** The colour of what a phone or a window draws around the page. */
const around = (page: Page) => page.locator('meta[name="theme-color"]');

/** The page's own background, whatever the theme makes of it. */
const background = (page: Page) =>
	page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test("the browser finds an app that it can install", async ({ page }) => {
	await signIn(page);
	const browser = await page.context().newCDPSession(page);
	const { url, errors, data } = await browser.send("Page.getAppManifest");
	expect(url).toBe(`${origin()}${MOUNT_PATH}/manifest.json`);
	expect(errors).toEqual([]);
	expect(JSON.parse(data ?? "")).toMatchObject({ name: "rollcall" });

	const { installabilityErrors } = await browser.send("Page.getInstallabilityErrors");
	const reasons = installabilityErrors.map(({ errorId }) => errorId);
	// a test has a window of its own that keeps nothing, and nothing is installed from one
	expect(reasons.filter((reason) => reason !== "in-incognito")).toEqual([]);
});

test("the icon for an iPhone is there", async ({ page }) => {
	await signIn(page);
	const link = page.locator('link[rel="apple-touch-icon"]');
	const address = await link.evaluate((el: HTMLLinkElement) => el.href);
	const response = await page.request.get(address);
	expect(response.status()).toBe(200);
	expect(response.headers()["content-type"]).toBe("image/png");
});

test("what is around the page has the page's colour, also after it changed", async ({
	page,
}) => {
	await signIn(page, "#/settings");
	await expect(around(page)).toHaveAttribute("content", BACKGROUND);

	await page.emulateMedia({ colorScheme: "dark" });
	await expectDark(page);
	await expect(around(page)).not.toHaveAttribute("content", BACKGROUND);
	await expect(around(page)).toHaveAttribute("content", await background(page));
	await page.emulateMedia({ colorScheme: "light" });
	await expect(around(page)).toHaveAttribute("content", BACKGROUND);

	const themes = page.getByRole("combobox", { name: "Theme" });
	await themes.selectOption("Monokai pink");
	await expect(around(page)).not.toHaveAttribute("content", BACKGROUND);
	await expect(around(page)).toHaveAttribute("content", await background(page));
	await themes.selectOption("Zinc");
	await expect(around(page)).toHaveAttribute("content", BACKGROUND);
	await expect(around(page)).toHaveCount(1);
});
