import type { Page } from "@playwright/test";
import type { EndpointAnswer } from "../src/lib/types.ts";
import {
	expect,
	expectNoSidewaysScroll,
	expectReadable,
	shot,
	signIn,
	test,
} from "./helpers.ts";
import { ANNA, origin } from "./instance.ts";

const section = (page: Page, title: string) =>
	page.getByRole("region", { name: title, exact: true });

const banner = (page: Page) => page.getByRole("note", { name: "Freeze" });

/** The two indicators, and why it is not up. */
const status = (page: Page) => page.locator("[data-status]");

const lastResult = (page: Page) => page.locator("[data-last-result]");

/** Opens the page of an endpoint with something in the API's answer changed. */
async function openChanged(
	page: Page,
	id: string,
	change: (answer: EndpointAnswer) => Partial<EndpointAnswer>,
): Promise<void> {
	await page.route(`**/api/endpoints/${id}`, async (route) => {
		const response = await route.fetch();
		const answer: EndpointAnswer = await response.json();
		await route.fulfill({ response, json: { ...answer, ...change(answer) } });
	});
	await signIn(page, `#/endpoints/${id}`);
}

test("every section shows what there is to know", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Acme demo API");
	await expect(status(page)).toHaveText("● up Live");
	const url = page.getByRole("link", { name: "https://api.acme.example/v2" });
	await expect(url).toHaveAttribute("href", "https://api.acme.example/v2");
	await expect(url).toHaveAttribute("rel", "noopener");

	const texts: [title: string, texts: (string | RegExp)[]][] = [
		[
			"Catalog",
			[/Kind\s*api/, /Group\s*acme/, /Tags\s*demo\s*acme/, "Hetzner, fsn1"],
		],
		["Owners", [/App\s*Anna Nová/, /Deploy\s*ops@acme\.example/]],
		["Metadata", [/region\s*eu-1\s*anna@example\.com, (now|\d+ \w+ ago)/]],
		[
			"Agent metadata",
			[
				/runtime\s*node 26\s*deploy-bot, /,
				/version\s*2\.4\.1\s*health check, /,
				/commit\s*a1b2c3d/,
			],
		],
		[
			"Check",
			[
				"json, contract",
				/Asks\s*http:\/\/127\.0\.0\.1:\d+\/health/,
				"every 3600 s, time limit 10 s, down after 3 failures",
				/passed, HTTP 200 · \d+ ms · (now|\d+ \w+ ago)/,
			],
		],
		[
			"Depends on",
			[
				/✕ down\s*acme-cache\s*\(optional\)/,
				/– not monitored\s*acme-db\s*\(required\)/,
			],
		],
		["Needed by", [/● up\s*Acme sales deck\s*acme-sales-deck\s*\(required\)/]],
		["Breaks without it", [/● up\s*Acme sales deck\s*acme-sales-deck/]],
		[
			"Uptime",
			[
				/24 h\s*100 %\s*7 d\s*100 %\s*30 d\s*100 %/,
				/Response time, 24 h\s*up to \d+ ms/,
			],
		],
		[
			"Recent log",
			[
				"Added optional dependency of acme-demo-api on acme-cache",
				/Dependency added · anna@example\.com · /,
			],
		],
	];
	for (const [title, parts] of texts) {
		for (const part of parts) await expect(section(page, title)).toContainText(part);
	}
	for (const [name, href] of [
		["repo", "https://git.acme.example/demo-api"],
		["logs", "https://logs.acme.example/demo-api"],
	] as const) {
		const link = section(page, "Catalog").getByRole("link", { name });
		await expect(link).toHaveAttribute("href", href);
	}

	const notes = section(page, "Notes");
	await expect(notes.getByRole("heading", { name: "Rollback" })).toBeVisible();
	await expect(notes.getByRole("listitem")).toHaveCount(2);
	await expect(notes.locator("code").first()).toHaveText("pnpm run build");
	const runbook = notes.getByRole("link", { name: "runbook" });
	await expect(runbook).toHaveAttribute("href", "https://docs.acme.example/runbook");
	await expect(runbook).toHaveAttribute("target", "_blank");

	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "endpoint");

	await page.getByRole("link", { name: "Full log" }).click();
	await expect(page).toHaveURL(/#\/log\?endpoint=acme-demo-api$/);
});

