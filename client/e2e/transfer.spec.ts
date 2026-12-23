import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import type {
	Boot,
	CatalogAnswer,
	CatalogDocument,
	EndpointAnswer,
	ImportReport,
	LogPage,
} from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, origin } from "./instance.ts";

/** Ids of this project's own. What has such an id is deleted after each test. */
const own = (name: string) => `t39-${name}-${test.info().project.name}`;

const button = (within: Page | Locator, name: string) =>
	within.getByRole("button", { name, exact: true });

const form = (page: Page) => page.getByRole("form", { name: "Import" });

const field = (page: Page) => form(page).getByLabel("Paste JSON, or choose a file");

/** What the preview says, or the import. */
const result = (page: Page) => page.locator("[data-result]");

const problems = (page: Page) =>
	page.getByRole("list", { name: "Problems" }).getByRole("listitem");

/** The question over the page. */
const question = (page: Page) =>
	page.getByRole("dialog").filter({ hasText: "Apply this import?" });

/** A document with these endpoints, as somebody would write it by hand. */
const documentOf = (...endpoints: object[]) =>
	JSON.stringify({ rollcall: { format: 1 }, endpoints });

async function send(page: Page, method: string, path: string, data?: object) {
	const response = await page.request.fetch(`./api/${path}`, {
		method,
		data,
		headers: { origin: origin() },
	});
	expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
	return response.json();
}

async function readAll(page: Page): Promise<CatalogAnswer["items"]> {
	return ((await send(page, "GET", "endpoints")) as CatalogAnswer).items;
}

async function preview(page: Page, text: string): Promise<void> {
	await field(page).fill(text);
	await button(form(page), "Preview").click();
}

async function expectWellShown(page: Page, name: string): Promise<void> {
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, name);
}

/** Where the download was put. */
async function download(page: Page): Promise<string> {
	const started = page.waitForEvent("download");
	await button(page, "Download catalog JSON").click();
	const file = await started;
	expect(file.suggestedFilename()).toMatch(/^rollcall-export-\d{4}-\d\d-\d\d\.json$/);
	return file.path();
}

test.afterEach(async ({ page }) => {
	for (const { id } of await readAll(page)) {
		if (id.startsWith("t39-")) await send(page, "DELETE", `endpoints/${id}`);
	}
});

test("the download holds the catalog, and can be imported", async ({ page }) => {
	await signIn(page, "#/transfer");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Import and export");
	const path = await download(page);
	const text = await readFile(path, "utf8");
	const { rollcall, endpoints, freezes }: CatalogDocument = JSON.parse(text);
	expect(rollcall.format).toBe(1);
	const ids = (await readAll(page)).map(({ id }) => id);
	expect(endpoints.map(({ id }) => id)).toEqual(ids);
	expect(ids).toEqual(expect.arrayContaining(["acme-demo-api", "old-landing"]));
	expect(endpoints.find(({ id }) => id === "acme-demo-api")).toMatchObject({
		name: "Acme demo API",
		meta: { region: "eu-1" },
		agentMeta: { runtime: "node 26" },
		check: { adapter: "json" },
		dependsOn: [{ to: "acme-cache" }, { to: "acme-db" }],
	});
	expect(freezes.map(({ reason }) => reason)).toContain("client demo");
	expect(text, "a person can read it").toContain('\n  "endpoints": [\n    {\n');

	const { items }: LogPage = await send(page, "GET", "log?limit=1");
	expect(items[0]).toMatchObject({ action: "transfer.export", actor: ANNA.login });

	// the same catalog again changes nothing, so there is nothing to apply
	const chosen = page.waitForEvent("filechooser");
	await button(form(page), "Choose a file").click();
	await (await chosen).setFiles(path);
	await expect(field(page)).toHaveValue(text);
	await button(form(page), "Preview").click();
	await expect(result(page)).toContainText(
		`would create 0, change 0, leave ${ids.length} · nothing is ever deleted`,
	);
	await expect(result(page)).toContainText("there is nothing to apply");
	await expect(button(page, "Apply import")).toHaveCount(0);
	await expectWellShown(page, "transfer");
});

test("it can be copied", async ({ page, context }) => {
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	await signIn(page, "#/transfer");
	await button(page, "Copy").click();
	await expect(button(page, "Copied")).toBeVisible();
	const text = await page.evaluate(() => navigator.clipboard.readText());
	const { endpoints }: CatalogDocument = JSON.parse(text);
	expect(endpoints.map(({ id }) => id)).toContain("acme-demo-api");
});

test("an export that fails is told", async ({ page, pageErrors }) => {
	pageErrors.allow(/ERR_FAILED/);
	await signIn(page, "#/transfer");
	await page.route("**/api/export", (route) => route.abort());
	await button(page, "Download catalog JSON").click();
	await expect(page.getByText("The server does not answer")).toBeVisible();
	await expect(button(page, "Download catalog JSON")).toBeFocused();
});

test("a link leads to the snapshot for agents", async ({ page }) => {
	await signIn(page, "#/transfer");
	const link = page.getByRole("link", { name: "snapshot.md" });
	const url = await link.evaluate((a: HTMLAnchorElement) => a.href);
	const response = await page.request.get(url);
	expect(response.headers()["content-type"]).toContain("text/markdown");
	expect(await response.text()).toContain("acme-demo-api");
});

