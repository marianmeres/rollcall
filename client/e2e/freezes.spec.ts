import type { Locator, Page } from "@playwright/test";
import type { CatalogAnswer, Freeze, FreezesAnswer } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectOpen,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, MOUNT_PATH, origin } from "./instance.ts";

/** Ids of this project's own. What has such an id is deleted after each test. */
const own = (name: string) => `t35-${name}-${test.info().project.name}`;

const section = (page: Page, title: string) =>
	page.getByRole("region", { name: title, exact: true });

/** The freeze of an endpoint in one of the lists. */
const freezeOf = (page: Page, list: "Frozen now" | "Upcoming" | "Past", id: string) =>
	section(page, list)
		.getByRole("listitem")
		.filter({ has: page.getByRole("link", { name: id, exact: true }) });

const button = (within: Page | Locator, name: string) =>
	within.getByRole("button", { name, exact: true });

const field = (within: Page | Locator, label: string) =>
	within.getByLabel(label, { exact: true });

/** The field for the endpoints, and not the list of the pills in it. */
const endpointsField = (within: Page | Locator) =>
	within.getByRole("textbox", { name: "Endpoints" });

const pills = (within: Page | Locator) =>
	within.getByRole("list", { name: "Endpoints" }).getByRole("listitem");

const protects = (within: Page | Locator) => within.locator("[data-protects]");

const banner = (page: Page) => page.getByRole("note", { name: "Freeze" });

const newFreeze = (page: Page) => page.getByRole("form", { name: "New freeze" });

const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });

/** The question over the page. */
const question = (page: Page, title: string) =>
	page.getByRole("dialog").filter({ hasText: title });

const DAY_MS = 24 * 60 * 60 * 1000;

/** The day in so many days, as a date field has it, in the time zone of the page. */
const dayIn = (days: number) =>
	new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(
		Date.now() + days * DAY_MS,
	);

/** A day as the field of a picker shows it. */
const asShown = (day: string) =>
	new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(
		Date.parse(day),
	);

/** Picks a day in the field's dialog, or the first and the last one of a range. */
async function pickDays(within: Locator, label: string, ...days: string[]) {
	await field(within, label).click();
	const picker = within.page().getByRole("dialog", { name: /^Select date/ });
	await expectOpen(picker);
	for (const day of days) {
		const shown = picker.locator(`button[data-iso="${day}"]:not([data-outside])`);
		const [first = ""] = await isoDaysOf(picker);
		const step = day < first ? "Previous month" : "Next month";
		while ((await shown.count()) === 0) await button(picker, step).click();
		await shown.click();
	}
	return picker;
}

/** The days that the calendar shows, without those of the months around. */
const isoDaysOf = (picker: Locator) =>
	picker
		.locator("button[data-iso]:not([data-outside])")
		.evaluateAll((days) => days.map((day) => day.getAttribute("data-iso") ?? ""));

/** `24 Dec`, of such a day. */
function inWords(day: string): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		day: "numeric",
		month: "short",
		timeZone: "UTC",
	}).formatToParts(Date.parse(day));
	const [month, , date] = parts.map(({ value }) => value);
	return `${date} ${month}`;
}

async function send(page: Page, method: string, path: string, data?: object) {
	const response = await page.request.fetch(`./api/${path}`, {
		method,
		data,
		headers: { origin: origin() },
	});
	expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
	return response.json();
}

const readFreezes = (page: Page): Promise<FreezesAnswer> => send(page, "GET", "freezes");

/** Makes endpoints, each with what it requires. */
async function addOwn(page: Page, requires: Record<string, string[]>): Promise<void> {
	for (const name of Object.keys(requires)) {
		await send(page, "PUT", `endpoints/${own(name)}`, {});
	}
	for (const [name, others] of Object.entries(requires)) {
		for (const other of others) {
			const path = `endpoints/${own(name)}/dependencies/${own(other)}`;
			await send(page, "PUT", path, { required: true });
		}
	}
}

/** Opens a screen with what was added since the last one. */
async function openAnew(page: Page, hash: string): Promise<void> {
	await page.goto(`./${hash}`);
	await page.reload();
}

