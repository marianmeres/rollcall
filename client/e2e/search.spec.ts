import type { Page } from "@playwright/test";
import type { Boot, SearchResult } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA } from "./instance.ts";

const API = "**/api/search?*";

const opener = (page: Page) => page.getByRole("button", { name: "Search", exact: true });

const field = (page: Page) => page.getByRole("textbox", { name: "Search", exact: true });

const hits = (page: Page) => page.getByRole("dialog").getByRole("option");

const hit = (page: Page, name: string) =>
	page.getByRole("dialog").getByRole("option", { name, exact: true });

const heading = (page: Page, name: string) =>
	page.getByRole("heading", { name, level: 1 });

/** The field has the focus a moment before the dialog is one for the browser too. */
async function expectOpen(page: Page): Promise<void> {
	await expect(page.locator("dialog[open]")).toHaveCount(1);
	await expect(field(page)).toBeFocused();
}

async function open(page: Page): Promise<void> {
	await opener(page).click();
	await expectOpen(page);
}

async function expectWellShown(page: Page, name: string): Promise<void> {
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, name);
}

test("the button opens it, and Escape closes it", async ({ page }) => {
	await signIn(page);
	await open(page);
	await expectWellShown(page, "search-empty");
	await page.keyboard.press("Escape");
	await expect(field(page)).toBeHidden();
	await expect(opener(page)).toBeFocused();
});

test("so does the shortcut, from anywhere", async ({ page }) => {
	await signIn(page);
	const filter = page.getByRole("searchbox", { name: "Filter" });
	await filter.focus();
	for (const shortcut of ["Meta+k", "Control+k"]) {
		await page.keyboard.press(shortcut);
		// once more changes nothing, however fast
		await page.keyboard.press(shortcut);
		await expectOpen(page);
		await page.keyboard.press(shortcut);
		await expectOpen(page);
		await page.keyboard.press("Escape");
		await expect(field(page)).toBeHidden();
		await expect(filter).toBeFocused();
	}
});

test("no other key does", async ({ page }) => {
	await signIn(page);
	const filter = page.getByRole("searchbox", { name: "Filter" });
	await filter.focus();
	for (const key of ["k", "/", "Control+Shift+k", "Alt+k", "Control+j"]) {
		await page.keyboard.press(key);
	}
	// what a browser sends when a suggestion of a field is picked
	await filter.evaluate((input) =>
		input.dispatchEvent(new Event("keydown", { bubbles: true })),
	);
	// it opens within a frame or two
	await page.waitForTimeout(200);
	await expect(field(page)).toHaveCount(0);
	expect(await filter.inputValue()).toContain("k/");
});

