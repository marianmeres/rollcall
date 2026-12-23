import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type DependencyRow,
	type Direction,
	rowsOf,
	startsOf,
} from "../client/src/lib/dependency-tree.ts";
import { graphOf } from "../client/src/lib/graph.ts";

/** `{ shop: "api cache?" }`: the shop requires the api, and the cache is optional. */
function catalog(endpoints: Record<string, string>) {
	const items = Object.entries(endpoints).map(([id, needs]) => ({
		id,
		url: null,
		dependsOn: needs
			.split(" ")
			.filter(Boolean)
			.map((text) => ({
				from: id,
				ref: text.replace("?", ""),
				to: null,
				required: !text.endsWith("?"),
			})),
	}));
	return { ids: items.map(({ id }) => id), graph: graphOf(items) };
}

describe("startsOf", () => {
	const starts = (endpoints: Record<string, string>, direction: Direction) => {
		const { graph, ids } = catalog(endpoints);
		return startsOf(graph, ids, direction);
	};

	test("has what nothing depends on, or what depends on nothing", () => {
		const endpoints = { alone: "", api: "db", db: "", deck: "api?", shop: "api" };
		assert.deepEqual(starts(endpoints, "dependsOn"), ["alone", "deck", "shop"]);
		assert.deepEqual(starts(endpoints, "neededBy"), ["alone", "db"]);
	});

	test("has the first of a cycle that nothing else leads to", () => {
		const endpoints = { db: "", queue: "worker", worker: "queue db" };
		assert.deepEqual(starts(endpoints, "dependsOn"), ["queue"]);
		// from here the database leads to it
		assert.deepEqual(starts(endpoints, "neededBy"), ["db"]);
	});

	test("does not count what is not in the catalog", () => {
		const endpoints = { api: "gone" };
		assert.deepEqual(starts(endpoints, "dependsOn"), ["api"]);
		assert.deepEqual(starts(endpoints, "neededBy"), ["api"]);
	});

	test("leaves no endpoint out", () => {
		const endpoints = {
			a: "b",
			b: "c",
			c: "a d",
			d: "e",
			e: "d f",
			f: "",
			g: "g2 f?",
			g2: "g",
			h: "",
		};
		const { graph, ids } = catalog(endpoints);
		for (const direction of ["dependsOn", "neededBy"] as const) {
			const rows = rowsOf(graph, startsOf(graph, ids, direction), direction);
			const shown = new Set(flat(rows).map(({ value }) => value.id));
			assert.deepEqual([...shown].sort(), ids, direction);
		}
	});
});

function flat(rows: DependencyRow[]): DependencyRow[] {
	return rows.flatMap((row) => [row, ...flat(row.children)]);
}

describe("rowsOf", () => {
	const { graph } = catalog({ api: "cache? gone", cache: "api", shop: "cache" });

	/** Each row as its path, whether it is required, and its state. */
	const shown = (starts: string[], direction: Direction) =>
		flat(rowsOf(graph, starts, direction)).map(({ id, value }) => [
			id,
			value.required,
			value.state,
		]);

	test("starts with the endpoint itself, and has a row for each way to another", () => {
		assert.deepEqual(shown(["api", "shop"], "dependsOn"), [
			["api", false, "ok"],
			["api/cache", false, "ok"],
			["api/cache/api", true, "cycle"],
			["api/gone", true, "unresolved"],
			["shop", false, "ok"],
			["shop/cache", true, "ok"],
			["shop/cache/api", true, "ok"],
			["shop/cache/api/cache", false, "cycle"],
			["shop/cache/api/gone", true, "unresolved"],
		]);
	});

	test("goes the other way too", () => {
		assert.deepEqual(shown(["cache"], "neededBy"), [
			["cache", false, "ok"],
			["cache/api", false, "ok"],
			["cache/api/cache", true, "cycle"],
			["cache/shop", true, "ok"],
		]);
	});
});
