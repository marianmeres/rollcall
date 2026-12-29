/**
 * What the API answers, in the server's own types, so that the two cannot drift apart. Only
 * types come from there, and none of them is in the build.
 *
 * @module
 */

import type { Actor } from "../../../src/actor.ts";
import type { Agent } from "../../../src/db/agents.ts";
import type { AppliedCheck } from "../../../src/db/checks.ts";
import type { Freeze } from "../../../src/db/freezes.ts";
import type { LogEntry } from "../../../src/db/log.ts";
import type { CoveringFreeze } from "../../../src/freeze-state.ts";
import type { LogAction } from "../../../src/log-actions.ts";
import type { ResolvedLifecycleState, ResolvedOptions } from "../../../src/options.ts";
import type { Person } from "../../../src/people.ts";
import type { AdapterDescription } from "../../../src/probe/adapters.ts";
import type { AddedItem } from "../../../src/quick-add.ts";
import type { EndpointStats } from "../../../src/routes/endpoints.ts";
import type { CatalogCounts, CatalogItem } from "../../../src/view.ts";

/** The body of `PUT /api/endpoints/<id>/check`, and of a test. */
export type { NewCheck } from "../../../src/db/checks.ts";
/** The body of `PUT /api/endpoints/<id>`, and a link in it. */
export type { EndpointLink, EndpointPatch } from "../../../src/db/endpoints.ts";
/** The bodies of `POST /api/freezes` and of `PATCH /api/freezes/<id>`. */
export type { FreezePatch, NewFreeze } from "../../../src/db/freezes.ts";
/** `GET /api/log`. */
export type { LogPage } from "../../../src/db/log.ts";
export type { MetaValue } from "../../../src/db/metadata.ts";
export type { Frozen } from "../../../src/freeze-state.ts";
export type { Health } from "../../../src/graph.ts";
/** `POST /api/endpoints/<id>/check-now`. */
export type { RunOutcome } from "../../../src/probe/scheduler.ts";
export type { AdapterField } from "../../../src/probe/types.ts";
/** The body of `POST /api/endpoints`. */
export type { AddRequest } from "../../../src/quick-add.ts";
/** `GET /api/search`, and an endpoint in it. */
export type { EndpointHit, SearchResult } from "../../../src/search.ts";
export type { ResponseTime } from "../../../src/stats.ts";
/** `GET /api/export` and `POST /api/import`. */
export type { CatalogDocument, ImportReport } from "../../../src/transfer.ts";
export type {
	AdapterDescription,
	AddedItem,
	Agent,
	AppliedCheck,
	CatalogCounts,
	CatalogItem,
	CoveringFreeze,
	Freeze,
	LogEntry,
	Person,
};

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

/** `GET /api/freezes`. */
export interface FreezesAnswer {
	/** By their start, as the upcoming ones. */
	running: CoveringFreeze[];
	upcoming: CoveringFreeze[];
	/** Only the last ones, the one that ended last first. */
	past: Freeze[];
}

/** `GET /api/agents`. */
export interface AgentsAnswer {
	/** By name, also the revoked ones. */
	items: Agent[];
}

/** `POST /api/agents`. */
export interface NewAgentAnswer {
	agent: Agent;
	/** No other answer has it. */
	token: string;
}

/** `GET /api/adapters`. */
export interface AdaptersAnswer {
	/** The built-in ones first. */
	items: AdapterDescription[];
	/** What a timing is that a check leaves out. */
	defaults: Pick<AppliedCheck, "intervalSec" | "timeoutSec" | "downAfter">;
	/** Which addresses a check may reach. */
	targets: ResolvedOptions["probe"]["targets"];
}

/** `POST /api/endpoints/<id>/check/test`. */
export interface CheckTestAnswer {
	result: CheckTest;
}

/** What a check found that was run without being saved. */
export interface CheckTest {
	ok: boolean;
	status: number | null;
	elapsedMs: number;
	message: string | null;
	flags: string[];
	/** What it would put into the agents' metadata. */
	declared: Record<string, string>;
}

/** `GET /api/endpoints/<id>`. */
export interface EndpointAnswer extends CatalogItem {
	/** The ids of all that requires it, directly or through others. */
	breaks: string[];
	stats: EndpointStats;
	/** Newest first. */
	recentLog: LogEntry[];
}

/** `GET /api/boot`. The parts that can be missing are only for somebody who may use rollcall. */
export interface Boot {
	instanceName: string;
	/** `open` is an instance without a sign-in: everyone is the person `local`. */
	auth: "users" | "open";
	/** The page to sign in at, which takes the address to come back to. `null` when open. */
	loginUrl: string | null;
	logoutUrl: string | null;
	/** Who is signed in and may not use rollcall. */
	refused?: { name: string; email: string | null };
	actor?: Pick<Actor, "kind" | "name" | "access"> & {
		displayName: string | null;
		email: string | null;
	};
	/** Everyone who can be named. */
	people?: Person[];
	options?: {
		kinds: string[];
		lifecycleStates: ResolvedLifecycleState[];
		logActions: LogAction[];
		notesTemplate: string[];
		refreshSec: number;
		/** The themes to choose from. The first is the instance's own. */
		themes: string[];
		/** The name of the cookie that keeps the choice. */
		themeCookie: string;
		version: string;
	};
}
