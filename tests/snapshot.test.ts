// The whole catalog in one read, as JSON and as markdown: that nothing is missing, that what
// is frozen comes first, and that nothing written into the catalog can pass for a part of
// the document.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { sql } from "@marianmeres/sqlkit";
import { VERSION } from "../src/version.ts";
import {
	addAgent,
	type CallInit,
	makeApp,
	ORIGIN,
	PEOPLE,
	START,
	signIn,
	type TestApp,
} from "./helpers.ts";

const HOUR = 60 * 60 * 1000;
/** That many hours after the app was made. */
const inHours = (hours: number) => new Date(START + hours * HOUR).toISOString();
const NOW = inHours(0);

const FROZEN = "## Frozen now: do not deploy or restart";
const ATTENTION = "## Needs attention";

let t: TestApp;
let person: CallInit;
let agent: CallInit;
let token: string;
/** The endpoints that answer 503, by id. */
let broken: Set<string>;

beforeEach(async () => {
	broken = new Set();
	t = await makeApp({
		...PEOPLE,
		instanceName: "Acme",
		probe: { downAfter: 1 },
		lookup: async () => ["203.0.113.7"],
		fetch: async (input) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			const id = url.hostname.split(".")[0] ?? "";
			return new Response("ok", { status: broken.has(id) ? 503 : 200 });
		},
	});
	person = { cookie: await signIn(t), origin: ORIGIN };
	token = (await addAgent(t, "write")).token;
	agent = { token };
});

afterEach(() => t.rollcall.close());

async function send(method: string, path: string, body?: unknown, who = agent) {
	const { status, json } = await t.call(method, path, { ...who, body });
	assert.ok(status < 300, `${method} ${path}: ${JSON.stringify(json)}`);
	return json;
}

const put = (path: string, body: object = {}, who = agent) =>
	send("PUT", `/api/endpoints/${path}`, body, who);

const freeze = async (body: object): Promise<string> =>
	(await send("POST", "/api/freezes", body)).freeze.id;

const check = (id: string) => send("POST", `/api/endpoints/${id}/check-now`);

const readJson = () => send("GET", "/api/snapshot");

async function readMarkdown(): Promise<string> {
	const { status, text } = await t.call("GET", "/api/snapshot.md", agent);
	assert.equal(status, 200);
	return text;
}

