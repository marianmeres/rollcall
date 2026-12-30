import type { Page } from "@playwright/test";
import {
	expect,
	expectNoSidewaysScroll,
	expectOpen,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";

const isPhone = () => test.info().project.name === "phone";

const tileOf = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });

const helpOf = (page: Page, title: string) =>
	page.getByRole("button", { name: `Help: ${title}`, exact: true });

const popoverOf = (page: Page, title: string) =>
	page.getByRole("dialog", { name: title, exact: true });

/** The screens that have a guide, each with a title that is in it. */
const GUIDES: [screen: string, hash: string, topic: string][] = [
	["overview", "#/", "The boxes"],
	["endpoint", "#/endpoints/acme-shop", "Who is told of an outage"],
	["dependencies", "#/dependencies", "Tree and drawing"],
	["freezes", "#/freezes", "What a freeze is"],
	["log", "#/log", "What is in the log"],
	["agents", "#/agents", "What an agent is"],
	["add", "#/add", "What to paste"],
];

test("each tile says what it counts, and how that comes about", async ({ page }) => {
	test.skip(isPhone(), "a touch screen has no tooltips, but the guide has the same");
	await signIn(page);
	for (const [name, text] of [
		["1 down", "failed several times in a row"],
		["1 impaired", "something that it requires is down"],
		["1 zombie", "That is the lifecycle Retired."],
		["1 not triaged", "Nobody has chosen its lifecycle yet"],
		["1 no owner", "neither an app owner nor a deploy owner"],
		["3 frozen now", "A freeze that runs now covers it"],
	] as const) {
		await tileOf(page, name).hover();
		const tooltip = page.getByRole("tooltip").filter({ hasText: text });
		await expect(tooltip).toBeVisible();
		await expect(tileOf(page, name)).toHaveAccessibleDescription(new RegExp(text));
		if (name === "1 impaired") {
			await expectReadable(page);
			await shot(page, "help-tile");
		}
	}

	// with the keyboard alone
	await page.mouse.move(0, 0);
	await expect(page.getByRole("tooltip")).toHaveCount(0);
	await tileOf(page, "1 down").focus();
	await expect(page.getByRole("tooltip")).toContainText("failed several times");
});

test("a badge and the head of a column have a tooltip too", async ({ page }) => {
	test.skip(isPhone(), "a touch screen has no tooltips");
	await signIn(page);
	const tooltip = page.getByRole("tooltip");
	await page.locator('[data-health="impaired"]').hover();
	await expect(tooltip).toContainText("something that it requires is down");
	await page.locator('[data-lifecycle="live"]').first().hover();
	await expect(tooltip.filter({ hasText: "People are told" })).toBeVisible();
	await page.getByRole("columnheader", { name: "Owners" }).getByText("Owners").hover();
	await expect(tooltip.filter({ hasText: "Whom to ask" })).toBeVisible();
});

test("a tap on a tile only filters", async ({ page }) => {
	test.skip(!isPhone(), "it is about a touch screen");
	await signIn(page);
	await tileOf(page, "1 down").tap();
	await expect(tileOf(page, "1 down")).toHaveAttribute("aria-pressed", "true");
	// longer than a tooltip waits
	await page.waitForTimeout(500);
	await expect(page.getByRole("tooltip")).toHaveCount(0);
});

for (const [screen, hash, topic] of GUIDES) {
	test(`the guide of ${screen} explains the screen`, async ({ page }) => {
		await signIn(page, hash);
		const opener = page.getByRole("button", { name: "About this page" });
		await opener.click();
		const dialog = page.getByRole("dialog", { name: "About this page" });
		await expectOpen(dialog);
		await expect(dialog.getByRole("heading", { name: topic })).toBeVisible();
		await expectReadable(page);
		await expectNoSidewaysScroll(page);
		await shot(page, `help-guide-${screen}`);

		await page.keyboard.press("Escape");
		await expect(dialog).toHaveCount(0);
		await expect(opener).toBeFocused();
	});
}