async function addFreeze(page: Page, fields: object): Promise<Freeze> {
	return (await send(page, "POST", "freezes", fields)).freeze;
}

const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

/** What the next write sends. */
const nextWrite = async (page: Page) =>
	(
		await page.waitForRequest((request) =>
			["POST", "PATCH"].includes(request.method()),
		)
	).postDataJSON();

async function expectWellShown(page: Page, name: string): Promise<void> {
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, name);
}

// the other specs count what is frozen
test.afterEach(async ({ page }) => {
	if (test.info().status === "skipped") return;
	const { running, upcoming } = await readFreezes(page);
	for (const { id, endpoints } of [...running, ...upcoming]) {
		if (!endpoints.some((endpoint) => endpoint.startsWith("t35-"))) continue;
		await send(page, "POST", `freezes/${id}/end`);
	}
	const { items }: CatalogAnswer = await send(page, "GET", "endpoints");
	for (const { id } of items) {
		if (id.startsWith("t35-")) await send(page, "DELETE", `endpoints/${id}`);
	}
});

test("the running and the upcoming freezes are listed", async ({ page }) => {
	await signIn(page, "#/freezes");
	const running = freezeOf(page, "Frozen now", "acme-sales-deck");
	await expect(running).toHaveCount(1);
	await expect(running).toContainText(
		"+2 through dependencies: acme-demo-api, acme-db",
	);
	await expect(running).toContainText(
		/until \w{3} \d+ \w{3} (\d{4} )?\d\d:\d\d, for Jana \(sales\): client demo/,
	);
	await expect(running).toContainText(`created by ${ANNA.name}`);
	await expect(running.getByRole("link", { name: "acme-db" })).toHaveAttribute(
		"href",
		"#/endpoints/acme-db",
	);
	const upcoming = freezeOf(page, "Upcoming", "horizon-portal");
	await expect(upcoming).toContainText(/\d\d:\d\d to \w{3} \d+ .+, for Petr: pilot/);
	await expect(upcoming).not.toContainText("through dependencies");

	// what is shown can be run as it is
	const script = section(page, "What a deploy script gets");
	await expect(script).toContainText("423 Locked");
	await expect(script).toContainText("curl --fail-with-body");
	const events = `"${origin()}${MOUNT_PATH}/api/endpoints/acme-db/events"`;
	await expect(script).toContainText(events);
	await expect(script).toContainText('"via": "acme-sales-deck"');
	await expectWellShown(page, "freezes");
});

