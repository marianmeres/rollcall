import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import type { Actor } from "../src/actor.ts";
import { createBus } from "../src/bus.ts";
import {
	type CatalogContext,
	deleteEndpoint,
	type EndpointPatch,
	getEndpoint,
	listEndpoints,
	listTags,
	normalizeTags,
	upsertEndpoint,
	validateId,
} from "../src/db/endpoints.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { type OpenedDatabase, openDatabase } from "../src/db/open.ts";
import { ApiError } from "../src/errors.ts";
import { resolveOptions } from "../src/options.ts";

const ANNA: Actor = { kind: "user", name: "anna", source: "ui", access: "write" };
const BOT: Actor = { kind: "agent", name: "deploy-bot", source: "api", access: "write" };

const START = Date.UTC(2026, 0, 2, 3, 4, 5);
const CREATED_AT = "2026-01-02T03:04:05.000Z";

let opened: OpenedDatabase;
let db: Driver;
let time = START;
const ctx: CatalogContext = {
	now: () => time,
	options: resolveOptions(),
	bus: createBus(createNoopClog()),
};

beforeEach(async () => {
	time = START;
	opened = await openDatabase(resolveOptions());
	db = opened.db;
});

afterEach(() => opened.close());

const put = (id: string, patch: EndpointPatch = {}, actor: Readonly<Actor> = ANNA) =>
	upsertEndpoint(db, ctx, actor, id, patch);

/** What a request body can hold, whatever the type says. */
const putAny = (id: string, patch: unknown) => put(id, patch as EndpointPatch);

/** Newest first. */
const logRows = async (): Promise<LogEntry[]> => (await queryLog(db)).items;

const refusal =
	(status: number, code: string, details?: unknown) =>
	(e: unknown): boolean => {
		assert.ok(e instanceof ApiError, `expected an ApiError, got ${String(e)}`);
		assert.equal(e.status, status);
		assert.equal(e.code, code);
		if (details !== undefined) assert.deepEqual(e.details, details);
		return true;
	};

/** The write is refused with a 400, and neither the endpoint nor the log is written. */
async function refuses(patch: unknown, code: string, details?: unknown): Promise<void> {
	await assert.rejects(putAny("refused", patch), refusal(400, code, details));
	assert.equal(await getEndpoint(db, "refused"), null);
	assert.deepEqual(await logRows(), []);
}

describe("creating", () => {
	test("an id alone is enough", async () => {
		const { endpoint, created, changed } = await put("shop-api");
		assert.equal(created, true);
		assert.deepEqual(changed, []);
		assert.deepEqual(endpoint, {
			id: "shop-api",
			name: null,
			url: null,
			kind: null,
			lifecycle: null,
			folder: null,
			tags: [],
			appOwners: [],
			deployOwners: [],
			hosting: null,
			links: [],
			notes: null,
			createdAt: CREATED_AT,
			createdBy: "anna",
			updatedAt: CREATED_AT,
			updatedBy: "anna",
		});
		assert.deepEqual(await getEndpoint(db, "shop-api"), endpoint);
		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 0);
		assert.equal(row?.action, "endpoint.created");
		assert.equal(row?.endpointId, "shop-api");
		assert.deepEqual(row?.data, {});
	});

	test("every field is stored, and the log holds the ones that were set", async () => {
		const patch: EndpointPatch = {
			name: "Shop API",
			url: "https://shop.example.com/api",
			kind: "something nobody listed",
			lifecycle: "live",
			folder: "acme",
			tags: ["demo", "v2"],
			appOwners: ["anna"],
			deployOwners: ["ops@example.com", "Bob"],
			hosting: "a box under the desk\ndeployed by hand",
			links: [
				{ label: "repo", url: "https://git.example.com/shop" },
				{ label: "help", url: "mailto:help@example.com" },
			],
			notes: "# Deploy\n\nRun the script.\n",
		};
		const { endpoint, changed } = await put("shop-api", patch, BOT);
		assert.deepEqual(changed, Object.keys(patch));
		assert.deepEqual(endpoint, {
			id: "shop-api",
			...patch,
			createdAt: CREATED_AT,
			createdBy: "deploy-bot",
			updatedAt: CREATED_AT,
			updatedBy: "deploy-bot",
		});
		assert.deepEqual(await getEndpoint(db, "shop-api"), endpoint);

		// a new endpoint with a URL gets a check, which has a row of its own
		const [check, row] = await logRows();
		assert.equal(check?.action, "check.set");
		assert.equal(row?.action, "endpoint.created");
		assert.equal(row?.actor, "deploy-bot");
		assert.equal(row?.actorKind, "agent");
		assert.equal(row?.at, CREATED_AT);
		assert.deepEqual(row?.data, patch);
	});

	test("a field that was sent empty is not among the ones set", async () => {
		const { changed } = await put("shop", { name: "Shop", folder: null, tags: [] });
		assert.deepEqual(changed, ["name"]);
		assert.deepEqual((await logRows())[0]?.data, { name: "Shop" });
	});
});

