import { expect, expectNoSidewaysScroll, expectReadable, shot, test } from "./helpers.ts";
import { ANNA } from "./instance.ts";

// The only spec that signs in through the form: the server allows five attempts in five
// minutes for a login, and this one makes two in each project.
test("a wrong password is refused with the API's message, the right one signs in", async ({
	page,
	pageErrors,
}) => {
	// the browser logs every such answer
	pageErrors.allow(/status of 401/);

	await page.goto("./");
	await page.getByLabel("Login").fill(ANNA.login);
	await page.getByLabel("Password").fill(`${ANNA.password}!`);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("alert")).toHaveText(
		"The login or the password is not right",
	);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "sign-in");

	await page.getByLabel("Password").fill(ANNA.password);
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
	await expect(page.getByLabel("Password")).toHaveCount(0);
});