test("a freeze for today is created, extended and ended", async ({
	page,
	pageErrors,
}) => {
	pageErrors.allow(/status of 400/);
	await signIn(page);
	await addOwn(page, { deck: ["api"], api: ["db"], db: [], shop: [] });
	const [deck, shop] = [own("deck"), own("shop")];
	await openAnew(page, "#/freezes");
	const form = newFreeze(page);

	// it says at once what else is protected
	await expect(protects(form)).toHaveText("Also protects what they require: —");
	await endpointsField(form).fill(`${shop},`);
	await expect(pills(form)).toHaveText([shop]);
	await expect(protects(form)).toHaveText("Also protects what they require: —");
	await endpointsField(form).fill(deck.slice(0, -2));
	await button(form, deck).click();
	await expect(pills(form)).toHaveText([shop, deck]);
	await expect(protects(form)).toHaveText(
		`Also protects what they require: ${own("api")}, ${own("db")}`,
	);
	await button(form, `Remove ${shop}`).click();
	await endpointsField(form).fill(`${own("api")},`);
	await expect(protects(form)).toHaveText(
		`Also protects what they require: ${own("db")}`,
	);
	await button(form, `Remove ${own("api")}`).click();

	// whole days come first, and today is one
	await expect(field(form, "From – to")).toHaveText(asShown(dayIn(0)));
	await expect(field(form, "Start time")).toHaveCount(0);
	await expect(field(form, "End time")).toHaveCount(0);
	await expect(form.locator("[data-moments]")).toHaveText(
		new RegExp(
			`From .+ ${inWords(dayIn(0))} .*00:00 until .+ ${inWords(dayIn(1))} .*00:00\\. ` +
				"The time zone is America/New_York\\.$",
		),
	);
	await field(form, "For whom").fill("Jana (sales)");
	await field(form, "Reason").fill("client demo");
	await expectWellShown(page, "freezes-new");

	let write = nextWrite(page);
	await button(form, "Create freeze").click();
	const sent = await write;
	expect(sent).toEqual({
		endpoints: [deck],
		from: expect.stringMatching(`^${dayIn(0)}T00:00:00-0[45]:00$`),
		to: expect.stringMatching(`^${dayIn(1)}T00:00:00-0[45]:00$`),
		forWhom: "Jana (sales)",
		reason: "client demo",
	});
	const running = freezeOf(page, "Frozen now", deck);
	await expect(running).toContainText(
		`+2 through dependencies: ${own("api")}, ${own("db")}`,
	);
	await expect(running).toContainText(`${inWords(dayIn(1))} `);
	// the form is empty again
	await expect(pills(form)).toHaveCount(0);
	await expect(field(form, "For whom")).toHaveValue("");
	await expect(button(form, "Create freeze")).toBeFocused();

	// it is frozen in the overview and on its page, and so is what it requires
	await page.goto(`./#/?q=${deck}`);
	const entries = page.locator("main").locator("[data-frozen]");
	await expect(entries).toHaveText([/^\s*FROZEN until /]);
	await page.goto(`./#/endpoints/${deck}`);
	await expect(banner(page)).toContainText(`${inWords(dayIn(1))} `);
	await page.goto(`./#/endpoints/${own("db")}`);
	await expect(banner(page)).toContainText(`through ${deck}`);

	// a new end
	await page.goto("./#/freezes");
	const extend = button(running, `Extend the freeze of ${deck}`);
	await extend.click();
	const extending = dialog(page, `Extend the freeze of ${deck}`);
	await expect(field(extending, "Whole days")).toBeChecked();
	await expect(field(extending, "To")).toHaveText(asShown(dayIn(0)));
	await expect(field(extending, "From – to")).toHaveCount(0);
	await expect(field(extending, "Reason")).toHaveCount(0);
	await button(extending, "Extend").click();
	await expect(extending.getByRole("alert")).toHaveText(
		"The new end must be later than the present one",
	);
	await expect(await pickDays(extending, "To", dayIn(2))).toBeHidden();
	await expect(field(extending, "To")).toHaveText(asShown(dayIn(2)));
	await expect(field(extending, "To")).toBeFocused();
	await field(extending, "Whole days").uncheck();
	await expect(field(extending, "Start time")).toHaveCount(0);
	await field(extending, "End time").fill("18:30");
	await expect(extending.locator("[data-moments]")).toContainText(
		new RegExp(`Then until .+ ${inWords(dayIn(2))} .*18:30\\.`),
	);
	await expectWellShown(page, "freezes-extend");
	write = nextWrite(page);
	await button(extending, "Extend").click();
	expect(await write).toEqual({
		to: expect.stringMatching(`^${dayIn(2)}T18:30:00-0[45]:00$`),
	});
	await expect(extending).toBeHidden();
	await expect(extend).toBeFocused();
	await expect(running).toContainText(
		new RegExp(`until \\w{3} ${inWords(dayIn(2))} .*18:30`),
	);

	// ending it asks first
	const end = button(running, `End the freeze of ${deck}`);
	const asked = question(page, "End this freeze now?");
	await end.click();
	await expect(asked).toContainText(
		`It then no longer protects ${deck}, ${own("api")} and ${own("db")}.`,
	);
	await button(asked, "Cancel").click();
	await expect(asked).toBeHidden();
	await expect(running).toHaveCount(1);
	await end.click();
	await button(asked, "End the freeze").click();
	await expect(running).toHaveCount(0);
	const past = freezeOf(page, "Past", deck);
	await expect(past).toContainText(/for Jana \(sales\): client demo/);
	await expect(past).toContainText(`· ended by ${ANNA.name}, `);
	await expect(page.getByRole("heading", { name: "Freezes" })).toBeFocused();
	await expect(past.getByRole("button")).toHaveCount(0);

	await page.goto(`./#/endpoints/${deck}`);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText(deck);
	await expect(banner(page)).toHaveCount(0);
});

