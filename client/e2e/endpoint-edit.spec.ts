import type { Locator, Page } from "@playwright/test";
import type { CatalogAnswer, EndpointAnswer } from "../src/lib/types.ts";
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
const own = (name: string) => `t33-${name}-${test.info().project.name}`;

const section = (page: Page, title: string) =>
	page.getByRole("region", { name: title, exact: true });

const button = (within: Page | Locator, name: string) =>
	within.getByRole("button", { name, exact: true });

const key = (within: Locator, row: number) => within.getByLabel(`Key of row ${row}`);

const value = (within: Locator, row: number) => within.getByLabel(`Value of row ${row}`);

async function send(page: Page, method: string, path: string, data?: object) {
	const response = await page.request.fetch(`./api/${path}`, {
		method,
		data,
		headers: { origin: origin() },
	});
	expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
	return response.json();
}

const read = (page: Page, id: string): Promise<EndpointAnswer> =>
	send(page, "GET", `endpoints/${id}`);

/** Opens the page of an endpoint that was just made for the test. */
async function openOwn(page: Page, name: string, fields: object = {}): Promise<string> {
	const id = own(name);
	await signIn(page);
	await send(page, "PUT", `endpoints/${id}`, fields);
	await page.goto(`./#/endpoints/${id}`);
	await expect(section(page, "Notes")).toBeVisible();
	return id;
}

/** The page asks for the endpoint again, as it does now and then by itself. */
const poll = (page: Page) =>
	page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

/** What the next write sends. */
const nextWrite = async (page: Page) =>
	(await page.waitForRequest((request) => request.method() === "PUT")).postDataJSON();

async function expectWellShown(page: Page, name: string): Promise<void> {
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, name);
}

test.afterEach(async ({ page }) => {
	const { items }: CatalogAnswer = await send(page, "GET", "endpoints");
	for (const { id } of items) {
		if (id.startsWith("t33-")) await send(page, "DELETE", `endpoints/${id}`);
	}
});

test("notes start from the template, and are saved and shown", async ({ page }) => {
	const id = await openOwn(page, "notes");
	const notes = section(page, "Notes");
	const field = notes.getByRole("textbox", { name: "Notes, in markdown" });
	await expect(notes).toContainText("—");
	await expect(field).toHaveCount(0);

	await button(notes, "Edit notes").click();
	await expect(field).toBeFocused();
	await expect(field).toHaveValue(
		"## Deploy\n\n## Rollback\n\n## Configuration and where secrets live\n\n" +
			"## Shutdown checklist\n\n## Gotchas\n",
	);
	await expect(field).toHaveAccessibleDescription(
		/Notes hold pointers to secrets, never the values/,
	);
	const height = async () => (await field.boundingBox())?.height ?? 0;
	const before = await height();
	const text = `## Deploy\n\nRun \`deploy.sh\`.\n\n${"- a step\n".repeat(20)}`;
	await field.fill(text);
	expect(await height()).toBeGreaterThan(before);
	await expectWellShown(page, "edit-notes");

	await button(notes, "Preview").click();
	await expect(field).toBeHidden();
	await expect(notes.getByRole("heading", { name: "Deploy" })).toBeVisible();
	await expect(notes.locator("code")).toHaveText("deploy.sh");
	await expectWellShown(page, "edit-notes-preview");
	await button(notes, "Write").click();
	await expect(field).toHaveValue(text);
	expect((await read(page, id)).notes).toBeNull();

	await button(notes, "Save").click();
	await expect(page.getByText(`The notes of ${id} are saved`)).toBeVisible();
	await expect(field).toHaveCount(0);
	await expect(notes.getByRole("listitem")).toHaveCount(20);
	await expect(button(notes, "Edit notes")).toBeFocused();
	expect((await read(page, id)).notes).toBe(text);

	// from now on it starts from what is stored
	await button(notes, "Edit notes").click();
	await expect(field).toHaveValue(text);
	await field.fill("something else");
	await button(notes, "Cancel").click();
	await expect(button(notes, "Edit notes")).toBeFocused();
	await expect(notes.getByRole("listitem")).toHaveCount(20);

	await button(notes, "Edit notes").click();
	await field.fill("");
	await button(notes, "Save").click();
	await expect(notes).toContainText("—");
	expect((await read(page, id)).notes).toBeNull();
});

