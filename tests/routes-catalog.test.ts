import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { listEndpoints } from "../src/db/endpoints.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import {
	addAgent,
	type CallInit,
	type CallResult,
	makeApp,
	ORIGIN,
	PEOPLE,
	START,
	signIn,
	type TestApp,
} from "./helpers.ts";

const AT = new Date(START).toISOString();

let t: TestApp;
/** What jana, a person, sends along. */
let person: CallInit;
/** What `write-bot`, an agent with write access, sends along. */
let agent: CallInit;

beforeEach(async () => {
	t = await makeApp(PEOPLE);
	person = { cookie: await signIn(t), origin: ORIGIN };
	agent = { token: (await addAgent(t, "write")).token };
});

afterEach(() => t.rollcall.close());

const get = (path: string) => t.call("GET", path, agent);

const put = (path: string, body: unknown, who: CallInit = agent) =>
	t.call("PUT", `/api/endpoints/${path}`, { ...who, body });

const post = (body: unknown, who: CallInit = agent) =>
	t.call("POST", "/api/endpoints", { ...who, body });

const remove = (path: string, who: CallInit = agent) =>
	t.call("DELETE", `/api/endpoints/${path}`, who);

/** The endpoint as its page gets it. */
const read = async (id: string) => {
	const { status, json } = await get(`/api/endpoints/${id}`);
	assert.equal(status, 200, id);
	return json;
};

const refused = ({ status, json }: CallResult) => [status, json.error?.code];

/** The log rows about the endpoints, newest first. */
const logged = async (): Promise<LogEntry[]> =>
	(await queryLog(t.ctx.db)).items.filter((row) => row.endpointId !== null);

const ids = async () => (await listEndpoints(t.ctx.db)).map(({ id }) => id);

describe("PUT /api/endpoints/[id]", () => {
	test("creates by an id alone", async () => {
		const { status, json } = await put("shop", {});
		assert.equal(status, 201);
		assert.equal(json.created, true);
		assert.deepEqual(json.changed, []);
		assert.equal(json.endpoint.id, "shop");
		assert.equal(json.endpoint.createdBy, "write-bot");
		const [row, ...rest] = await logged();
		assert.deepEqual(rest, []);
		assert.deepEqual([row?.action, row?.actor], ["endpoint.created", "write-bot"]);
	});

	test("changes only what is sent, and null clears", async () => {
		const fields = { name: "Shop", kind: "api", tags: ["demo"] };
		await put("shop", fields);
		const { status, json } = await put("shop", { name: "Till", kind: null }, person);
		assert.equal(status, 200);
		assert.equal(json.created, false);
		assert.deepEqual(json.changed, ["name", "kind"]);
		const { name, kind, tags, createdBy, updatedBy } = await read("shop");
		assert.deepEqual([name, kind, tags], ["Till", null, ["demo"]]);
		assert.deepEqual([createdBy, updatedBy], ["write-bot", "jana"]);
	});

	test("the same again answers the same and logs nothing", async () => {
		const first = await put("shop", { name: "Shop" });
		const second = await put("shop", { name: "Shop" });
		assert.equal(second.status, 200);
		assert.deepEqual(second.json, {
			endpoint: first.json.endpoint,
			created: false,
			changed: [],
		});
		assert.equal((await logged()).length, 1);
	});

	test("refuses a key that is no field, and names the route that takes it", async () => {
		const answer = await put("shop", { name: "Shop", agentMeta: { version: "1" } });
		assert.deepEqual(refused(answer), [400, "unknown_field"]);
		assert.match(
			answer.json.error.message,
			/PUT \/api\/endpoints\/\[id\]\/agent-meta/,
		);
		assert.equal(answer.json.error.details.field, "agentMeta");
		assert.deepEqual(refused(await put("shop", { nmae: "Shop" })), [
			400,
			"unknown_field",
		]);
		assert.deepEqual(await ids(), []);
	});

	test("refuses the URL of another endpoint, and says whose it is", async () => {
		await put("shop", { url: "https://acme.example" });
		const answer = await put("till", { url: "https://acme.example/" });
		assert.deepEqual(refused(answer), [409, "url_in_use"]);
		assert.deepEqual(answer.json.error.details, { existingId: "shop" });
	});

	test("takes notes that are longer than an ordinary body", async () => {
		const notes = "é".repeat(100_000);
		assert.equal((await put("shop", { notes })).status, 201);
		const tooLong = await put("shop", { notes: "é".repeat(140_000) });
		assert.deepEqual(refused(tooLong), [413, "payload_too_large"]);
	});
});