test("part of a name finds the endpoint, and Enter opens its page", async ({ page }) => {
	await signIn(page, "#/log");
	await page.keyboard.press("Control+k");
	await field(page).pressSequentially("demo ap");
	await expect(hits(page).first()).toHaveText("Acme demo API");
	await expect(page.getByRole("dialog")).toContainText("Endpoints");
	await expectWellShown(page, "search-endpoint");
	await field(page).press("Enter");
	await expect(page).toHaveURL(/#\/endpoints\/acme-demo-api$/);
	await expect(heading(page, "Acme demo API")).toBeVisible();
	await expect(field(page)).toBeHidden();

	// it is empty again
	await page.keyboard.press("Control+k");
	await expect(field(page)).toBeFocused();
	await expect(field(page)).toHaveValue("");
	await expect(hits(page)).toHaveCount(0);
});

test("Enter waits for the answer to what is typed", async ({ page }) => {
	await signIn(page);
	await open(page);
	await field(page).fill("billing");
	await expect(hit(page, "Billing API")).toBeVisible();
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(API, async (route) => {
		await held;
		await route.continue();
	});
	// the list is still that of the text before
	await field(page).fill("horizon");
	const asked = page.waitForRequest(/api\/search\?q=horizon/);
	await field(page).press("Enter");
	await asked;
	await expect(hit(page, "Billing API")).toBeVisible();
	await expect(page).toHaveURL(/#\/$/);
	release();
	await expect(page).toHaveURL(/#\/endpoints\/horizon-portal$/);
	await expect(field(page)).toBeHidden();
});

test("Escape takes back an Enter that has no answer yet", async ({ page }) => {
	await signIn(page);
	await open(page);
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route(API, async (route) => {
		await held;
		await route.continue();
	});
	const asked = page.waitForRequest(API);
	await field(page).fill("horizon");
	await field(page).press("Enter");
	await asked;
	await page.keyboard.press("Escape");
	await expect(field(page)).toBeHidden();
	const answered = page.waitForResponse(API);
	release();
	await (await answered).finished();
	await page.waitForTimeout(200);
	await expect(page).toHaveURL(/#\/$/);
});

test("another hit is reached with the arrows, or clicked", async ({ page }) => {
	await signIn(page);
	await open(page);
	await field(page).fill("billing");
	await expect(hit(page, "Billing worker")).toBeVisible();
	const second = (await hits(page).allInnerTexts())[1];
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown");
	await expect(hits(page).nth(1)).toHaveAttribute("aria-selected", "true");
	await page.keyboard.press("Enter");
	await expect(heading(page, String(second))).toBeVisible();

	await open(page);
	await field(page).fill("billing");
	await hits(page).first().click();
	await expect(heading(page, String(second))).toBeHidden();
	await expect(page).toHaveURL(/#\/endpoints\/billing-/);
	await expect(field(page)).toBeHidden();
});

test("whom it is for finds a freeze", async ({ page }) => {
	await signIn(page);
	await open(page);
	await field(page).fill("jana");
	const freeze = hit(page, "acme-sales-deck, for Jana (sales)");
	await expect(freeze).toBeVisible();
	await expect(page.getByRole("dialog")).toContainText("Freezes");
	await expectWellShown(page, "search-freeze");
	await freeze.click();
	await expect(heading(page, "Freezes")).toBeVisible();
	await expect(page).toHaveURL(/#\/freezes$/);
});

test("an agent leads to the agents, and an entry to the log", async ({ page }) => {
	await signIn(page);
	await open(page);
	await field(page).fill("deploy-bot");
	await hit(page, "deploy-bot").click();
	await expect(heading(page, "Agents")).toBeVisible();

	await open(page);
	const summary = "Created acme-shop";
	await field(page).fill(summary);
	await hits(page).filter({ hasText: summary }).click();
	await expect(heading(page, "Log")).toBeVisible();
	await expect(page.getByLabel("Text", { exact: true })).toHaveValue(
		new RegExp(summary),
	);
	const entry = page.locator("[data-entry]");
	await expect(entry).toHaveCount(1);
	await expect(entry).toContainText(summary);
	await expect(entry).toContainText(ANNA.name);
});

test("the screen that a hit leads to starts at its top", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 400 });
	await signIn(page);
	await expect(page.getByText("horizon-portal").first()).toBeVisible();
	await page.evaluate(() => window.scrollTo(0, 300));
	await page.keyboard.press("Control+k");
	await field(page).fill("demo ap");
	await field(page).press("Enter");
	await expect(heading(page, "Acme demo API")).toBeVisible();
	await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("it opens again after the browser has closed it", async ({ page }) => {
	await signIn(page);
	await open(page);
	// what the way back on a phone does
	await page
		.getByRole("dialog")
		.evaluate((dialog: HTMLDialogElement) => dialog.close());
	await expect(opener(page)).toBeFocused();
	await expect(page.locator("html")).not.toHaveCSS("overflow-y", "hidden");
	await open(page);
});

test("it does not open over a dialog", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-db");
	await page.getByRole("button", { name: "Freeze…" }).click();
	const dialog = page.getByRole("dialog");
	const reason = dialog.getByLabel("Reason", { exact: true });
	await reason.fill("a demo");
	await page.keyboard.press("Control+k");
	await page.waitForTimeout(200);
	await expect(dialog).toHaveCount(1);
	await expect(reason).toBeFocused();
	await expect(reason).toHaveValue("a demo");
});

test("it is only for who is signed in", async ({ page }) => {
	await page.goto("./");
	await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
	await page.keyboard.press("Control+k");
	await page.waitForTimeout(200);
	await expect(field(page)).toHaveCount(0);
	await expect(opener(page)).toHaveCount(0);
});

test("it says when nothing is found, and when it cannot search", async ({
	page,
	pageErrors,
}) => {
	pageErrors.allow(/ERR_FAILED/);
	await signIn(page);
	await open(page);
	const answered = page.waitForResponse(API);
	await field(page).fill("zzzzzz");
	await answered;
	await expect(page.getByRole("dialog").getByRole("progressbar")).toHaveCount(0);
	await field(page).press("Enter");
	await expect(page.getByText('No results found for "zzzzzz".')).toBeVisible();
	await shot(page, "search-nothing");
	await expect(field(page)).toBeVisible();

	await page.route(API, (route) => route.abort());
	await field(page).fill("acme");
	await expect(page.getByText("The server does not answer")).toBeVisible();
	await expectWellShown(page, "search-error");
});

test("what others wrote is only text, however long", async ({ page }) => {
	const long = "x".repeat(200);
	const html = "<img src=x onerror=alert(1)>";
	await page.route(API, async (route) => {
		const response = await route.fetch();
		const answer: SearchResult = await response.json();
		const [endpoint] = answer.endpoints;
		const [entry] = answer.log;
		if (!endpoint || !entry) throw new Error("nothing is found");
		await route.fulfill({
			response,
			json: {
				...answer,
				endpoints: [{ ...endpoint, name: html }],
				log: [{ ...entry, summary: long }],
			},
		});
	});
	await signIn(page);
	await open(page);
	await field(page).fill("acme");
	await expect(hits(page).first()).toHaveText(html);
	await expect(hits(page).last()).toContainText(long);
	await expect(page.getByRole("dialog").locator("img")).toHaveCount(0);
	for (const one of [hits(page).first(), hits(page).last()]) {
		const isCut = await one.evaluate((el) => el.scrollWidth > el.clientWidth);
		expect(isCut).toBe(false);
	}
	await hits(page).last().scrollIntoViewIfNeeded();
	await expectWellShown(page, "search-long");
});

test("the header has room for it, also beside a long name", async ({ page }) => {
	await signIn(page);
	await page.route("**/api/boot", async (route) => {
		const response = await route.fetch();
		const boot: Boot = await response.json();
		const actor = { ...boot.actor, displayName: "Anna Maria ".repeat(5) };
		await route.fulfill({ response, json: { ...boot, actor } });
	});
	await page.reload();
	const logo = page.getByRole("banner").getByRole("link", { name: "rollcall" });
	const isPhone = test.info().project.name === "phone";
	const widths = isPhone ? [390] : [1280, 1240, 1239, 1121, 1024, 768, 767, 640, 639];
	for (const width of widths) {
		await page.setViewportSize({ width, height: 800 });
		// the links go into a menu only after the header was measured
		await expect(async () => {
			await expectNoSidewaysScroll(page);
			const isCut = await logo.evaluate((el) => el.scrollWidth > el.clientWidth);
			expect(isCut, `the name of the instance is cut at ${width}`).toBe(false);
		}).toPass({ timeout: 5000 });
		await expect(opener(page)).toBeInViewport({ ratio: 1 });
	}
});
