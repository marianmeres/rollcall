/**
 * What an endpoint depends on: the whole list at once, or one edge.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import {
	type DeclaredDependency,
	declareDependencies,
	putDependency,
	removeDependency,
} from "../db/dependencies.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

export function registerDependencyRoutes(app: Demino, ctx: AppContext): void {
	const { db } = ctx;

	register(
		app,
		ctx,
		{
			method: "PUT",
			path: "/api/endpoints/[id]/dependencies",
			needs: "write",
			summary:
				"Declares the whole list of dependencies: an agent's list replaces what " +
				"agents added, a person's what people added",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				params: { id: "acme-demo-api" },
				body: {
					dependencies: [
						{ to: "acme-db" },
						{ to: "https://cache.acme.example", required: false },
					],
				},
			},
		},
		async (_req, _info, c) => {
			const { dependencies } = c.locals.body as {
				dependencies: DeclaredDependency[];
			};
			const id = c.params.id ?? "";
			return await declareDependencies(db, ctx, actorOf(c), id, dependencies);
		},
	);

	register(
		app,
		ctx,
		{
			method: "PUT",
			path: "/api/endpoints/[id]/dependencies/[to]",
			needs: "write",
			summary:
				"Adds one dependency or changes whether it is required; " +
				"the target is an id or a URL, URL-encoded",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				params: { id: "acme-demo-api", to: "https://mail.acme.example" },
				body: { required: false },
			},
		},
		async (_req, _info, c) => {
			const { required } = c.locals.body as { required?: boolean };
			const { id = "", to = "" } = c.params;
			return { edge: await putDependency(db, ctx, actorOf(c), id, to, required) };
		},
	);

	register(
		app,
		ctx,
		{
			method: "DELETE",
			path: "/api/endpoints/[id]/dependencies/[to]",
			needs: "write",
			summary: "Removes one dependency, whoever added it",
			sample: { params: { id: "acme-demo-api", to: "acme-db" } },
		},
		async (_req, _info, c) => {
			const { id = "", to = "" } = c.params;
			return { removed: await removeDependency(db, ctx, actorOf(c), id, to) };
		},
	);
}