describe("the id", () => {
	test("a lower-case slug of up to 64 characters is taken", () => {
		for (const id of ["a", "7", "shop-api", "a.b_c-d", "a-", "x".repeat(64)]) {
			validateId(id);
		}
	});

	test("anything else is refused", async () => {
		const bad = [
			"",
			"-a",
			".a",
			"_a",
			"Shop",
			"a b",
			"a/b",
			"é",
			"a\n",
			"x".repeat(65),
			undefined,
			7,
		];
		for (const id of bad) {
			assert.throws(() => validateId(id as string), refusal(400, "bad_id"));
		}
		await assert.rejects(put("Shop"), refusal(400, "bad_id", { field: "id" }));
		assert.deepEqual(await listEndpoints(db), []);
		assert.deepEqual(await logRows(), []);
	});
});

describe("changing", () => {
	test("only what is sent changes, and the log holds before and after", async () => {
		await put("shop", { name: "Shop", kind: "api", tags: ["demo"] });
		time += 1000;
		const { endpoint, created, changed } = await put(
			"shop",
			{ name: "The shop", kind: "api", tags: ["demo", "v2"] },
			BOT,
		);
		assert.equal(created, false);
		assert.deepEqual(changed, ["name", "tags"]);
		assert.equal(endpoint.name, "The shop");
		assert.equal(endpoint.kind, "api");
		assert.equal(endpoint.createdAt, CREATED_AT);
		assert.equal(endpoint.createdBy, "anna");
		assert.equal(endpoint.updatedAt, "2026-01-02T03:04:06.000Z");
		assert.equal(endpoint.updatedBy, "deploy-bot");
		assert.deepEqual(await getEndpoint(db, "shop"), endpoint);

		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 1);
		assert.equal(row?.action, "endpoint.updated");
		assert.equal(row?.endpointId, "shop");
		assert.equal(row?.actor, "deploy-bot");
		assert.equal(row?.at, endpoint.updatedAt);
		assert.deepEqual(row?.data, {
			name: { before: "Shop", after: "The shop" },
			tags: { before: ["demo"], after: ["demo", "v2"] },
		});
	});

	test("null clears a field", async () => {
		const full: EndpointPatch = {
			name: "Shop",
			url: "https://shop.example.com",
			kind: "api",
			lifecycle: "live",
			folder: "acme",
			tags: ["demo"],
			appOwners: ["anna"],
			deployOwners: ["bob"],
			hosting: "somewhere",
			links: [{ label: "repo", url: "https://git.example.com" }],
			notes: "text",
		};
		await put("shop", full);
		const cleared = Object.fromEntries(Object.keys(full).map((key) => [key, null]));
		const { endpoint, changed } = await put("shop", cleared);
		assert.deepEqual(changed, Object.keys(full));
		assert.deepEqual(endpoint, (await put("shop")).endpoint);
		for (const key of Object.keys(full) as (keyof EndpointPatch)[]) {
			const isList = Array.isArray(full[key]);
			assert.deepEqual(endpoint[key], isList ? [] : null, key);
		}
		// the URL is free again
		assert.equal((await put("other", { url: full.url })).created, true);
	});

	test("blank text clears a field too, and other text is trimmed", async () => {
		await put("shop", { name: "  Shop ", folder: "acme", notes: "text" });
		assert.equal((await getEndpoint(db, "shop"))?.name, "Shop");
		const { endpoint } = await put("shop", { name: " ", folder: "", notes: "\n" });
		assert.equal(endpoint.name, null);
		assert.equal(endpoint.folder, null);
		assert.equal(endpoint.notes, null);
	});

	test("a write that changes nothing writes nothing", async () => {
		const patch: EndpointPatch = {
			name: "Shop",
			url: "https://shop.example.com",
			tags: ["Demo"],
			appOwners: ["anna", "Anna"],
			links: [{ label: "repo", url: "https://git.example.com" }],
		};
		const first = await put("shop", patch);
		const log = await logRows();
		time += 60_000;
		for (const again of [patch, {}, { name: undefined }, { folder: null }]) {
			const result = await put("shop", again, BOT);
			assert.deepEqual(result, {
				endpoint: first.endpoint,
				created: false,
				changed: [],
			});
		}
		assert.deepEqual(await getEndpoint(db, "shop"), first.endpoint);
		assert.deepEqual(await logRows(), log);
	});

	test("a refused change leaves the endpoint and the log as they were", async () => {
		const { endpoint } = await put("shop", { name: "Shop" });
		const log = await logRows();
		await assert.rejects(
			put("shop", { name: "New", lifecycle: "nope" }),
			refusal(400, "bad_lifecycle"),
		);
		assert.deepEqual(await getEndpoint(db, "shop"), endpoint);
		assert.deepEqual(await logRows(), log);
	});
});

