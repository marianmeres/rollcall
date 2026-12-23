// The catalog as one document: that another instance gets all of it, that an import takes
// nothing away, and that one bad part of the document stops all of it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { sql } from "@marianmeres/sqlkit";
import type { BusEvents } from "../src/bus.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import type { RollcallOptions } from "../src/options.ts";
import type { CatalogDocument, ImportReport } from "../src/transfer.ts";
import {
	addAgent,
	type CallInit,
	JANA,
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

const FREEZE_ID = "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20";

const NOTHING = {
	endpoints: { created: 0, updated: 0, unchanged: 0 },
	checks: 0,
	dependencies: 0,
	freezes: 0,
};

/** An app with a person and an agent to call it as. */
interface Instance {
	t: TestApp;
	person: CallInit;
	/** With write access. */
	agent: CallInit & { token: string };
}

let open: TestApp[];
let shop: Instance;

beforeEach(async () => {
	open = [];
	shop = await start();
});

afterEach(async () => {
	for (const t of open) await t.rollcall.close();
});

async function start(options: RollcallOptions = {}): Promise<Instance> {
	const t = await makeApp({ ...PEOPLE, ...options });
	open.push(t);
	const { token } = await addAgent(t, "write");
	return {
		t,
		person: { cookie: await signIn(t), origin: ORIGIN },
		agent: { token },
	};
}

async function send(
	{ t, person }: Instance,
	method: string,
	path: string,
	body?: unknown,
	who: CallInit = person,
) {
	const { status, json } = await t.call(method, path, { ...who, body });
	assert.ok(status < 300, `${method} ${path}: ${JSON.stringify(json)}`);
	return json;
}

const put = (at: Instance, path: string, body: object = {}, who?: CallInit) =>
	send(at, "PUT", `/api/endpoints/${path}`, body, who);

const readExport = (at: Instance): Promise<CatalogDocument> =>
	send(at, "GET", "/api/export");

const load = (at: Instance, document: unknown, dryRun?: boolean): Promise<ImportReport> =>
	send(at, "POST", "/api/import", { document, dryRun });

/** A document with these endpoints and freezes, as somebody would write it by hand. */
const documentOf = (endpoints: unknown, freezes?: unknown) => ({
	rollcall: { format: 1 },
	endpoints,
	freezes,
});

/** The export without its time. */
async function contentOf(at: Instance) {
	const { rollcall, ...content } = await readExport(at);
	const { exportedAt: _, ...header } = rollcall;
	return { rollcall: header, ...content };
}

/** Every row of every table. */
async function everything({ t: { ctx } }: Instance): Promise<Record<string, unknown[]>> {
	const { rows: tables } = await ctx.db.query<{ name: string }>(
		sql`select name from sqlite_master where type = 'table' order by name`,
	);
	const out: Record<string, unknown[]> = {};
	for (const { name } of tables) {
		out[name] = (await ctx.db.query(`select * from "${name}"`)).rows;
	}
	assert.ok(out.endpoint && out.log);
	// an agent is seen with every call
	delete out.agent;
	return out;
}

/** The rows that `work` adds to the log, oldest first. */
async function logOf({ t }: Instance, work: () => Promise<unknown>): Promise<LogEntry[]> {
	const read = async () => (await queryLog(t.ctx.db, { limit: 200 })).items;
	const before = new Set((await read()).map(({ id }) => id));
	await work();
	return (await read()).filter(({ id }) => !before.has(id)).reverse();
}

/** What the bus tells from now on: `check.changed api`. */
function listen({ t: { ctx } }: Instance): string[] {
	const heard: string[] = [];
	ctx.bus.subscribe("check.changed", ({ endpointId }: BusEvents["check.changed"]) =>
		heard.push(`check.changed ${endpointId}`),
	);
	ctx.bus.subscribe("freeze.changed", ({ change }: BusEvents["freeze.changed"]) =>
		heard.push(`freeze.changed ${change}`),
	);
	return heard;
}

const problemsOf = ({ problems }: ImportReport) =>
	problems.map(({ path, code }) => `${path} ${code}`);

/** Three endpoints with everything an endpoint can have, and freezes of every kind. */
async function fill(at: Instance): Promise<void> {
	const { person, agent } = at;
	await put(at, "deck", {
		name: "Sales deck",
		url: "https://deck.acme.example/Start",
		kind: "ui",
		lifecycle: "live",
		group: "acme",
		tags: ["sales", "demo"],
		appOwners: ["Jana"],
		deployOwners: ["ops@acme.example"],
		hosting: "a small host",
		links: [{ label: "Repo", url: "https://git.acme.example/deck" }],
		notes: "# Deploy\n\n\tpush `main`  \n",
	});
	await put(at, "api", { url: "https://api.acme.example" });
	await put(at, "db", { url: "https://db.acme.example" });
	await put(at, "gone", {});

	await put(at, "deck/meta", { values: { region: "eu-1", empty: "" } });
	await put(at, "deck/agent-meta", { values: { region: "eu-2" } }, agent);
	await put(at, "api/check", {
		adapter: "json",
		settings: { path: "$.ok", equals: "yes" },
		intervalSec: 30,
	});
	await send(at, "DELETE", "/api/endpoints/db/check");

	await put(at, "deck/dependencies/api", {}, person);
	await put(at, "deck/dependencies/https%3A%2F%2Fmail.acme.example", {
		required: false,
	});
	await put(at, "api/dependencies", { dependencies: [{ to: "db" }] }, agent);

	const freeze = (body: object) => send(at, "POST", "/api/freezes", body, agent);
	const running = { endpoints: ["deck"], to: inHours(5) };
	await freeze({ ...running, forWhom: "Jana (sales)", reason: "client demo" });
	await freeze({ endpoints: ["db", "api"], from: inHours(24), to: inHours(48) });
	await freeze({ ...running, endpoints: ["gone"] });
	const { freeze: ended } = await freeze(running);
	await send(at, "POST", `/api/freezes/${ended.id}/end`);
	await send(at, "DELETE", "/api/endpoints/gone");
}

describe("the export", () => {
	test("has every endpoint with all that was set, and the freezes ahead", async () => {
		await fill(shop);
		const document = await readExport(shop);
		assert.deepEqual(document.rollcall, {
			format: 1,
			exportedAt: inHours(0),
			instance: "rollcall",
		});
		assert.deepEqual(Object.keys(document), ["rollcall", "endpoints", "freezes"]);

		const [api, db, deck, ...others] = document.endpoints;
		assert.deepEqual(others, []);
		assert.deepEqual(deck, {
			id: "deck",
			name: "Sales deck",
			url: "https://deck.acme.example/Start",
			kind: "ui",
			lifecycle: "live",
			group: "acme",
			tags: ["sales", "demo"],
			appOwners: ["Jana"],
			deployOwners: ["ops@acme.example"],
			hosting: "a small host",
			links: [{ label: "Repo", url: "https://git.acme.example/deck" }],
			notes: "# Deploy\n\n\tpush `main`  \n",
			meta: { empty: "", region: "eu-1" },
			agentMeta: { region: "eu-2" },
			check: {
				adapter: "http",
				settings: {},
				intervalSec: null,
				timeoutSec: null,
				downAfter: null,
			},
			dependsOn: [
				{ to: "api", required: true, source: "user" },
				{ to: "https://mail.acme.example", required: false, source: "user" },
			],
		});
		assert.equal(api?.check?.intervalSec, 30);
		assert.deepEqual(api?.dependsOn, [{ to: "db", required: true, source: "agent" }]);
		assert.equal(db?.check, null);

		// not the one that was ended, nor the one whose only endpoint was deleted
		assert.deepEqual(
			document.freezes.map(({ id, ...freeze }) => freeze),
			[
				{
					endpoints: ["deck"],
					from: inHours(0),
					to: inHours(5),
					forWhom: "Jana (sales)",
					reason: "client demo",
				},
				{
					endpoints: ["api", "db"],
					from: inHours(24),
					to: inHours(48),
					forWhom: null,
					reason: null,
				},
			],
		);
	});

	test("holds no secret, and neither people nor agents", async () => {
		await fill(shop);
		const { t, agent } = shop;
		const { text } = await t.call("GET", "/api/export", agent);
		const { rows } = await t.ctx.db.query<{ token_hash: string; name: string }>(
			sql`select token_hash, name from agent`,
		);
		const [{ token_hash, name } = assert.fail("there is no agent")] = rows;
		const { sessionSecret, users } = t.ctx.options;
		const secrets = [agent.token, token_hash, name, sessionSecret, JANA.password];
		for (const { login, passwordHash } of users) secrets.push(login, passwordHash);
		for (const secret of secrets) {
			assert.ok(secret);
			assert.ok(!text.includes(secret), secret);
		}
	});

	test("is for every agent, and is the one read that is logged", async () => {
		await fill(shop);
		const { token } = await addAgent(shop.t, "read", "reader");
		const rows = await logOf(shop, async () => {
			assert.equal(
				(await shop.t.call("GET", "/api/export", { token })).status,
				200,
			);
		});
		assert.deepEqual(
			rows.map(({ action, actorKind, actor, data }) => [
				action,
				actorKind,
				actor,
				data,
			]),
			[["transfer.export", "agent", "reader", { endpoints: 3, freezes: 2 }]],
		);
	});
});

describe("an import into an empty app", () => {
	test("gives an equal export", async () => {
		await fill(shop);
		const copy = await start();
		copy.t.clock.advance(HOUR);
		const document = await readExport(shop);

		const report = await load(copy, document);
		assert.deepEqual(report, {
			dryRun: false,
			applied: true,
			endpoints: { created: 3, updated: 0, unchanged: 0 },
			checks: 2,
			dependencies: 3,
			freezes: 2,
			problems: [],
		});
		const again = await readExport(copy);
		assert.equal(again.rollcall.exportedAt, inHours(1));
		assert.deepEqual(await contentOf(copy), await contentOf(shop));
	});

	test("logs each write as a single one, then the import with its counts", async () => {
		await fill(shop);
		const copy = await start();
		const document = await readExport(shop);
		let report: ImportReport | undefined;
		const rows = await logOf(copy, async () => {
			report = await load(copy, document);
		});

		for (const { actorKind, actor } of rows) {
			assert.deepEqual([actorKind, actor], ["user", JANA.login]);
		}
		assert.deepEqual(
			rows.map(({ action, endpointId }) => `${action} ${endpointId}`),
			[
				"endpoint.created api",
				"check.set api",
				"dependency.added api",
				"endpoint.created db",
				"endpoint.created deck",
				"meta.set deck",
				"agentmeta.set deck",
				"check.set deck",
				"dependency.added deck",
				"dependency.added deck",
				"freeze.created deck",
				"freeze.created null",
				"transfer.import null",
			],
		);
		const agentMeta = rows.find(({ action }) => action === "agentmeta.set");
		assert.deepEqual(agentMeta?.data, {
			changes: { region: { before: null, after: "eu-2" } },
			confirmed: true,
		});
		const { endpoints, checks, dependencies, freezes } = report ?? assert.fail();
		assert.deepEqual(rows.at(-1)?.data, {
			endpoints,
			checks,
			dependencies,
			freezes,
		});
	});

	test("tells the rest of rollcall once it is all there", async () => {
		await fill(shop);
		const copy = await start();
		const document = await readExport(shop);
		const heard = listen(copy);
		const { bus, db } = copy.t.ctx;
		const found: ReturnType<typeof queryLog>[] = [];
		bus.subscribe("check.changed", () =>
			found.push(queryLog(db, { action: "transfer.import" })),
		);

		await load(copy, document);
		assert.deepEqual(heard, [
			"check.changed api",
			"check.changed deck",
			"freeze.changed created",
			"freeze.changed created",
		]);
		const pages = await Promise.all(found);
		assert.deepEqual(
			pages.map(({ items }) => items.length),
			[1, 1],
		);
	});

	test("may have more than other requests do", async () => {
		const endpoints = Array.from({ length: 30 }, (_, i) => ({
			id: `e${i}`,
			notes: "x".repeat(90_000),
		}));
		const report = await load(shop, documentOf(endpoints));
		assert.equal(report.endpoints.created, 30);
	});
});

describe("a dry run", () => {
	test("reports what a real run does, and writes and tells nothing", async () => {
		await fill(shop);
		const document = await readExport(shop);
		const copy = await start();
		await put(copy, "db", { name: "Mine" });
		await put(copy, "other", {});
		const before = await everything(copy);
		const heard = listen(copy);

		const dry = await load(copy, document, true);
		assert.deepEqual(await everything(copy), before);
		assert.deepEqual(heard, []);

		const real = await load(copy, document, false);
		assert.deepEqual(dry, { ...real, dryRun: true, applied: false });
		assert.deepEqual(real.endpoints, { created: 2, updated: 1, unchanged: 0 });
		assert.notDeepEqual(await everything(copy), before);
	});

	test("that is misspelled or unclear does not become a real one", async () => {
		const document = documentOf([{ id: "new" }]);
		const bodies = [
			{ document, dryrun: true },
			{ document, dryRun: "true" },
			{ document, dryRun: null },
			// the document itself, without the request around it
			document,
		];
		const before = await everything(shop);
		for (const body of bodies) {
			const { status } = await shop.t.call("POST", "/api/import", {
				...shop.person,
				body,
			});
			assert.equal(status, 400, JSON.stringify(body));
		}
		assert.deepEqual(await everything(shop), before);
	});
});

describe("an import over what is there", () => {
	test("of the same document changes nothing and logs nothing", async () => {
		await fill(shop);
		const document = await readExport(shop);
		const heard = listen(shop);
		const rows = await logOf(shop, async () => {
			assert.deepEqual(await load(shop, document), {
				...NOTHING,
				dryRun: false,
				applied: true,
				endpoints: { created: 0, updated: 0, unchanged: 3 },
				problems: [],
			});
		});
		assert.deepEqual(rows, []);
		assert.deepEqual(heard, []);
	});

	test("changes what differs, and removes nothing the document lacks", async () => {
		await fill(shop);
		const before = await contentOf(shop);
		const report = await load(
			shop,
			documentOf([
				{
					id: "deck",
					group: null,
					tags: ["sales"],
					meta: { region: "us-1", team: "blue" },
					agentMeta: {},
					check: null,
					dependsOn: [
						{ to: "api", required: false, source: "agent" },
						{ to: "cache" },
					],
				},
				{ id: "api" },
			]),
		);
		assert.deepEqual(report, {
			dryRun: false,
			applied: true,
			endpoints: { created: 0, updated: 1, unchanged: 1 },
			checks: 0,
			dependencies: 2,
			freezes: 0,
			problems: [],
		});

		const [api, db, deck] = before.endpoints;
		assert.ok(deck);
		assert.deepEqual(await contentOf(shop), {
			...before,
			endpoints: [
				api,
				db,
				{
					...deck,
					group: null,
					tags: ["sales"],
					meta: { empty: "", region: "us-1", team: "blue" },
					dependsOn: [
						{ to: "api", required: false, source: "agent" },
						{ to: "cache", required: true, source: "user" },
						deck.dependsOn[1],
					],
				},
			],
		});
	});

	test("counts an endpoint as updated when only its metadata or check is", async () => {
		await fill(shop);
		const check = { adapter: "http", intervalSec: 90 };
		const report = await load(
			shop,
			documentOf([
				{ id: "api", meta: { a: "b" } },
				{ id: "db", check },
			]),
		);
		assert.deepEqual(report.endpoints, { created: 0, updated: 2, unchanged: 0 });
		assert.equal(report.checks, 1);
	});

	test("gives a new endpoint the plain check, unless the document has its own", async () => {
		const url = (host: string) => `https://${host}.acme.example`;
		const report = await load(
			shop,
			documentOf([
				{ id: "plain", url: url("plain") },
				{ id: "own", url: url("own"), check: { adapter: "http", downAfter: 1 } },
				{ id: "none", url: url("none"), check: null },
			]),
		);
		assert.equal(report.checks, 2);
		const { endpoints } = await readExport(shop);
		assert.deepEqual(
			endpoints.map(({ id, check }) => [id, check?.adapter, check?.downAfter]),
			[
				["none", undefined, undefined],
				["own", "http", 1],
				["plain", "http", null],
			],
		);
	});

	test("lets a new endpoint have the URL that another one gives up", async () => {
		const url = "https://www.acme.example";
		await put(shop, "old", { url });
		const report = await load(
			shop,
			documentOf([
				{ id: "new", url },
				{ id: "old", url: "https://old.acme.example" },
			]),
		);
		assert.deepEqual(report.problems, []);
		assert.deepEqual(report.endpoints, { created: 1, updated: 1, unchanged: 0 });
	});

	test("leaves a freeze that is there alone, and creates none that is over", async () => {
		await fill(shop);
		const { endpoints, freezes } = await readExport(shop);
		const [running, upcoming] = freezes;
		assert.ok(running && upcoming);
		await send(shop, "POST", `/api/freezes/${running.id}/end`);
		const before = await everything(shop);

		const report = await load(
			shop,
			documentOf(endpoints, [
				// a person ended it here
				running,
				{ ...upcoming, forWhom: "Petr" },
				{ ...upcoming, id: FREEZE_ID, from: inHours(-2), to: inHours(0) },
			]),
		);
		assert.deepEqual([report.freezes, report.problems], [0, []]);
		assert.deepEqual(await everything(shop), before);
	});
});

describe("a problem", () => {
	test("in one endpoint stops the whole import, and is reported with its path", async () => {
		await fill(shop);
		const document = await readExport(shop);
		const [api, db, deck] = document.endpoints;
		assert.ok(api && db && deck);
		const copy = await start();
		await put(copy, "api", { name: "Mine" });
		const before = await everything(copy);
		const heard = listen(copy);

		const endpoints = [api, db, { ...deck, lifecycle: "sleeping" }];
		for (const dryRun of [true, false]) {
			assert.deepEqual(await load(copy, { ...document, endpoints }, dryRun), {
				...NOTHING,
				dryRun,
				applied: false,
				problems: [
					{
						path: "endpoints[2].lifecycle",
						code: "bad_lifecycle",
						message:
							"The lifecycle must be one of live, retiring, retired, or null",
						details: {
							field: "lifecycle",
							allowed: ["live", "retiring", "retired"],
						},
					},
				],
			});
		}
		assert.deepEqual(await everything(copy), before);
		assert.deepEqual(heard, []);
	});

	test("does not hide the others", async () => {
		await put(shop, "taken", { url: "https://www.acme.example" });
		const many = Object.fromEntries(
			Array.from({ length: 101 }, (_, i) => [`k${i}`, ""]),
		);
		const later = { from: inHours(1), to: inHours(2) };
		const id = (n: number) => FREEZE_ID.replace(/.$/, String(n));
		const report = await load(shop, {
			rollcall: { format: 1 },
			endpoint: [],
			endpoints: [
				{
					id: "a",
					nmae: "A",
					url: "HTTPS://www.acme.example/",
					tags: [""],
					links: [{ label: "ok", url: "https://a.example" }, { label: "no" }],
					meta: { "not a key": "x", region: null, size: 3, fine: "y" },
					agentMeta: ["x"],
					check: { adapter: "telnet" },
					dependsOn: [
						{ to: "b" },
						{ to: "a" },
						{ to: "b", require: false },
						{ to: "b", required: "no" },
						{ to: "b", source: "system" },
						"b",
					],
				},
				{ id: "A" },
				"b",
				{ id: "a" },
				{ id: "c", meta: many, check: "http", dependsOn: "a" },
				{ id: "d", check: { adapter: "http", settings: { nope: 1 } } },
				{ name: "No id" },
			],
			freezes: [
				{ ...later, id: id(1), endpoints: ["a", "c"] },
				{ ...later, id: id(2), endpoints: ["nowhere"] },
				{ ...later, id: id(3), endpoints: ["a"], to: "tomorrow" },
				{ ...later, id: id(3), endpoints: ["a"] },
				{ ...later, endpoints: ["a"] },
			],
		});
		assert.deepEqual(problemsOf(report).sort(), [
			"endpoint unknown_field",
			"endpoints[0].agentMeta bad_value",
			"endpoints[0].check.adapter unknown_adapter",
			"endpoints[0].dependsOn[1].to self_dependency",
			"endpoints[0].dependsOn[2].require unknown_field",
			"endpoints[0].dependsOn[3].required bad_value",
			"endpoints[0].dependsOn[4].source bad_value",
			"endpoints[0].dependsOn[5] bad_value",
			"endpoints[0].links[1] bad_link",
			"endpoints[0].meta.not a key bad_key",
			"endpoints[0].meta.region bad_value",
			"endpoints[0].meta.size bad_value",
			"endpoints[0].nmae unknown_field",
			"endpoints[0].tags bad_tag",
			"endpoints[0].url url_in_use",
			"endpoints[1].id bad_id",
			"endpoints[2] bad_value",
			"endpoints[3].id duplicate_id",
			"endpoints[4].check bad_value",
			"endpoints[4].dependsOn bad_value",
			"endpoints[4].meta too_many_keys",
			"endpoints[5].check.settings bad_settings",
			"endpoints[6].id bad_id",
			"freezes[1].endpoints unknown_endpoint",
			"freezes[2].to bad_time",
			"freezes[3].id duplicate_id",
			"freezes[4].id bad_id",
		]);
		assert.equal((await readExport(shop)).endpoints.length, 1);
	});

	test("is two new endpoints with one URL", async () => {
		const url = "https://www.acme.example";
		const endpoints = [
			{ id: "a", url },
			{ id: "b", url },
		];
		const { problems } = await load(shop, documentOf(endpoints));
		assert.equal(problems.length, 1);
		assert.equal(problems[0]?.path, "endpoints[1].url");
		assert.deepEqual(problems[0]?.details, { existingId: "a" });
	});

	test("is a document of another kind, of which nothing else is read", async () => {
		const snapshot = await send(shop, "GET", "/api/snapshot");
		const others = [
			{},
			{ rollcall: { format: 2 }, endpoints: "none", freezes: 5 },
			snapshot,
		];
		for (const document of others) {
			const report = await load(shop, document);
			assert.deepEqual(problemsOf(report), ["rollcall.format unknown_format"]);
			assert.equal(report.applied, false);
		}
		for (const [field, document] of [
			["endpoints", documentOf({})],
			["freezes", documentOf([], null)],
		] as const) {
			assert.deepEqual(problemsOf(await load(shop, document)), [
				`${field} bad_value`,
			]);
		}
	});

	test("with the request is refused", async () => {
		for (const document of [undefined, null, "{}", []]) {
			const { status, json } = await shop.t.call("POST", "/api/import", {
				...shop.person,
				body: { document },
			});
			assert.deepEqual([status, json.error.code], [400, "bad_value"]);
			assert.deepEqual(json.error.details, { field: "document" });
		}
	});
});

test("an agent does not import, whatever access it has", async () => {
	const { t, agent } = shop;
	const before = await everything(shop);
	for (const dryRun of [true, false]) {
		const { status, json } = await t.call("POST", "/api/import", {
			...agent,
			body: { document: documentOf([{ id: "new" }]), dryRun },
		});
		assert.deepEqual([status, json.error.code], [403, "person_only"]);
	}
	assert.deepEqual(await everything(shop), before);
});
