import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	ATTENTION,
	addToFilter,
	FILTER_KEYS,
	type FilterKey,
	type Listed,
	matches,
	parseFilter,
	sortItems,
} from "../client/src/lib/filter.ts";

/** An endpoint with nothing but its id, and what is given. */
function item(id: string, fields: Partial<Listed> = {}): Listed {
	return {
		id,
		name: null,
		url: null,
		kind: null,
		lifecycle: null,
		folder: null,
		tags: [],
		appOwners: [],
		deployOwners: [],
		ownerLinks: {},
		check: null,
		health: { state: "none" },
		frozen: null,
		flags: { zombie: false, notTriaged: false, noOwner: false },
		...fields,
	};
}

const check = (adapter: string): Listed["check"] => ({
	adapter,
	settings: {},
	intervalSec: 60,
	timeoutSec: 10,
	downAfter: 3,
});

const flag = (name: keyof Listed["flags"]): Listed["flags"] => ({
	...item("any").flags,
	[name]: true,
});

const API = item("acme-api", {
	name: "Acme demo API",
	url: "https://api.acme.example/v2",
	kind: "api",
	lifecycle: "live",
	folder: "Acme Corp",
	tags: ["demo", "two words"],
	appOwners: ["Anna@example.com"],
	deployOwners: ["ops"],
	ownerLinks: { "Anna@example.com": "Anna Nová" },
	check: check("json"),
	health: { state: "impaired" },
	frozen: { until: "2026-12-24T17:00:00.000Z", by: [] },
});

const BARE = item("worker");

const ITEMS = [API, BARE];

/** The ids of those that the filter lets through. */
const find = (text: string, items: Listed[] = ITEMS): string[] => {
	const filter = parseFilter(text);
	return items.filter((one) => matches(one, filter)).map(({ id }) => id);
};

describe("each key", () => {
	const API_ONLY = ["acme-api"];
	const BARE_ONLY = ["worker"];

	/** `[filter, ids]` by key. */
	const CASES: Record<FilterKey, [string, string[]][]> = {
		health: [
			["health:impaired", API_ONLY],
			["health:none", BARE_ONLY],
			["health:up", []],
		],
		lifecycle: [
			["lifecycle:live", API_ONLY],
			["lifecycle:none", BARE_ONLY],
			["lifecycle:retired", []],
		],
		kind: [
			["kind:api", API_ONLY],
			["kind:ap", []],
		],
		owner: [
			["owner:ops", API_ONLY],
			["owner:anna@example.com", API_ONLY],
			// the name is what the list shows
			['owner:"anna nová"', API_ONLY],
			["owner:anna", []],
		],
		folder: [
			['folder:"acme corp"', API_ONLY],
			["folder:acme", []],
		],
		tag: [
			["tag:demo", API_ONLY],
			['tag:"two words"', API_ONLY],
			["tag:two", []],
		],
		frozen: [
			["frozen:yes", API_ONLY],
			["frozen:no", BARE_ONLY],
		],
		check: [
			["check:json", API_ONLY],
			["check:none", BARE_ONLY],
			["check:http", []],
		],
		is: [["is:zombie", []]],
	};

	for (const [key, cases] of Object.entries(CASES)) {
		test(key, () => {
			for (const [text, ids] of cases) assert.deepEqual(find(text), ids, text);
		});
	}

	test("is: reads the flags", () => {
		const items = [
			item("a", { flags: flag("zombie") }),
			item("b", { flags: flag("notTriaged") }),
			item("c", { flags: flag("noOwner") }),
		];
		assert.deepEqual(find("is:zombie", items), ["a"]);
		assert.deepEqual(find("is:untriaged", items), ["b"]);
		assert.deepEqual(find("is:unowned", items), ["c"]);
	});

	test("folder: finds what is below it too", () => {
		const items = [
			item("top", { folder: "Acme" }),
			item("shop", { folder: "acme/shop" }),
			item("till", { folder: "acme/shop/till" }),
			item("old", { folder: "acme-old" }),
			item("other", { folder: "big/acme" }),
			item("none"),
		];
		const cases: [text: string, ids: string[]][] = [
			["folder:acme", ["top", "shop", "till"]],
			["folder:acme/", ["top", "shop", "till"]],
			["folder:/ACME/", ["top", "shop", "till"]],
			["folder:acme/shop", ["shop", "till"]],
			['folder:"acme/shop"', ["shop", "till"]],
			["folder:acme/sh", []],
			["folder:shop", []],
			["folder:big folder:acme-old", ["old", "other"]],
			// nothing but the slash is still being typed
			["folder:/", items.map(({ id }) => id)],
		];
		for (const [text, ids] of cases) assert.deepEqual(find(text, items), ids, text);
	});

	test("every one has its cases", () => {
		assert.deepEqual(Object.keys(CASES), FILTER_KEYS);
	});
});

