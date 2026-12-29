import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import type { Actor } from "../src/actor.ts";
import { type BusEvents, createBus } from "../src/bus.ts";
import { type CatalogContext, isId, listEndpoints } from "../src/db/endpoints.ts";
import { queryLog } from "../src/db/log.ts";
import { type OpenedDatabase, openDatabase } from "../src/db/open.ts";
import { resolveOptions } from "../src/options.ts";
import { type AddRequest, addEndpoints, deriveId, parseLine } from "../src/quick-add.ts";

describe("a line", () => {
	const cases = (table: Record<string, unknown>) => {
		for (const [line, expected] of Object.entries(table)) {
			assert.deepEqual(parseLine(line), expected, line);
		}
	};

	test("that is a URL is the URL, as it was written", () => {
		cases({
			"https://demo.acme.example": { url: "https://demo.acme.example" },
			"  http://localhost:3000/x?a=1  ": { url: "http://localhost:3000/x?a=1" },
			"HTTPS://Demo.Acme.example/": { url: "HTTPS://Demo.Acme.example/" },
		});
	});

	test("that is a host with a dot gets https:// in front", () => {
		cases({
			"demo.acme.example": { url: "https://demo.acme.example" },
			" api.acme.example/v2 ": { url: "https://api.acme.example/v2" },
			"acme.example:8080/x": { url: "https://acme.example:8080/x" },
			"10.0.0.7": { url: "https://10.0.0.7" },
		});
	});

	test("that is anything else is a name", () => {
		cases({
			"  Billing worker ": { name: "Billing worker" },
			billing: { name: "billing" },
			"Billing: worker": { name: "Billing: worker" },
			"localhost:3000": { name: "localhost:3000" },
			"Shop v1.2": { name: "Shop v1.2" },
			"Acme.": { name: "Acme." },
			"acme/shop.js": { name: "acme/shop.js" },
			"ops@acme.example": { name: "ops@acme.example" },
			"": { name: "" },
		});
	});

	test("that starts as a URL is never a name, so a broken one is refused", () => {
		cases({
			"ftp://files.acme.example": { url: "ftp://files.acme.example" },
			"https://": { url: "https://" },
			"https://acme example": { url: "https://acme example" },
		});
	});
});

describe("a derived id", () => {
	const derive = (from: Parameters<typeof deriveId>[0], ...taken: string[]) =>
		deriveId(from, (id) => taken.includes(id));

	test("is the host without www. and the path", () => {
		const table = {
			"https://demo.acme.example": "demo-acme-example",
			"https://www.acme.example/": "acme-example",
			"https://API.acme.example/v2/Users_all/": "api-acme-example-v2-users-all",
			"http://localhost:3000/app": "localhost-3000-app",
			"https://acme.example:443/?q=1#top": "acme-example",
		};
		for (const [url, id] of Object.entries(table)) {
			assert.equal(derive({ url, name: "Not this" }), id, url);
		}
	});

	test("is made from the name when there is no URL", () => {
		const table = {
			"Billing worker": "billing-worker",
			"  --Shop (v1.2)!  ": "shop-v1-2",
			"Účtovník č. 2": "uctovnik-c-2",
		};
		for (const [name, id] of Object.entries(table)) {
			assert.equal(derive({ name }), id);
			assert.equal(derive({ name, url: null }), id);
			assert.equal(derive({ name, url: " " }), id);
		}
	});

	test("is null when nothing is left to make it from", () => {
		for (const from of [{}, { name: null }, { name: " " }, { name: "?!" }]) {
			assert.equal(derive(from), null);
		}
	});

	test("gets the first number that is free", () => {
		const name = "Shop";
		assert.equal(derive({ name }, "shop-2"), "shop");
		assert.equal(derive({ name }, "shop"), "shop-2");
		assert.equal(derive({ name }, "shop", "shop-2", "shop-4"), "shop-3");
	});

	test("has at most 64 characters, with its number too, and no dash at the end", () => {
		const a64 = "a".repeat(64);
		assert.equal(derive({ name: `${a64}a` }), a64);
		assert.equal(derive({ name: a64 }, a64), `${"a".repeat(62)}-2`);
		const dashed = `${"a".repeat(63)} b`;
		assert.equal(derive({ name: dashed }), "a".repeat(63));
		const second = derive({ name: `${"a".repeat(61)} bcd` }, `${"a".repeat(61)}-bc`);
		assert.equal(second, `${"a".repeat(61)}-2`);
		assert.ok(isId(second));
	});
});