describe("POST /api/endpoints", () => {
	test("creates by a URL, with an id made from it", async () => {
		const { status, json } = await post({
			items: [
				{ line: "https://www.acme.example/shop" },
				{ line: "Billing worker" },
			],
			defaults: { group: "acme" },
		});
		assert.equal(status, 200);
		const [shop, billing] = json.items;
		assert.deepEqual([shop.id, shop.result], ["acme-example-shop", "created"]);
		assert.equal(shop.error, null);
		assert.equal(shop.endpoint.url, "https://www.acme.example/shop");
		assert.equal(billing.endpoint.name, "Billing worker");
		assert.deepEqual(await ids(), ["acme-example-shop", "billing-worker"]);
		assert.equal((await read("billing-worker")).group, "acme");
		assert.deepEqual(
			(await logged()).map(({ action, actor }) => [action, actor]),
			[
				["endpoint.created", "write-bot"],
				["check.set", "write-bot"],
				["endpoint.created", "write-bot"],
			],
		);
	});

	test("a dry run gives the same report and writes nothing", async () => {
		await put("shop", { url: "https://shop.acme.example" });
		const before = await queryLog(t.ctx.db);
		const items = [
			{ line: "https://demo.acme.example" },
			{ line: "shop.acme.example" },
			{ id: "shop" },
			{ line: "" },
		];
		const dry = await post({ items, dryRun: true });
		assert.equal(dry.status, 200);
		assert.deepEqual(await ids(), ["shop"]);
		assert.deepEqual(await queryLog(t.ctx.db), before);
		assert.deepEqual((await post({ items })).json, dry.json);
		assert.deepEqual(await ids(), ["demo-acme-example", "shop"]);
	});

	test("reports what exists, a URL that exists and a bad line, and changes none", async () => {
		await put("shop", { name: "Shop", url: "https://acme.example" });
		const before = await logged();
		const { status, json } = await post({
			items: [
				{ id: "shop", name: "Other" },
				{ line: "acme.example" },
				{ line: "ftp://acme.example" },
			],
		});
		assert.equal(status, 200);
		const taken = { existingId: "shop" };
		assert.deepEqual(json.items, [
			{
				id: "shop",
				result: "exists",
				endpoint: null,
				error: {
					code: "id_in_use",
					message: "There is an endpoint shop already",
					details: taken,
				},
			},
			{
				id: "acme-example",
				result: "duplicate_url",
				endpoint: null,
				error: {
					code: "url_in_use",
					message: "The endpoint shop already has this URL",
					details: taken,
				},
			},
			{
				id: "acme-example",
				result: "invalid",
				endpoint: null,
				error: {
					code: "bad_url",
					message: "The URL must be an http or https address",
					details: { field: "url" },
				},
			},
		]);
		assert.equal((await read("shop")).name, "Shop");
		assert.deepEqual(await logged(), before);
	});

	test("a request without a list is refused", async () => {
		assert.deepEqual(refused(await post({ line: "Shop" })), [400, "bad_value"]);
	});
});

describe("DELETE /api/endpoints/[id]", () => {
	test("is for a person, and removes the endpoint", async () => {
		await put("shop", {});
		assert.deepEqual(refused(await remove("shop")), [403, "person_only"]);
		assert.deepEqual(await ids(), ["shop"]);
		const { status, json } = await remove("shop", person);
		assert.equal(status, 200);
		assert.deepEqual(json, { deleted: true });
		assert.deepEqual(await ids(), []);
		assert.equal((await logged())[0]?.action, "endpoint.deleted");
	});

	test("an endpoint that is not there is a 404", async () => {
		const answer = await remove("shop", person);
		assert.deepEqual(refused(answer), [404, "unknown_endpoint"]);
		assert.deepEqual(answer.json.error.details, { id: "shop" });
	});
});

test("GET /api/tags counts the tags in use", async () => {
	await put("shop", { tags: ["Demo", "acme"] });
	await put("till", { tags: ["demo"] });
	const { status, json } = await get("/api/tags");
	assert.equal(status, 200);
	assert.deepEqual(json, {
		items: [
			{ tag: "demo", count: 2 },
			{ tag: "acme", count: 1 },
		],
	});
});

describe("the people's metadata", () => {
	test("is set by a person, and null removes a key", async () => {
		await put("shop", {});
		const values = { region: "eu-1", contract: "c-7" };
		const set = await put("shop/meta", { values }, person);
		assert.equal(set.status, 200);
		assert.deepEqual(set.json, { changed: ["region", "contract"] });
		await put("shop/meta", { values: { contract: null } }, person);
		const { meta, agentMeta } = await read("shop");
		assert.deepEqual(meta, {
			region: {
				value: "eu-1",
				updatedAt: AT,
				updatedBy: "jana",
				updatedByKind: "user",
			},
		});
		assert.deepEqual(agentMeta, {});
	});

	test("an agent's write is refused", async () => {
		await put("shop", {});
		const body = { values: { region: "eu-1" }, confirm: true };
		assert.deepEqual(refused(await put("shop/meta", body)), [403, "person_only"]);
		assert.deepEqual((await read("shop")).meta, {});
	});

	test("keys that are not in values, and an unknown endpoint, are refused", async () => {
		await put("shop", {});
		const loose = await put("shop/meta", { region: "eu-1" }, person);
		assert.deepEqual(refused(loose), [400, "bad_value"]);
		assert.deepEqual(loose.json.error.details, { field: "values" });
		const nowhere = await put("till/meta", { values: { a: "b" } }, person);
		assert.deepEqual(refused(nowhere), [404, "unknown_endpoint"]);
	});
});

