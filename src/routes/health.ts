/**
 * rollcall's own health, in the shape it expects from the endpoints it watches.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { checkHealth } from "@marianmeres/sqlkit";
import type { AppContext } from "../context.ts";
import { VERSION } from "../version.ts";
import { register } from "./registry.ts";

export function registerHealthRoute(app: Demino, ctx: AppContext): void {
	const bootTime = new Date(ctx.now()).toISOString();
	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/health",
			needs: "none",
			summary: "Whether rollcall itself works, its version and when it started",
		},
		async (_req, _info, c) => {
			const { healthy, error } = await checkHealth(ctx.db);
			if (!healthy) {
				ctx.logger.error("the database does not answer", error);
				c.status = 503;
			}
			return { status: healthy ? "ok" : "error", version: VERSION, bootTime };
		},
	);
}