test("a new endpoint is previewed, and created when applied", async ({ page }) => {
	const id = own("new");
	await signIn(page, "#/transfer");
	await expect(button(form(page), "Preview")).toBeDisabled();
	const text = documentOf(
		{
			id,
			name: "Imported",
			lifecycle: "live",
			dependsOn: [{ to: "acme-db", required: true }],
		},
		{ id: "acme-cache", kind: "app" },
	);
	await preview(page, text);
	await expect(result(page)).toContainText(
		"would create 1, change 0, leave 1 · nothing is ever deleted",
	);
	await expect(result(page)).toContainText("dependencies added or changed: 1");
	await expectWellShown(page, "transfer-preview");
	const before = (await readAll(page)).map(({ id }) => id);
	expect(before).not.toContain(id);

	const apply = button(page, "Apply import");
	await apply.click();
	await expect(question(page)).toContainText("Endpoints to create: 1, to change: 0.");
	await expect(question(page)).toContainText("Nothing is ever deleted.");
	await expectWellShown(page, "transfer-confirm");
	await button(question(page), "Cancel").click();
	await expect(question(page)).toBeHidden();
	expect((await readAll(page)).map(({ id }) => id)).toEqual(before);

	await apply.click();
	await button(question(page), "Apply import").click();
	await expect(result(page)).toContainText("Applied: created 1, changed 0, left 1");
	await expect(result(page)).toBeFocused();
	await expect(apply).toHaveCount(0);
	await expect(field(page)).toHaveValue("");
	await expectWellShown(page, "transfer-applied");
	const after = (await readAll(page)).map(({ id }) => id);
	expect(after).toEqual([...before, id].sort());

	// the other screens know it at once
	await page.goto(`./#/endpoints/${id}`);
	await expect(page.getByRole("heading", { level: 1 })).toContainText("Imported");
});

test("a broken document shows its problems and applies nothing", async ({ page }) => {
	const id = own("good");
	await signIn(page, "#/transfer");
	await preview(
		page,
		documentOf({ id }, { id: "acme-db", lifecycle: "sleeping" }, { id: "Not An Id" }),
	);
	await expect(result(page)).toContainText(
		"Nothing would be applied, because of 2 problems in the document",
	);
	await expect(problems(page)).toHaveCount(2);
	const lifecycle = problems(page).filter({ hasText: "endpoints[1].lifecycle" });
	await expect(lifecycle).toContainText("The lifecycle must be one of live, retiring");
	await expect(problems(page).filter({ hasText: "endpoints[2].id" })).toHaveCount(1);
	await expect(button(page, "Apply import")).toHaveCount(0);
	await expectWellShown(page, "transfer-problems");
	expect((await readAll(page)).map((item) => item.id)).not.toContain(id);
	const db: EndpointAnswer = await send(page, "GET", "endpoints/acme-db");
	expect(db.lifecycle).toBe("live");
});

test("what is no document at all is refused", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	await signIn(page, "#/transfer");
	await preview(page, "{ broken");
	await expect(result(page)).toContainText("This is not JSON.");
	await expectWellShown(page, "transfer-refused");
	await preview(page, "[]");
	await expect(result(page)).toHaveText("document must be an object");
	await preview(page, "{}");
	await expect(problems(page)).toHaveCount(1);
	await expect(problems(page)).toContainText("rollcall.format");
	await expect(button(page, "Apply import")).toHaveCount(0);
});

test("only what was previewed is applied", async ({ page }) => {
	const [id, other] = [own("late"), own("other")];
	const url = `https://${id}.acme.example`;
	await signIn(page, "#/transfer");
	await preview(page, documentOf({ id, url }));
	await expect(button(page, "Apply import")).toBeVisible();
	// another text has no preview yet
	await field(page).fill(documentOf({ id, url, kind: "ui" }));
	await expect(button(page, "Apply import")).toHaveCount(0);
	await expect(result(page)).toBeEmpty();
	await button(form(page), "Preview").click();
	await expect(button(page, "Apply import")).toBeVisible();

	// since the preview somebody else has taken the URL
	await send(page, "PUT", `endpoints/${other}`, { url });
	await button(page, "Apply import").click();
	await button(question(page), "Apply import").click();
	await expect(result(page)).toContainText(
		"Nothing was applied, because of 1 problem in the document",
	);
	await expect(problems(page)).toContainText("endpoints[0].url");
	await expect(result(page)).toBeFocused();
	await expect(field(page)).toHaveValue(documentOf({ id, url, kind: "ui" }));
	expect((await readAll(page)).map((item) => item.id)).not.toContain(id);
});

test("only a person is offered an import", async ({ page }) => {
	await page.route("**/api/boot", async (route) => {
		const response = await route.fetch();
		const boot: Boot = await response.json();
		const actor = { ...boot.actor, kind: "agent" };
		await route.fulfill({ response, json: { ...boot, actor } });
	});
	await signIn(page, "#/transfer");
	await expect(button(page, "Download catalog JSON")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Import", exact: true })).toHaveCount(
		0,
	);
	await expect(form(page)).toHaveCount(0);
});

test("what a document holds is only text, however long", async ({ page }) => {
	const long = "x".repeat(200);
	const html = "<img src=x onerror=alert(1)>";
	const report: ImportReport = {
		dryRun: true,
		applied: false,
		endpoints: { created: 0, updated: 0, unchanged: 0 },
		checks: 0,
		dependencies: 0,
		freezes: 0,
		problems: [
			{ path: `endpoints[0].${long}`, code: "bad", message: html, details: null },
			{ path: html, code: "bad", message: long, details: null },
		],
	};
	await page.route("**/api/import", (route) => route.fulfill({ json: report }));
	await signIn(page, "#/transfer");
	await preview(page, `{"${long}":"${html}"}`);
	await expect(problems(page)).toHaveText([
		new RegExp(html.replace(/[()]/g, "\\$&")),
		new RegExp(long),
	]);
	await expect(page.locator("main img")).toHaveCount(0);
	await expectWellShown(page, "transfer-long");
});