test("a section explains itself, and gives the focus back", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	const help = helpOf(page, "Depends on");
	const popover = popoverOf(page, "Depends on");

	await help.click();
	await expect(popover).toBeInViewport({ ratio: 1 });
	await expect(popover).toContainText("While it is down, this endpoint is impaired.");
	await expect(popover.getByRole("document")).toBeFocused();
	await expect(help).toHaveAttribute("aria-expanded", "true");
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "help-section");

	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);
	await expect(help).toBeFocused();

	// the same button closes it
	await help.click();
	await expect(popover.getByRole("document")).toBeFocused();
	await help.click();
	await expect(popover).toHaveCount(0);
	await expect(help).toBeFocused();

	// with the keyboard it goes on from the button
	await page.keyboard.press("Enter");
	await expect(popover.getByRole("document")).toBeFocused();
	await page.keyboard.press("Tab");
	await expect(popover).toHaveCount(0);
	await expect(help).not.toBeFocused();
	const region = page.getByRole("region", { name: "Depends on", exact: true });
	await expect(region.locator(":focus")).toHaveCount(1);
});

test("one explanation takes the place of another", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	for (const title of ["Owners", "Metadata", "Notes"]) {
		await helpOf(page, title).click();
		await expect(popoverOf(page, title).getByRole("document")).toBeFocused();
		await expect(page.getByRole("dialog")).toHaveCount(1);
	}
	await page.getByRole("heading", { level: 1 }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the keys of the filter are explained in it", async ({ page }) => {
	await signIn(page);
	await helpOf(page, "The filter").click();
	const popover = popoverOf(page, "The filter");
	await expect(popover).toBeInViewport({ ratio: 1 });
	await expect(popover).toContainText("zombie, untriaged or unowned");
	await shot(page, "help-filter");
});

test("in a dialog, only the explanation is closed", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const dialog = page.getByRole("dialog", { name: "Edit acme-demo-api" });
	await expectOpen(dialog);
	// the first field has the focus, and no "?" before it
	await expect(dialog.getByLabel("Name", { exact: true })).toBeFocused();
	await dialog.getByLabel("Name", { exact: true }).fill("Not saved");

	const popover = popoverOf(page, "Lifecycle");
	await helpOf(page, "Lifecycle").click();
	await expect(popover.getByRole("document")).toBeFocused();
	await expectReadable(page);
	await shot(page, "help-field");
	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);
	await expect(helpOf(page, "Lifecycle")).toBeFocused();
	await expect(dialog).toBeVisible();

	// so does a click beside it
	await helpOf(page, "Lifecycle").click();
	await expect(popover.getByRole("document")).toBeFocused();
	// the end of the title's line: the explanation can be over the title itself
	const title = dialog.getByRole("heading", { name: "Edit acme-demo-api" });
	const box = await title.boundingBox();
	if (!box) throw new Error("The dialog has no title");
	await title.click({ position: { x: box.width - 4, y: box.height / 2 } });
	await expect(popover).toHaveCount(0);
	await expect(dialog).toBeVisible();
	await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Not saved");
});

test("an explanation that is put elsewhere stays open", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	// The library shows it in the middle of the page when it finds no room beside the "?". It
	// decides that a frame after it opened, so a screenshot at that moment can cause it too.
	await page.evaluate(() =>
		Object.defineProperty(window, "innerWidth", {
			configurable: true,
			get: () => 300,
		}),
	);
	const help = helpOf(page, "Depends on");
	const popover = popoverOf(page, "Depends on");
	await help.click();
	await expect(page.locator(".stuic-popover-fallback")).toBeVisible();
	// longer than one that closes takes to go
	await page.waitForTimeout(400);
	await expect(popover.getByRole("document")).toBeFocused();
	await expect(help).toHaveAttribute("aria-expanded", "true");

	await page.keyboard.press("Escape");
	await expect(popover).toHaveCount(0);
	await expect(help).toBeFocused();
});