describe("the URL", () => {
	test("must be http or https", async () => {
		for (const url of [
			"shop.example.com",
			"/path",
			"ftp://example.com",
			"javascript:alert(1)",
			"https://",
		]) {
			await refuses({ url }, "bad_url", { field: "url" });
		}
	});

	test("is kept as it was written", async () => {
		const url = "HTTPS://Shop.example.com:443/App/?a=1";
		assert.equal((await put("shop", { url: ` ${url} ` })).endpoint.url, url);
	});

	test("a new endpoint with the URL of another one is refused with its id", async () => {
		await put("shop", { url: "https://shop.example.com/app" });
		const log = await logRows();
		for (const url of [
			"https://shop.example.com/app",
			"https://SHOP.example.com:443/app/",
			"https://shop.example.com/app?a=1",
		]) {
			await assert.rejects(
				put("copy", { url }),
				refusal(409, "url_in_use", { existingId: "shop" }),
			);
		}
		assert.equal(await getEndpoint(db, "copy"), null);
		assert.deepEqual(await logRows(), log);

		assert.equal(
			(await put("other", { url: "https://shop.example.com/" })).created,
			true,
		);
	});

	test("only a create is refused for it", async () => {
		const url = "https://shop.example.com";
		await put("shop", { url });
		await put("copy");
		assert.deepEqual((await put("copy", { url })).changed, ["url"]);
		assert.deepEqual((await put("shop", { url: `${url}/` })).changed, ["url"]);
	});

	test("a changed URL is the one compared from then on", async () => {
		await put("shop", { url: "https://old.example.com" });
		await put("shop", { url: "https://new.example.com" });
		await assert.rejects(
			put("a", { url: "https://new.example.com" }),
			refusal(409, "url_in_use"),
		);
		assert.equal((await put("a", { url: "https://old.example.com" })).created, true);
	});
});

describe("the lifecycle", () => {
	test("is a configured state", async () => {
		for (const { name } of ctx.options.lifecycleStates) {
			assert.equal(
				(await put("shop", { lifecycle: name })).endpoint.lifecycle,
				name,
			);
		}
	});

	test("anything else is refused", async () => {
		for (const lifecycle of ["evaluating", "Live", ""]) {
			await refuses({ lifecycle }, "bad_lifecycle", {
				field: "lifecycle",
				allowed: ["live", "retiring", "retired"],
			});
		}
	});

	test("the states come from the configuration", async () => {
		const own = { ...ctx, options: { lifecycleStates: [{ name: "evaluating" }] } };
		const { endpoint } = await upsertEndpoint(db, own, ANNA, "shop", {
			lifecycle: "evaluating",
		});
		assert.equal(endpoint.lifecycle, "evaluating");
		await assert.rejects(
			upsertEndpoint(db, own, ANNA, "shop", { lifecycle: "live" }),
			refusal(400, "bad_lifecycle"),
		);
	});
});

describe("a folder", () => {
	const saved = async (folder: string) =>
		(await put("shop", { folder })).endpoint.folder;

	test("can be in another one, and has one spelling", async () => {
		const typed = ["acme/shop", " acme / shop ", "/acme/shop/", "acme//shop"];
		for (const text of typed) assert.equal(await saved(text), "acme/shop", text);
		for (const text of ["acme", "/acme", "acme/", "acme / "]) {
			assert.equal(await saved(text), "acme", text);
		}
		assert.equal(await saved("Acme  Corp/Big \t shop"), "Acme Corp/Big shop");
	});

	test("without a name is none", async () => {
		for (const text of ["/", " / ", "//"]) {
			await saved("acme");
			assert.equal(await saved(text), null, text);
		}
	});

	test("in another spelling is no change", async () => {
		await saved("acme/shop");
		const { changed } = await put("shop", { folder: "/acme / shop" });
		assert.deepEqual(changed, []);
	});
});

