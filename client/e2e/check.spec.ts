import type { Locator, Page, Route } from "@playwright/test";
import type { AdaptersAnswer, CatalogAnswer, EndpointAnswer } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { origin, targetUrl } from "./instance.ts";

/** Ids of this project's own. What has such an id is deleted after each test. */
const own = (name: string) => `t34-${name}-${test.info().project.name}`;

const section = (page: Page, title: string) =>
	page.getByRole("region", { name: title, exact: true });

const button = (within: Page | Locator, name: string) =>
	within.getByRole("button", { name, exact: true });

const adapter = (within: Locator, name: string) =>
	within.getByRole("radio", { name, exact: true });

const field = (within: Locator, label: string) =>
	within.getByLabel(label, { exact: true });

const result = (within: Locator) => within.locator("[data-test-result]");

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
async function openOwn(page: Page, name: string, check?: object): Promise<string> {
	const id = own(name);
	await signIn(page);
	// without a URL it gets no check by itself
	await send(page, "PUT", `endpoints/${id}`, {});
	if (check) await send(page, "PUT", `endpoints/${id}/check`, check);
	await page.goto(`./#/endpoints/${id}`);
	await expect(section(page, "Check")).toBeVisible();
	return id;
}

/** Changes what the page is told about the adapters. */
const changeAdapters = (page: Page, change: (answer: AdaptersAnswer) => void) =>
	page.route("**/api/adapters", async (route: Route) => {
		const response = await route.fetch();
		const answer: AdaptersAnswer = await response.json();
		change(answer);
		await route.fulfill({ response, json: answer });
	});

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
		if (id.startsWith("t34-")) await send(page, "DELETE", `endpoints/${id}`);
	}
});

test("a check is added, tested, saved, run and removed", async ({ page }) => {
	const id = await openOwn(page, "all");
	const check = section(page, "Check");
	const add = button(check, "Add a check");
	await expect(check).toContainText("Not monitored");
	await expect(button(page, "Check now")).toHaveCount(0);

	await add.click();
	await expect(adapter(check, "http")).toBeChecked();
	await expect(adapter(check, "http")).toBeFocused();
	await expect(button(check, "Remove check")).toHaveCount(0);
	await expect(check).toContainText(
		"Link-local addresses, such as cloud metadata, are always refused.",
	);
	for (const [label, byDefault] of [
		["Every (seconds)", "3600"],
		["Time limit (seconds)", "10"],
		["Down after (failures)", "3"],
	] as const) {
		await expect(field(check, label)).toHaveValue("");
		await expect(field(check, label)).toHaveAttribute("placeholder", byDefault);
	}

	// a test that fails, and one that passes
	await field(check, "URL").fill(targetUrl("/down"));
	await button(check, "Test").click();
	await expect(result(check)).toHaveText(/^\s*✕ failed\s*HTTP 503 · \d+ ms\s*$/);
	await expect(button(check, "Test")).toBeFocused();
	await field(check, "URL").fill(targetUrl("/health"));
	await expect(result(check)).toContainText("This was before your last change.");
	await adapter(check, "json").click();
	await field(check, "Follows the rollcall contract").check();
	await button(check, "Test").click();
	await expect(result(check)).toHaveText(
		/^\s*● passed\s*HTTP 200 · \d+ ms\s*Would read: version 2\.4\.1, commit a1b2c3d, bootTime \S+\s*The answer has the id of another endpoint\.\s*$/,
	);
	await expectWellShown(page, "check-tested");
	// and nothing is saved by it
	const tested = await read(page, id);
	expect(tested.check).toBeNull();
	expect(tested.agentMeta).toEqual({});
	await expect(section(page, "Recent log")).toContainText("Tested a check of");

	await field(check, "Every (seconds)").fill("7200");
	const write = nextWrite(page);
	await button(check, "Save").click();
	expect(await write).toEqual({
		adapter: "json",
		settings: { url: targetUrl("/health"), contract: true },
		intervalSec: 7200,
		timeoutSec: null,
		downAfter: null,
	});
	await expect(check).toContainText("json, contract");
	await expect(check).toContainText(
		"every 7200 s, time limit 10 s, down after 3 failures",
	);
	await expect(button(check, "Edit check")).toBeFocused();

	await button(page, "Check now").click();
	await expect(section(page, "Agent metadata")).toContainText(
		/version\s*2\.4\.1\s*health check, /,
	);

	await button(check, "Edit check").click();
	await expect(adapter(check, "json")).toBeChecked();
	await expect(field(check, "URL")).toHaveValue(targetUrl("/health"));
	await expect(field(check, "Follows the rollcall contract")).toBeChecked();
	await expect(field(check, "Every (seconds)")).toHaveValue("7200");
	await expect(result(check)).toBeEmpty();

	const dialog = page.getByRole("dialog");
	await button(check, "Remove check").click();
	await expect(dialog).toContainText(`Remove the check of ${id}?`);
	await button(dialog, "Cancel").click();
	await expect(dialog).toBeHidden();
	await expect(adapter(check, "json")).toBeChecked();
	expect((await read(page, id)).check).not.toBeNull();

	await button(check, "Remove check").click();
	await button(dialog, "Remove").click();
	await expect(check).toContainText("Not monitored");
	await expect(add).toBeFocused();
	await expect(button(page, "Check now")).toHaveCount(0);
	expect((await read(page, id)).check).toBeNull();
	await expectWellShown(page, "check-none");
});