test("the banner says until when, for whom, why and through what", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-sales-deck");
	await expect(banner(page)).toHaveText(
		/^FROZEN until \w{3} \d+ \w{3} (\d{4} )?\d\d:\d\d, for Jana \(sales\): client demo\s+End freeze\s+Do not deploy or restart it\.$/,
	);

	// one that is frozen because the other needs it
	await signIn(page, "#/endpoints/acme-db");
	await expect(banner(page)).toHaveText(
		/^FROZEN until .+, through acme-sales-deck, for Jana \(sales\): client demo/,
	);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await banner(page).getByRole("link", { name: "acme-sales-deck" }).click();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Acme sales deck");

	// its freeze is still to come
	await signIn(page, "#/endpoints/horizon-portal");
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Horizon portal");
	await expect(banner(page)).toHaveCount(0);
});

test("the banner and the health are seen without scrolling", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-demo-api");
	await expect(banner(page)).toBeInViewport({ ratio: 1 });
	await expect(status(page)).toBeInViewport({ ratio: 1 });
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	const [top, below] = await Promise.all([
		banner(page).boundingBox(),
		status(page).boundingBox(),
	]);
	expect(top?.y).toBeLessThan(below?.y ?? 0);
});

test("what is down is named, and leads to its page", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-shop");
	await expect(status(page)).toHaveText("▲ impaired cause: acme-cache Live");
	await status(page).getByRole("link", { name: "acme-cache" }).click();

	await expect(page).toHaveURL(/#\/endpoints\/acme-cache$/);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("acme-cache");
	// it is the cause itself
	await expect(status(page)).toHaveText("✕ down Live");
	await expect(lastResult(page)).toContainText("failed, HTTP 503");
	await expect(section(page, "Breaks without it")).toContainText("acme-shop");
	await expect(section(page, "Needed by")).toContainText(
		/Acme demo API\s*acme-demo-api\s*\(optional\)/,
	);
});

test("one with next to nothing has a page too", async ({ page }) => {
	await signIn(page, "#/endpoints/acme-db");
	await expect(status(page)).toHaveText("– not monitored Live");
	await expect(section(page, "Check")).toContainText("Not monitored");
	await expect(section(page, "Notes")).toContainText("—");
	await expect(section(page, "Uptime")).toContainText(/24 h\s*—\s*7 d\s*—\s*30 d\s*—/);
	await expect(page.getByRole("button", { name: "Check now" })).toHaveCount(0);

	await signIn(page, "#/endpoints/old-landing");
	await expect(status(page)).toHaveText("● up ZOMBIE Retired");
});

test("a check that is asked for changes the last result", async ({ page }) => {
	await signIn(page, "#/endpoints/horizon-portal");
	const time = lastResult(page).locator("time");
	const before = (await time.getAttribute("datetime")) ?? "";
	expect(before).not.toBe("");

	await page.getByRole("button", { name: "Check now" }).click();
	await expect(
		page.getByText("Check of horizon-portal: passed, HTTP 200", { exact: true }),
	).toBeVisible();
	await expect(time).not.toHaveAttribute("datetime", before);
	await expect(section(page, "Recent log").getByRole("listitem").first()).toContainText(
		"Ran the check of horizon-portal",
	);
	await expect(page.getByRole("button", { name: "Check now" })).toBeEnabled();
});