describe("the agents' metadata", () => {
	const values = { version: "1.2.3" };
	const written = async () =>
		(await logged()).filter(({ action }) => action === "agentmeta.set");

	test("is set by an agent without a confirmation, whatever it sends", async () => {
		await put("shop", {});
		const { status, json } = await put("shop/agent-meta", { values });
		assert.equal(status, 200);
		assert.deepEqual(json, { changed: ["version"] });
		const { value, updatedBy } = (await read("shop")).agentMeta.version;
		assert.deepEqual([value, updatedBy], ["1.2.3", "write-bot"]);
		await put("shop/agent-meta", { values: { version: "2" }, confirm: true });
		for (const row of await written()) {
			assert.deepEqual(Object.keys(row.data as object), ["changes"]);
		}
	});

	test("a person must confirm, and the log says that they did", async () => {
		await put("shop", {});
		for (const confirm of [undefined, false, "true", 1]) {
			const answer = await put("shop/agent-meta", { values, confirm }, person);
			assert.deepEqual(refused(answer), [409, "confirm_required"]);
			assert.equal(
				answer.json.error.message,
				"Agents maintain these values and may overwrite your change. Edit anyway?",
			);
		}
		assert.deepEqual((await read("shop")).agentMeta, {});
		assert.deepEqual(await written(), []);

		const sure = await put("shop/agent-meta", { values, confirm: true }, person);
		assert.deepEqual(sure.json, { changed: ["version"] });
		const [row, ...rest] = await written();
		assert.deepEqual(rest, []);
		assert.equal(row?.actor, "jana");
		assert.deepEqual(row?.data, {
			changes: { version: { before: null, after: "1.2.3" } },
			confirmed: true,
		});
	});
});

describe("dependencies", () => {
	/** The edges in short: `db!` is required, and `→` what it resolves to. */
	const edges = async (id: string) =>
		(await read(id)).dependsOn.map(
			(e: { ref: string; to: string | null; required: boolean; source: string }) =>
				`${e.ref}${e.required ? "!" : "?"} → ${e.to} (${e.source})`,
		);

	test("a declared list replaces what the same kind of actor declared", async () => {
		await put("shop", {});
		await put("db", {});
		await put("shop/dependencies", { dependencies: [{ to: "mail" }] }, person);
		const first = await put("shop/dependencies", {
			dependencies: [{ to: "db" }, { to: "cache", required: false }],
		});
		assert.equal(first.status, 200);
		assert.deepEqual(first.json, { added: ["db", "cache"], removed: [] });
		const all = ["cache? → null (agent)", "db! → db (agent)", "mail! → null (user)"];
		assert.deepEqual(await edges("shop"), all);

		const second = await put("shop/dependencies", { dependencies: [{ to: "db" }] });
		assert.deepEqual(second.json, { added: [], removed: ["cache"] });
		assert.deepEqual(await edges("shop"), all.slice(1));

		const none = await put("shop/dependencies", {});
		assert.deepEqual(refused(none), [400, "bad_value"]);
		assert.deepEqual(none.json.error.details, { field: "dependencies" });
	});

	test("one edge is added, changed and removed", async () => {
		await put("shop", {});
		const added = await put("shop/dependencies/db", {});
		assert.equal(added.status, 200);
		assert.deepEqual(added.json, {
			edge: {
				from: "shop",
				to: "db",
				required: true,
				source: "agent",
				createdBy: "write-bot",
				createdAt: AT,
			},
		});
		await put("shop/dependencies/db", { required: false });
		assert.deepEqual(await edges("shop"), ["db? → null (agent)"]);
		assert.deepEqual((await remove("shop/dependencies/db")).json, { removed: true });
		const again = await remove("shop/dependencies/db");
		assert.deepEqual([again.status, again.json], [200, { removed: false }]);
		assert.deepEqual(await edges("shop"), []);
	});

	test("the target may be a URL, encoded in the path", async () => {
		await put("shop", {});
		await put("api", { url: "https://api.acme.example/v2" });
		const url = "https://API.acme.example/v2/?a=1&b=%20#top";
		const path = `shop/dependencies/${encodeURIComponent(url)}`;
		const { status, json } = await put(path, { required: true });
		assert.equal(status, 200);
		assert.equal(json.edge.to, url);
		assert.deepEqual(await edges("shop"), [`${url}! → api (agent)`]);
		assert.deepEqual((await read("api")).neededBy, [
			{
				from: "shop",
				ref: url,
				to: "api",
				required: true,
				source: "agent",
				createdBy: "write-bot",
			},
		]);
		assert.deepEqual((await remove(path)).json, { removed: true });
		assert.deepEqual(await edges("shop"), []);
	});
});