test("another adapter has another form", async ({ page }) => {
	const id = await openOwn(page, "adapters");
	const check = section(page, "Check");
	await button(check, "Add a check").click();
	await expect(check.getByRole("radio")).toHaveText([
		"http",
		"json",
		"html",
		"grpc",
		"acme-heartbeat",
	]);
	await expect(field(check, "Other statuses that pass")).toBeVisible();
	await expect(field(check, "URL")).toHaveAccessibleDescription(
		"The endpoint's own URL when empty.",
	);
	await field(check, "URL").fill(targetUrl("/page"));
	await expectWellShown(page, "check-http");

	await adapter(check, "html").click();
	await expect(field(check, "Other statuses that pass")).toHaveCount(0);
	await expect(check).toContainText("not what JavaScript draws");
	// what both have stays
	await expect(field(check, "URL")).toHaveValue(targetUrl("/page"));
	await field(check, "CSS selector").fill("#status");
	await field(check, "Contains the text").fill("all systems stop");
	await button(check, "Test").click();
	await expect(result(check)).toContainText('"all systems stop" is not in #status');

	// with the keyboard, to one that rollcall does not have by itself
	await adapter(check, "grpc").focus();
	await page.keyboard.press("ArrowRight");
	await expect(adapter(check, "acme-heartbeat")).toBeChecked();
	await expect(field(check, "CSS selector")).toHaveCount(0);
	await expect(check).toContainText(
		"Acme heartbeat: Passes while the worker's heartbeat page answers.",
	);
	await field(check, "Heartbeat URL (required)").fill(targetUrl("/ok"));
	await expectWellShown(page, "check-custom");
	await page.keyboard.press("Enter");
	await expect(check).toContainText("acme-heartbeat");
	expect((await read(page, id)).check).toMatchObject({
		adapter: "acme-heartbeat",
		settings: { url: targetUrl("/ok") },
	});
});

test("a gRPC server is checked by its host and port", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	const id = await openOwn(page, "grpc");
	const check = section(page, "Check");
	await button(check, "Add a check").click();
	await adapter(check, "grpc").click();
	await expect(check).toContainText("Passes when the server answers SERVING");
	await expect(field(check, "URL")).toHaveCount(0);
	await expect(field(check, "Service")).toHaveAccessibleDescription(
		/The whole server when empty/,
	);
	const hostAndPort = field(check, "Host and port");
	await button(check, "Test").click();
	await expect(result(check)).toContainText(
		"Host and port is needed: the endpoint has no URL with a port",
	);
	await hostAndPort.fill(targetUrl("/"));
	await button(check, "Test").click();
	await expect(check.getByRole("alert")).toHaveText(
		"Host and port (target) must be like grpc.example.com:50051",
	);

	// something listens there, and it speaks no gRPC
	const noAnswer = /^\s*✕ failed\s*\d+ ms · no gRPC answer\s*$/;
	await send(page, "PUT", `endpoints/${id}`, { url: targetUrl("/grpc") });
	await hostAndPort.fill("");
	await button(check, "Test").click();
	await expect(result(check)).toHaveText(noAnswer);
	const target = new URL(targetUrl("/")).host;
	await hostAndPort.fill(target);
	await button(check, "Test").click();
	await expect(result(check)).toHaveText(noAnswer);
	await expectWellShown(page, "check-grpc");
	await button(check, "Save").click();
	await expect(button(check, "Edit check")).toBeFocused();
	await expect(check).toContainText(target);
	expect((await read(page, id)).check).toMatchObject({
		adapter: "grpc",
		settings: { target },
	});
});

