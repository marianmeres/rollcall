/**
 * What every spec uses. A spec imports `test` and `expect` from here and not from the test
 * runner, so that an error on the page fails it.
 *
 * @module
 */

import { fileURLToPath } from "node:url";
import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { ANNA, MOUNT_PATH, origin, sessionCookie } from "./instance.ts";

export { expect };

const SCREENS_DIR = fileURLToPath(new URL("../../tmp/screens/", import.meta.url));

/** The smallest text a person is given to read. */
const MIN_PX = 14;

export interface PageErrors {
	/** What there was up to now. */
	readonly seen: readonly string[];
	/** Accepts the errors that match, in this test: `pageErrors.allow(/status of 401/)`. */
	allow(pattern: RegExp): void;
}

/**
 * Fails a test when its page logged an error: an uncaught exception, a request that was
 * refused, or something that the page's content security policy blocked, which the browser
 * logs too.
 */
export const test = base.extend<{ pageErrors: PageErrors }>({
	pageErrors: [
		async ({ context }, use) => {
			const seen: string[] = [];
			const allowed: RegExp[] = [];
			context.on("console", (message) => {
				if (message.type() !== "error") return;
				seen.push(`${message.text()} (${message.location().url})`);
			});
			context.on("weberror", (webError) => {
				const error = webError.error();
				seen.push(error.stack ?? error.message);
			});

			await use({ seen, allow: (pattern) => void allowed.push(pattern) });

			const unexpected = seen.filter(
				(error) => !allowed.some((pattern) => pattern.test(error)),
			);
			expect(unexpected, "the page logged no error").toEqual([]);
		},
		{ auto: true },
	],
});

/** Opens a screen, such as `#/freezes`, with anna signed in. */
export async function signIn(page: Page, hash = "#/"): Promise<void> {
	await page
		.context()
		.addCookies([{ ...sessionCookie(), url: `${origin()}${MOUNT_PATH}` }]);
	await page.goto(`./${hash}`);
	await expect(
		page.getByRole("button", { name: `Account of ${ANNA.name}` }),
	).toBeVisible();
}

/**
 * Waits until a dialog is open. It can be seen one frame before that, and the browser moves
 * the focus when it opens. So a test that goes on at once does so on either side of that
 * move, and the focus is then where the test put it in one run and not in the next.
 */
export async function expectOpen(dialog: Locator): Promise<void> {
	await expect(dialog).toHaveJSProperty("open", true);
}

/**
 * Puts a picture of the whole page into `tmp/screens/<project>/<name>.png`, for a person to
 * look at. The background that only the tests have is not in it.
 */
export async function shot(page: Page, name: string): Promise<void> {
	await page.screenshot({
		path: `${SCREENS_DIR}${test.info().project.name}/${name}.png`,
		fullPage: true,
		animations: "disabled",
		// the default theme's
		style: ":root:not(.dark) { --stuic-color-background: #fafafa; }",
	});
}

/** Fails when any text that can be seen, also in a field, is below 14 px. */
export async function expectReadable(page: Page): Promise<void> {
	const texts = await page.evaluate(() => {
		const found: { text: string; px: number }[] = [];
		const add = (text: string, element: Element | null) => {
			if (!text.trim() || !element?.checkVisibility({ visibilityProperty: true })) {
				return;
			}
			const px = Number.parseFloat(getComputedStyle(element).fontSize);
			found.push({ text: text.trim(), px });
		};
		const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		while (nodes.nextNode()) {
			add(nodes.currentNode.textContent ?? "", nodes.currentNode.parentElement);
		}
		const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
			"textarea, input:not([type=checkbox], [type=radio], [type=range])",
		);
		for (const field of fields) add(field.value || field.placeholder, field);
		return found;
	});
	expect(texts, "the page has text").not.toEqual([]);
	const small = texts.filter(({ px }) => px < MIN_PX);
	expect(small, `no text is below ${MIN_PX} px`).toEqual([]);
}

/** Fails when the page is wider than the screen. */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
	// not `innerWidth`, which grows with the page when a phone zooms out to show all of it
	const width = page.viewportSize()?.width ?? 0;
	const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
	expect(pageWidth, "the width of the page").toBeLessThanOrEqual(width);
}