test("what is typed stays while the page is kept up to date", async ({ page }) => {
	const id = await openOwn(page, "draft", { name: "Before", notes: "as it was" });
	const notes = section(page, "Notes");
	const field = notes.getByRole("textbox");
	await button(notes, "Edit notes").click();
	await field.fill("a draft");

	await send(page, "PUT", `endpoints/${id}`, { name: "After", notes: "by another" });
	await poll(page);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("After");
	await expect(field).toHaveValue("a draft");
	await button(notes, "Cancel").click();
	await expect(notes).toContainText("by another");

	// a form that nothing was typed into writes nothing over it
	await button(notes, "Edit notes").click();
	await send(page, "PUT", `endpoints/${id}`, { notes: "by a third" });
	await button(notes, "Save").click();
	await expect(field).toHaveCount(0);
	expect((await read(page, id)).notes).toBe("by a third");

	// and it does not go along to another endpoint
	await button(notes, "Edit notes").click();
	await field.fill("a draft");
	await page.goto("./#/endpoints/acme-db");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("acme-db");
	await expect(field).toHaveCount(0);
});

test("notes that cannot be saved are not lost", async ({ page, pageErrors }) => {
	pageErrors.allow(/ERR_FAILED/);
	const id = await openOwn(page, "unsaved");
	const notes = section(page, "Notes");
	await button(notes, "Edit notes").click();
	await notes.getByRole("textbox").fill("a draft");
	const abort = `**/api/endpoints/${id}`;
	await page.route(abort, (route) =>
		route.request().method() === "PUT" ? route.abort() : route.fallback(),
	);
	await button(notes, "Save").click();
	await expect(notes.getByRole("alert")).toHaveText("The server does not answer");
	await expect(notes.getByRole("textbox")).toHaveValue("a draft");

	await page.unroute(abort);
	await button(notes, "Save").click();
	await expect(notes.getByRole("textbox")).toHaveCount(0);
	await expect(notes).toContainText("a draft");
});

test("keys of the metadata are added, changed and removed together", async ({ page }) => {
	const id = await openOwn(page, "meta");
	const metadata = section(page, "Metadata");
	const edit = button(metadata, "Edit metadata");
	await edit.click();
	// there is a row to type into at once
	await expect(key(metadata, 1)).toBeFocused();
	await page.keyboard.type("region");
	await value(metadata, 1).fill("eu-1");
	await button(metadata, "Add a row").click();
	await expect(key(metadata, 2)).toBeFocused();
	await page.keyboard.type("release");
	// neither a number nor one line
	await value(metadata, 2).fill("2.10\nsecond line");
	await button(metadata, "Add a row").click();
	await expectWellShown(page, "edit-metadata");

	let write = nextWrite(page);
	await button(metadata, "Save").click();
	expect(await write).toEqual({
		values: { region: "eu-1", release: "2.10\nsecond line" },
	});
	await expect(edit).toBeFocused();
	await expect(metadata).toContainText(/region\s*eu-1\s*anna@example\.com, now/);
	await expect(metadata).toContainText(/release\s*2\.10\s*second line/);

	// another person adds a key while the form is open
	await edit.click();
	await send(page, "PUT", `endpoints/${id}/meta`, { values: { other: "stays" } });
	await value(metadata, 2).fill("eu-2");
	await expect(key(metadata, 2)).toHaveValue("release");
	await button(metadata, "Remove row 1").click();
	await expect(button(metadata, "Add a row")).toBeFocused();
	await expect(key(metadata, 1)).toHaveValue("release");
	await button(metadata, "Add a row").click();
	await page.keyboard.type("tier");
	await value(metadata, 2).fill("1");
	write = nextWrite(page);
	await button(metadata, "Save").click();
	expect(await write).toEqual({ values: { region: null, release: "eu-2", tier: "1" } });
	await expect(metadata.locator("[data-key]")).toHaveCount(3);
	await expect(metadata.locator("[data-key=region]")).toHaveCount(0);
	const { meta } = await read(page, id);
	expect(Object.entries(meta).map(([key, { value }]) => [key, value])).toEqual([
		["other", "stays"],
		["release", "eu-2"],
		["tier", "1"],
	]);
});

test("a row that is refused says why", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	const id = await openOwn(page, "refused");
	await send(page, "PUT", `endpoints/${id}/meta`, { values: { a: "1", b: "2" } });
	await page.reload();
	const metadata = section(page, "Metadata");
	const refused = metadata
		.getByRole("listitem")
		.filter({ has: page.getByRole("alert") });
	await button(metadata, "Edit metadata").click();

	await key(metadata, 2).fill("a");
	await button(metadata, "Save").click();
	await expect(refused).toHaveText("Another row has this key already");
	await expect(refused.getByLabel("Key of row 2")).toHaveValue("a");

	await key(metadata, 2).fill("not a key");
	await button(metadata, "Save").click();
	await expect(refused).toHaveText(/A key is 1 to 64 letters, digits, dots/);
	await expect(refused.getByRole("alert")).toBeInViewport();
	await expect(refused.getByLabel("Key of row 2")).toHaveValue("not a key");
	await expectWellShown(page, "edit-metadata-refused");

	// what is wrong with a row goes with it
	await button(metadata, "Remove row 2").click();
	await expect(metadata.getByRole("alert")).toHaveCount(0);
	await button(metadata, "Cancel").click();
	expect(Object.keys((await read(page, id)).meta)).toEqual(["a", "b"]);
});

