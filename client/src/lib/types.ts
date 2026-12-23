/**
 * What the API answers, in the server's own types, so that the two cannot drift apart. Only
 * types come from there, and none of them is in the build.
 *
 * @module
 */

import type { Actor } from "../../../src/actor.ts";
import type { LogAction } from "../../../src/log-actions.ts";
import type { ResolvedLifecycleState } from "../../../src/options.ts";
import type { CatalogCounts, CatalogItem } from "../../../src/view.ts";

export type { Frozen } from "../../../src/freeze-state.ts";
export type { Health } from "../../../src/graph.ts";
export type { CatalogCounts, CatalogItem };

/** `GET /api/endpoints`. */
export interface CatalogAnswer {
	items: CatalogItem[];
	counts: CatalogCounts;
	generatedAt: string;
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
