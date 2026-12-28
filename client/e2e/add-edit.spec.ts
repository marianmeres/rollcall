import type { Locator, Page } from "@playwright/test";
import type { CatalogAnswer, EndpointAnswer } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectOpen,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, origin } from "./instance.ts";

const isPhone = () => test.info().project.name === "phone";

/** Ids of this project's own. What has such an id is deleted after each test. */
const own = (name: string) => `t32-${name}-${test.info().project.name}`;

const linesField = (page: Page) => page.getByLabel("Paste URLs or names, one per line");

/** What the preview or the result says of a line: a row of the table, or a card on a phone. */
const entryOf = (page: Page, line: string) =>
	page
		.locator(isPhone() ? "[data-card]" : "tbody tr")
		.filter({ has: page.getByText(line, { exact: true }) });

const idOf = (page: Page, line: string) =>
	page.getByRole("textbox", { name: `Id of ${line}`, exact: true });

const create = (page: Page, name: string) =>
	page.getByRole("button", { name, exact: true });

/** The pills of a list, as they read. */
const pillsOf = (within: Page | Locator, label: string) =>
	within.getByRole("list", { name: label, exact: true }).getByRole("listitem");

async function readAll(page: Page): Promise<CatalogAnswer["items"]> {
	const response = await page.request.get("./api/endpoints");
	return ((await response.json()) as CatalogAnswer).items;
}

async function read(page: Page, id: string): Promise<EndpointAnswer> {
	const response = await page.request.get(`./api/endpoints/${id}`);
	expect(response.ok(), id).toBe(true);
	return response.json();
}

async function put(page: Page, id: string, data: object): Promise<void> {
	const headers = { origin: origin() };
	const response = await page.request.put(`./api/endpoints/${id}`, { data, headers });
	expect(response.ok(), await response.text()).toBe(true);
}

/** Opens the edit form of an endpoint that was just made for the test. */
async function openForm(page: Page, id: string, fields: object): Promise<Locator> {
	await signIn(page);
	await put(page, id, fields);
	await page.goto(`./#/endpoints/${id}`);
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	const form = page.getByRole("dialog", { name: `Edit ${id}` });
	await expectOpen(form);
	return form;
}

test.afterEach(async ({ page }) => {
	for (const { id } of await readAll(page)) {
		if (!id.startsWith("t32-")) continue;
		await page.request.delete(`./api/endpoints/${id}`, {
			headers: { origin: origin() },
		});
	}
});