describe("tags", () => {
	const numbered = (n: number) => Array.from({ length: n }, (_, i) => `tag ${i}`);

	test("are trimmed, in lower case, with single spaces, each one once", async () => {
		assert.deepEqual(normalizeTags(["  Big \t  Demo ", "v2", "big demo", "V2"]), [
			"big demo",
			"v2",
		]);
		assert.deepEqual(
			(await put("shop", { tags: [" Demo ", "demo"] })).endpoint.tags,
			["demo"],
		);
	});

	test("have 1 to 40 characters", async () => {
		const longest = "x".repeat(40);
		assert.deepEqual(normalizeTags(["a", ` ${longest} `]), ["a", longest]);
		await refuses({ tags: ["a", " "] }, "bad_tag", { field: "tags", tag: " " });
		await refuses({ tags: ["x".repeat(41)] }, "bad_tag");
	});

	test("an endpoint has up to 20, counted without the repeated ones", async () => {
		assert.equal(normalizeTags([...numbered(20), "TAG 0"]).length, 20);
		assert.throws(() => normalizeTags(numbered(21)), refusal(400, "too_many_tags"));
		await refuses({ tags: numbered(21) }, "too_many_tags", { field: "tags" });
	});

	test("listTags counts the endpoints that have each tag", async () => {
		assert.deepEqual(await listTags(db), []);
		await put("a", { tags: ["demo", "v2"] });
		await put("b", { tags: ["Demo", "api"] });
		await put("c", { tags: ["demo", "gone"] });
		await put("d");
		await put("c", { tags: ["demo"] });
		assert.deepEqual(await listTags(db), [
			{ tag: "demo", count: 3 },
			{ tag: "api", count: 1 },
			{ tag: "v2", count: 1 },
		]);
	});
});

test("owners are trimmed, without empty entries, each one once whatever its case", async () => {
	const { endpoint } = await put("shop", {
		appOwners: [" Anna ", "", "anna", "  ", "Bob the builder"],
		deployOwners: ["Ops@example.com", "ops@example.com"],
	});
	assert.deepEqual(endpoint.appOwners, ["Anna", "Bob the builder"]);
	assert.deepEqual(endpoint.deployOwners, ["Ops@example.com"]);
});

describe("links", () => {
	test("keep the label and the URL, and nothing else", async () => {
		const links = [{ label: " repo ", url: " http://git.example.com ", extra: 1 }];
		assert.deepEqual((await put("shop", { links })).endpoint.links, [
			{ label: "repo", url: "http://git.example.com" },
		]);
	});

	test("need a label and an http, https or mailto URL", async () => {
		const good = { label: "repo", url: "https://git.example.com" };
		for (const link of [
			{ ...good, label: " " },
			{ url: good.url },
			{ label: "repo" },
			{ ...good, url: "git.example.com" },
			{ ...good, url: "javascript:alert(1)" },
			{ ...good, url: "data:text/html,hi" },
			good.url,
			null,
		]) {
			await refuses({ links: [good, link] }, "bad_link", {
				field: "links",
				index: 1,
			});
		}
	});
});

test("notes have up to 100 000 characters", async () => {
	const longest = "x".repeat(100_000);
	assert.equal((await put("shop", { notes: longest })).endpoint.notes, longest);
	await assert.rejects(
		put("shop", { notes: `${longest}x` }),
		refusal(400, "notes_too_long", { field: "notes" }),
	);
});

test("a value of the wrong type is refused with the name of its field", async () => {
	for (const field of [
		"name",
		"url",
		"kind",
		"lifecycle",
		"folder",
		"hosting",
		"notes",
	]) {
		await refuses({ [field]: 7 }, "bad_value", { field });
	}
	for (const field of ["tags", "appOwners", "deployOwners", "links"]) {
		await refuses({ [field]: "text" }, "bad_value", { field });
	}
	for (const field of ["tags", "appOwners", "deployOwners"]) {
		await refuses({ [field]: ["text", null] }, "bad_value", { field });
	}
});

