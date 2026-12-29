/**
 * The catalog's endpoints: reading them, and creating, changing and deleting them.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import {
	deleteEndpoint,
	type EndpointPatch,
	listTags,
	unknownEndpoint,
	upsertEndpoint,
} from "../db/endpoints.ts";
import { queryLog } from "../db/log.ts";
import { changesAfter, newestChanges, type PastChange, samplesAfter } from "../health.ts";
import { type AddRequest, addEndpoints } from "../quick-add.ts";
import { DAY_MS, type ResponseTime, responseTimes, uptime } from "../stats.ts";
import { buildView } from "../view.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

/** One endpoint can bring long notes. */
const ENDPOINT_BODY_LIMIT = 256 * 1024;

/** How many log rows are shown with an endpoint. */
const RECENT_LOG_ROWS = 20;

/** How many changes of state are shown with an endpoint. */
const RECENT_CHANGES = 20;

export function registerEndpointRoutes(app: Demino, ctx: AppContext): void {
	const { db, now } = ctx;

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/endpoints",
			needs: "read",
			summary:
				"Every endpoint with its fields, metadata, dependencies, check, health, " +
				"flags and whether it is frozen, and how many are down, impaired, frozen " +
				"or lack something",
		},
		async () => {
			const { items, counts } = await buildView(ctx);
			return { items, counts, generatedAt: new Date(now()).toISOString() };
		},
	);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/endpoints/[id]",
			needs: "read",
			summary:
				"One endpoint, with what breaks without it, its uptime (0 to 1) and " +
				"response times, and its newest state changes and log rows",
			sample: { params: { id: "acme-demo-api" } },
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const { items, graph } = await buildView(ctx);
			const item = items.find((item) => item.id === id);
			if (!item) throw unknownEndpoint(id);
			const log = await queryLog(db, { endpoint: id, limit: RECENT_LOG_ROWS });
			return {
				...item,
				breaks: [...graph.requiredBy(id)],
				stats: await readStats(ctx, id),
				recentLog: log.items,
			};
		},
	);

	register(
		app,
		ctx,
		{
			method: "PUT",
			path: "/api/endpoints/[id]",
			needs: "write",
			summary:
				"Creates an endpoint or changes it: only the fields sent change, null clears " +
				"one. A new one with a URL gets a plain http check",
			body: ENDPOINT_BODY_LIMIT,
			sample: {
				params: { id: "acme-demo-api" },
				body: {
					name: "Acme demo API",
					url: "https://api.acme.example/v2",
					kind: "api",
					lifecycle: "live",
					tags: ["demo"],
					deployOwners: ["ops@acme.example"],
				},
			},
		},
		async (_req, _info, c) => {
			const patch = c.locals.body as EndpointPatch;
			const id = c.params.id ?? "";
			const written = await upsertEndpoint(db, ctx, actorOf(c), id, patch);
			if (written.created) c.status = 201;
			return written;
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/endpoints",
			needs: "write",
			summary:
				"Creates several endpoints from lines or fields, and reports on each one; " +
				"with dryRun it only reports",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				body: {
					items: [
						{ line: "https://www.acme.example/shop" },
						{ line: "Billing worker" },
					],
					defaults: { folder: "acme" },
				},
			},
		},
		async (_req, _info, c) => {
			const request = c.locals.body as AddRequest;
			return { items: await addEndpoints(db, ctx, actorOf(c), request) };
		},
	);

	register(
		app,
		ctx,
		{
			method: "DELETE",
			path: "/api/endpoints/[id]",
			needs: "person",
			summary:
				"Deletes an endpoint with its check, its metadata and its own " +
				"dependencies, and takes it out of every freeze",
			sample: { params: { id: "acme-demo-api" } },
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const deleted = await deleteEndpoint(db, ctx, actorOf(c), id);
			if (!deleted) throw unknownEndpoint(id);
			return { deleted };
		},
	);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/tags",
			needs: "read",
			summary: "Every tag in use with the number of endpoints that have it",
		},
		async () => ({ items: await listTags(db) }),
	);
}

export interface EndpointStats {
	/** The share of the last 24 hours, 7 days and 30 days it was up, or `null`. */
	uptime: Record<"day" | "week" | "month", number | null>;
	/** Of the last 24 hours, oldest first. */
	responseTimes: ResponseTime[];
	/** Newest first. */
	changes: PastChange[];
}

async function readStats(
	{ db, now }: Pick<AppContext, "db" | "now">,
	id: string,
): Promise<EndpointStats> {
	const to = now();
	const newest = await newestChanges(db, id, RECENT_CHANGES);
	const month = await changesAfter(db, id, to - 30 * DAY_MS);
	const stateAtStart = month[0]?.from ?? newest[0]?.to ?? "unknown";
	const lastDays = (days: number) =>
		uptime(month, stateAtStart, to - days * DAY_MS, to);
	return {
		uptime: { day: lastDays(1), week: lastDays(7), month: lastDays(30) },
		responseTimes: responseTimes(await samplesAfter(db, id, to - DAY_MS), to),
		changes: newest,
	};
}