test("pasted lines are shown first, and then created", async ({ page }) => {
	const url = `https://${own("shop")}.acme.example/v2`;
	const derived = `${own("shop")}-acme-example-v2`;
	await signIn(page, "#/add");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Add endpoints");
	await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);

	await linesField(page).fill(
		`${url}\n\n  HTTPS://API.acme.example/v2/ \nInvoice worker`,
	);
	await expect(entryOf(page, url)).toContainText("new, watched with an http check");
	await expect(idOf(page, url)).toHaveValue(derived);
	await expect(entryOf(page, "Invoice worker")).toContainText(
		"new, no URL: not monitored",
	);
	await expect(idOf(page, "Invoice worker")).toHaveValue("invoice-worker");
	const duplicate = entryOf(page, "HTTPS://API.acme.example/v2/");
	const existing = duplicate.getByRole("link", {
		name: "The endpoint acme-demo-api already has this URL",
	});
	await expect(existing).toHaveAttribute("href", "#/endpoints/acme-demo-api");
	await expect(duplicate.getByRole("textbox")).toHaveCount(0);

	await idOf(page, "Invoice worker").fill(own("invoices"));
	await page.getByRole("button", { name: "app", exact: true }).click();
	await expect(page.getByLabel("Kind", { exact: true })).toHaveValue("app");
	await page.getByLabel("Lifecycle").selectOption("live");
	await page.getByLabel("Group").fill("acme");
	await page.getByRole("textbox", { name: "Tags" }).fill("Demo, new");
	await expect(pillsOf(page, "Tags")).toHaveText(["Demo"]);
	await page.getByRole("textbox", { name: "Deploy owners" }).fill("ann");
	await page.getByRole("button", { name: `${ANNA.name} (${ANNA.email})` }).click();
	await expect(pillsOf(page, "Deploy owners")).toHaveText([ANNA.email]);

	await expect(create(page, "Create 2 endpoints")).toBeEnabled();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "add");
	// up to here nothing was written
	const ids = (await readAll(page)).map(({ id }) => id);
	expect(ids.filter((id) => id.startsWith("t32-"))).toEqual([]);

	await create(page, "Create 2 endpoints").click();
	await expect(page.getByRole("status")).toHaveText("Created 2 endpoints");
	await expect(entryOf(page, url)).toContainText("created, watched with an http check");
	await expect(entryOf(page, "HTTPS://API.acme.example/v2/")).toContainText(
		"The endpoint acme-demo-api already has this URL",
	);
	await expect(page.getByRole("link", { name: derived })).toBeVisible();
	const link = page.getByRole("link", { name: own("invoices") });
	await expect(link).toHaveAttribute("href", `#/endpoints/${own("invoices")}`);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "add-done");

	// a tag that was typed and never made a pill counts too
	const shop = await read(page, derived);
	expect(shop).toMatchObject({
		url,
		name: null,
		kind: "app",
		lifecycle: "live",
		group: "acme",
		tags: ["demo", "new"],
		appOwners: [],
		deployOwners: [ANNA.email],
	});
	expect(shop.check?.adapter).toBe("http");

	await page.locator("main").getByRole("link", { name: "Overview" }).click();
	for (const id of [derived, own("invoices")]) {
		await expect(page.locator(`main a[href="#/endpoints/${id}"]`)).toBeVisible();
	}
	await expect(page.locator('main a[href="#/endpoints/invoice-worker"]')).toHaveCount(
		0,
	);
});

test("a line that cannot be created says why, until its id is changed", async ({
	page,
}) => {
	await signIn(page, "#/add");
	await linesField(page).fill("acme-db");
	const line = entryOf(page, "acme-db");
	// a free one is found by itself
	await expect(idOf(page, "acme-db")).toHaveValue("acme-db-2");

	await idOf(page, "acme-db").fill("acme-db");
	await expect(line).toContainText("There is an endpoint acme-db already");
	await expect(create(page, "Create 0 endpoints")).toBeDisabled();

	await idOf(page, "acme-db").fill("Acme DB");
	await expect(line).toContainText("An id is 1 to 64 lower-case letters");
	await expect(idOf(page, "acme-db")).toBeFocused();

	// without one it gets the first again
	await idOf(page, "acme-db").fill("");
	await expect(create(page, "Create 1 endpoint")).toBeEnabled();
	await expect(idOf(page, "acme-db")).toHaveValue("");
	await expect(idOf(page, "acme-db")).toHaveAttribute("placeholder", "acme-db-2");

	// two equal lines have an id each
	await linesField(page).fill("Twin\nTwin");
	await expect(idOf(page, "Twin").nth(1)).toHaveValue("twin-2");
	await idOf(page, "Twin").nth(1).fill(own("twin"));
	await expect(create(page, "Create 2 endpoints")).toBeEnabled();
	await expect(idOf(page, "Twin").first()).toHaveValue("twin");

	await linesField(page).fill("x".repeat(300));
	await expect(create(page, "Create 1 endpoint")).toBeEnabled();
	await expect(page.getByLabel(/^Id of x/)).toHaveValue("x".repeat(64));
	await expectNoSidewaysScroll(page);

	await linesField(page).fill("ftp://files.acme.example\n?!");
	await expect(entryOf(page, "ftp://files.acme.example")).toContainText(
		"The URL must be an http or https address",
	);
	await expect(entryOf(page, "?!")).toContainText("There is no id");
	await expectReadable(page);
	await expectNoSidewaysScroll(page);

	await linesField(page).fill("");
	await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);
});

