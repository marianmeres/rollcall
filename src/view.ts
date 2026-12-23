/**
 * The catalog as it is read: every endpoint with all that belongs to it, put together in
 * one place. Every route that shows endpoints builds on it, so what is added here appears
 * in all of them.
 *
 * @module
 */

import type { AppContext } from "./context.ts";
import { type AppliedCheck, applyDefaults, listChecks } from "./db/checks.ts";
import { listEdges } from "./db/dependencies.ts";
import { type Endpoint, listEndpoints } from "./db/endpoints.ts";
import { listFreezes } from "./db/freezes.ts";
import { type EndpointMetadata, listMetadata } from "./db/metadata.ts";
import { type Frozen, frozenNow, frozenState } from "./freeze-state.ts";
import { buildGraph, type Graph, type ResolvedEdge } from "./graph.ts";
import type { ResolvedUser } from "./options.ts";

export interface CatalogItem extends Endpoint, EndpointMetadata {
	/**
	 * The owner entries that are a person's login, as they are written, each with the
	 * person's display name, or the login when there is none.
	 */
	ownerLinks: Record<string, string>;
	dependsOn: ResolvedEdge[];
	neededBy: ResolvedEdge[];
	/** Whether its dependencies, required or optional, lead back to it. */
	inCycle: boolean;
	/** How it is checked, or `null` when it is not monitored. */
	check: AppliedCheck | null;
	/** Until when it is frozen and by which freezes, or `null` when it is not. */
	frozen: Frozen | null;
	flags: {
		/** No lifecycle is set. */
		notTriaged: boolean;
		/** Both owner lists are empty. */
		noOwner: boolean;
	};
}

export interface CatalogView {
	/** Every endpoint, by id. */
	items: CatalogItem[];
	graph: Graph;
}

/** Reads the whole catalog. It is small, so nothing is cached between two calls. */
export async function buildView({
	db,
	options,
	now,
}: Pick<AppContext, "db" | "options" | "now">): Promise<CatalogView> {
	const endpoints = await listEndpoints(db);
	const metadata = await listMetadata(db);
	const checks = await listChecks(db);
	const graph = buildGraph({ endpoints, edges: await listEdges(db) });
	const at = new Date(now()).toISOString();
	const frozen = frozenNow(await listFreezes(db), graph, at);

	const items = endpoints.map((endpoint): CatalogItem => {
		const { id, lifecycle, appOwners, deployOwners } = endpoint;
		const { meta, agentMeta } = metadata.get(id) ?? { meta: {}, agentMeta: {} };
		const owners = [...appOwners, ...deployOwners];
		const check = checks.get(id);
		return {
			...endpoint,
			meta,
			agentMeta,
			ownerLinks: linkOwners(owners, options.users),
			dependsOn: graph.dependsOn(id),
			neededBy: graph.neededBy(id),
			inCycle: graph.inCycle(id),
			check: check ? applyDefaults(check, options.probe) : null,
			frozen: frozenState(frozen.get(id)),
			flags: { notTriaged: lifecycle === null, noOwner: owners.length === 0 },
		};
	});
	return { items, graph };
}

/** A login is kept in lower case, and an owner entry as it was written. */
function linkOwners(owners: string[], users: ResolvedUser[]): Record<string, string> {
	const links: [string, string][] = [];
	for (const owner of owners) {
		const user = users.find(({ login }) => login === owner.toLowerCase());
		if (user) links.push([owner, user.name ?? user.login]);
	}
	return Object.fromEntries(links);
}
