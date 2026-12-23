import type { Page } from "@playwright/test";
import type { CatalogAnswer } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";

const treeOf = (page: Page) => page.getByRole("tree", { name: "Dependencies" });

/** A row by its path, such as `acme-shop/acme-cache`. */
const rowOf = (page: Page, path: string) =>
	treeOf(page).locator(`button[data-tree-id="${path}"]`);

/** The rows that can be seen, from the top, once they are these. */
async function expectRows(page: Page, paths: string[]): Promise<void> {
	const shown = () =>
		treeOf(page)
			.locator("button")
			.evaluateAll((all) => all.map((row) => row.getAttribute("data-tree-id")));
	await expect.poll(shown).toEqual(paths);
}

const drawingOf = (page: Page) =>
	page.getByRole("group", { name: "Drawing of the dependencies" });

/** A box by its endpoint. */
const boxOf = (page: Page, id: string) => drawingOf(page).locator(`[data-box="${id}"]`);

/** What is in the drawing, in any order, once it is this. A line is `<from> <to>`. */
async function expectDrawn(page: Page, boxes: string[], lines: string[]): Promise<void> {
	for (const [name, wanted] of [
		["data-box", boxes],
		["data-line", lines],
	] as const) {
		const drawn = () =>
			drawingOf(page)
				.locator(`[${name}]`)
				.evaluateAll(
					(all, name) => all.map((one) => one.getAttribute(name)),
					name,
				);
		await expect.poll(async () => (await drawn()).sort()).toEqual(wanted.toSorted());
	}
}

const startOf = (page: Page) => page.getByRole("combobox", { name: "Start from" });

const direction = (page: Page, name: "depends on" | "needed by") =>
	page.getByRole("radio", { name });

async function expectWellShown(page: Page, name: string): Promise<void> {
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, name);
}

const DECK = [
	"acme-sales-deck",
	"acme-sales-deck/acme-demo-api",
	"acme-sales-deck/acme-demo-api/acme-cache",
	"acme-sales-deck/acme-demo-api/acme-db",
];

/** All that is seeded. */
const ALL = [
	...DECK,
	"acme-shop",
	"acme-shop/acme-cache",
	"billing-api",
	"billing-api/billing-worker",
	"billing-api/billing-worker/billing-api",
	"horizon-portal",
	"old-landing",
];

