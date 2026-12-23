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
import { type AddRequest, addEndpoints } from "../quick-add.ts";
import { buildView } from "../view.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

/** One endpoint can bring long notes. */
const ENDPOINT_BODY_LIMIT = 256 * 1024;

/** How many log rows are shown with an endpoint. */
const RECENT_LOG_ROWS = 20;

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
				"Every endpoint with its fields, metadata, dependencies, check, flags and " +
				"whether it is frozen",
		},
		async () => ({
			items: (await buildView(ctx)).items,
			generatedAt: new Date(now()).toISOString(),
		}),
	);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/endpoints/[id]",
			needs: "read",
			summary: "One endpoint, with what breaks without it and its newest log rows",
			sample: { params: { id: "acme-demo-api" } },
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const { items, graph } = await buildView(ctx);
			const item = items.find((item) => item.id === id);
			if (!item) throw unknownEndpoint(id);
			const log = await queryLog(db, { endpoint: id, limit: RECENT_LOG_ROWS });
			return { ...item, breaks: [...graph.requiredBy(id)], recentLog: log.items };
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
					defaults: { group: "acme" },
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