test("the page of an endpoint freezes it, and ends the freeze", async ({ page }) => {
	await signIn(page);
	await addOwn(page, { api: ["db"], db: [] });
	const api = own("api");
	await openAnew(page, `#/endpoints/${api}`);
	const open = button(page, "Freeze…");
	await open.click();
	const form = dialog(page, "New freeze");
	await expect(pills(form)).toHaveText([api]);
	await expect(protects(form)).toContainText(own("db"));
	await expectWellShown(page, "freeze-dialog");

	// closed with nothing changed it asks nothing
	await page.keyboard.press("Escape");
	await expect(form).toBeHidden();
	await open.click();
	await field(form, "Reason").fill("a demo");
	await button(form, "Create freeze").click();
	await expect(form).toBeHidden();
	await expect(banner(page)).toContainText(/^FROZEN until .+: a demo/);
	await expect(open).toBeFocused();

	// a second one, which only covers it, is ended by itself
	await addOwn(page, { deck: ["api"] });
	await addFreeze(page, { endpoints: [own("deck")], to: inDays(3), reason: "another" });
	await page.reload();
	const second = banner(page).locator("div").filter({ hasText: "another" });
	await expect(banner(page).getByRole("button")).toHaveCount(2);
	await expectWellShown(page, "freeze-banner");
	await button(second, "End freeze").click();
	const asked = question(page, "End this freeze now?");
	await expect(asked).toContainText(`${api}, ${own("db")} and ${own("deck")}`);
	await button(asked, "End the freeze").click();
	await expect(banner(page)).not.toContainText("another");
	await expect(banner(page)).toContainText("a demo");

	await button(banner(page), "End freeze").click();
	await button(asked, "End the freeze").click();
	await expect(banner(page)).toHaveCount(0);
	await expect(open).toBeFocused();
	await page.goto("./#/freezes");
	await expect(freezeOf(page, "Past", api)).toContainText("a demo");
});

test("an upcoming freeze is edited, and cancelled", async ({ page }) => {
	await signIn(page);
	await addOwn(page, { api: [], db: [], deck: ["db"] });
	const [api, deck] = [own("api"), own("deck")];
	const { id } = await addFreeze(page, {
		endpoints: [api],
		from: inDays(3),
		to: inDays(4),
		forWhom: "Petr",
		reason: "pilot",
	});
	await openAnew(page, "#/freezes");
	const upcoming = freezeOf(page, "Upcoming", api);
	await button(upcoming, `Edit the freeze of ${api}`).click();
	const form = dialog(page, `Edit the freeze of ${api}`);
	await expect(field(form, "For whom")).toHaveValue("Petr");
	await expect(field(form, "From – to")).toHaveCount(0);
	await expect(field(form, "To")).toHaveCount(0);
	// what is typed counts without Enter too
	await endpointsField(form).fill(deck);
	await expect(protects(form)).toContainText(own("db"));
	await field(form, "For whom").fill("");
	await expectWellShown(page, "freezes-edit");
	const write = nextWrite(page);
	await button(form, "Save").click();
	expect(await write).toEqual({ endpoints: [api, deck], forWhom: null });
	await expect(form).toBeHidden();
	await expect(upcoming).toContainText(`${api}, ${deck}`);
	await expect(upcoming).toContainText(": pilot");
	await expect(upcoming).not.toContainText("Petr");

	await button(upcoming, `Cancel the freeze of ${api}, ${deck}`).click();
	const asked = question(page, "Cancel this freeze?");
	await button(asked, "Keep it").click();
	await expect(upcoming).toHaveCount(1);
	await button(upcoming, `Cancel the freeze of ${api}, ${deck}`).click();
	await button(asked, "Cancel the freeze").click();
	await expect(upcoming).toHaveCount(0);
	await expect(freezeOf(page, "Past", api)).toContainText("· cancelled by ");
	const { past } = await readFreezes(page);
	expect(past.find((freeze) => freeze.id === id)?.endedBy).toBe(ANNA.id);
});

