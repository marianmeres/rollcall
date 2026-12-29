import type { Page } from "@playwright/test";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";

const isPhone = () => test.info().project.name === "phone";

/** The endpoints of the list, in its order, once they are these. */
async function expectListed(page: Page, ids: string[]): Promise<void> {
	const links = page.locator('main a[href^="#/endpoints/"]');
	const listed = () =>
		links.evaluateAll((all) =>
			all.map((link) => link.getAttribute("href")?.replace("#/endpoints/", "")),
		);
	await expect.poll(listed).toEqual(ids);
}

const filterOf = (page: Page) => page.getByRole("searchbox", { name: "Filter" });

/** One endpoint: a row of the table, or a card on a phone. */
const entryOf = (page: Page, id: string) =>
	page
		.locator(isPhone() ? "[data-card]" : "tbody tr")
		.filter({ has: page.locator(`a[href="#/endpoints/${id}"]`) });

/** All that is seeded, what asks for attention first. */
const ALL = [
	"acme-cache",
	"acme-shop",
	"old-landing",
	"horizon-portal",
	"acme-demo-api",
	"acme-sales-deck",
	"acme-db",
	"billing-api",
	"billing-worker",
];

/** Each tile, as it reads, and what it leaves in the list. */
const TILES: [tile: string, filter: string, ids: string[]][] = [
	["1 down", "health:down", ["acme-cache"]],
	["1 impaired", "health:impaired", ["acme-shop"]],
	["1 zombie", "is:zombie", ["old-landing"]],
	["1 not triaged", "is:untriaged", ["horizon-portal"]],
	["1 no owner", "is:unowned", ["horizon-portal"]],
	["3 frozen now", "frozen:yes", ["acme-demo-api", "acme-sales-deck", "acme-db"]],
];

test("the list shows every endpoint, and can be read", async ({ page }) => {
	await signIn(page);
	await expectListed(page, ALL);

	const api = entryOf(page, "acme-demo-api");
	await expect(api.locator("[data-health]")).toHaveText("● up");
	for (const text of [
		"Acme demo API acme-demo-api",
		"FROZEN via acme-sales-deck",
		"Live",
		"Anna Nová, ops@acme.example",
		"2.4.1",
	]) {
		await expect(api).toContainText(text);
	}
	for (const tag of ["demo", "acme"]) {
		await expect(api.getByRole("button", { name: tag })).toBeVisible();
	}
	await expect(entryOf(page, "acme-sales-deck")).toContainText("FROZEN until");
	await expect(entryOf(page, "old-landing")).toContainText("ZOMBIE");
	await expect(entryOf(page, "horizon-portal")).toContainText("not triaged");
	await expect(entryOf(page, "acme-db")).toContainText("not monitored");

	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "overview");
});

test("the tiles show the counts, and each sets the filter", async ({ page }) => {
	await signIn(page);
	for (const [name, filter, ids] of TILES) {
		const tile = page.getByRole("button", { name, exact: true });
		await tile.click();
		await expect(tile).toHaveAttribute("aria-pressed", "true");
		await expect(filterOf(page)).toHaveValue(filter);
		await expectListed(page, ids);
	}
	await shot(page, "overview-filtered");

	// the one that is on takes its filter away
	await page.getByRole("button", { name: "3 frozen now" }).click();
	await expect(filterOf(page)).toHaveValue("");
	await expectListed(page, ALL);
});

test("typed text narrows the list, and a tag adds to it", async ({ page }) => {
	await signIn(page);
	await filterOf(page).pressSequentially("kind:ui acme-s");
	await expectListed(page, ["acme-shop", "acme-sales-deck"]);

	await filterOf(page).fill("acme-");
	await expectListed(page, [
		"acme-cache",
		"acme-shop",
		"acme-demo-api",
		"acme-sales-deck",
		"acme-db",
	]);
	const tag = entryOf(page, "acme-demo-api").getByRole("button", { name: "demo" });
	await tag.click();
	await expect(filterOf(page)).toHaveValue("acme- tag:demo");
	await expectListed(page, ["acme-demo-api", "acme-sales-deck"]);

	await filterOf(page).fill("acme- nothing-has-this");
	await expect(page.getByText("No endpoint matches the filter")).toBeVisible();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await page.getByRole("button", { name: "Clear the filter" }).click();
	await expectListed(page, ALL);
});

