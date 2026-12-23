/**
 * The one search of the API, which the search box of the UI uses too.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import type { AppContext } from "../context.ts";
import { register } from "./registry.ts";

export function registerSearchRoute(app: Demino, ctx: AppContext): void {
	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/search",
			needs: "read",
			summary:
				"Searches the endpoints, the running and upcoming freezes, the agents and " +
				"the log for all words of q; a word may be only its beginning, and may have " +
				"a typo when nothing else matches. The log is searched for q as it is " +
				"written. limit is the most hits in each group",
			sample: { query: "q=acme+demo&limit=10" },
		},
		async (_req, _info, c) => {
			const query = c.url.searchParams;
			const limit = query.get("limit") || undefined;
			return await ctx.search.search(
				query.get("q") ?? "",
				limit === undefined ? undefined : Number(limit),
			);
		},
	);
}
