import type { Page } from "@playwright/test";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, KAROL, MOUNT_PATH, origin } from "./instance.ts";

// The only spec that signs in on the page. That page is idgate's, and is tested there: this is
// about the way to it and back.

const GATE = `${origin()}${MOUNT_PATH}/id/`;

async function fillIn(page: Page, email: string, password: string): Promise<void> {
	await page.getByLabel("Email").fill(email);
	await page.getByLabel("Password").fill(password);
	await page.getByRole("button", { name: "Sign in" }).click();
}

test("whoever is not signed in is led to the sign-in page, and back to the screen", async ({
	page,
	pageErrors,
}) => {
	// the browser logs every such answer
	pageErrors.allow(/status of 401/);

	await page.goto("./#/endpoints/acme-db");
	await expect(page.getByLabel("Password")).toBeVisible();
	expect(page.url().startsWith(GATE)).toBe(true);
	await fillIn(page, ANNA.email, `${ANNA.password}!`);
	await expect(page.getByRole("alert")).toBeVisible();

	await fillIn(page, ANNA.email, ANNA.password);
	await expect(page.getByRole("heading", { name: "acme-db" })).toBeVisible();
	expect(page.url()).toBe(`${origin()}${MOUNT_PATH}/#/endpoints/acme-db`);
});

test("signing out leads to the sign-in page, and the session is over", async ({
	page,
}) => {
	await page.goto("./");
	await fillIn(page, ANNA.email, ANNA.password);
	await page.getByRole("button", { name: `Account of ${ANNA.name}` }).click();
	await expect(page.getByRole("menu")).toContainText(ANNA.email);
	await page.getByRole("menuitem", { name: "Sign out" }).click();
	await expect(page.getByLabel("Password")).toBeVisible();

	await page.goto("./");
	await expect(page.getByLabel("Password")).toBeVisible();
});

test("a session that ends meanwhile leads to the sign-in page", async ({
	page,
	pageErrors,
}) => {
	pageErrors.allow(/status of 401/);
	await signIn(page, "#/freezes");
	await page.context().clearCookies();
	await page.getByRole("link", { name: "acme" }).first().click();
	await expect(page.getByLabel("Password")).toBeVisible({ timeout: 20_000 });
});

test("somebody without access is told so, and can sign out", async ({ page }) => {
	await page.goto("./");
	await fillIn(page, KAROL.email, KAROL.password);
	await expect(page.getByText("You may not use rollcall")).toBeVisible();
	await expect(page.getByText(`${KAROL.name} (${KAROL.email})`)).toBeVisible();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "no-access");
	await page.getByRole("button", { name: "Sign out" }).click();
	await expect(page.getByLabel("Password")).toBeVisible();
});
