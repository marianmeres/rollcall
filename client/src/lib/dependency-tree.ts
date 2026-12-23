/**
 * What the dependencies screen shows as a tree: which endpoints it starts from, and the rows
 * below them. The drawing has the same endpoints, each of them once.
 *
 * @module
 */

import { type Graph, type TreeNode, tree } from "./graph.ts";

/** What is below an endpoint: what it depends on, or what it is needed by. */
export type Direction = "dependsOn" | "neededBy";

/**
 * One place in the tree, as the `Tree` of the UI library takes it. An endpoint has a row for
 * each way that leads to it, so the id of a row is its path.
 */
export interface DependencyRow {
	id: string;
	value: TreeNode;
	children: DependencyRow[];
}

/** The endpoints as rows, each with all that is below it. */
export function rowsOf(
	graph: Graph,
	starts: readonly string[],
	direction: Direction,
): DependencyRow[] {
	const toRow = (node: TreeNode): DependencyRow => ({
		id: node.path,
		value: node,
		children: node.children.map(toRow),
	});
	return starts.map((id) =>
		toRow({
			path: id,
			id,
			ref: id,
			// there is no edge that leads to it
			required: false,
			state: "ok",
			children: tree(graph, id, direction),
		}),
	);
}

/**
 * Where to start so that every endpoint is in the tree: from those that nothing depends on,
 * or, in the other direction, from those that depend on nothing.
 *
 * On a cycle there is none of them. When nothing else leads to it, the first of its endpoints
 * stands for it.
 *
 * @param ids every endpoint. The answer has their order.
 */
export function startsOf(
	graph: Graph,
	ids: readonly string[],
	direction: Direction,
): string[] {
	const opposite = direction === "dependsOn" ? "neededBy" : "dependsOn";
	return ids.filter((id) => {
		const above = reachedFrom(graph, id, opposite);
		if (ids.find((other) => above.has(other)) !== id) return false;
		const below = reachedFrom(graph, id, direction);
		// what is above it can only be on a cycle with it
		return [...above].every((other) => below.has(other));
	});
}

/**
 * What the tree from these endpoints has in it, each once: the ids, and in their place the
 * references to what is not in the catalog.
 */
export function shownFrom(
	graph: Graph,
	starts: readonly string[],
	direction: Direction,
): string[] {
	const ids = new Set(starts.flatMap((id) => [...reachedFrom(graph, id, direction)]));
	if (direction === "neededBy") return [...ids];
	const missing = [...ids]
		.flatMap((id) => graph.dependsOn(id))
		.filter(({ to }) => to === null);
	return [...ids, ...new Set(missing.map(({ ref }) => ref))];
}

/** The endpoint and all that is below it, through required and optional edges. */
function reachedFrom(graph: Graph, start: string, direction: Direction): Set<string> {
	const reached = new Set([start]);
	// the set grows while it is read
	for (const at of reached) {
		for (const { from, to } of graph[direction](at)) {
			const next = direction === "dependsOn" ? to : from;
			if (next !== null) reached.add(next);
		}
	}
	return reached;
}