test("a preview that failed can be asked for again", async ({ page, pageErrors }) => {
	pageErrors.allow(/ERR_FAILED/);
	await signIn(page, "#/add");
	await page.route("**/api/endpoints", (route) =>
		route.request().method() === "POST" ? route.abort() : route.fallback(),
	);
	await linesField(page).fill("Anything");
	await expect(page.getByRole("alert")).toContainText("The server does not answer");
	await expect(page.getByRole("button", { name: /^Create/ })).toHaveCount(0);

	await page.unroute("**/api/endpoints");
	await page.getByRole("button", { name: "Try again" }).click();
	await expect(create(page, "Create 1 endpoint")).toBeEnabled();
	await expect(page.getByRole("alert")).toHaveCount(0);
});

test("tags are typed with the keyboard alone", async ({ page }) => {
	await signIn(page, "#/add");
	const field = page.getByRole("textbox", { name: "Tags" });
	const pills = pillsOf(page, "Tags");
	await field.focus();

	await page.keyboard.type("one,two");
	await expect(pills).toHaveText(["one"]);
	await expect(field).toHaveValue("two");
	await page.keyboard.press("Enter");
	await expect(pills).toHaveText(["one", "two"]);
	await expect(field).toHaveValue("");
	// neither twice nor empty
	await page.keyboard.type("ONE, ,");
	await expect(pills).toHaveText(["one", "two"]);
	await expect(field).toHaveValue("");

	// a suggestion is the next thing after the field
	await page.keyboard.type("dem");
	const suggestions = page.getByRole("group", { name: "Suggestions for Tags" });
	await expect(suggestions.getByRole("button")).toHaveText(["demo"]);
	await page.keyboard.press("Tab");
	await expect(suggestions.getByRole("button")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(pills).toHaveText(["one", "two", "demo"]);
	await expect(suggestions).toHaveCount(0);
	await expect(field).toBeFocused();

	// the first Backspace is for the text
	await page.keyboard.type("x");
	await page.keyboard.press("Backspace");
	await expect(pills).toHaveCount(3);
	await page.keyboard.press("Backspace");
	await expect(pills).toHaveText(["one", "two"]);

	// a long one is cut, and pushes nothing out
	const long = "x".repeat(200);
	await field.fill(`${long},`);
	await expectNoSidewaysScroll(page);
	const removeLong = page.getByRole("button", { name: `Remove ${long}` });
	await expect(removeLong).toBeInViewport({ ratio: 1 });
	await removeLong.click();
	await expect(pills).toHaveText(["one", "two"]);

	// a pill can be reached too
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Shift+Tab");
	await page.keyboard.press("Space");
	await expect(pills).toHaveText(["two"]);
	await expect(field).toBeFocused();
});

test("the edit form changes what was changed, and nothing else", async ({ page }) => {
	const id = own("edit");
	const form = await openForm(page, id, {
		name: "Before",
		url: `https://${id}.acme.example`,
		kind: "api",
		lifecycle: "live",
		tags: ["old", "kept"],
		appOwners: ["petr"],
		links: [{ label: "repo", url: "https://git.acme.example/edit" }],
	});
	await expect(form.getByLabel("Name")).toHaveValue("Before");
	await expect(form.getByLabel("Lifecycle")).toHaveValue("live");
	await expect(pillsOf(form, "Tags")).toHaveText(["old", "kept"]);
	await expect(form.getByLabel("Address of link 1")).toHaveValue(
		"https://git.acme.example/edit",
	);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "edit");

	await form.getByLabel("Name").fill("After");
	await form.getByLabel("Lifecycle").selectOption("not set");
	await form.getByRole("button", { name: "Remove old" }).click();
	await form.getByRole("textbox", { name: "Tags" }).fill("fresh");
	await form.getByRole("textbox", { name: "App owners" }).fill("anna");
	await form.getByRole("button", { name: ANNA.email }).click();
	await form.getByRole("button", { name: "Add a link" }).click();
	await expect(form.getByLabel("Label of link 2")).toBeFocused();
	await page.keyboard.type("logs");
	await form.getByLabel("Address of link 2").fill("https://logs.acme.example/edit");
	await form.getByRole("button", { name: "Remove link 1" }).click();
	// one that nothing is typed into is not sent
	await form.getByRole("button", { name: "Add a link" }).click();

	const request = page.waitForRequest((request) => request.method() === "PUT");
	await form.getByRole("button", { name: "Save" }).click();
	expect((await request).postDataJSON()).toEqual({
		name: "After",
		lifecycle: null,
		tags: ["kept", "fresh"],
		appOwners: ["petr", ANNA.email],
		links: [{ label: "logs", url: "https://logs.acme.example/edit" }],
	});
	await expect(form).toBeHidden();
	await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();

	await expect(page.getByRole("heading", { level: 1 })).toHaveText("After");
	await expect(page.locator("[data-status]")).toContainText("not triaged");
	const main = page.locator("main");
	await expect(main.locator("[data-tag]")).toHaveText(["kept", "fresh"]);
	await expect(main).toContainText(`petr, ${ANNA.name}`);
	await expect(main.getByRole("link", { name: "logs" })).toBeVisible();
	await expect(main.getByRole("link", { name: "repo" })).toHaveCount(0);
});

