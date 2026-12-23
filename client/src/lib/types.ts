/**
 * What the API answers, in the server's own types, so that the two cannot drift apart. Only
 * types come from there, and none of them is in the build.
 *
 * @module
 */

import type { Actor } from "../../../src/actor.ts";
import type { LogEntry } from "../../../src/db/log.ts";
import type { LogAction } from "../../../src/log-actions.ts";
import type { ResolvedLifecycleState } from "../../../src/options.ts";
import type { AddedItem } from "../../../src/quick-add.ts";
import type { EndpointStats } from "../../../src/routes/endpoints.ts";
import type { CatalogCounts, CatalogItem } from "../../../src/view.ts";

/** The body of `PUT /api/endpoints/<id>`, and a link in it. */
export type { EndpointLink, EndpointPatch } from "../../../src/db/endpoints.ts";
export type { MetaValue } from "../../../src/db/metadata.ts";
export type { Frozen } from "../../../src/freeze-state.ts";
export type { Health } from "../../../src/graph.ts";
/** `POST /api/endpoints/<id>/check-now`. */
export type { RunOutcome } from "../../../src/probe/scheduler.ts";
/** The body of `POST /api/endpoints`. */
export type { AddRequest } from "../../../src/quick-add.ts";
export type { ResponseTime } from "../../../src/stats.ts";
export type { AddedItem, CatalogCounts, CatalogItem };

/** `GET /api/endpoints`. */
export interface CatalogAnswer {
	items: CatalogItem[];
	counts: CatalogCounts;
	generatedAt: string;
}

/** `POST /api/endpoints`. */
export interface AddAnswer {
	/** One for each item of the request, in their order. */
	items: AddedItem[];
}

/** `GET /api/tags`. */
export interface TagsAnswer {
	/** The most used first. */
	items: { tag: string; count: number }[];
}

/** `GET /api/endpoints/<id>`. */
export interface EndpointAnswer extends CatalogItem {
	/** The ids of all that requires it, directly or through others. */
	breaks: string[];
	stats: EndpointStats;
	/** Newest first. */
	recentLog: LogEntry[];
}

/** `GET /api/boot`. All but the first two is only for somebody who is signed in. */
export interface Boot {
	instanceName: string;
	/** `open` is an instance without people: everyone is the person `local`. */
	auth: "users" | "open";
	actor?: Pick<Actor, "kind" | "name" | "access"> & { displayName: string | null };
	/** Everyone who can sign in. */
	people?: { login: string; displayName: string | null }[];
	options?: {
		kinds: string[];
		lifecycleStates: ResolvedLifecycleState[];
		logActions: LogAction[];
		notesTemplate: string[];
		refreshSec: number;
		version: string;
	};
}