describe("a filter line", () => {
	test("without anything lets everything through", () => {
		assert.deepEqual(find(""), ["acme-api", "worker"]);
		assert.deepEqual(find("  "), ["acme-api", "worker"]);
	});

	test("several values of one key are alternatives", () => {
		assert.deepEqual(find("health:impaired health:none"), ["acme-api", "worker"]);
		assert.deepEqual(find("health:up health:none"), ["worker"]);
	});

	test("different keys must all match", () => {
		assert.deepEqual(find("health:impaired tag:demo"), ["acme-api"]);
		assert.deepEqual(find("health:none tag:demo"), []);
		assert.deepEqual(find("health:none health:impaired tag:demo"), ["acme-api"]);
	});

	test("a word is looked for in the name, id, URL, tags and owners", () => {
		for (const word of ["Demo", "acme-a", "/v2", "words", "ops", "nová"]) {
			assert.deepEqual(find(word), ["acme-api"], word);
		}
		assert.deepEqual(find("corp"), [], "not in the folder");
		assert.deepEqual(find("json"), [], "not in the check");
	});

	test("every word must match, each of them anywhere", () => {
		assert.deepEqual(find("ops demo"), ["acme-api"]);
		assert.deepEqual(find("ops worker"), []);
		assert.deepEqual(find('"demo api"'), ["acme-api"]);
		assert.deepEqual(find('"api demo"'), []);
	});

	test("keys and words mix, in any order", () => {
		for (const text of [
			"tag:demo health:impaired acme",
			"acme tag:demo health:impaired",
			"tag:demo acme health:impaired",
			"  acme  tag:demo   api health:impaired ",
		]) {
			const { values } = parseFilter(text);
			assert.deepEqual([...values.keys()].sort(), ["health", "tag"], text);
			assert.deepEqual(find(text), ["acme-api"], text);
		}
		assert.deepEqual(find("tag:demo worker health:impaired"), []);
		assert.deepEqual(find("tag:demo acme health:none"), []);
	});

	test("a key that there is not is free text", () => {
		assert.deepEqual(parseFilter("colour:Red"), {
			values: new Map(),
			words: ["colour:red"],
		});
		assert.deepEqual(find("colour:red"), []);
		assert.deepEqual(find("https://api.acme.example/v2"), ["acme-api"]);
		assert.deepEqual(find("constructor:x"), []);
		const local = item("local", { url: "http://localhost:8080/health" });
		assert.deepEqual(find("http://localhost:8080", [local]), ["local"]);
	});

	test("has no operators: they are words", () => {
		assert.deepEqual(parseFilter("tag:a or not tag:b").words, ["or", "not"]);
	});

	test("takes no notice of case", () => {
		assert.deepEqual(find("Health:IMPAIRED ACME"), ["acme-api"]);
	});

	test("a key without a value yet changes nothing", () => {
		assert.deepEqual(find("tag:"), ["acme-api", "worker"]);
		assert.deepEqual(find('tag:"" health:none'), ["worker"]);
	});

	test("a value may have a colon in it", () => {
		const one = item("a", { tags: ["env:eu"] });
		assert.deepEqual(find("tag:env:eu", [one]), ["a"]);
		assert.deepEqual(find('tag:"env:eu"', [one]), ["a"]);
	});
});

