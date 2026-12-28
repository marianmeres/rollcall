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
import {
	buildGraph,
	effectiveHealth,
	type Graph,
	type Health,
	type OwnState,
	type ResolvedEdge,
} from "./graph.ts";
import { listCheckStates, ownStates, type Sample } from "./health.ts";
import { listPeople, type Person } from "./people.ts";

export interface ItemHealth {
	/** Its own state, or `impaired` when it is up and something it requires is down. */
	state: Health;
	/** What its own check says. `none` is an endpoint without one. */
	own: OwnState;
	/** Since when it is in its own state. `null` without a check, or when that is brand new. */
	since: string | null;
	/**
	 * Why it is down or impaired: the down endpoints at the end of the chain, itself among
	 * them when it is one. Empty in any other state.
	 */
	rootCauses: string[];
	/** The newest result of its check, or `null` before the first one. */
	last: Sample | null;
	/** What that result flagged, such as `id_mismatch`. */
	flags: string[];
}

export interface CatalogItem extends Endpoint, EndpointMetadata {
	/**
	 * The owner entries that are a person's address, as they are written, each with the
	 * person's name.
	 */
	ownerLinks: Record<string, string>;
	dependsOn: ResolvedEdge[];
	neededBy: ResolvedEdge[];
	/** Whether its dependencies, required or optional, lead back to it. */
	inCycle: boolean;
	/** How it is checked, or `null` when it is not monitored. */
	check: AppliedCheck | null;
	health: ItemHealth;
	/** Until when it is frozen and by which freezes, or `null` when it is not. */
	frozen: Frozen | null;
	flags: {
		/** It is up, and its lifecycle state says that it should not be. */
		zombie: boolean;
		/** No lifecycle is set. */
		notTriaged: boolean;
		/** Both owner lists are empty. */
		noOwner: boolean;
	};
}

/** How many endpoints there are, and how many of them ask for attention, by what for. */
export interface CatalogCounts {
	/** By `health.state`, so an endpoint is in one of the two at most. */
	down: number;
	impaired: number;
	zombie: number;
	notTriaged: number;
	noOwner: number;
	frozen: number;
	total: number;
}

export interface CatalogView {
	/** Every endpoint, by id. */
	items: CatalogItem[];
	counts: CatalogCounts;
	graph: Graph;
	/** Whose names are behind the ids. */
	people: Person[];
}

/** Reads the whole catalog. It is small, so nothing is cached between two calls. */
export async function buildView({
	db,
	options,
	now,
}: Pick<AppContext, "db" | "options" | "now">): Promise<CatalogView> {
	// not in the transaction, which would wait for a file
	const people = await listPeople({ db, options });
	// from one moment, so that no endpoint is shown up with the result that took it down
	const { endpoints, edges, metadata, checks, own, states, freezes } =
		await db.transaction(
			async (tx) => ({
				endpoints: await listEndpoints(tx),
				edges: await listEdges(tx),
				metadata: await listMetadata(tx),
				checks: await listChecks(tx),
				own: await ownStates(tx),
				states: await listCheckStates(tx),
				freezes: await listFreezes(tx),
			}),
			{ readOnly: true },
		);
	const graph = buildGraph({ endpoints, edges });
	const effective = effectiveHealth(graph, own);
	const zombieStates = new Set(
		options.lifecycleStates.filter((s) => s.zombieWhenUp).map((s) => s.name),
	);
	const at = new Date(now()).toISOString();
	const frozen = frozenNow(freezes, graph, at);

	const items = endpoints.map((endpoint): CatalogItem => {
		const { id, lifecycle, appOwners, deployOwners } = endpoint;
		const { meta, agentMeta } = metadata.get(id) ?? { meta: {}, agentMeta: {} };
		const owners = [...appOwners, ...deployOwners];
		const check = checks.get(id);
		const ownState = own.get(id) ?? "none";
		const { health, rootCauses } = effective.get(id) ?? {
			health: ownState,
			rootCauses: [],
		};
		const known = states.get(id);
		return {
			...endpoint,
			meta,
			agentMeta,
			ownerLinks: linkOwners(owners, people),
			dependsOn: graph.dependsOn(id),
			neededBy: graph.neededBy(id),
			inCycle: graph.inCycle(id),
			check: check ? applyDefaults(check, options.probe) : null,
			health: {
				state: health,
				own: ownState,
				since: known?.since ?? null,
				rootCauses,
				last: known?.last ?? null,
				flags: known?.flags ?? [],
			},
			frozen: frozenState(frozen.get(id)),
			flags: {
				zombie:
					ownState === "up" &&
					lifecycle !== null &&
					zombieStates.has(lifecycle),
				notTriaged: lifecycle === null,
				noOwner: owners.length === 0,
			},
		};
	});
	return { items, counts: countItems(items), graph, people };
}

function countItems(items: CatalogItem[]): CatalogCounts {
	const count = (has: (item: CatalogItem) => boolean) => items.filter(has).length;
	return {
		down: count(({ health }) => health.state === "down"),
		impaired: count(({ health }) => health.state === "impaired"),
		zombie: count(({ flags }) => flags.zombie),
		notTriaged: count(({ flags }) => flags.notTriaged),
		noOwner: count(({ flags }) => flags.noOwner),
		frozen: count(({ frozen }) => frozen !== null),
		total: items.length,
	};
}

/**
 * An address is kept in lower case, and an owner entry as it was written. Who is not there any
 * more is no link: the address may be somebody else's by now, or nobody's.
 */
function linkOwners(owners: string[], people: Person[]): Record<string, string> {
	const links: [string, string][] = [];
	for (const owner of owners) {
		const address = owner.toLowerCase();
		const person = people.find((one) => one.current && one.email === address);
		if (person) links.push([owner, person.name]);
	}
	return Object.fromEntries(links);
}
