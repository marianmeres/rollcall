/**
 * What depends on what: the one answer to "what does this require" for health, freezes,
 * alerts and the UI.
 *
 * Pure functions over plain data. The client bundles this file, so it imports `urlKey` and
 * nothing else.
 *
 * Cycles can exist, and every walk ends on them.
 *
 * @module
 */

import { urlKey } from "./url.ts";

export interface GraphInput {
	endpoints: { id: string; url: string | null }[];
	edges: {
		from: string;
		/** An endpoint id or a URL. */
		to: string;
		required: boolean;
		source?: string;
		createdBy?: string;
	}[];
}

export interface ResolvedEdge {
	from: string;
	/** The target as the edge has it: an endpoint id or a URL. */
	ref: string;
	/** The id of the endpoint it means, or `null` when that is not in the catalog. */
	to: string | null;
	required: boolean;
	source?: string;
	createdBy?: string;
}

export interface Graph {
	/** The edges of the endpoint, unresolved and optional ones included. */
	dependsOn(id: string): ResolvedEdge[];
	/** The edges that point at the endpoint, optional ones included. */
	neededBy(id: string): ResolvedEdge[];
	/**
	 * Everything the endpoint requires, through any chain of required edges, nearest first.
	 * Never the endpoint itself.
	 */
	requires(id: string): Set<string>;
	/** Everything that requires the endpoint, the same way in the other direction. */
	requiredBy(id: string): Set<string>;
	/** Whether the endpoint's edges, required or optional, lead back to it. */
	inCycle(id: string): boolean;
	/** The edges whose target is not in the catalog. */
	unresolved(): ResolvedEdge[];
}

/**
 * Resolves the edges and makes them walkable in both directions.
 *
 * A target means the endpoint with that id, or else the one with the same URL (the first of
 * them, when there are more). An edge from an id that is not among the endpoints is left
 * out, so the graph names no id that the catalog does not have.
 */
export function buildGraph(input: GraphInput): Graph {
	const ids = new Set<string>();
	const idByUrl = new Map<string, string>();
	for (const { id, url } of input.endpoints) {
		ids.add(id);
		if (url === null) continue;
		const key = urlKey(url);
		if (!idByUrl.has(key)) idByUrl.set(key, id);
	}

	const edges: ResolvedEdge[] = [];
	for (const { from, to: ref, required, source, createdBy } of input.edges) {
		if (!ids.has(from)) continue;
		const to = ids.has(ref) ? ref : (idByUrl.get(urlKey(ref)) ?? null);
		edges.push({ from, ref, to, required, source, createdBy });
	}
	const byFrom = Map.groupBy(edges, (edge) => edge.from);
	const byTo = Map.groupBy(edges, (edge) => edge.to);

	const dependsOn = (id: string) => [...(byFrom.get(id) ?? [])];
	const neededBy = (id: string) => [...(byTo.get(id) ?? [])];

	return {
		dependsOn,
		neededBy,
		requires: (id) => others(id, (at) => dependsOn(at).filter(isRequired).map(toId)),
		requiredBy: (id) =>
			others(id, (at) => neededBy(at).filter(isRequired).map(fromId)),
		inCycle: (id) => reach(id, (at) => dependsOn(at).map(toId)).has(id),
		unresolved: () => edges.filter((edge) => edge.to === null),
	};
}

/** What a check found: `none` is an endpoint without one, `unknown` one with no result yet. */
export type OwnState = "up" | "down" | "unknown" | "none";

export type Health = "up" | "impaired" | "down" | "unknown" | "none";

/**
 * The health of every endpoint in `own`: its own state, and `impaired` for one that is up
 * while something it requires is down.
 *
 * An endpoint that is not in `own` counts as `none`. One that is `none` or `unknown` impairs
 * nothing by itself, but what it requires still does.
 *
 * `rootCauses` of a `down` or `impaired` endpoint are the down endpoints at the end of its
 * chains, itself among them when it is one. Down endpoints that require each other are all
 * root causes, unless something further on is down too.
 */
