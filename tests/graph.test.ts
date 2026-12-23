import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
	buildGraph,
	effectiveHealth,
	type Graph,
	type GraphInput,
	type OwnState,
	protectedBy,
	type TreeNode,
	tree,
} from "../src/graph.ts";

/** `"a > b"` is a required edge, `"a ? b"` an optional one. */
const toEdge = (text: string): GraphInput["edges"][number] => {
	const [from = "", kind, to = ""] = text.split(" ");
	return { from, to, required: kind === ">" };
};

/** A graph of endpoints without a URL: `graph("a b", "a > b")`. */
const graph = (ids: string, ...edges: string[]): Graph =>
	buildGraph({
		endpoints: ids.split(" ").map((id) => ({ id, url: null })),
		edges: edges.map(toEdge),
	});

const DIAMOND = graph(
	"top left right base",
	...["top > left", "top > right", "left > base", "right > base"],
);

describe("buildGraph resolves a target", () => {
	const input: GraphInput = {
		endpoints: [
			{ id: "shop", url: "https://shop.example.com" },
			{ id: "api", url: "https://api.example.com/v1" },
			{ id: "db", url: null },
		],
		edges: [],
	};
	const resolve = (to: string, endpoints = input.endpoints) =>
		buildGraph({
			endpoints,
			edges: [{ from: "shop", to, required: true }],
		}).dependsOn("shop")[0]?.to;

	test("by id", () => {
		assert.equal(resolve("db"), "db");
	});

	test("by URL, in any spelling of it", () => {
		assert.equal(resolve("https://api.example.com/v1"), "api");
		assert.equal(resolve("HTTPS://API.example.com:443/v1/"), "api");
	});

	test("to nothing when neither is in the catalog", () => {
		assert.equal(resolve("cache"), null);
		assert.equal(resolve("https://api.example.com/v2"), null);
	});

	test("to the first of several endpoints with one URL", () => {
		const twin = { id: "api-2", url: "https://api.example.com/v1/" };
		assert.equal(
			resolve("https://api.example.com/v1", [...input.endpoints, twin]),
			"api",
		);
	});

	test("and keeps the edge as it was written", () => {
		const { dependsOn, neededBy } = buildGraph({
			...input,
			edges: [
				{
					from: "shop",
					to: "https://api.example.com/v1/",
					required: false,
					source: "agent",
					createdBy: "deploy-bot",
				},
			],
		});
		const edge = {
			from: "shop",
			ref: "https://api.example.com/v1/",
			to: "api",
			required: false,
			source: "agent",
			createdBy: "deploy-bot",
		};
		assert.deepEqual(dependsOn("shop"), [edge]);
		assert.deepEqual(neededBy("api"), [edge]);
	});
});

describe("the edges of an endpoint", () => {
	test("dependsOn and neededBy have the direct edges, optional ones included", () => {
		const g = graph("a b c d", "a > b", "a ? c", "b > d", "c > d");
		assert.deepEqual(
			g.dependsOn("a").map((e) => [e.to, e.required]),
			[
				["b", true],
				["c", false],
			],
		);
		assert.deepEqual(
			g.neededBy("d").map((e) => e.from),
			["b", "c"],
		);
		assert.deepEqual(g.dependsOn("d"), []);
		assert.deepEqual(g.neededBy("a"), []);
		assert.deepEqual(g.dependsOn("nobody"), []);
	});

	test("changing a returned list does not change the graph", () => {
		const g = graph("a b", "a > b");
		g.dependsOn("a").pop();
		g.neededBy("b").pop();
		g.requires("a").clear();
		assert.equal(g.dependsOn("a").length, 1);
		assert.equal(g.neededBy("b").length, 1);
		assert.deepEqual([...g.requires("a")], ["b"]);
	});

	test("an unresolved edge is listed and leads nowhere", () => {
		const g = graph("a b", "a > gone", "a > b", "b ? https://x.example.com/");
		assert.deepEqual(
			g.unresolved().map((e) => [e.from, e.ref, e.to]),
			[
				["a", "gone", null],
				["b", "https://x.example.com/", null],
			],
		);
		assert.equal(g.dependsOn("a").length, 2);
		assert.deepEqual([...g.requires("a")], ["b"]);
	});

	test("an edge from an endpoint that is not in the catalog is left out", () => {
		const g = graph("a", "ghost > a", "ghost > gone");
		assert.deepEqual(g.neededBy("a"), []);
		assert.deepEqual([...g.requiredBy("a")], []);
		assert.deepEqual(g.unresolved(), []);
	});
});

