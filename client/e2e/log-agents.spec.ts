import type { Locator, Page } from "@playwright/test";
import type { AgentsAnswer, LogPage } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, MOUNT_PATH, origin } from "./instance.ts";

/** Names of this project's own. The endpoints are deleted, and the agents revoked. */
const own = (name: string) => `t36-${name}-${test.info().project.name}`;

const button = (within: Page | Locator, name: string) =>
	within.getByRole("button", { name, exact: true });

const field = (within: Page | Locator, label: string) =>
	within.getByLabel(label, { exact: true });

/** One entry of the log: a row of the table, or a card on a phone. */
const entries = (page: Page) => page.locator("[data-entry]");

/** What the open entries show. On a desktop it is a row of its own. */
const details = (page: Page) => page.locator("[data-details]");

/** The value before and after, of one field of an open entry. */
const change = (page: Page, name: string) =>
	details(page).getByRole("group", { name, exact: true }).getByRole("definition");

/** The actions of the entries that are shown. */
const actions = (page: Page) =>
	entries(page).evaluateAll((all) => all.map((one) => one.getAttribute("data-entry")));

const summaries = (page: Page) =>
	entries(page).locator("button[aria-expanded]").allInnerTexts();

/** The question over the page. */
const question = (page: Page, title: string) =>
	page.getByRole("dialog").filter({ hasText: title });

async function send(page: Page, method: string, path: string, data?: object) {
	const response = await page.request.fetch(`./api/${path}`, {
		method,
		data,
		headers: { origin: origin() },
	});
	expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBe(true);
	return response.json();
}

/** The status that somebody gets who has the token and nothing else, not even a cookie. */
async function statusWith(token: string): Promise<number> {
	const response = await fetch(`${origin()}${MOUNT_PATH}/api/endpoints`, {
		headers: { authorization: `Bearer ${token}` },
	});
	return response.status;
}

/** Waits for the newest page of the whole log. */
async function expectNewest(page: Page): Promise<void> {
	const { items }: LogPage = await send(page, "GET", "log");
	await expect.poll(() => actions(page)).toEqual(items.map(({ action }) => action));
}

async function expectWellShown(page: Page, name: string): Promise<void> {
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, name);
}