test("a refused value is explained at its field", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	const form = await openForm(page, own("refused"), { name: "Refused" });
	const save = form.getByRole("button", { name: "Save" });
	const alert = form.getByRole("alert");
	/** The nearest element that has both the field and what is wrong with it. */
	const near = (field: Locator) =>
		field.locator("xpath=ancestor::*[.//*[@role='alert']][1]");

	await form.getByLabel("URL").fill("not a url");
	await save.click();
	await expect(alert).toHaveText("The URL must be an http or https address");
	await expect(alert).toBeInViewport();
	await expect(near(form.getByLabel("URL")).getByRole("textbox")).toHaveCount(1);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "edit-refused");

	await form.getByLabel("URL").fill("");
	const long = "x".repeat(200);
	await form.getByRole("textbox", { name: "Tags" }).fill(`${long},`);
	// it is cut, and does not push anything out
	const removeLong = form.getByRole("button", { name: `Remove ${long}` });
	await expect(removeLong).toBeInViewport({ ratio: 1 });
	await save.click();
	await expect(alert).toHaveText("A tag has 1 to 40 characters");
	await expect(alert).toBeInViewport();

	await removeLong.click();
	for (const [n, url] of ["https://a.example", "nowhere"].entries()) {
		await form.getByRole("button", { name: "Add a link" }).click();
		await form.getByLabel(`Label of link ${n + 1}`).fill("a link");
		await form.getByLabel(`Address of link ${n + 1}`).fill(url);
	}
	await save.click();
	await expect(alert).toHaveText(
		"A link needs a label and an http, https or mailto URL",
	);
	await expect(
		form
			.getByRole("listitem")
			.filter({ has: page.getByRole("alert") })
			.getByLabel("Address of link 2"),
	).toHaveValue("nowhere");
	expect((await read(page, own("refused"))).links).toEqual([]);

	await form.getByRole("button", { name: "Cancel" }).click();
	await expect(form).toBeHidden();
});

test("Escape asks before changes are lost", async ({ page }) => {
	const form = await openForm(page, own("escape"), { name: "Untouched" });
	const question = page
		.getByRole("dialog")
		.filter({ hasText: "What you changed is lost." });
	await page.keyboard.press("Escape");
	await expect(form).toBeHidden();

	await page.getByRole("button", { name: "Edit", exact: true }).click();
	await expectOpen(form);
	await form.getByLabel("Name").fill("Changed");
	await page.keyboard.press("Escape");
	await expect(question).toBeVisible();
	await question.getByRole("button", { name: "Cancel" }).click();
	await expect(question).toBeHidden();
	await expect(form.getByLabel("Name")).toHaveValue("Changed");
	await expect(form.getByLabel("Name")).toBeFocused();

	// the way back on a phone
	await page.evaluate(() => document.querySelector("dialog")?.requestClose());
	await question.getByRole("button", { name: "Cancel" }).click();
	await expect(question).toBeHidden();
	await expect(form.getByLabel("Name")).toHaveValue("Changed");

	await page.keyboard.press("Escape");
	await question.getByRole("button", { name: "OK" }).click();
	await expect(form).toBeHidden();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Untouched");

	// it starts from what is stored
	await page.getByRole("button", { name: "Edit", exact: true }).click();
	await expect(form.getByLabel("Name")).toHaveValue("Untouched");
});