test("lists and maps are typed in", async ({ page }) => {
	const id = await openOwn(page, "types", {
		adapter: "http",
		settings: { url: targetUrl("/down"), expectStatus: [401] },
	});
	const check = section(page, "Check");
	await button(check, "Edit check").click();
	const statuses = check.getByRole("list", { name: "Other statuses that pass" });
	await expect(statuses.getByRole("listitem")).toHaveText(["401"]);
	await field(check, "Other statuses that pass").last().fill("503");
	await button(check, "Test").click();
	await expect(result(check)).toContainText("passed");
	await button(check, "Save").click();
	await expect(button(check, "Edit check")).toBeFocused();
	expect((await read(page, id)).check?.settings).toEqual({
		url: targetUrl("/down"),
		expectStatus: [401, "503"],
	});

	await button(check, "Edit check").click();
	await adapter(check, "json").click();
	await field(check, "URL").fill(targetUrl("/health"));
	const values = check.getByRole("group", { name: "Values to read" });
	await expect(values).toHaveAccessibleDescription(/A key of the agents' metadata/);
	const addRow = button(values, "Values to read, add a row");
	await addRow.click();
	await expect(field(values, "Values to read, key of row 1")).toBeFocused();
	await page.keyboard.type("release");
	await field(values, "Values to read, value of row 1").fill("version");
	await addRow.click();
	await page.keyboard.type("state");
	await field(values, "Values to read, value of row 2").fill("status");
	await expectWellShown(page, "check-map");
	await button(check, "Test").click();
	await expect(result(check)).toContainText("Would read: release 2.4.1, state ok");
	await button(values, "Values to read, remove row 1").click();
	await expect(addRow).toBeFocused();
	await expect(field(values, "Values to read, key of row 1")).toHaveValue("state");
	await button(check, "Save").click();
	await expect(check).toContainText("json");
	await expect(button(check, "Edit check")).toBeFocused();
	expect((await read(page, id)).check?.settings).toEqual({
		url: targetUrl("/health"),
		read: { state: "status" },
	});
});

test("what is refused says why", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	const id = await openOwn(page, "refused");
	const check = section(page, "Check");
	const alert = check.getByRole("alert");
	await button(check, "Add a check").click();
	await adapter(check, "json").click();
	await field(check, "Path").fill("status");
	for (const name of ["Test", "Save"]) {
		await button(check, name).click();
		await expect(alert).toHaveText("path and equals are needed together");
	}
	await field(check, "Expected value").fill("ok");
	await field(check, "Every (seconds)").fill("5");
	await button(check, "Save").click();
	await expect(alert).toHaveText("intervalSec must be a whole number from 10 to 86400");
	await field(check, "Every (seconds)").fill("often");
	await button(check, "Test").click();
	await expect(alert).toHaveText("intervalSec must be a whole number from 10 to 86400");
	await expect(alert).toBeInViewport();
	await expectWellShown(page, "check-refused");

	// this endpoint has no URL, and the check names none
	await field(check, "Every (seconds)").fill("");
	await button(check, "Test").click();
	await expect(result(check)).toContainText("there is no URL to check");
	await expect(alert).toHaveCount(0);
	await button(check, "Cancel").click();
	await expect(button(check, "Add a check")).toBeFocused();
	expect((await read(page, id)).check).toBeNull();
});