describe("a key that is no field", () => {
	const FIELDS = [
		...["name", "url", "kind", "lifecycle", "folder", "tags", "appOwners"],
		...["deployOwners", "hosting", "links", "notes"],
	];

	test("is refused with the names of the fields, and nothing is written", async () => {
		for (const field of [
			"owner",
			"Name",
			"id",
			"createdAt",
			"toString",
			"__proto__",
		]) {
			const patch = JSON.parse(`{ "name": "Shop", "${field}": null }`);
			await refuses(patch, "unknown_field", { field, allowed: FIELDS });
		}
		await assert.rejects(
			putAny("shop", { owner: "anna" }),
			/folder, tags, appOwners/,
		);
	});

	test("the message names the route when the field is set by another one", async () => {
		const routes = {
			meta: "meta",
			agentMeta: "agent-meta",
			check: "check",
			dependencies: "dependencies",
		};
		for (const [field, path] of Object.entries(routes)) {
			await assert.rejects(putAny("shop", { [field]: {} }), (e: ApiError) => {
				assert.equal(e.code, "unknown_field");
				const route = `PUT /api/endpoints/[id]/${path}`;
				assert.equal(e.message, `${field} is not set here, but with ${route}`);
				return true;
			});
		}
	});
});

describe("reading", () => {
	test("an id that is not there gives null", async () => {
		assert.equal(await getEndpoint(db, "nope"), null);
	});

	test("listEndpoints gives every endpoint, by id", async () => {
		assert.deepEqual(await listEndpoints(db), []);
		const b = await put("b", { tags: ["demo"] });
		const a = await put("a", { name: "Z" });
		assert.deepEqual(await listEndpoints(db), [a.endpoint, b.endpoint]);
	});
});

describe("deleting", () => {
	test("removes the endpoint, and the log keeps it whole", async () => {
		const { endpoint } = await put("shop", { name: "Shop", tags: ["demo"] });
		await put("other");
		time += 1000;
		assert.equal(await deleteEndpoint(db, ctx, BOT, "shop"), true);
		assert.equal(await getEndpoint(db, "shop"), null);
		assert.deepEqual(
			(await listEndpoints(db)).map((e) => e.id),
			["other"],
		);
		const [row, ...rest] = await logRows();
		assert.equal(rest.length, 2);
		assert.equal(row?.action, "endpoint.deleted");
		assert.equal(row?.endpointId, "shop");
		assert.equal(row?.actor, "deploy-bot");
		assert.deepEqual(row?.data, endpoint);
	});

	test("an id that is not there gives false and no log row", async () => {
		assert.equal(await deleteEndpoint(db, ctx, ANNA, "nope"), false);
		assert.deepEqual(await logRows(), []);
	});
});

describe("the transaction", () => {
	test("a write whose log row fails is not kept", async () => {
		const { endpoint } = await put("shop", { name: "Shop" });
		await db.exec(
			`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
		);
		await assert.rejects(put("new"), /log is full/);
		await assert.rejects(put("shop", { name: "New" }), /log is full/);
		await assert.rejects(deleteEndpoint(db, ctx, ANNA, "shop"), /log is full/);
		assert.deepEqual(await listEndpoints(db), [endpoint]);
	});

	test("a write goes with the caller's transaction", async () => {
		await assert.rejects(
			db.transaction(async (tx) => {
				await upsertEndpoint(tx, ctx, ANNA, "shop", { name: "Shop" });
				throw new Error("the caller failed");
			}),
			/the caller failed/,
		);
		assert.deepEqual(await listEndpoints(db), []);
		assert.deepEqual(await logRows(), []);
	});

	test("a caller may go on after a write that was refused", async () => {
		const url = "https://shop.example.com";
		await db.transaction(async (tx) => {
			await upsertEndpoint(tx, ctx, ANNA, "shop", { url });
			await assert.rejects(
				upsertEndpoint(tx, ctx, ANNA, "copy", { url }),
				refusal(409, "url_in_use"),
			);
			await upsertEndpoint(tx, ctx, ANNA, "other", {});
		});
		assert.deepEqual(
			(await listEndpoints(db)).map((e) => e.id),
			["other", "shop"],
		);
		assert.deepEqual(
			(await logRows()).map(({ action, endpointId }) => [action, endpointId]),
			[
				["endpoint.created", "other"],
				["check.set", "shop"],
				["endpoint.created", "shop"],
			],
		);
	});
});
