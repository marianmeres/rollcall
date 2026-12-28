/**
 * The route manifest. A route is added to the app only through `register`, with the access
 * it needs, so a route without a rule cannot exist. Tests walk the manifest and check the
 * rules for every route in it. Only the client's files are outside it (client-assets.ts):
 * anyone may have them.
 *
 * @module
 */

import { type Demino, type DeminoHandler, withMeta } from "@marianmeres/demino";
import { requires, routeMeta } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import { jsonBody } from "./body.ts";

/** Who may call a route: anyone, any actor, one with write access, or only a person. */
export type Needs = "none" | "read" | "write" | "person";

export interface RouteDef {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	/** Below the mount path: `/api/endpoints/[id]`. */
	path: string;
	needs: Needs;
	/** Set when anyone may call it, and the answer depends on who it is. */
	tellsCaller?: true;
	/** One line that says what the route does. */
	summary: string;
	/** Set when the route takes a JSON object: the most bytes it may have. */
	body?: number;
	/** A request that works. Required when the path has a parameter. */
	sample?: { params?: Record<string, string>; query?: string; body?: unknown };
	/**
	 * The command the guide shows, when one made from the sample alone would not do. The
	 * address in it is `$ROLLCALL_URL` and the token `$ROLLCALL_TOKEN`.
	 */
	curl?: string;
	/** `false` on a route that changes something and logs nothing. Say why beside it. */
	logs?: false;
}

/** Adds a route to the app and to the manifest, behind its access guard. */
export function register(
	app: Demino,
	ctx: AppContext,
	def: RouteDef,
	handler: DeminoHandler,
): void {
	const before = [requires(def.needs)];
	if (def.body !== undefined) before.push(jsonBody(def.body));

	const add = {
		GET: app.get,
		POST: app.post,
		PUT: app.put,
		PATCH: app.patch,
		DELETE: app.delete,
	}[def.method];
	add(def.path, before, withMeta(routeMeta(def), handler));
	ctx.routes.push(def);
}
