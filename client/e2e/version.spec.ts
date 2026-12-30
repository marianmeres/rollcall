import type { Page } from "@playwright/test";
import manifest from "../package.json" with { type: "json" };
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";

const FILE = "**/version.json?*";

const notice = (page: Page) =>
	page.getByRole("alert").filter({ hasText: "There is a new version of rollcall" });

/** The server has another version from now on. */
const deploy = (page: Page) =>
	page.route(FILE, (route) => route.fulfill({ json: { version: "999.0.0" } }));

/** One of the moments at which the page asks, so that no test waits for the next minute. */
const askNow = (page: Page) => page.evaluate(() => dispatchEvent(new Event("online")));

test("a page that is as new as the server's says nothing", async ({ page }) => {
	const asked = page.waitForResponse(FILE);
	await signIn(page);
	const answer = await asked;
	expect(await answer.json()).toEqual({ version: manifest.version });
	await expect(notice(page)).toHaveCount(0);
});

test("an open page tells of a new version, and a reload brings it", async ({ page }) => {
	const asked = page.waitForResponse(FILE);
	await signIn(page, "#/freezes");
	await asked;
	await expect(notice(page)).toHaveCount(0);

	await deploy(page);
	await askNow(page);
	await expect(notice(page)).toBeVisible();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "version");
	await page.emulateMedia({ colorScheme: "dark" });
	await shot(page, "version-dark");

	// what is loaded then is the new one
	await page.unroute(FILE);
	const askedAgain = page.waitForResponse(FILE);
	await notice(page).getByRole("button", { name: "Reload" }).click();
	await askedAgain;
	await expect(page.getByRole("heading", { name: "Freezes", level: 1 })).toBeVisible();
	await expect(notice(page)).toHaveCount(0);
});

test("a server that does not know its version changes nothing", async ({
	page,
	pageErrors,
}) => {
	pageErrors.allow(/status of 404/);
	await page.route(FILE, (route) =>
		route.fulfill({ status: 404, json: { error: { code: "not_found" } } }),
	);
	const asked = page.waitForResponse(FILE);
	await signIn(page);
	await asked;
	await expect(notice(page)).toHaveCount(0);
});