test("a field that the focus goes back to is not below the header", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	const metadata = section(page, "Metadata");
	await button(metadata, "Edit metadata").click();
	await value(metadata, 1).focus();
	// on a phone the key is above the value, and so out of sight
	await value(metadata, 1).evaluate((element) => {
		scrollBy(0, element.getBoundingClientRect().top - 75);
	});
	await page.keyboard.press("Shift+Tab");
	await expect(key(metadata, 1)).toBeFocused();
	const field = await key(metadata, 1).boundingBox();
	const header = await page.locator("header").first().boundingBox();
	expect(field?.y).toBeGreaterThanOrEqual((header?.y ?? 0) + (header?.height ?? 0));
	await button(metadata, "Cancel").click();
});

test("the agents' metadata is changed only by who was told whose it is", async ({
	page,
}) => {
	const id = await openOwn(page, "agents");
	await send(page, "PUT", `endpoints/${id}/agent-meta`, {
		values: { runtime: "node 24" },
		confirm: true,
	});
	await page.reload();
	const metadata = section(page, "Agent metadata");
	const edit = button(metadata, "Edit agent metadata");
	const dialog = page.getByRole("dialog");
	await expect(edit).toHaveText("Edit…");
	await edit.click();
	await expect(dialog).toContainText(
		"Agents maintain these values and may overwrite your change. Edit anyway?",
	);
	await expect(metadata.getByRole("textbox")).toHaveCount(0);
	await expectWellShown(page, "edit-agent-metadata");
	await button(dialog, "Cancel").click();
	await expect(dialog).toBeHidden();
	await expect(metadata.getByRole("textbox")).toHaveCount(0);
	await expect(edit).toBeFocused();

	await edit.click();
	await button(dialog, "Edit anyway").click();
	await expect(dialog).toBeHidden();
	await expect(key(metadata, 1)).toBeFocused();
	await value(metadata, 1).fill("node 26");
	const write = nextWrite(page);
	await button(metadata, "Save").click();
	expect(await write).toEqual({ values: { runtime: "node 26" }, confirm: true });
	await expect(metadata).toContainText(/runtime\s*node 26\s*anna@example\.com, now/);

	await expect(section(page, "Recent log").getByRole("listitem").first()).toContainText(
		`Changed agents' metadata of ${id}: runtime`,
	);
	const { items } = await send(page, "GET", `log?endpoint=${id}&limit=1`);
	expect(items).toMatchObject([
		{
			action: "agentmeta.set",
			actor: ANNA.login,
			data: {
				confirmed: true,
				changes: { runtime: { before: "node 24", after: "node 26" } },
			},
		},
	]);

	// the next time it is asked again
	await edit.click();
	await expect(dialog).toBeVisible();
	await expect(metadata.getByRole("textbox")).toHaveCount(0);
	await button(dialog, "Cancel").click();
});