test.describe("the log", () => {
	test("shows what happened, newest first", async ({ page }) => {
		await signIn(page, "#/log");
		await expectNewest(page);
		await expectWellShown(page, "log");

		// the seeded ones, whatever the other specs have added since
		await page.goto("./#/log?endpoint=acme-sales-deck&group=Freezes");
		const freeze = entries(page).last();
		await expect(freeze).toContainText("Freeze created");
		await expect(freeze).toContainText(ANNA.login);
		await expect(freeze).toContainText("Jana (sales)");
		await expect(
			freeze.getByRole("link", { name: "acme-sales-deck", exact: true }),
		).toHaveAttribute("href", "#/endpoints/acme-sales-deck");

		await page.goto("./#/log?endpoint=acme-demo-api&actor=deploy-bot");
		await expect(entries(page).last()).toContainText("deploy-bot (agent)");
		await expect(entries(page).last()).toContainText("Agents' metadata changed");
	});

	test("each filter narrows it, and survives a reload", async ({ page }) => {
		/** Checks what is listed, then again after a reload. */
		const expectOnly = async (query: string, isRight: (row: string) => boolean) => {
			const check = async () => {
				const rows = await entries(page).allInnerTexts();
				return rows.length > 0 && rows.every(isRight);
			};
			await expect.poll(check).toBe(true);
			await expect(page).toHaveURL(new RegExp(`#/log\\?${query}$`));
			const before = await summaries(page);
			await page.reload();
			await expect.poll(() => summaries(page)).toEqual(before);
		};
		await signIn(page, "#/log");
		await expectNewest(page);

		await field(page, "Actor").fill("health check");
		await expectOnly("actor=health\\+check", (row) => row.includes("health check"));
		await expect(field(page, "Actor")).toHaveValue("health check");
		await field(page, "Actor").fill("");

		await field(page, "Action").selectOption("Freezes");
		await expectOnly("group=Freezes", (row) => row.includes("Freeze "));
		await expect(field(page, "Action")).toHaveValue("Freezes");
		await field(page, "Action").selectOption("all");

		await field(page, "Endpoint").fill("acme-cache");
		await expectOnly("endpoint=acme-cache", (row) => row.includes("acme-cache"));
		await expect(field(page, "Endpoint")).toHaveValue("acme-cache");

		// they narrow it together
		await field(page, "Text").fill("created ACME");
		await expectOnly("endpoint=acme-cache&q=created\\+ACME", (row) =>
			row.includes("Created acme-cache"),
		);
		await expect(entries(page)).toHaveCount(1);
		await expectWellShown(page, "log-filtered");

		await field(page, "Endpoint").fill("acme-ca");
		await expect(page.getByText("No entry matches the filters")).toBeVisible();
		await expectWellShown(page, "log-empty");
		await button(page, "Clear the filters").click();
		await expectNewest(page);
		await expect(field(page, "Text")).toHaveValue("");
		await expect(page).toHaveURL(/#\/log$/);
	});

	test("the names to filter by are offered", async ({ page }) => {
		await signIn(page, "#/log");
		await expectNewest(page);
		const offered = (label: string) =>
			field(page, label).evaluate((input: HTMLInputElement) =>
				[...(input.list?.options ?? [])].map(({ value }) => value),
			);
		await expect.poll(() => offered("Actor")).toContain("deploy-bot");
		expect(await offered("Actor")).toContain(ANNA.login);
		await expect.poll(() => offered("Endpoint")).toContain("acme-db");
		const groups = field(page, "Action").getByRole("option");
		await expect(groups).toHaveText([
			"all",
			"Catalog",
			"Health",
			"Scripts",
			"Freezes",
			"Messages",
			"Access",
			"Transfer",
			"Upkeep",
		]);
	});

	test("a change shows its values before and after", async ({ page }) => {
		const id = own("shop");
		await signIn(page);
		await send(page, "PUT", `endpoints/${id}`, { name: "Shop", tags: ["demo"] });
		await send(page, "PUT", `endpoints/${id}`, {
			name: "The shop",
			tags: ["demo", "acme"],
			notes: "Two\nlines",
		});
		await send(page, "PUT", `endpoints/${id}/meta`, { values: { region: "eu-1" } });
		await send(page, "PUT", `endpoints/${id}/meta`, { values: { region: "eu-2" } });
		await page.goto(`./#/log?endpoint=${id}`);
		// it knows the new endpoint only after that
		await page.reload();
		await expect(entries(page)).toHaveCount(4);
		await expect(details(page)).toHaveCount(0);

		// from the keyboard too
		const updated = entries(page).nth(2).getByRole("button");
		await updated.press("Enter");
		await expect(updated).toHaveAttribute("aria-expanded", "true");
		await expect(change(page, "name")).toHaveText(["Shop", "The shop"]);
		await expect(change(page, "tags")).toHaveText(["demo", "demo, acme"]);
		await expect(change(page, "notes")).toHaveText(["—", "Two\nlines"]);
		await expect(details(page)).toContainText("endpoint.updated");
		await expect(details(page)).toContainText("the UI");
		const [before, after] = await change(page, "name").all();
		const [left, right] = [await before?.boundingBox(), await after?.boundingBox()];
		expect(left?.y).toBe(right?.y);
		expect(left?.x).toBeLessThan(right?.x ?? 0);
		await expectWellShown(page, "log-change");
		await updated.press("Enter");
		await expect(details(page)).toHaveCount(0);

		await entries(page).first().getByRole("button").click();
		await expect(change(page, "region")).toHaveText(["eu-1", "eu-2"]);

		// the entries stay when the endpoint is gone, and lead nowhere
		await expect(entries(page).getByRole("link")).toHaveCount(4);
		await send(page, "DELETE", `endpoints/${id}`);
		await page.reload();
		await expect(entries(page)).toHaveCount(5);
		await expect(entries(page).getByRole("link")).toHaveCount(0);
		await entries(page).first().getByRole("button").click();
		await expect(details(page)).toContainText("The shop");
	});

	test("a change of health has its two states", async ({ page }) => {
		await signIn(page, "#/log?endpoint=acme-cache&group=Health&q=is+down");
		await entries(page).last().getByRole("button").click();
		await expect(change(page, "state")).toHaveText(["unknown", "down"]);
		await expect(details(page)).toContainText("rollcall itself");
	});

	test("older entries are loaded on demand", async ({ page }) => {
		await page.route("**/api/log?*", (route) =>
			route.continue({ url: `${route.request().url()}&limit=3` }),
		);
		await signIn(page, "#/log?endpoint=acme-demo-api&group=Catalog");
		await expect(entries(page)).toHaveCount(3);
		const all: LogPage = await send(
			page,
			"GET",
			"log?endpoint=acme-demo-api&group=Catalog&limit=200",
		);
		const more = button(page, "Load more");
		await more.focus();
		await page.keyboard.press("Enter");
		await expect(entries(page)).toHaveCount(6);
		await expect(more).toBeFocused();
		while (await more.isVisible()) {
			const count = await entries(page).count();
			await more.click();
			await expect.poll(() => entries(page).count()).toBeGreaterThan(count);
		}
		expect(await summaries(page)).toEqual(
			all.items.map(({ summary }) => expect.stringContaining(summary)),
		);
		// the button is gone, so the first of the new ones has the focus
		const at = Math.floor((all.items.length - 1) / 3) * 3;
		await expect(entries(page).nth(at).getByRole("button")).toBeFocused();
	});

	test("the page of an endpoint leads to its log", async ({ page }) => {
		await signIn(page, "#/endpoints/acme-db");
		await page.getByRole("link", { name: "Full log" }).click();
		await expect(field(page, "Endpoint")).toHaveValue("acme-db");
		await expect(entries(page).last()).toContainText("Created acme-db");
	});

	test("it says when it cannot be read", async ({ page, pageErrors }) => {
		pageErrors.allow(/ERR_FAILED/);
		await page.route("**/api/log?*", (route) => route.abort());
		await signIn(page, "#/log");
		await expect(page.getByText("The server does not answer")).toBeVisible();
		await expectWellShown(page, "log-error");
		await page.unroute("**/api/log?*");
		await button(page, "Try again").click();
		await expectNewest(page);
	});

	test("what others wrote is only text, however long", async ({ page }) => {
		const long = "x".repeat(200);
		const html = "<img src=x onerror=alert(1)>";
		await page.route("**/api/log?*", async (route) => {
			const response = await route.fetch();
			const { items }: LogPage = await response.json();
			const item = {
				...items[0],
				actor: long,
				actorKind: "agent",
				action: `new.${long}`,
				endpointId: long,
				summary: `${html} ${long}`,
				data: {
					note: html,
					deep: { list: [{ html, long }] },
					changes: { [long]: { before: html, after: long } },
				},
			};
			await route.fulfill({ response, json: { items: [item], nextBefore: null } });
		});
		await signIn(page, "#/log");
		await entries(page).getByRole("button").click();
		await expect(change(page, long)).toHaveText([html, long]);
		await expect(details(page).getByText(`"html": "${html}"`)).toBeVisible();
		await expect(page.locator("main img")).toHaveCount(0);
		await expectWellShown(page, "log-long");
	});

	test("it has room at every width", async ({ page }) => {
		test.skip(test.info().project.name === "phone", "it has one width");
		await signIn(page, "#/log");
		await entries(page).first().getByRole("button").click();
		await expect(details(page)).toBeVisible();
		for (const width of [1024, 1023, 768, 767]) {
			await page.setViewportSize({ width, height: 800 });
			// the links of the header go into a menu only after it was measured
			await expect(() => expectNoSidewaysScroll(page)).toPass({ timeout: 5000 });
		}
	});
});

test.describe("the agents", () => {
	/** An agent: a row of the table, or a card on a phone. */
	const agent = (page: Page, name: string) =>
		page
			.locator("tbody tr, .stuic-data-table-card")
			.filter({ has: page.locator(`[data-agent="${name}"]`) });

	const form = (page: Page) => page.getByRole("form", { name: "New agent" });

	const tokenDialog = (page: Page, name: string) =>
		page.getByRole("dialog", { name: `Token for ${name}`, exact: true });

	// nothing removes an agent, but none is left with a token that works
	test.afterEach(async ({ page }) => {
		if (test.info().status === "skipped") return;
		const { items }: AgentsAnswer = await send(page, "GET", "agents");
		for (const { id, name, revokedAt } of items) {
			if (!name.startsWith("t36-") || revokedAt !== null) continue;
			await send(page, "POST", `agents/${id}/revoke`);
		}
	});

	test("are listed", async ({ page }) => {
		await signIn(page, "#/agents");
		const bot = agent(page, "deploy-bot");
		await expect(bot).toHaveCount(1);
		await expect(bot).toContainText("write");
		await expect(bot).toContainText(new RegExp(`${ANNA.login}, \\w{3} \\d+ \\w{3} `));
		// it has written its metadata
		await expect(bot).toContainText(/now|ago/);
		await expect(button(bot, "Revoke deploy-bot")).toBeVisible();
	});

	test("a token is shown once, works, and is revoked", async ({ page, context }) => {
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		const name = own("bot");
		await signIn(page, "#/agents");
		await field(form(page), "Name").fill(name);
		await form(page).getByRole("radio", { name: "read" }).click();
		await expect(form(page)).toContainText("It may read everything");
		await button(form(page), "Create agent").click();

		const dialog = tokenDialog(page, name);
		await expect(dialog).toContainText("cannot be shown again");
		const token = (await dialog.locator("[data-token]").innerText()).trim();
		expect(token).toMatch(/^rc_[\w-]{43}$/);
		await expect(dialog).toContainText("Authorization: Bearer $ROLLCALL_TOKEN");
		await expect(dialog).toContainText(`${origin()}${MOUNT_PATH}/api/guide.md`);
		await expectWellShown(page, "agents-token");

		// Escape would lose it
		await page.keyboard.press("Escape");
		const asked = question(page, "Close it?");
		await expect(asked).toContainText("The token is not copied");
		await button(asked, "Cancel").click();
		await expect(asked).toBeHidden();
		await button(dialog, "Copy token").click();
		await expect(dialog.getByText("Copied").first()).toBeVisible();
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
		await page.keyboard.press("Escape");
		await expect(dialog).toBeHidden();
		await expect(button(form(page), "Create agent")).toBeFocused();
		await expect(field(form(page), "Name")).toHaveValue("");

		// it is nowhere on the page any more, and no answer has it
		expect(await page.content()).not.toContain(token);
		await expect(agent(page, name)).toContainText("read");
		await expect(agent(page, name)).toContainText("never");
		await page.reload();
		await expect(agent(page, name)).toHaveCount(1);
		expect(await page.content()).not.toContain(token);
		expect(JSON.stringify(await send(page, "GET", "agents"))).not.toContain(token);

		expect(await statusWith(token)).toBe(200);
		await page.reload();
		await expect(agent(page, name)).toContainText(/now|ago/);

		const revoke = button(agent(page, name), `Revoke ${name}`);
		const sure = question(page, `Revoke ${name}?`);
		await revoke.click();
		await button(sure, "Cancel").click();
		await expect(sure).toBeHidden();
		expect(await statusWith(token)).toBe(200);
		await revoke.click();
		await button(sure, "Revoke").click();
		await expect(agent(page, name)).toContainText(`revoked by ${ANNA.login}, `);
		await expect(revoke).toHaveCount(0);
		await expect(page.getByRole("heading", { name: "Agents" })).toBeFocused();
		expect(await statusWith(token)).toBe(401);
		await expectWellShown(page, "agents");

		await page.goto(`./#/log?q=${name}`);
		await expect(entries(page)).toHaveCount(2);
		expect(await actions(page)).toEqual(["agent.revoked", "agent.created"]);
	});

	test("what is refused is explained", async ({ page, pageErrors }) => {
		pageErrors.allow(/status of 4\d\d/);
		await signIn(page, "#/agents");
		const alert = form(page).getByRole("alert");
		await field(form(page), "Name").fill("Deploy Bot");
		await field(form(page), "Name").press("Enter");
		await expect(alert).toContainText(
			"An agent's name is 1 to 64 lower-case letters",
		);
		await expect(field(form(page), "Name")).toHaveValue("Deploy Bot");
		await expectWellShown(page, "agents-refused");
		await field(form(page), "Name").fill("deploy-bot");
		await button(form(page), "Create agent").click();
		await expect(alert).toHaveText("The name deploy-bot is or was an agent's");
		await expect(page.getByRole("dialog")).toHaveCount(0);
	});

	test("they have room at every width", async ({ page }) => {
		test.skip(test.info().project.name === "phone", "it has one width");
		await signIn(page, "#/agents");
		await expect(agent(page, "deploy-bot")).toBeVisible();
		for (const width of [1024, 1023, 768, 767]) {
			await page.setViewportSize({ width, height: 800 });
			await expect(() => expectNoSidewaysScroll(page)).toPass({ timeout: 5000 });
		}
	});
});
