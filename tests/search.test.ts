// The one search over the endpoints, the freezes, the agents and the log: what finds what, and
// that a change is found by the next search although nothing tells the search about it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { Searchable } from "@marianmeres/searchable";
import type { SearchResult } from "../src/search.ts";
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

let t: TestApp;
let person: CallInit;
let agent: CallInit;

beforeEach(async () => {
	t = await makeApp({
		...PEOPLE,
		probe: { downAfter: 1 },
		lookup: async () => ["203.0.113.7"],
		fetch: async () => new Response("", { status: 503 }),
	});
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write")).token };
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

const search = (q: string, limit?: number | string): Promise<SearchResult> => {
	const query = new URLSearchParams({ q });
	if (limit !== undefined) query.set("limit", String(limit));
	return send("GET", `/api/search?${query}`);
};

const idsOf = (hits: { id: string }[]) => hits.map(({ id }) => id);

/** The ids of the endpoints that are found, the best match first. */
const endpoints = async (q: string) => idsOf((await search(q)).endpoints);
const freezes = async (q: string) => idsOf((await search(q)).freezes);
const agents = async (q: string) => (await search(q)).agents.map(({ name }) => name);
const log = async (q: string) => (await search(q)).log.map(({ summary }) => summary);

describe("an endpoint", () => {
	/** `shop-prod_eu` with everything that is searched, and one beside it that has none of it. */
	beforeEach(async () => {
		await put("shop-prod_eu", {
			name: "Orders for Košice",
			url: "https://till.acme.example:8443/v2/checkout",
			kind: "worker",
			folder: "retail",
			tags: ["black friday"],
			appOwners: ["Jana"],
			deployOwners: ["petr@example.com"],
			hosting: "Fly, Frankfurt",
			links: [{ label: "Runbook", url: "https://wiki.example.org/pagers" }],
			notes: "# Restart\n\nDrain the queue **first**.",
		});
		await put("shop-prod_eu/meta", { values: { cost_center: "Marketing" } }, person);
		await put("shop-prod_eu/agent-meta", { values: { runtime: "node 26" } });
		await put("other", { name: "Something else", url: "https://else.example.net" });
	});

	const cases: [what: string, q: string][] = [
		["its name", "Orders"],
		["the beginning of a word", "ord"],
		["another case and no accents", "KOSICE"],
		["its id", "shop-prod_eu"],
		["a part of its id after a dash", "prod"],
		["a part of its id after an underscore", "eu"],
		["its URL", "https://till.acme.example:8443/v2/checkout"],
		["a part of its URL", "checkout"],
		["its kind", "worker"],
		["its folder", "retail"],
		["a tag", "friday"],
		["an app owner", "jana"],
		["a deploy owner", "petr@example.com"],
		["its hosting", "frankfurt"],
		["the label of a link", "runbook"],
		["the URL of a link", "pagers"],
		["a word in its notes", "queue"],
		["a key of the people's metadata", "cost_center"],
		["a part of a key", "center"],
		["a value of the people's metadata", "marketing"],
		["a key of the agents' metadata", "runtime"],
		["a value of the agents' metadata", "26"],
		["words of different fields, in any order", "queue petr shop"],
	];
	for (const [what, q] of cases) {
		test(`is found by ${what}`, async () => {
			assert.deepEqual(await endpoints(q), ["shop-prod_eu"]);
		});
	}

	test("is not found when one of the words is missing", async () => {
		assert.deepEqual(await endpoints("orders else"), []);
		assert.deepEqual(await endpoints("orders"), ["shop-prod_eu"]);
		assert.deepEqual(await endpoints("else"), ["other"]);
	});

	test("is not found by the middle or the end of a word", async () => {
		assert.deepEqual(await endpoints("ders"), []);
		assert.deepEqual(await endpoints("keting"), []);
	});

	const typos: [what: string, q: string][] = [
		["a wrong letter", "chackout"],
		["a missing letter", "chekout"],
		["a letter too much", "checkkout"],
		["two letters swapped", "chekcout"],
		["one in a word, and the beginning of another", "chekout ord"],
	];
	for (const [what, q] of typos) {
		test(`is found with a typo: ${what}`, async () => {
			assert.deepEqual(await endpoints(q), ["shop-prod_eu"]);
		});
	}

	test("is not found with more than a typo, or with one in a short word", async () => {
		assert.deepEqual(await endpoints("chakcout"), []);
		assert.deepEqual(await endpoints("uu"), []);
	});

	test("a typo is forgiven only when nothing matches without", async () => {
		await put("checkous");
		assert.deepEqual(await endpoints("checkous"), ["checkous"]);
		await freeze({ endpoints: ["other"], to: inHours(1), reason: "checkouz" });
		const { endpoints: found, freezes } = await search("checkouz");
		assert.deepEqual([found.length, freezes.length], [0, 1], "in any group");
	});

	test("a typo is not looked for in a whole text", async () => {
		const words = Array.from({ length: 20 }, (_, i) => `word${i}`);
		await put("long", { notes: ["checkout", ...words].join(" ") });
		const typoAnd = (count: number) =>
			["chekout", ...words.slice(0, count)].join(" ");
		assert.deepEqual(await endpoints(typoAnd(19)), ["long"]);
		assert.deepEqual(await endpoints(typoAnd(20)), []);
	});
});

describe("an endpoint that is found", () => {
	test("has its health and its freeze as they are now", async () => {
		await put("shop", { name: "Shop", url: "https://shop.acme.example" });
		await put("bare");
		const [before] = (await search("shop")).endpoints;
		assert.equal(before?.health.state, "unknown");
		assert.equal(before?.frozen, null);

		await send("POST", "/api/endpoints/shop/check-now");
		await freeze({ endpoints: ["shop"], to: inHours(5) });
		const { endpoints: found } = await search("shop");
		const { health, frozen } = await send("GET", "/api/endpoints/shop");
		assert.equal(health.state, "down");
		assert.equal(frozen.until, inHours(5));
		const url = "https://shop.acme.example";
		assert.deepEqual(found, [{ id: "shop", name: "Shop", url, health, frozen }]);

		// a freeze ends without anybody doing anything
		t.clock.advance(6 * HOUR);
		assert.equal((await search("shop")).endpoints[0]?.frozen, null);
		assert.deepEqual((await search("bare")).endpoints[0]?.name, null);
	});

	test("comes first when it matches best", async () => {
		await put("a", { notes: "payments" });
		await put("b", { notes: "pay" });
		await put("c", { notes: "payment" });
		assert.deepEqual(await endpoints("pay"), ["b", "c", "a"]);
	});
});

describe("the next search", () => {
	test("finds an endpoint that is new and none that is deleted", async () => {
		assert.deepEqual(await endpoints("shop"), []);
		await put("shop");
		assert.deepEqual(await endpoints("shop"), ["shop"]);
		await send("DELETE", "/api/endpoints/shop", undefined, person);
		assert.deepEqual(await endpoints("shop"), []);
	});

	test("finds what was changed, and no longer what it was before", async () => {
		await put("shop", { name: "Orders" });
		assert.deepEqual(await endpoints("orders"), ["shop"]);
		await put("shop", { name: "Till" });
		assert.deepEqual(await endpoints("orders"), []);
		assert.deepEqual(await endpoints("till"), ["shop"]);

		await put("shop/agent-meta", { values: { runtime: "node" } });
		assert.deepEqual(await endpoints("runtime"), ["shop"]);
		await put("shop/agent-meta", { values: { runtime: null } });
		assert.deepEqual(await endpoints("runtime"), []);
	});

	test("does so also after the clock was set back", async () => {
		await put("shop");
		assert.deepEqual(await endpoints("shop"), ["shop"]);
		t.clock.advance(-HOUR);
		await put("till");
		assert.deepEqual(await endpoints("till"), ["till"]);
	});

	test("builds no new index when nothing has changed", async (c) => {
		await put("shop");
		const add = c.mock.method(Searchable.prototype, "add");
		await search("shop");
		const built = add.mock.callCount();
		assert.ok(built > 0);
		await search("till");
		assert.equal(add.mock.callCount(), built);
		await put("till");
		await search("till");
		assert.ok(add.mock.callCount() > built);
	});
});

describe("a freeze", () => {
	const text = { forWhom: "Jana (sales)", reason: "Quarterly demo" };

	beforeEach(() => put("acme-deck"));

	test("is found by its endpoint, for whom it is and why, and is as it is stored", async () => {
		const id = await freeze({ endpoints: ["acme-deck"], to: inHours(5), ...text });
		for (const q of ["deck", "sales", "quarterly", "jana demo"]) {
			assert.deepEqual(await freezes(q), [id], q);
		}
		const { running } = await send("GET", "/api/freezes");
		const { protects, ...stored } = running[0];
		assert.deepEqual(protects, []);
		assert.deepEqual((await search("sales")).freezes, [stored]);
	});

	test("is found when it is upcoming, and not when it is over", async () => {
		const times = { from: inHours(2), to: inHours(4) };
		const id = await freeze({ endpoints: ["acme-deck"], ...times, ...text });
		assert.deepEqual(await freezes("sales"), [id]);
		t.clock.advance(3 * HOUR);
		assert.deepEqual(await freezes("sales"), [id]);
		// nothing is written when its end comes
		t.clock.advance(HOUR);
		assert.deepEqual(await freezes("sales"), []);
	});

	test("that is over does not keep a typo from being forgiven", async () => {
		await put("salad");
		await freeze({ endpoints: ["acme-deck"], to: inHours(1), forWhom: "saled" });
		assert.deepEqual(await endpoints("saled"), []);
		t.clock.advance(HOUR);
		assert.deepEqual(await endpoints("saled"), ["salad"]);
	});

	test("is not found once a person has ended it", async () => {
		const id = await freeze({ endpoints: ["acme-deck"], to: inHours(5), ...text });
		assert.deepEqual(await freezes("sales"), [id]);
		await send("POST", `/api/freezes/${id}/end`, undefined, person);
		assert.deepEqual(await freezes("sales"), []);
	});

	test("may be left without any text", async () => {
		await freeze({ endpoints: ["acme-deck"], to: inHours(5) });
		await send("DELETE", "/api/endpoints/acme-deck", undefined, person);
		await put("shop");
		assert.deepEqual(await endpoints("shop"), ["shop"]);
		assert.deepEqual(await freezes("deck"), []);
	});
});

describe("an agent", () => {
	test("is found by its name, also when it is revoked", async () => {
		const { agent: bot } = await addAgent(t, "read", "deploy-bot");
		assert.deepEqual(await agents("deploy"), ["deploy-bot"]);
		assert.deepEqual((await agents("bot")).sort(), ["deploy-bot", "write-bot"]);
		await send("POST", `/api/agents/${bot.id}/revoke`, undefined, person);
		const { agents: found } = await search("deploy");
		assert.deepEqual(
			found.map(({ id, revokedBy }) => [id, revokedBy]),
			[[bot.id, "jana"]],
		);
	});

	test("comes as the list of agents has it, without its token", async () => {
		const { items } = await send("GET", "/api/agents");
		const { status, json, text } = await t.call("GET", "/api/search?q=write", agent);
		assert.equal(status, 200);
		assert.deepEqual(json.agents, items);
		assert.ok(agent.token && !text.includes(agent.token));
	});
});

describe("a row of the log", () => {
	test("is found by its summary, action, actor and endpoint, newest first", async () => {
		await put("shop", { name: "Shop" });
		await put("shop", { name: "Till" });
		await put("other");
		const rows = ["Changed shop: name", "Created shop"];
		assert.deepEqual(await log("shop"), rows);
		assert.deepEqual(await log("SHOP: na"), [rows[0]]);
		assert.deepEqual(await log("endpoint.updated"), [rows[0]]);
		assert.equal((await log("write-bot")).length, 4);
	});

	test("is found by the text as it is written, without the space around it", async () => {
		await put("shop");
		assert.deepEqual(await log("  Created shop "), ["Created shop"]);
		assert.deepEqual(await log("shop created"), []);
		assert.deepEqual(await log("reated sho"), ["Created shop"]);
	});
});

describe("the answer", () => {
	test("has at most as many of each group as limit says", async () => {
		await t.ctx.db.transaction(async () => {
			for (let i = 0; i < 60; i++) await put(`acme-${i}`);
		});
		const sizes: [limit: string | undefined, endpoints: number, log: number][] = [
			[undefined, 20, 10],
			["", 20, 10],
			["5", 5, 5],
			["30", 30, 10],
			["1000", 50, 10],
			["0", 1, 1],
			["many", 20, 10],
		];
		for (const [limit, ...expected] of sizes) {
			const { endpoints, log } = await search("acme", limit);
			assert.deepEqual([endpoints.length, log.length], expected, `limit ${limit}`);
		}
	});

	test("has the query as it was sent, and is empty when that is", async () => {
		await put("shop");
		const nothing = { endpoints: [], freezes: [], agents: [], log: [] };
		for (const q of ["", "  "]) {
			assert.deepEqual(await search(q), { q, ...nothing });
		}
		assert.deepEqual(await send("GET", "/api/search"), { q: "", ...nothing });
		assert.equal((await search(" shop")).q, " shop");
	});

	test("of a query without a word has only what the log has", async () => {
		await put("shop");
		await put("shop", { name: "Shop: orders" });
		const { endpoints, agents, log } = await search(":");
		assert.deepEqual([endpoints, agents], [[], []]);
		assert.deepEqual(
			log.map(({ summary }) => summary),
			["Changed shop: name"],
		);
	});
});
