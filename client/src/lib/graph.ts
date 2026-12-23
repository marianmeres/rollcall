/**
 * The dependencies as a graph, in the server's own code, so that what the page says a freeze
 * protects is what the server protects.
 *
 * With `src/url.ts`, which it imports, it is all of the server that is in the build.
 *
 * @module
 */

import { buildGraph, type Graph } from "../../../src/graph.ts";
import type { CatalogItem } from "./types.ts";

export * from "../../../src/graph.ts";

/** The graph of the catalog. */
export function graphOf(
	items: readonly Pick<CatalogItem, "id" | "url" | "dependsOn">[],
): Graph {
	return buildGraph({
		endpoints: [...items],
		edges: items.flatMap(({ dependsOn }) =>
			dependsOn.map(({ from, ref, required }) => ({ from, to: ref, required })),
		),
	});
}