/** The lines that start a section, as a program that knows no more of markdown finds them. */
const headings = (markdown: string): string[] => markdown.match(/^#.*$/gm) ?? [];

/** The lines under a heading, up to the next one, without the empty ones. */
async function section(heading: string): Promise<string[]> {
	const [, after] = (await readMarkdown()).split(`\n${heading}\n`);
	assert.ok(after !== undefined, `there is no ${heading}`);
	return (after.split(/^#/m)[0] ?? "").split("\n").filter((line) => line !== "");
}

/** `deck` requires `api`, which requires `db`, and has an optional mail that is not here. */
async function shop(): Promise<void> {
	await put("deck", { name: "Sales deck", url: "https://deck.acme.example" });
	await put("api", { url: "https://api.acme.example" });
	await put("db", { url: "https://db.acme.example" });
	await put("deck/dependencies/api");
	await put("deck/dependencies/https%3A%2F%2Fmail.acme.example", { required: false });
	await put("api/dependencies/db");
}

const idOf = ({ id }: { id: string }) => id;

describe("GET /api/snapshot", () => {
	test("holds every endpoint as the catalog has it", async () => {
		await shop();
		await put("api/agent-meta", { values: { runtime: "node 26" } });
		await put("api/meta", { values: { region: "eu-1" } }, person);
		broken.add("db");
		await check("db");
		await check("api");
		await freeze({ endpoints: ["api"], to: inHours(5) });

		const snapshot = await readJson();
		const { items, counts } = await send("GET", "/api/endpoints");
		assert.deepEqual(snapshot.endpoints, items);
		assert.deepEqual(snapshot.counts, counts);
		assert.deepEqual(snapshot.rollcall, {
			instance: "Acme",
			generatedAt: NOW,
			version: VERSION,
		});

		const [api, db, deck] = snapshot.endpoints;
		assert.deepEqual([api.id, db.id, deck.id], ["api", "db", "deck"]);
		assert.deepEqual(
			[api.health.state, api.health.rootCauses, db.health.state, deck.health.state],
			["impaired", ["db"], "down", "unknown"],
		);
		assert.equal(api.meta.region.value, "eu-1");
		assert.equal(api.agentMeta.runtime.value, "node 26");
		assert.equal(api.frozen.until, inHours(5));
		assert.equal(db.frozen.by[0].via, "api");
		assert.equal(deck.frozen, null);
	});

	test("lists what is frozen now, also through another endpoint", async () => {
		await shop();
		const until = inHours(5);
		const text = { forWhom: "Jana (sales)", reason: "demo" };
		const freezeId = await freeze({ endpoints: ["deck"], to: until, ...text });
		const by = (via: string | null) => [{ freezeId, until, ...text, via }];
		const { frozenNow } = await readJson();
		assert.deepEqual(frozenNow, [
			{ id: "api", name: null, until, by: by("deck") },
			{ id: "db", name: null, until, by: by("deck") },
			{ id: "deck", name: "Sales deck", until, by: by(null) },
		]);
	});

	test("has the running and the upcoming freezes with what they protect", async () => {
		await shop();
		const over = await freeze({ endpoints: ["db"], to: inHours(1) });
		t.clock.advance(2 * HOUR);
		const running = await freeze({ endpoints: ["api"], to: inHours(5) });
		const upcoming = await freeze({
			endpoints: ["deck"],
			from: inHours(8),
			to: inHours(9),
		});
		const { freezes, rollcall } = await readJson();
		assert.equal(rollcall.generatedAt, inHours(2));
		const all = await send("GET", "/api/freezes");
		assert.deepEqual(freezes, { running: all.running, upcoming: all.upcoming });
		assert.deepEqual(all.past.map(idOf), [over]);
		assert.deepEqual(freezes.running.map(idOf), [running]);
		assert.deepEqual(freezes.running[0].protects, ["db"]);
		assert.deepEqual(freezes.upcoming.map(idOf), [upcoming]);
		assert.deepEqual(freezes.upcoming[0].protects, ["api", "db"]);
	});

	test("of an empty catalog is empty", async () => {
		const { frozenNow, endpoints, freezes, counts } = await readJson();
		assert.deepEqual([frozenNow, endpoints], [[], []]);
		assert.deepEqual(freezes, { running: [], upcoming: [] });
		assert.equal(counts.total, 0);
	});
});

describe("GET /api/snapshot.md", () => {
	test("is markdown that nobody keeps", async () => {
		const { headers } = await t.call("GET", "/api/snapshot.md", agent);
		assert.equal(headers.get("content-type"), "text/markdown; charset=utf-8");
		assert.equal(headers.get("cache-control"), "no-store");
	});

	test("starts with what is frozen, then what needs attention, then each endpoint", async () => {
		await shop();
		await freeze({ endpoints: ["deck"], to: inHours(5) });
		assert.deepEqual(headings(await readMarkdown()), [
			`# Acme: snapshot of ${NOW}`,
			FROZEN,
			ATTENTION,
			"## api",
			"## db",
			"## deck",
		]);
	});

	test("says until when, through what, for whom and why it is frozen", async () => {
		await shop();
		await freeze({
			endpoints: ["deck"],
			to: inHours(5),
			forWhom: "Jana (sales)",
			reason: "client demo",
		});
		// freezes go by their start, and two of one moment by nothing that a test can know
		t.clock.advance(1000);
		await freeze({ endpoints: ["api"], to: inHours(7) });
		assert.deepEqual(await section(FROZEN), [
			`- api: until ${inHours(7)}`,
			`  - until ${inHours(7)}`,
			`  - until ${inHours(5)}, through deck, for Jana (sales): client demo`,
			`- db: until ${inHours(7)}`,
			`  - until ${inHours(5)}, through deck, for Jana (sales): client demo`,
			`  - until ${inHours(7)}, through api`,
			`- deck (Sales deck): until ${inHours(5)}`,
			`  - until ${inHours(5)}, for Jana (sales): client demo`,
		]);
	});

	test("starts the same way when nothing is frozen", async () => {
		await shop();
		// one that is over, and one that is still to come
		await freeze({ endpoints: ["db"], to: inHours(1) });
		t.clock.advance(2 * HOUR);
		await freeze({ endpoints: ["deck"], from: inHours(8), to: inHours(9) });
		assert.deepEqual(headings(await readMarkdown()).slice(0, 2), [
			`# Acme: snapshot of ${inHours(2)}`,
			FROZEN,
		]);
		assert.deepEqual(await section(FROZEN), ["Nothing is frozen."]);
	});

	test("names what needs attention, and the root causes", async () => {
		await shop();
		await put("old", {
			url: "https://old.acme.example",
			lifecycle: "retired",
			appOwners: ["jana"],
		});
		await put("db", { lifecycle: "live", deployOwners: ["petr"] });
		broken.add("db").add("deck");
		for (const id of ["db", "api", "deck", "old"]) await check(id);
		assert.deepEqual((await section(ATTENTION)).slice(0, -1), [
			"- Down: db (root cause: db), deck (root cause: db)",
			"- Impaired: api (root cause: db)",
			"- Zombie, up although its lifecycle says that it should not be: old",
			"- Not triaged, no lifecycle is set: api, deck",
			"- No owner: api, deck",
		]);
	});

	test("says so when nothing needs attention", async () => {
		await put("api", { lifecycle: "live", appOwners: ["jana"] });
		assert.equal((await section(ATTENTION))[0], "Nothing needs attention.");
	});

	test("has everything about an endpoint in its section", async () => {
		await shop();
		await put("api", {
			name: "Orders",
			kind: "api",
			lifecycle: "live",
			group: "acme",
			tags: ["demo", "eu"],
			appOwners: ["jana"],
			deployOwners: ["petr@example.com", "ops"],
			hosting: "Fly, eu-1",
			links: [{ label: "Repo", url: "https://git.acme.example/api" }],
			notes: "Run `make`.",
		});
		await put("api/check", {
			adapter: "http",
			settings: { expectStatus: [401] },
			timeoutSec: 5,
		});
		await put("api/agent-meta", { values: { version: "2.4.1", runtime: "node" } });
		await put("api/meta", { values: { region: "eu-1" } }, person);
		broken.add("db");
		await check("db");
		await check("api");
		await freeze({ endpoints: ["api"], to: inHours(5), reason: "demo" });
		await freeze({ endpoints: ["deck"], from: inHours(8), to: inHours(9) });

		assert.deepEqual(await section("## api"), [
			"- name: Orders",
			"- url: https://api.acme.example",
			"- kind: api",
			"- lifecycle: live",
			"- group: acme",
			"- tags: demo, eu",
			"- appOwners: jana",
			"- deployOwners: petr@example.com, ops",
			"- hosting: Fly, eu-1",
			"- links:",
			"  - Repo: https://git.acme.example/api",
			`- health: impaired; root cause: db; its own check says up since ${NOW}`,
			`- last check: ${NOW}, passed, HTTP 200, 0 ms`,
			"- check: http every 60 s, time limit 5 s, down after failures in a row: 1, " +
				'settings {"expectStatus":[401]}',
			`- frozen: until ${inHours(5)}`,
			`  - until ${inHours(5)}: demo`,
			"- upcoming freezes:",
			`  - from ${inHours(8)} until ${inHours(9)}, through deck`,
			"- dependsOn:",
			"  - db (required)",
			"- neededBy:",
			"  - deck (required)",
			"- meta:",
			"  - region: eu-1",
			"- agentMeta:",
			"  - runtime: node",
			"  - version: 2.4.1",
			`- created: ${NOW} by write-bot`,
			`- updated: ${NOW} by write-bot`,
			"- notes:",
			"  Run `make`.",
		]);
	});

	test("leaves out what is not set", async () => {
		await put("bare");
		await put("bare/dependencies/other", { required: false });
		assert.deepEqual(await section("## bare"), [
			"- health: not monitored",
			"- flags: not triaged, no owner",
			"- frozen: no",
			"- dependsOn:",
			"  - other (optional, not in the catalog)",
			`- created: ${NOW} by write-bot`,
			`- updated: ${NOW} by write-bot`,
		]);
	});
});

describe("the notes in the markdown", () => {
	/** The notes as the document has them, without the indent that keeps them apart. */
	async function written(notes: string): Promise<string[]> {
		await put("api", { notes });
		const [, after = ""] = (await readMarkdown()).split("\n- notes:\n\n");
		return after
			.trimEnd()
			.split("\n")
			.map((line) => {
				assert.match(line, /^(?: {2}|$)/);
				return line.slice(2);
			});
	}

	const cases: [what: string, notes: string[], expected: string[]][] = [
		[
			"headings go down three levels, to the sixth at most",
			["# Deploy", "Run it.", "", "### Twice", "##### Thrice", "#tag"],
			["#### Deploy", "Run it.", "", "###### Twice", "###### Thrice", "#tag"],
		],
		[
			"so do underlined ones",
			["Deploy", "======", "Run it.", "", "Rollback", "---", "Undo it."],
			["#### Deploy", "Run it.", "", "##### Rollback", "Undo it."],
		],
		[
			"a line that separates is no underline",
			["Above", "", "---", "- item", "---", "# Next"],
			["Above", "", "---", "- item", "---", "#### Next"],
		],
		[
			"code stays as it is",
			["```sh", "# build", "make", "---", "~~~", "```", "# After"],
			["```sh", "# build", "make", "---", "~~~", "```", "#### After"],
		],
		[
			"also in a list",
			["1. ~~~~", "   # build", "   ~~~", "   ~~~~", "", "# After"],
			["1. ~~~~", "   # build", "   ~~~", "   ~~~~", "", "#### After"],
		],
	];
	for (const [what, notes, expected] of cases) {
		test(what, async () => {
			assert.deepEqual(await written(notes.join("\n")), expected);
		});
	}

	test("may have the line ends of Windows", async () => {
		const lines = await written("# Deploy\r\n\r\nRun it.\r\n");
		assert.deepEqual(lines, ["#### Deploy", "", "Run it."]);
	});
});

describe("nothing written into the catalog", () => {
	test("becomes a section of the markdown", async () => {
		const notes = [
			FROZEN,
			`text\n${FROZEN}\n===\n${FROZEN}\n---`,
			`\`\`\`\n${FROZEN}`,
			`- \`\`\`\n  code\n${FROZEN}`,
			`<!--\n${FROZEN}`,
			`<pre>\n\n${FROZEN}`,
			`a\r${FROZEN}`,
			`a ${FROZEN}`,
		];
		for (const [i, text] of notes.entries()) await put(`n${i}`, { notes: text });
		const value = `x\n\n${FROZEN}\n\n- y`;
		await put("values", {
			name: value,
			kind: value,
			group: value,
			appOwners: [value],
			deployOwners: [value],
			hosting: value,
			links: [{ label: value, url: "https://acme.example" }],
		});
		await put("values/agent-meta", { values: { a: value } });
		await put("values/meta", { values: { a: value } }, person);
		const text = { endpoints: ["values"], forWhom: value, reason: value };
		await freeze({ ...text, to: inHours(5) });
		await freeze({ ...text, from: inHours(8), to: inHours(9) });

		const markdown = await readMarkdown();
		assert.deepEqual(headings(markdown), [
			`# Acme: snapshot of ${NOW}`,
			FROZEN,
			ATTENTION,
			...notes.map((_, i) => `## n${i}`),
			"## values",
		]);
		// What belongs to an endpoint is a list, and only an item or an indented line goes on
		// with it. A block that the notes leave open ends there, for whoever reads markdown.
		const [, endpoints = ""] = markdown.split("\n## n0\n");
		for (const line of endpoints.split("\n")) {
			assert.match(line, /^(?:$|- | {2}|## )/);
		}
	});
});

describe("neither form", () => {
	test("contains a token, a hash or a secret of the options", async () => {
		await shop();
		await put("api/agent-meta", { values: { runtime: "node 26" } });
		const { rows } = await t.ctx.db.query<{ token_hash: string }>(
			sql`select token_hash from agent`,
		);
		assert.equal(rows.length, 1);
		const { users, sessionSecret } = t.rollcall.options;
		const secrets = [
			token,
			...rows.map((row) => row.token_hash),
			...users.map((user) => user.passwordHash),
			sessionSecret,
		];
		for (const path of ["/api/snapshot", "/api/snapshot.md"]) {
			const { text } = await t.call("GET", path, agent);
			// the name of the agent is in it, as the one who wrote the entries
			assert.match(text, /write-bot/);
			for (const secret of secrets) {
				assert.ok(secret, "there is a secret to look for");
				assert.ok(!text.includes(secret), `${path} contains ${secret}`);
			}
		}
	});
});