describe("GET /api/endpoints", () => {
	test("has every endpoint with all that belongs to it", async () => {
		await put("shop", {
			lifecycle: "live",
			appOwners: ["Jana", "somebody"],
			deployOwners: ["Petr@example.com", "ops@acme.example"],
		});
		await put("db", {});
		await put("shop/dependencies/db", {});
		await put("shop/meta", { values: { region: "eu-1" } }, person);
		t.clock.advance(1000);

		const { status, json } = await get("/api/endpoints");
		assert.equal(status, 200);
		assert.deepEqual(Object.keys(json), ["items", "counts", "generatedAt"]);
		assert.equal(json.generatedAt, new Date(START + 1000).toISOString());
		const [db, shop, ...rest] = json.items;
		assert.deepEqual(rest, []);

		const edge = {
			from: "shop",
			ref: "db",
			to: "db",
			required: true,
			source: "agent",
			createdBy: "write-bot",
		};
		assert.deepEqual(db, {
			...(await put("db", {})).json.endpoint,
			meta: {},
			agentMeta: {},
			ownerLinks: {},
			dependsOn: [],
			neededBy: [edge],
			inCycle: false,
			check: null,
			health: {
				state: "none",
				own: "none",
				since: null,
				rootCauses: [],
				last: null,
				flags: [],
			},
			frozen: null,
			flags: { zombie: false, notTriaged: true, noOwner: true },
		});
		assert.equal(shop.id, "shop");
		assert.equal(shop.meta.region.value, "eu-1");
		// petr has no display name
		assert.deepEqual(shop.ownerLinks, {
			Jana: "Jana Nová",
			"Petr@example.com": "petr@example.com",
		});
		assert.deepEqual(shop.dependsOn, [edge]);
		assert.deepEqual(shop.flags, {
			zombie: false,
			notTriaged: false,
			noOwner: false,
		});
	});

	test("one owner list is enough to have an owner", async () => {
		await put("a", { appOwners: ["jana"] });
		await put("b", { deployOwners: ["jana"] });
		const { json } = await get("/api/endpoints");
		for (const item of json.items) assert.equal(item.flags.noOwner, false, item.id);
	});

	test("marks a cycle", async () => {
		for (const id of ["a", "b", "c"]) await put(id, {});
		await put("a/dependencies/b", {});
		await put("b/dependencies/a", { required: false });
		await put("c/dependencies/a", {});
		const { json } = await get("/api/endpoints");
		assert.deepEqual(
			json.items.map((item: { inCycle: boolean }) => item.inCycle),
			[true, true, false],
		);
	});
});

describe("GET /api/endpoints/[id]", () => {
	test("is the item of the list, with what breaks without it", async () => {
		// deck → ui → api → db, all required, and stats → db, which is optional
		for (const id of ["api", "db", "deck", "stats", "ui"]) await put(id, {});
		await put("deck/dependencies/ui", {});
		await put("ui/dependencies/api", {});
		await put("api/dependencies/db", {});
		await put("stats/dependencies/db", { required: false });

		const { breaks, stats: _, recentLog, ...item } = await read("db");
		assert.deepEqual(breaks, ["api", "ui", "deck"]);
		assert.deepEqual(
			recentLog.map((row: LogEntry) => row.action),
			["endpoint.created"],
		);
		const list = await get("/api/endpoints");
		assert.deepEqual(
			item,
			list.json.items.find(({ id }: { id: string }) => id === "db"),
		);
		assert.deepEqual((await read("deck")).breaks, []);
	});

	test("has the newest 20 log rows of the endpoint", async () => {
		await put("other", {});
		for (let n = 1; n <= 22; n++) await put("shop", { name: `Shop ${n}` });
		const { recentLog } = await read("shop");
		assert.equal(recentLog.length, 20);
		assert.deepEqual(recentLog[0].data, {
			name: { before: "Shop 21", after: "Shop 22" },
		});
		for (const row of recentLog) assert.equal(row.endpointId, "shop");
	});

	test("an id nobody has is a 404", async () => {
		const answer = await get("/api/endpoints/nobody");
		assert.deepEqual(refused(answer), [404, "unknown_endpoint"]);
	});
});