describe("requires and requiredBy", () => {
	test("follow a chain to its end, nearest first", () => {
		const g = graph("a b c d", "a > b", "b > c", "c > d");
		assert.deepEqual([...g.requires("a")], ["b", "c", "d"]);
		assert.deepEqual([...g.requires("c")], ["d"]);
		assert.deepEqual([...g.requires("d")], []);
		assert.deepEqual([...g.requiredBy("d")], ["c", "b", "a"]);
		assert.deepEqual([...g.requiredBy("a")], []);
	});

	test("have the shared end of a diamond once", () => {
		assert.deepEqual([...DIAMOND.requires("top")], ["left", "right", "base"]);
		assert.deepEqual([...DIAMOND.requiredBy("base")], ["left", "right", "top"]);
	});

	test("stop at an optional edge", () => {
		const g = graph("a b c", "a > b", "b ? c");
		assert.deepEqual([...g.requires("a")], ["b"]);
		assert.deepEqual([...g.requiredBy("c")], []);
	});

	test("end on a cycle and never have the start", () => {
		const g = graph("a b", "a > b", "b > a");
		assert.deepEqual([...g.requires("a")], ["b"]);
		assert.deepEqual([...g.requires("b")], ["a"]);
		assert.deepEqual([...g.requiredBy("a")], ["b"]);

		const self = graph("a", "a > a");
		assert.deepEqual([...self.requires("a")], []);
		assert.deepEqual([...self.requiredBy("a")], []);
	});
});

describe("inCycle", () => {
	test("is true for the members only, not for what leads to a cycle or out of it", () => {
		const g = graph("in a b out", "in > a", "a > b", "b > a", "b > out");
		assert.deepEqual(
			["in", "a", "b", "out"].filter((id) => g.inCycle(id)),
			["a", "b"],
		);
		assert.equal(DIAMOND.inCycle("top"), false);
	});

	test("counts optional edges, as the tree does", () => {
		assert.equal(graph("a b", "a > b", "b ? a").inCycle("a"), true);
	});
});