test("a dependency is added, changed and removed", async ({ page }) => {
	const id = await openOwn(page, "deps");
	const dependencies = section(page, "Depends on");
	const add = button(dependencies, "Add a dependency");
	const field = dependencies.getByLabel("Endpoint id or URL", { exact: true });
	const row = (text: string) =>
		dependencies.getByRole("listitem").filter({ hasText: text });
	const submit = button(dependencies, "Add");
	await expect(dependencies).toContainText("—");

	// by its id, which is suggested for a part of the name too
	await add.click();
	await expect(field).toBeFocused();
	await page.keyboard.type("DEMO");
	const suggestions = dependencies.getByRole("group", { name: /^Suggestions/ });
	await expect(suggestions.getByRole("button")).toHaveText([
		"Acme demo API (acme-demo-api)",
	]);
	await suggestions.getByRole("button").click();
	await expect(field).toHaveValue("acme-demo-api");
	await expect(field).toBeFocused();
	await expect(dependencies.getByRole("radio", { name: "required" })).toBeChecked();
	await expectWellShown(page, "edit-dependency");
	await page.keyboard.press("Enter");
	await expect(field).toHaveCount(0);
	await expect(add).toBeFocused();
	await expect(row("acme-demo-api")).toContainText(
		/● up\s*Acme demo API\s*acme-demo-api\s*\(required\)\s*added by anna@example\.com/,
	);

	// by the URL of one that is in the catalog
	await add.click();
	await field.fill("https://CACHE.acme.example/");
	await dependencies.getByRole("radio", { name: "optional" }).click();
	await submit.click();
	await expect(row("acme-cache")).toContainText(
		/✕ down\s*acme-cache\s*https:\/\/CACHE\.acme\.example\/\s*\(optional\)/,
	);

	// and by one that is not
	await add.click();
	// what is there already is not offered, nor is the endpoint itself
	await field.fill("acme");
	await expect(suggestions.getByRole("button")).toHaveText([
		"acme-db",
		"Acme sales deck (acme-sales-deck)",
		"Acme shop (acme-shop)",
	]);
	await field.fill("t33");
	await expect(suggestions).toHaveCount(0);
	const elsewhere = "https://mail.example/a/b?c=d&e=%2F";
	await field.fill(elsewhere);
	await submit.click();
	await expect(row(elsewhere)).toContainText(/not in the catalog\s*\(required\)/);
	await expectWellShown(page, "dependencies");

	const refs = async () =>
		(await read(page, id)).dependsOn.map(({ ref, required }) => [ref, required]);
	await button(dependencies, "Make acme-demo-api optional").click();
	await expect(row("acme-demo-api")).toContainText("(optional)");
	await expect(button(dependencies, "Make acme-demo-api required")).toBeFocused();
	expect(await refs()).toEqual([
		["acme-demo-api", false],
		["https://CACHE.acme.example/", false],
		[elsewhere, true],
	]);

	const dialog = page.getByRole("dialog");
	const remove = button(dependencies, `Remove ${elsewhere}`);
	await remove.click();
	await expect(dialog).toContainText(`Remove the dependency on ${elsewhere}?`);
	await button(dialog, "Cancel").click();
	await expect(dialog).toBeHidden();
	await expect(remove).toBeFocused();
	expect(await refs()).toHaveLength(3);

	await remove.click();
	await button(dialog, "Remove").click();
	await expect(row(elsewhere)).toHaveCount(0);
	await expect(add).toBeFocused();
	expect(await refs()).toEqual([
		["acme-demo-api", false],
		["https://CACHE.acme.example/", false],
	]);
});

test("what cannot be depended on is refused", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	const id = await openOwn(page, "bad-deps");
	const dependencies = section(page, "Depends on");
	const field = dependencies.getByLabel("Endpoint id or URL", { exact: true });
	const alert = dependencies.getByRole("alert");
	await button(dependencies, "Add a dependency").click();
	for (const [text, message] of [
		["", "Type the id of an endpoint, or a URL"],
		["..", "Type the id of an endpoint, or a URL"],
		["no such/thing", "A dependency is an endpoint id, or an http or https URL"],
		[id, `${id} cannot depend on itself`],
	] as const) {
		await field.fill(text);
		await button(dependencies, "Add").click();
		await expect(alert).toHaveText(message);
	}
	await expectWellShown(page, "edit-dependency-refused");
	await button(dependencies, "Cancel").click();
	expect((await read(page, id)).dependsOn).toEqual([]);
});

test("a dependency says who added it, also when that was an agent", async ({ page }) => {
	const id = await openOwn(page, "agent-deps");
	const long = `https://${"x".repeat(200)}.example`;
	await send(page, "PUT", `endpoints/${id}/dependencies/${encodeURIComponent(long)}`, {
		required: false,
	});
	await send(page, "PUT", `endpoints/${id}/dependencies/acme-db`, { required: true });
	await page.route(`**/api/endpoints/${id}`, async (route) => {
		const response = await route.fetch();
		const answer: EndpointAnswer = await response.json();
		const dependsOn = answer.dependsOn.map((edge) =>
			edge.ref === "acme-db"
				? { ...edge, source: "agent", createdBy: "deploy-bot" }
				: edge,
		);
		await route.fulfill({ response, json: { ...answer, dependsOn } });
	});
	await page.reload();
	const dependencies = section(page, "Depends on");
	await expect(dependencies).toContainText("added by deploy-bot (agent)");
	// it is broken into lines, and does not push anything out
	const removeLong = button(dependencies, `Remove ${long}`);
	await removeLong.scrollIntoViewIfNeeded();
	await expect(removeLong).toBeInViewport({ ratio: 1 });
	await expectWellShown(page, "dependencies-long");

	await button(dependencies, "Remove acme-db").click();
	const dialog = page.getByRole("dialog");
	await expect(dialog).toContainText("An agent added it, and may add it again.");
	await button(dialog, "Cancel").click();
});
