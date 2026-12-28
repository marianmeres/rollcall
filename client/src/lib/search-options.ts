/**
 * What the search box lists for an answer of the search: a line of text for each hit, and
 * where it leads.
 *
 * @module
 */

import { withQuery } from "./routes.ts";
import type { EndpointHit, Freeze, LogEntry, SearchResult } from "./types.ts";

export interface SearchOption {
	/** No two of a list have the same. */
	id: string;
	label: string;
	/** The heading that it is under. */
	optgroup: "Endpoints" | "Freezes" | "Agents" | "Log";
	href: string;
}

/** Group by group, each in the order of the answer. */
export function optionsOf({
	endpoints,
	freezes,
	agents,
	log,
}: Omit<SearchResult, "q">): SearchOption[] {
	return [
		...endpoints.map((hit) => ({
			id: `endpoint:${hit.id}`,
			label: endpointLabel(hit, endpoints),
			optgroup: "Endpoints" as const,
			href: `#/endpoints/${hit.id}`,
		})),
		...freezes.map((freeze) => ({
			id: `freeze:${freeze.id}`,
			label: freezeLabel(freeze),
			optgroup: "Freezes" as const,
			href: "#/freezes",
		})),
		...agents.map(({ id, name }) => ({
			id: `agent:${id}`,
			label: name,
			optgroup: "Agents" as const,
			href: "#/agents",
		})),
		...log.map((entry) => ({
			id: `log:${entry.id}`,
			label: logLabel(entry),
			optgroup: "Log" as const,
			href: withQuery("#/log", { q: entry.summary }),
		})),
	];
}

/** Nothing stops two endpoints from having one name, and then the id tells them apart. */
function endpointLabel({ id, name }: EndpointHit, all: EndpointHit[]): string {
	if (!name) return id;
	const isShared = all.some((other) => other.id !== id && other.name === name);
	return isShared ? `${name} (${id})` : name;
}

function freezeLabel({ endpoints, forWhom }: Freeze): string {
	const what = endpoints.join(", ") || "no endpoint";
	return forWhom ? `${what}, for ${forWhom}` : what;
}

/** The action as it is written in the log, because that is what the search looks at. */
function logLabel({ actorName, action, summary }: LogEntry): string {
	return `${actorName} ${action}: ${summary}`;
}