describe("addEndpoints", () => {
	const ANNA: Actor = { kind: "user", name: "anna", source: "ui", access: "write" };
	const bus = createBus(createNoopClog());
	const ctx: CatalogContext = {
		now: () => Date.UTC(2026, 0, 2, 3, 4, 5),
		options: resolveOptions(),
		bus,
	};
	let opened: OpenedDatabase;
	let db: Driver;
	let published: BusEvents["check.changed"][];
	bus.subscribe("check.changed", (event) => published.push(event));

	beforeEach(async () => {
		opened = await openDatabase(resolveOptions());
		db = opened.db;
		published = [];
	});
	afterEach(() => opened.close());

	/** What a request body can hold, whatever the type says. */
	const add = (request: unknown) => addEndpoints(db, ctx, ANNA, request as AddRequest);

	/** Each result in short, with the code of its error. */
	const results = async (request: unknown) =>
		(await add(request)).map(({ id, result, error }) => [
			id,
			result,
			...(error ? [error.code] : []),
		]);

	test("the defaults fill only what an item leaves out", async () => {
		const [a, b, c] = await add({
			items: [
				{ line: "Shop" },
				{ line: "Till", kind: "ui", tags: [] },
				{ id: "db", name: "Database", folder: null },
			],
			defaults: { kind: "api", folder: "acme", tags: ["demo"] },
		});
		const seen = [a, b, c].map((item) => {
			const { name, kind, folder, tags } = item?.endpoint ?? {};
			return { name, kind, folder, tags };
		});
		assert.deepEqual(seen, [
			{ name: "Shop", kind: "api", folder: "acme", tags: ["demo"] },
			{ name: "Till", kind: "ui", folder: "acme", tags: [] },
			{ name: "Database", kind: "api", folder: null, tags: ["demo"] },
		]);
	});

	test("a field and an id given next to a line win over what the line says", async () => {
		const [item] = await add({
			items: [{ line: "https://acme.example", id: "acme", name: "Acme" }],
		});
		assert.equal(item?.id, "acme");
		assert.equal(item?.endpoint?.url, "https://acme.example");
		assert.equal(item?.endpoint?.name, "Acme");
	});

	test("an item meets those before it, in a dry run as well", async () => {
		const request = {
			items: [
				{ line: "Shop" },
				{ line: "shop" },
				{ id: "shop" },
				{ line: "acme.example" },
				{ line: "https://acme.example/" },
				{ id: null, name: "shop" },
			],
		};
		const expected = [
			["shop", "created"],
			["shop-2", "created"],
			["shop", "exists", "id_in_use"],
			["acme-example", "created"],
			["acme-example-2", "duplicate_url", "url_in_use"],
			["shop-3", "created"],
		];
		assert.deepEqual(await results({ ...request, dryRun: true }), expected);
		assert.deepEqual(await listEndpoints(db), []);
		assert.deepEqual(await results(request), expected);
	});

	test("an item that cannot be used is invalid, and the others are created", async () => {
		const items = [
			{ line: " " },
			{ line: "???" },
			{ line: 5 },
			{ kind: "api" },
			{ id: "Not an id" },
			{ id: 5 },
			{ line: "ftp://files.acme.example" },
			{ line: "https://" },
			{ line: "a", lifecycle: "bogus" },
			{ line: "b", owner: "anna" },
			{ line: "c", meta: {} },
			"d",
			null,
			{ line: "e" },
		];
		assert.deepEqual(await results({ items }), [
			[null, "invalid", "missing_id"],
			[null, "invalid", "missing_id"],
			[null, "invalid", "bad_value"],
			[null, "invalid", "missing_id"],
			[null, "invalid", "bad_id"],
			[null, "invalid", "bad_id"],
			["files-acme-example", "invalid", "bad_url"],
			["https", "invalid", "bad_url"],
			["a", "invalid", "bad_lifecycle"],
			["b", "invalid", "unknown_field"],
			["c", "invalid", "unknown_field"],
			[null, "invalid", "bad_value"],
			[null, "invalid", "bad_value"],
			["e", "created"],
		]);
		assert.deepEqual(
			(await listEndpoints(db)).map(({ id }) => id),
			["e"],
		);
		assert.equal((await queryLog(db)).items.length, 1);
	});

	test("a request that cannot be used is refused as a whole", async () => {
		const items = [{ line: "Shop" }];
		const refusals: [request: unknown, code: string, field: string][] = [
			[{}, "bad_value", "items"],
			[{ items: { line: "Shop" } }, "bad_value", "items"],
			[{ items, defaults: [] }, "bad_value", "defaults"],
			[{ items, defaults: null }, "bad_value", "defaults"],
			[{ items, defaults: { owner: "anna" } }, "unknown_field", "owner"],
			[{ items, defaults: { id: "x" } }, "unknown_field", "id"],
			[{ items, dryRun: "true" }, "bad_value", "dryRun"],
			[{ items, dryRun: 1 }, "bad_value", "dryRun"],
		];
		for (const [request, code, field] of refusals) {
			await assert.rejects(add(request), (e: Error) => {
				const { code: got, details } = e as unknown as Record<string, unknown>;
				const { field: gotField } = details as { field: string };
				assert.deepEqual([got, gotField], [code, field]);
				return true;
			});
		}
		assert.deepEqual(await listEndpoints(db), []);
		assert.deepEqual(await add({ items: [] }), []);
	});

	test("a check that comes with a URL is published once all is written", async () => {
		const items = [{ line: "a.example" }, { line: "Shop" }, { line: "b.example" }];
		await add({ items, dryRun: true });
		assert.equal(published.length, 0);
		await add({ items });
		assert.deepEqual(
			published.map(({ endpointId, check }) => [endpointId, check?.adapter]),
			[
				["a-example", "http"],
				["b-example", "http"],
			],
		);
	});

	test("an error that is no refusal undoes everything", async () => {
		await db.exec("create unique index one_name on endpoint (name)");
		const items = [{ line: "a.example", name: "Shop" }, { line: "Shop" }];
		await assert.rejects(add({ items }), /unique/i);
		assert.deepEqual(await listEndpoints(db), []);
		assert.deepEqual((await queryLog(db)).items, []);
		assert.deepEqual(published, []);
	});
});
