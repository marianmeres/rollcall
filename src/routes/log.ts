/**
 * Reading the log. There is no route that changes or deletes a row, and there must not be.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import type { AppContext } from "../context.ts";
import { queryLog } from "../db/log.ts";
import { register } from "./registry.ts";

export function registerLogRoute(app: Demino, ctx: AppContext): void {
	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/log",
			needs: "read",
			summary:
				"The log, newest first: filter by actor, action (its start is enough), " +
				"endpoint and text (q); limit is the page size, and before takes the " +
				"nextBefore of the last page",
			sample: { query: "endpoint=acme-demo-api&action=endpoint.&limit=20" },
		},
		async (_req, _info, c) => {
			const query = c.url.searchParams;
			// one that is sent empty does not filter, the same as one that is not sent
			const param = (name: string) => query.get(name) || undefined;
			const limit = param("limit");
			return await queryLog(ctx.db, {
				actor: param("actor"),
				action: param("action"),
				endpoint: param("endpoint"),
				q: param("q"),
				before: param("before"),
				limit: limit === undefined ? undefined : Number(limit),
			});
		},
	);
}
