/**
 * Setting an endpoint's metadata: the people's keys, and the agents'.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import { setMetadata } from "../db/metadata.ts";
import { conflict, invalid } from "../errors.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

interface MetadataBody {
	values?: Record<string, string | null>;
	/** A person says that they were told whose values these are. */
	confirm?: boolean;
}

export function registerMetadataRoutes(app: Demino, ctx: AppContext): void {
	const { db } = ctx;

	register(
		app,
		ctx,
		{
			method: "PUT",
			path: "/api/endpoints/[id]/meta",
			needs: "person",
			summary: "Sets keys of the people's metadata; null removes one",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				params: { id: "acme-demo-api" },
				body: { values: { region: "eu-1" } },
			},
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const values = valuesOf(c.locals.body as MetadataBody);
			return {
				changed: await setMetadata(db, ctx, actorOf(c), id, "people", values),
			};
		},
	);

	register(
		app,
		ctx,
		{
			method: "PUT",
			path: "/api/endpoints/[id]/agent-meta",
			needs: "write",
			summary:
				"Sets keys of the agents' metadata; null removes one. " +
				"Only a person has to send confirm",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				params: { id: "acme-demo-api" },
				body: { values: { runtime: "node 26" }, confirm: true },
			},
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const actor = actorOf(c);
			const body = c.locals.body as MetadataBody;
			const values = valuesOf(body);
			const isPerson = actor.kind === "user";
			if (isPerson && body.confirm !== true) {
				throw conflict(
					"confirm_required",
					"Agents maintain these values and may overwrite your change. Edit anyway?",
					{ field: "confirm" },
				);
			}
			// an agent that sends the flag has confirmed nothing
			const opts = { confirmed: isPerson };
			return {
				changed: await setMetadata(db, ctx, actor, id, "agents", values, opts),
			};
		},
	);
}

/** The keys to set. What is in them is checked by the write. */
function valuesOf({ values }: MetadataBody): Record<string, string | null> {
	if (values === undefined) {
		throw invalid("bad_value", 'The keys to set must be sent in "values"', {
			field: "values",
		});
	}
	return values;
}