export function effectiveHealth(
	graph: Graph,
	own: Map<string, OwnState>,
): Map<string, { health: Health; rootCauses: string[] }> {
	const roots = new Set<string>();
	for (const [id, state] of own) {
		if (state !== "down") continue;
		// one that requires this one back is in a cycle with it, not further down the chain
		const requiredBy = graph.requiredBy(id);
		const further = [...graph.requires(id)].filter((other) => !requiredBy.has(other));
		if (!further.some((other) => own.get(other) === "down")) roots.add(id);
	}

	const out = new Map<string, { health: Health; rootCauses: string[] }>();
	for (const [id, state] of own) {
		if (state === "none" || state === "unknown") {
			out.set(id, { health: state, rootCauses: [] });
			continue;
		}
		// every chain that has a down endpoint ends in a root cause, so none means none is down
		const rootCauses = [id, ...graph.requires(id)].filter((at) => roots.has(at));
		const health = state === "up" && rootCauses.length > 0 ? "impaired" : state;
		out.set(id, { health, rootCauses });
	}
	return out;
}

/**
 * What a freeze of the listed endpoints covers: each of them and everything it requires.
 *
 * @returns for every covered id, the listed ids it is covered through. A listed one has
 *   itself there, next to any other listed one that requires it.
 */
export function protectedBy(graph: Graph, ids: string[]): Map<string, string[]> {
	const out = new Map<string, string[]>();
	for (const id of new Set(ids)) {
		for (const covered of [id, ...graph.requires(id)]) {
			const through = out.get(covered);
			if (through) through.push(id);
			else out.set(covered, [id]);
		}
	}
	return out;
}

/** One place in the tree. An endpoint reached in two ways has a node for each. */
export interface TreeNode {
	/** The ids from the root to this node, joined with `/`. No two nodes share one. */
	path: string;
	/** `null` when the target is not in the catalog. */
	id: string | null;
	/** The target as the edge has it. In the `neededBy` direction, the id. */
	ref: string;
	/** Whether the edge between this node and its parent is required. */
	required: boolean;
	/** `cycle` is a node that is among its own ancestors; the tree ends there. */
	state: "ok" | "cycle" | "unresolved";
	children: TreeNode[];
}

/**
 * The edges below one endpoint, required and optional, as a tree.
 *
 * @param maxDepth how many levels to go below the root. What is deeper is left out.
 * @returns the nodes right below the root. The root itself has no edge, so it is no node;
 *   its path is its id.
 */
export function tree(
	graph: Graph,
	root: string,
	direction: "dependsOn" | "neededBy",
	maxDepth = 20,
): TreeNode[] {
	const below = (parent: string, path: string, ancestors: string[]): TreeNode[] => {
		if (ancestors.length > maxDepth) return [];
		const nodes = new Map<string, TreeNode>();
		for (const edge of graph[direction](parent)) {
			const id = direction === "dependsOn" ? edge.to : edge.from;
			const ref = direction === "dependsOn" ? edge.ref : edge.from;
			const key = id ?? ref;
			// two edges can mean one endpoint, one by its id and one by its URL
			const same = nodes.get(key);
			if (same) {
				same.required ||= edge.required;
				continue;
			}
			const node: TreeNode = {
				path: `${path}/${key}`,
				id,
				ref,
				required: edge.required,
				state: "ok",
				children: [],
			};
			if (id === null) node.state = "unresolved";
			else if (ancestors.includes(id)) node.state = "cycle";
			else node.children = below(id, node.path, [...ancestors, id]);
			nodes.set(key, node);
		}
		return [...nodes.values()];
	};
	return below(root, root, [root]);
}

const isRequired = (edge: ResolvedEdge) => edge.required;

const toId = (edge: ResolvedEdge) => edge.to;

const fromId = (edge: ResolvedEdge) => edge.from;

type Next = (id: string) => (string | null)[];

/** Everything `next` leads to, nearest first. The start is in it when a way leads back. */
function reach(start: string, next: Next): Set<string> {
	const seen = new Set<string>();
	const queue = [start];
	// the queue grows while it is read
	for (const at of queue) {
		for (const id of next(at)) {
			if (id === null || seen.has(id)) continue;
			seen.add(id);
			queue.push(id);
		}
	}
	return seen;
}

/** The same, without the start. */
function others(start: string, next: Next): Set<string> {
	const found = reach(start, next);
	found.delete(start);
	return found;
}