test("a chain shows in both directions", async ({ page }) => {
	await signIn(page, "#/dependencies/acme-sales-deck");
	await expectRows(page, DECK);
	await expect(startOf(page)).toHaveValue("acme-sales-deck");
	await expect(direction(page, "depends on")).toBeChecked();

	const [deck = "", api = "", cache = "", db = ""] = DECK;
	await expect(rowOf(page, deck)).toHaveText(
		/^\s*● up\s*Acme sales deck\s*acme-sales-deck\s*FROZEN until/,
	);
	await expect(rowOf(page, api)).toHaveText(
		/● up\s*Acme demo API\s*acme-demo-api\s*\(required\)\s*FROZEN\s*via acme-sales-deck/,
	);
	await expect(rowOf(page, cache)).toHaveText(
		/^\s*✕ down\s*acme-cache\s*\(optional\)\s*$/,
	);
	await expect(rowOf(page, db)).toHaveText(
		/– not monitored\s*acme-db\s*\(required\)\s*FROZEN\s*via acme-sales-deck/,
	);
	await expectWellShown(page, "dependency-tree");

	await startOf(page).selectOption("acme-db");
	await expect(page).toHaveURL(/#\/dependencies\/acme-db$/);
	await expectRows(page, ["acme-db"]);
	await direction(page, "needed by").click();
	const upward = [
		"acme-db",
		"acme-db/acme-demo-api",
		"acme-db/acme-demo-api/acme-sales-deck",
	];
	await expectRows(page, upward);
	await expect(page).toHaveURL(/#\/dependencies\/acme-db\?direction=neededBy$/);
	await expectWellShown(page, "dependency-tree-needed-by");

	await page.reload();
	await expectRows(page, upward);
	await expect(direction(page, "needed by")).toBeChecked();

	// another start keeps the direction
	await startOf(page).selectOption("acme-demo-api");
	await expectRows(page, ["acme-demo-api", "acme-demo-api/acme-sales-deck"]);
	await direction(page, "depends on").click();
	await expectRows(page, [
		"acme-demo-api",
		"acme-demo-api/acme-cache",
		"acme-demo-api/acme-db",
	]);
	await expect(page).toHaveURL(/#\/dependencies\/acme-demo-api$/);
});

test("without a start every endpoint is there, one under two parents twice", async ({
	page,
}) => {
	await signIn(page, "#/dependencies");
	await expectRows(page, ALL);
	await expect(startOf(page)).toHaveValue("");
	await expectWellShown(page, "dependency-tree-all");

	const twice = ["acme-sales-deck/acme-demo-api/acme-cache", "acme-shop/acme-cache"];
	await expect(rowOf(page, twice[0] ?? "")).toContainText("(optional)");
	await expect(rowOf(page, twice[1] ?? "")).toContainText("(required)");
	for (const path of twice) {
		await rowOf(page, path).click();
		await expect(page).toHaveURL(/#\/endpoints\/acme-cache$/);
		await expect(page.getByRole("heading", { name: "acme-cache" })).toBeVisible();
		await page.goBack();
		await expectRows(page, ALL);
	}

	// from what depends on nothing
	await direction(page, "needed by").click();
	await expectRows(page, [
		"acme-cache",
		"acme-cache/acme-demo-api",
		"acme-cache/acme-demo-api/acme-sales-deck",
		"acme-cache/acme-shop",
		"acme-db",
		"acme-db/acme-demo-api",
		"acme-db/acme-demo-api/acme-sales-deck",
		"billing-api",
		"billing-api/billing-worker",
		"billing-api/billing-worker/billing-api",
		"horizon-portal",
		"old-landing",
	]);
});

test("a cycle ends with its marker", async ({ page }) => {
	await signIn(page, "#/dependencies/billing-worker");
	const again = "billing-worker/billing-api/billing-worker";
	await expectRows(page, ["billing-worker", "billing-worker/billing-api", again]);
	await expect(rowOf(page, again)).toContainText("cycle, see above");
	await expect(treeOf(page).getByText("cycle, see above")).toHaveCount(1);
	await expectWellShown(page, "dependency-tree-cycle");

	await rowOf(page, again).click();
	await expect(page).toHaveURL(/#\/endpoints\/billing-worker$/);
});

test("what is not in the catalog is marked, and leads nowhere", async ({ page }) => {
	const ref = `https://${"x".repeat(200)}.example`;
	await page.route("**/api/endpoints", async (route) => {
		const response = await route.fetch();
		const answer: CatalogAnswer = await response.json();
		for (const { id, dependsOn } of answer.items) {
			if (id !== "acme-shop") continue;
			dependsOn.push({ from: id, ref, to: null, required: true });
		}
		await route.fulfill({ response, json: answer });
	});
	await signIn(page, "#/dependencies/acme-shop");
	const row = rowOf(page, `acme-shop/${ref}`);
	await expect(row).toContainText("not in the catalog");
	await expectWellShown(page, "dependency-tree-unresolved");
	await row.click();
	await expect(row).toBeFocused();
	await expect(page).toHaveURL(/#\/dependencies\/acme-shop$/);
});

test("the keys move through the tree", async ({ page }) => {
	await signIn(page, "#/dependencies");
	await expectRows(page, ALL);
	const [deck = "", api = "", cache = ""] = DECK;
	const press = (key: string) => page.keyboard.press(key);
	const tab = page.getByRole("tab", { name: "Tree" });

	await tab.focus();
	await press("Tab");
	await expect(rowOf(page, deck)).toBeFocused();
	await press("ArrowDown");
	await expect(rowOf(page, api)).toBeFocused();
	await press("ArrowDown");
	await expect(rowOf(page, cache)).toBeFocused();
	// to the parent, which it then closes, and opens again
	await press("ArrowLeft");
	await expect(rowOf(page, api)).toBeFocused();
	await press("ArrowLeft");
	await expect(rowOf(page, cache)).toHaveCount(0);
	await expect(rowOf(page, api)).toBeFocused();
	await press("ArrowRight");
	await expect(rowOf(page, cache)).toBeVisible();
	await press("ArrowRight");
	await expect(rowOf(page, cache)).toBeFocused();
	await press("End");
	await expect(rowOf(page, "old-landing")).toBeFocused();
	await press("Home");
	await expect(rowOf(page, deck)).toBeFocused();
	await press("ArrowDown");

	// the tree is one stop, and has the row that was left
	await press("Shift+Tab");
	await expect(tab).toBeFocused();
	await press("Tab");
	await expect(rowOf(page, api)).toBeFocused();

	await press("Enter");
	await expect(page).toHaveURL(/#\/endpoints\/acme-demo-api$/);
});

test("the arrow of a row closes and opens it without leaving", async ({ page }) => {
	await signIn(page, "#/dependencies/acme-sales-deck");
	await expectRows(page, DECK);
	const api = rowOf(page, DECK[1] ?? "");
	const arrow = api.locator(".tree-arrow");
	await arrow.click();
	await expectRows(page, DECK.slice(0, 2));
	await arrow.click();
	await expectRows(page, DECK);
	await expect(page).toHaveURL(/#\/dependencies\/acme-sales-deck$/);

	await api.click();
	await expect(page).toHaveURL(/#\/endpoints\/acme-demo-api$/);
});

test("the tab is in the address", async ({ page }) => {
	await signIn(page, "#/dependencies/acme-shop");
	await page.getByRole("tab", { name: "Drawing" }).click();
	await expect(drawingOf(page)).toBeVisible();
	await expect(treeOf(page)).toHaveCount(0);
	await expect(page).toHaveURL(/#\/dependencies\/acme-shop\?view=drawing$/);
	await page.reload();
	await expect(page.getByRole("tab", { name: "Drawing" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await page.getByRole("tab", { name: "Tree" }).click();
	await expect(drawingOf(page)).toHaveCount(0);
	await expectRows(page, ["acme-shop", "acme-shop/acme-cache"]);
	await expect(page).toHaveURL(/#\/dependencies\/acme-shop$/);
});

test("the drawing has a box for each endpoint and a line for each dependency", async ({
	page,
}) => {
	await signIn(page, "#/dependencies?view=drawing");
	await expectDrawn(
		page,
		[
			"acme-cache",
			"acme-db",
			"acme-demo-api",
			"acme-sales-deck",
			"acme-shop",
			"billing-api",
			"billing-worker",
			"horizon-portal",
			"old-landing",
		],
		[
			"acme-demo-api acme-cache",
			"acme-demo-api acme-db",
			"acme-sales-deck acme-demo-api",
			"acme-shop acme-cache",
			"billing-api billing-worker",
			"billing-worker billing-api",
		],
	);
	for (const name of ["Acme shop", "acme-cache", "Billing worker", "FROZEN"]) {
		const text = drawingOf(page).locator("div").getByText(name, { exact: true });
		await expect(text.first()).toBeVisible();
	}
	await expect(boxOf(page, "acme-shop")).toContainText(/▲\s*impaired\s*Acme shop/);
	await expect(boxOf(page, "acme-cache")).toContainText(/✕\s*down\s*acme-cache/);
	await expect(boxOf(page, "acme-cache").locator("[data-frozen]")).toHaveCount(0);
	await expect(boxOf(page, "acme-db").locator("[data-frozen]")).toHaveCount(1);
	await expect(boxOf(page, "acme-db")).toContainText("FROZEN");

	const dashes = (line: string) =>
		drawingOf(page)
			.locator(`[data-line="${line}"]`)
			.evaluate((path) => getComputedStyle(path).strokeDasharray);
	expect(await dashes("acme-demo-api acme-db")).toBe("none");
	expect(await dashes("acme-demo-api acme-cache")).not.toBe("none");
	await expectWellShown(page, "dependency-drawing-all");
});

test("a box opens its endpoint", async ({ page }) => {
	await signIn(page, "#/dependencies/acme-shop?view=drawing");
	await expectDrawn(page, ["acme-shop", "acme-cache"], ["acme-shop acme-cache"]);
	await boxOf(page, "acme-cache").click();
	await expect(page).toHaveURL(/#\/endpoints\/acme-cache$/);
	await page.goBack();

	await page.getByRole("tab", { name: "Drawing" }).focus();
	await page.keyboard.press("Tab");
	const link = drawingOf(page).getByRole("link", { name: "Acme shop" });
	await expect(link).toBeFocused();
	await shot(page, "dependency-drawing-focus");
	await page.keyboard.press("Enter");
	await expect(page).toHaveURL(/#\/endpoints\/acme-shop$/);
});

test("the drawing has what the tree has, with its start in sight", async ({ page }) => {
	await signIn(page, "#/dependencies/acme-sales-deck?view=drawing");
	await expectDrawn(
		page,
		["acme-cache", "acme-db", "acme-demo-api", "acme-sales-deck"],
		[
			"acme-demo-api acme-cache",
			"acme-demo-api acme-db",
			"acme-sales-deck acme-demo-api",
		],
	);
	await expect(boxOf(page, "acme-sales-deck")).toBeInViewport({ ratio: 1 });
	await expectWellShown(page, "dependency-drawing");

	await direction(page, "needed by").click();
	await expectDrawn(page, ["acme-sales-deck"], []);
	await startOf(page).selectOption("acme-cache");
	await expectDrawn(
		page,
		["acme-cache", "acme-demo-api", "acme-sales-deck", "acme-shop"],
		[
			"acme-demo-api acme-cache",
			"acme-sales-deck acme-demo-api",
			"acme-shop acme-cache",
		],
	);
	await expect(page).toHaveURL(/#\/dependencies\/acme-cache\?/);
	await expectWellShown(page, "dependency-drawing-needed-by");
});

test("what is not in the catalog has a box that leads nowhere", async ({ page }) => {
	const ref = `https://${"x".repeat(200)}.example`;
	await page.route("**/api/endpoints", async (route) => {
		const response = await route.fetch();
		const answer: CatalogAnswer = await response.json();
		for (const { id, dependsOn } of answer.items) {
			if (id !== "acme-sales-deck") continue;
			dependsOn.push({ from: id, ref, to: null, required: true });
			// a line that crosses the layer of acme-demo-api
			dependsOn.push({ from: id, ref: "acme-db", to: "acme-db", required: false });
		}
		await route.fulfill({ response, json: answer });
	});
	await signIn(page, "#/dependencies/acme-sales-deck?view=drawing");
	await expect(boxOf(page, ref)).toContainText("not in the catalog");
	await expect(boxOf(page, ref).getByRole("link")).toHaveCount(0);
	await expect(boxOf(page, "acme-db").getByRole("link")).toHaveCount(1);
	await expectWellShown(page, "dependency-drawing-unresolved");
});

test("a start that is not in the catalog says so", async ({ page }) => {
	await signIn(page, "#/dependencies/nobody");
	await expect(page.getByText("nobody is not in the catalog")).toBeVisible();
	await expectWellShown(page, "dependency-tree-missing");
	await page.getByRole("button", { name: "All endpoints" }).click();
	await expectRows(page, ALL);
});