test("an adapter that describes no fields takes JSON", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400/);
	await changeAdapters(page, (answer) => {
		for (const item of answer.items) {
			if (item.name === "acme-heartbeat") item.fields = [];
		}
		answer.targets = "public";
	});
	const id = await openOwn(page, "json");
	const check = section(page, "Check");
	const alert = check.getByRole("alert");
	const json = field(check, "Settings, as JSON");
	await button(check, "Add a check").click();
	await expect(check).toContainText("Only public addresses are checked.");
	await expect(json).toHaveCount(0);
	await adapter(check, "acme-heartbeat").click();
	await expect(json).toHaveValue("{}");
	await json.fill('{"url": ');
	await button(check, "Test").click();
	await expect(alert).toHaveText(
		'The settings must be a JSON object, such as {"a": 1}',
	);
	await json.fill("{}");
	await button(check, "Test").click();
	await expect(alert).toHaveText("url is needed");
	await json.fill(`{"url": "${targetUrl("/ok")}"}`);
	await button(check, "Test").click();
	await expect(result(check)).toHaveText(
		/^\s*● passed\s*HTTP 200 · \d+ ms · alive\s*$/,
	);
	await expectWellShown(page, "check-json");
	await button(check, "Save").click();
	await expect(button(check, "Edit check")).toBeFocused();
	expect((await read(page, id)).check?.settings).toEqual({ url: targetUrl("/ok") });
});

test("settings that the form has no field for are not lost", async ({ page }) => {
	const settings = { url: targetUrl("/ok"), quiet: { from: 22, to: 6 } };
	const id = await openOwn(page, "more", { adapter: "acme-heartbeat", settings });
	const check = section(page, "Check");
	const json = field(check, "Settings, as JSON");
	await button(check, "Edit check").click();
	await expect(json).toHaveValue(JSON.stringify(settings, null, 2));
	await expect(json).toHaveAccessibleDescription(/settings that the form/);
	await field(check, "Down after (failures)").fill("1");
	await button(check, "Save").click();
	await expect(check).toContainText("down after 1 failure");
	expect((await read(page, id)).check).toMatchObject({ settings, downAfter: 1 });
});

test("a check whose adapter is gone gets another one", async ({ page }) => {
	await changeAdapters(page, (answer) => {
		answer.items = answer.items.filter(({ name }) => name !== "acme-heartbeat");
	});
	const id = await openOwn(page, "gone", {
		adapter: "acme-heartbeat",
		settings: { url: targetUrl("/ok") },
	});
	const check = section(page, "Check");
	await button(check, "Edit check").click();
	await expect(check.getByRole("radio", { checked: true })).toHaveCount(0);
	await button(check, "Save").click();
	await expect(check.getByRole("alert")).toHaveText(
		"Choose an adapter. There is no acme-heartbeat any more",
	);
	await adapter(check, "http").click();
	await button(check, "Save").click();
	await expect(button(check, "Edit check")).toBeFocused();
	expect((await read(page, id)).check).toMatchObject({ adapter: "http", settings: {} });
});

test("a form that nothing was changed in writes over nothing", async ({ page }) => {
	const id = await openOwn(page, "same", { adapter: "http" });
	const check = section(page, "Check");
	await button(check, "Edit check").click();
	await expect(adapter(check, "http")).toBeFocused();
	const other = { adapter: "json", settings: { url: targetUrl("/health") } };
	await send(page, "PUT", `endpoints/${id}/check`, other);
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await button(check, "Save").click();
	await expect(button(check, "Edit check")).toBeFocused();
	expect((await read(page, id)).check).toMatchObject(other);
	await expect(check).toContainText("json");
});

test("the form does not open when the adapters are not known", async ({
	page,
	pageErrors,
}) => {
	pageErrors.allow(/ERR_FAILED/);
	await openOwn(page, "offline");
	await page.route("**/api/adapters", (route) => route.abort());
	const check = section(page, "Check");
	await button(check, "Add a check").click();
	await expect(page.getByText("The server does not answer")).toBeVisible();
	await expect(check.getByRole("radio")).toHaveCount(0);
	await expect(button(check, "Add a check")).toBeFocused();
});