test("an endpoint is deleted once that is confirmed", async ({ page }) => {
	const id = `short-lived-${test.info().project.name}`;
	await signIn(page);
	const put = async (path: string, data: object) => {
		const headers = { origin: origin() };
		const response = await page.request.put(`./api/endpoints/${path}`, {
			data,
			headers,
		});
		expect(response.ok(), await response.text()).toBe(true);
	};
	await put(id, { name: "Short-lived" });
	await put(`${id}/dependencies/acme-db`, { required: false });

	const remove = page.getByRole("button", { name: "Delete" });
	const dialog = page.getByRole("dialog");
	await page.goto("./#/endpoints/acme-cache");
	await remove.click();
	await expect(dialog).toContainText("2 other endpoints depend on it.");
	await dialog.getByRole("button", { name: "Cancel" }).click();

	await page.goto(`./#/endpoints/${id}`);
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Short-lived");
	await remove.click();
	await expect(dialog).toContainText(`Delete ${id}?`);
	for (const part of ["Its check", "metadata", "notes", "dependencies", "freeze"]) {
		await expect(dialog).toContainText(part);
	}
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "endpoint-delete");
	await dialog.getByRole("button", { name: "Cancel" }).click();
	await expect(dialog).toBeHidden();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Short-lived");

	await remove.click();
	await dialog.getByRole("button", { name: "OK" }).click();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview");
	await expect(page.locator('a[href="#/endpoints/acme-db"]')).toBeVisible();
	await expect(page.locator(`a[href="#/endpoints/${id}"]`)).toHaveCount(0);
});

test("an id that is not in the catalog says so", async ({ page, pageErrors }) => {
	pageErrors.allow(/status of 404/);
	await signIn(page, "#/endpoints/no-such-thing");
	await expect(page.getByText("no-such-thing is not in the catalog")).toBeVisible();
	await page.locator("main").getByRole("link", { name: "Overview" }).click();
	await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview");
});

test("the response times are a line", async ({ page }) => {
	await openChanged(page, "billing-api", ({ stats }) => ({
		stats: {
			...stats,
			uptime: { day: 0.99999, week: 0.992, month: null },
			responseTimes: Array.from({ length: 48 }, (_, i) => ({
				at: new Date(Date.now() - (48 - i) * 30 * 60_000).toISOString(),
				ms: i === 30 ? 182 : 40 + (i % 7),
				ok: true,
			})),
		},
	}));
	const uptime = section(page, "Uptime");
	await expect(uptime).toContainText(/24 h\s*99\.9 %\s*7 d\s*99\.2 %\s*30 d\s*—/);
	await expect(uptime).toContainText("up to 182 ms");
	const line = uptime.getByLabel("Response times of the last 24 hours, up to 182 ms");
	await expect(line).toBeVisible();
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "endpoint-response-times");
});

test("what others wrote is only text, however long", async ({ page }) => {
	const long = "x".repeat(500);
	await openChanged(page, "billing-worker", ({ dependsOn }) => ({
		name: `<b>Billing</b> ${long}`,
		hosting: "<img src=x onerror=alert(1)>",
		notes:
			"<img src=x onerror=alert(1)> <script>alert(1)</script>\n\n" +
			`[here](javascript:alert(1)) ${long}\n\n\`\`\`\n${long}\n\`\`\`\n\n` +
			`| a | b |\n| --- | --- |\n| ${long} | c |`,
		meta: {
			"a.key": {
				value: `<i>${long}</i>`,
				updatedAt: new Date().toISOString(),
				updatedBy: ANNA.login,
				updatedByKind: "user",
			},
		},
		dependsOn: [
			...dependsOn,
			{ from: "billing-worker", ref: `https://${long}`, to: null, required: true },
		],
	}));
	await expect(page.getByRole("heading", { level: 1 })).toContainText("<b>Billing</b>");
	const notes = section(page, "Notes");
	await expect(notes).toContainText("<img src=x onerror=alert(1)>");
	await expect(notes).toContainText("<script>alert(1)</script>");
	await expect(page.locator("main").locator("img, script, b, i")).toHaveCount(0);
	await expect(notes.getByRole("link")).toHaveCount(0);
	await expect(section(page, "Depends on")).toContainText(
		/not in the catalog\s*\(required\)/,
	);
	await expectReadable(page);
	await expectNoSidewaysScroll(page);
	await shot(page, "endpoint-long");
});

test("the page has room at every width", async ({ page }) => {
	test.skip(test.info().project.name === "phone", "it has one width");
	await signIn(page, "#/endpoints/acme-demo-api");
	await expect(section(page, "Notes")).toBeVisible();
	for (const width of [1024, 768, 767]) {
		await page.setViewportSize({ width, height: 800 });
		// the links of the header go into a menu only after it was measured
		await expect(() => expectNoSidewaysScroll(page)).toPass({ timeout: 5000 });
	}
});