describe("effectiveHealth", () => {
	/** `health(g, { a: "up" })` gives `{ a: "impaired by b" }`. */
	const health = (g: Graph, own: Record<string, OwnState>): Record<string, string> =>
		Object.fromEntries(
			[...effectiveHealth(g, new Map(Object.entries(own)))].map(
				([id, { health, rootCauses }]) => [
					id,
					rootCauses.length > 0
						? `${health} by ${rootCauses.join(" ")}`
						: health,
				],
			),
		);

	test("a chain: everything above a down endpoint is impaired, nothing below", () => {
		const g = graph("a b c d", "a > b", "b > c", "c > d");
		assert.deepEqual(health(g, { a: "up", b: "up", c: "down", d: "up" }), {
			a: "impaired by c",
			b: "impaired by c",
			c: "down by c",
			d: "up",
		});
	});

	test("a diamond names the shared cause once", () => {
		assert.deepEqual(
			health(DIAMOND, { top: "up", left: "up", right: "up", base: "down" }),
			{
				top: "impaired by base",
				left: "impaired by base",
				right: "impaired by base",
				base: "down by base",
			},
		);
	});

	test("an optional edge changes nothing", () => {
		const g = graph("a b", "a ? b");
		assert.deepEqual(health(g, { a: "up", b: "down" }), { a: "up", b: "down by b" });
		assert.deepEqual(health(g, { a: "down", b: "down" }), {
			a: "down by a",
			b: "down by b",
		});
	});

	test("an unresolved edge changes nothing", () => {
		assert.deepEqual(health(graph("a", "a > gone"), { a: "up" }), { a: "up" });
	});

	test("none and unknown stay as they are and cause nothing", () => {
		const g = graph("a b c d", "a > b", "a > c", "b > d", "c > d");
		assert.deepEqual(health(g, { a: "up", b: "none", c: "unknown", d: "up" }), {
			a: "up",
			b: "none",
			c: "unknown",
			d: "up",
		});
		assert.deepEqual(health(g, { a: "none", b: "none", c: "unknown", d: "down" }), {
			a: "none",
			b: "none",
			c: "unknown",
			d: "down by d",
		});
	});

	test("a failure passes through an endpoint that is not monitored", () => {
		const g = graph("a b c", "a > b", "b > c");
		for (const b of ["none", "unknown"] as const) {
			assert.deepEqual(health(g, { a: "up", b, c: "down" }), {
				a: "impaired by c",
				b,
				c: "down by c",
			});
			assert.equal(health(g, { a: "down", b, c: "down" }).a, "down by c");
		}
	});

	test("an endpoint without an own state counts as not monitored", () => {
		const g = graph("a b c", "a > b", "b > c");
		assert.deepEqual(health(g, { a: "up", c: "down" }), {
			a: "impaired by c",
			c: "down by c",
		});
	});

	test("the root cause is the end of the chain, not a down endpoint on the way", () => {
		const g = graph("a b c", "a > b", "b > c");
		assert.deepEqual(health(g, { a: "up", b: "down", c: "down" }), {
			a: "impaired by c",
			b: "down by c",
			c: "down by c",
		});
	});

	test("two independent failures are two root causes", () => {
		const g = graph("a b c d", "a > b", "a > c", "c > d");
		assert.deepEqual(health(g, { a: "up", b: "down", c: "down", d: "down" }), {
			a: "impaired by b d",
			b: "down by b",
			c: "down by d",
			d: "down by d",
		});
	});

	test("in a cycle of down endpoints each one is a root cause", () => {
		const g = graph("up a b", "up > a", "a > b", "b > a");
		assert.deepEqual(health(g, { up: "up", a: "down", b: "down" }), {
			up: "impaired by a b",
			a: "down by a b",
			b: "down by b a",
		});
		assert.deepEqual(health(g, { up: "up", a: "up", b: "down" }), {
			up: "impaired by b",
			a: "impaired by b",
			b: "down by b",
		});
	});

	test("a cycle that requires another down endpoint is not a root cause", () => {
		const g = graph("a b c", "a > b", "b > a", "b > c");
		assert.deepEqual(health(g, { a: "down", b: "down", c: "down" }), {
			a: "down by c",
			b: "down by c",
			c: "down by c",
		});
	});

	test("two down endpoints whose cycle goes through one that is up are both causes", () => {
		const g = graph("a b c", "a > b", "b > c", "c > a");
		assert.deepEqual(health(g, { a: "down", b: "up", c: "down" }), {
			a: "down by a c",
			b: "impaired by c a",
			c: "down by c a",
		});
	});
});

describe("protectedBy", () => {
	const covered = (g: Graph, ...ids: string[]) =>
		Object.fromEntries(protectedBy(g, ids));

	test("covers the endpoint and what it requires through any chain", () => {
		const g = graph("ui api db cache other", "ui > api", "api > db", "api ? cache");
		assert.deepEqual(covered(g, "ui"), { ui: ["ui"], api: ["ui"], db: ["ui"] });
		assert.deepEqual(covered(g), {});
	});

	test("a dependency two listed endpoints share is covered through both", () => {
		const g = graph("ui-1 ui-2 api", "ui-1 > api", "ui-2 > api");
		assert.deepEqual(covered(g, "ui-1", "ui-2", "ui-1"), {
			"ui-1": ["ui-1"],
			"ui-2": ["ui-2"],
			api: ["ui-1", "ui-2"],
		});
	});

	test("a listed endpoint that another listed one requires has both", () => {
		const g = graph("ui api", "ui > api");
		assert.deepEqual(covered(g, "ui", "api"), { ui: ["ui"], api: ["ui", "api"] });
	});

	test("ends on a cycle", () => {
		const g = graph("a b", "a > b", "b > a");
		assert.deepEqual(covered(g, "a"), { a: ["a"], b: ["a"] });
	});
});