test("the filter and the order survive a reload", async ({ page }) => {
	await signIn(page);
	await filterOf(page).fill("owner:ops@acme.example health:up");
	await page.getByRole("combobox", { name: "Sort" }).selectOption("lifecycle");
	const ids = ["acme-demo-api", "billing-api", "billing-worker", "old-landing"];
	await expectListed(page, ids);

	await expect(page).toHaveURL(/#\/\?q=owner.+&sort=lifecycle$/);
	await page.reload();
	await expect(filterOf(page)).toHaveValue("owner:ops@acme.example health:up");
	await expect(page.getByRole("combobox", { name: "Sort" })).toHaveValue("lifecycle");
	await expectListed(page, ids);
});

test("a row opens its endpoint, and the way back leads to the same list", async ({
	page,
}) => {
	await signIn(page, "#/?q=tag:demo");
	await expectListed(page, ["acme-demo-api", "acme-sales-deck"]);

	// a row or a card opens up to its edges
	await entryOf(page, "acme-demo-api").click({ position: { x: 4, y: 4 } });
	await expect(page).toHaveURL(/#\/endpoints\/acme-demo-api$/);
	await expect(filterOf(page)).toHaveCount(0);

	await page.goBack();
	await expect(filterOf(page)).toHaveValue("tag:demo");
	await expectListed(page, ["acme-demo-api", "acme-sales-deck"]);

	// with the keyboard alone
	await page.locator('a[href="#/endpoints/acme-sales-deck"]').focus();
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/#\/endpoints\/acme-sales-deck$/);
});

test("a row looks clickable, and its text can still be selected", async ({ page }) => {
	test.skip(isPhone(), "a card is one link");
	await signIn(page);
	const row = entryOf(page, "acme-demo-api");
	for (const part of [row, row.getByText("2.4.1"), row.locator("[data-health]")]) {
		await expect(part).toHaveCSS("cursor", "pointer");
	}

	const box = await row.getByText("2.4.1").boundingBox();
	if (box === null) throw new Error("the version is not shown");
	const y = box.y + box.height / 2;
	await page.mouse.move(box.x + 10, y);
	await page.mouse.down();
	await page.mouse.move(box.x + 60, y, { steps: 5 });
	await page.mouse.up();
	expect(await page.evaluate(() => String(getSelection()))).not.toBe("");
	await expect(page).toHaveURL(/#\/$/);

	// what is still selected does not keep the rest of the row from opening
	await row.click({ position: { x: 4, y: 4 } });
	await expect(page).toHaveURL(/#\/endpoints\/acme-demo-api$/);
});

test("an empty catalog offers to add endpoints", async ({ page }) => {
	await page.route("**/api/endpoints", (route) =>
		route.fulfill({
			json: {
				items: [],
				counts: {
					down: 0,
					impaired: 0,
					zombie: 0,
					notTriaged: 0,
					noOwner: 0,
					frozen: 0,
					total: 0,
				},
				generatedAt: new Date().toISOString(),
			},
		}),
	);
	await signIn(page);
	await expect(page.getByText("The catalog is empty")).toBeVisible();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await page.getByRole("link", { name: "Add endpoints" }).click();
	await expect(page).toHaveURL(/#\/add$/);
});

test("the list has room at every width", async ({ page }) => {
	test.skip(isPhone(), "it has one width");
	await signIn(page);
	await expectListed(page, ALL);
	for (const width of [1024, 800]) {
		await page.setViewportSize({ width, height: 800 });
		// the links of the header go into a menu only after it was measured
		await expect(() => expectNoSidewaysScroll(page)).toPass({ timeout: 5000 });
		await expectReadable(page);
	}
});