test("what is refused is explained at its field", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 400|ERR_FAILED/);
	await signIn(page, "#/freezes");
	await addOwn(page, { api: [] });
	const form = newFreeze(page);
	const alert = form.getByRole("alert");
	const create = button(form, "Create freeze");
	/** Whether what is wrong is next to the field, and to no other one. */
	const isAt = async (label: string, message: string | RegExp) => {
		await expect(alert).toHaveText(message);
		await expect(alert).toBeInViewport();
		const near = alert.locator("xpath=..");
		await expect(field(near, label)).toHaveCount(1);
	};

	await create.click();
	await isAt("Endpoints", "endpoints must be a list of at least one endpoint id");
	await endpointsField(form).fill("no-such-thing");
	await create.click();
	await isAt("Endpoints", "There is no endpoint no-such-thing");
	await expect(endpointsField(form)).toHaveValue("no-such-thing");

	await endpointsField(form).fill(own("api"));
	// a range that has no last day yet
	const picker = await pickDays(form, "From – to", dayIn(9));
	await expectWellShown(page, "freezes-days");
	await page.keyboard.press("Escape");
	await expect(picker).toBeHidden();
	await expect(field(form, "From – to")).toHaveText(`${asShown(dayIn(9))} – …`);
	await create.click();
	await isAt("From – to", "Choose a day");
	await expectWellShown(page, "freezes-refused");

	// it goes on where it was left, and the two days are put in their order
	await field(form, "Whole days").uncheck();
	await expect(await pickDays(form, "From – to", dayIn(7))).toBeHidden();
	await expect(form.locator("[data-moments]")).toContainText(
		new RegExp(
			`From .+ ${inWords(dayIn(7))} .*08:00 until .+ ${inWords(dayIn(9))} .*17:00\\.`,
		),
	);
	await pickDays(form, "From – to", dayIn(9), dayIn(9));
	await field(form, "Start time").fill("18:00");
	await create.click();
	await isAt("From – to", "A freeze must end after it starts");

	await pickDays(form, "From – to", dayIn(-9), dayIn(-1));
	await create.click();
	await isAt("From – to", "The end of a new freeze must be in the future");
	expect((await readFreezes(page)).upcoming.map(({ forWhom }) => forWhom)).toEqual([
		"Petr",
	]);

	// what is typed is not lost when nobody answers
	await pickDays(form, "From – to", dayIn(0), dayIn(1));
	await page.route("**/api/freezes", (route) =>
		route.request().method() === "POST" ? route.abort() : route.fallback(),
	);
	await create.click();
	await expect(alert).toHaveText("The server does not answer");
	await expect(endpointsField(form)).toHaveValue(own("api"));
});

test("what others wrote is only text, however long", async ({ page }) => {
	const long = "x".repeat(200);
	await page.route("**/api/freezes", async (route) => {
		const response = await route.fetch();
		const answer: FreezesAnswer = await response.json();
		const [first] = answer.running;
		if (!first) throw new Error("nothing is frozen");
		const freeze = {
			...first,
			endpoints: [],
			forWhom: `<b>${long}</b>`,
			reason: "<img src=x onerror=alert(1)>",
			createdByKind: "agent",
		};
		await route.fulfill({
			response,
			json: { running: [freeze], upcoming: [], past: [] },
		});
	});
	await signIn(page, "#/freezes");
	const running = section(page, "Frozen now");
	await expect(running).toContainText("<img src=x onerror=alert(1)>");
	await expect(running).toContainText("Its endpoints are no longer in the catalog");
	await expect(running).toContainText(`created by ${ANNA.name} (agent)`);
	await expect(section(page, "Upcoming")).toContainText("—");
	await expect(section(page, "Past")).toContainText("—");
	await expect(page.locator("main").locator("img, b")).toHaveCount(0);
	await expectWellShown(page, "freezes-long");
});

test("the screen has room at every width", async ({ page }) => {
	test.skip(test.info().project.name === "phone", "it has one width");
	await signIn(page, "#/freezes");
	await expect(newFreeze(page)).toBeVisible();
	await field(page, "Whole days").uncheck();
	for (const width of [1024, 768, 767]) {
		await page.setViewportSize({ width, height: 800 });
		// the links of the header go into a menu only after it was measured
		await expect(() => expectNoSidewaysScroll(page)).toPass({ timeout: 5000 });
	}
});