describe("tree", () => {
	/** One line per node: its path, `?` for an optional edge, its state when not `ok`. */
	const lines = (nodes: TreeNode[]): string[] =>
		nodes.flatMap((node) => [
			`${node.path}${node.required ? "" : " ?"}${node.state === "ok" ? "" : ` ${node.state}`}`,
			...lines(node.children),
		]);

	test("has the nodes below the root, in either direction", () => {
		const g = graph("a b c", "a > b", "b ? c");
		assert.deepEqual(tree(g, "a", "dependsOn"), [
			{
				path: "a/b",
				id: "b",
				ref: "b",
				required: true,
				state: "ok",
				children: [
					{
						path: "a/b/c",
						id: "c",
						ref: "c",
						required: false,
						state: "ok",
						children: [],
					},
				],
			},
		]);
		assert.deepEqual(tree(g, "c", "neededBy"), [
			{
				path: "c/b",
				id: "b",
				ref: "b",
				required: false,
				state: "ok",
				children: [
					{
						path: "c/b/a",
						id: "a",
						ref: "a",
						required: true,
						state: "ok",
						children: [],
					},
				],
			},
		]);
		assert.deepEqual(tree(g, "c", "dependsOn"), []);
	});

	test("an endpoint under two parents is there twice, with two paths", () => {
		assert.deepEqual(lines(tree(DIAMOND, "top", "dependsOn")), [
			"top/left",
			"top/left/base",
			"top/right",
			"top/right/base",
		]);
	});

	test("ends where a node repeats an ancestor, the root included", () => {
		const g = graph("a b c", "a > b", "b > c", "c > b", "c ? a");
		assert.deepEqual(lines(tree(g, "a", "dependsOn")), [
			"a/b",
			"a/b/c",
			"a/b/c/b cycle",
			"a/b/c/a ? cycle",
		]);
		assert.deepEqual(lines(tree(graph("a", "a > a"), "a", "neededBy")), [
			"a/a cycle",
		]);
	});

	test("shows a target that is not in the catalog as it was written", () => {
		const g = graph("a", "a > https://x.example.com/");
		assert.deepEqual(tree(g, "a", "dependsOn"), [
			{
				path: "a/https://x.example.com/",
				id: null,
				ref: "https://x.example.com/",
				required: true,
				state: "unresolved",
				children: [],
			},
		]);
	});

	test("two edges to one endpoint are one node, required when either is", () => {
		const g = buildGraph({
			endpoints: [
				{ id: "a", url: null },
				{ id: "b", url: "https://b.example.com" },
			],
			edges: ["a ? b", "a > https://b.example.com/"].map(toEdge),
		});
		assert.equal(g.dependsOn("a").length, 2);
		assert.deepEqual(lines(tree(g, "a", "dependsOn")), ["a/b"]);
		assert.deepEqual(lines(tree(g, "b", "neededBy")), ["b/a"]);
	});

	test("goes maxDepth levels below the root, by default 20", () => {
		const ids = Array.from({ length: 30 }, (_, i) => `n${i}`);
		const g = graph(ids.join(" "), ...ids.slice(1).map((id, i) => `n${i} > ${id}`));
		assert.deepEqual(lines(tree(g, "n0", "dependsOn", 2)), ["n0/n1", "n0/n1/n2"]);
		assert.deepEqual(tree(g, "n0", "dependsOn", 0), []);
		assert.equal(lines(tree(g, "n0", "dependsOn")).length, 20);
	});
});

test("the graph can be bundled for the client: it imports urlKey and nothing else", () => {
	const imports = (file: string) => {
		const text = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
		// static, side-effect and dynamic imports, and re-exports
		const found = text.matchAll(/\b(?:from|import)\s*\(?\s*["'`]([^"'`\n]+)/g);
		return [...found].map((m) => m[1]);
	};
	assert.deepEqual(imports("graph.ts"), ["./url.ts"]);
	assert.deepEqual(imports("url.ts"), []);
	// the pattern does find imports where there are some
	assert.ok(imports("db/dependencies.ts").includes("@marianmeres/sqlkit"));
});