describe("addToFilter", () => {
	test("adds to what is there", () => {
		assert.equal(addToFilter("", "tag", "demo"), "tag:demo");
		assert.equal(
			addToFilter("health:down acme", "tag", "demo"),
			"health:down acme tag:demo",
		);
	});

	test("adds nothing twice", () => {
		assert.equal(addToFilter("tag:Demo acme", "tag", "demo"), "tag:Demo acme");
		assert.equal(addToFilter("kind:demo", "tag", "demo"), "kind:demo tag:demo");
	});

	test("any value is found again", () => {
		for (const tag of [
			"two words",
			'say "hi"',
			"back\\slash",
			"c(1)",
			"a:b:c",
			"it's",
			"čaj",
			"#1",
		]) {
			const text = addToFilter("acme", "tag", tag);
			assert.deepEqual(parseFilter(text).values.get("tag"), [tag], text);
			assert.deepEqual(parseFilter(text).words, ["acme"], text);
		}
	});
});

describe("what asks for attention", () => {
	const ASKING: Record<(typeof ATTENTION)[number]["count"], Listed> = {
		down: item("down", { health: { state: "down" } }),
		impaired: item("impaired", { health: { state: "impaired" } }),
		zombie: item("zombie", { flags: flag("zombie") }),
		notTriaged: item("notTriaged", { flags: flag("notTriaged") }),
		noOwner: item("noOwner", { flags: flag("noOwner") }),
		frozen: item("frozen", { frozen: { until: "", by: [] } }),
	};

	test("each filter finds just what its count counts", () => {
		const items = [...Object.values(ASKING), BARE];
		for (const { count, filter } of ATTENTION) {
			assert.deepEqual(find(filter, items), [count]);
		}
	});
});

describe("sortItems", () => {
	const ids = (items: Listed[]) => items.map(({ id }) => id);

	test("by attention: the most urgent first, then by name", () => {
		const items = [
			item("quiet"),
			item("calm"),
			item("cold", { frozen: { until: "", by: [] } }),
			item("orphan", { flags: flag("noOwner") }),
			item("new", { flags: flag("notTriaged") }),
			item("undead", { flags: flag("zombie") }),
			item("hurt", { health: { state: "impaired" } }),
			// the first thing it asks for counts
			item("dead", { health: { state: "down" }, flags: flag("noOwner") }),
		];
		assert.deepEqual(ids(sortItems(items, "attention", [])), [
			"dead",
			"hurt",
			"undead",
			"new",
			"orphan",
			"cold",
			"calm",
			"quiet",
		]);
	});

	test("by name: the one that is shown, whatever its case", () => {
		const items = [
			item("a", { name: "zoo" }),
			item("web-10"),
			item("web-2"),
			item("x", { name: "Beta" }),
			item("alpha"),
		];
		const sorted = sortItems(items, "name", []);
		assert.deepEqual(ids(sorted), ["alpha", "x", "web-2", "web-10", "a"]);
		assert.equal(items[0]?.id, "a", "the list itself stays as it was");
	});

	test("by kind: those without one last", () => {
		const items = [
			item("a"),
			item("c", { kind: "ui" }),
			item("b", { kind: "ui" }),
			item("d", { kind: "api" }),
		];
		assert.deepEqual(ids(sortItems(items, "kind", [])), ["d", "b", "c", "a"]);
	});

	test("by lifecycle: in the order of the configured states", () => {
		const items = [
			item("untriaged"),
			item("gone", { lifecycle: "no-longer-configured" }),
			item("old", { lifecycle: "retired" }),
			item("used", { lifecycle: "live" }),
		];
		assert.deepEqual(ids(sortItems(items, "lifecycle", ["live", "retired"])), [
			"used",
			"old",
			"gone",
			"untriaged",
		]);
	});
});
