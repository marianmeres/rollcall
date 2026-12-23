/**
 * The catalog as one document: reading it, and applying one.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import { appendLog } from "../db/log.ts";
import { invalid } from "../errors.ts";
import { exportCatalog, importCatalog } from "../transfer.ts";
import { register } from "./registry.ts";

/** A whole catalog, with all its notes. */
const IMPORT_BODY_LIMIT = 5 * 1024 * 1024;

export function registerTransferRoutes(app: Demino, ctx: AppContext): void {
	const { db, now } = ctx;

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/export",
			needs: "read",
			summary:
				"The catalog as one JSON document: every endpoint with its metadata, check " +
				"and dependencies, and the running and upcoming freezes. This read is logged",
		},
		async (_req, _info, c) => {
			const document = await exportCatalog(ctx);
			const { endpoints, freezes } = document;
			await appendLog(db, now, actorOf(c), {
				action: "transfer.export",
				summary:
					`Exported the catalog: endpoints ${endpoints.length}, ` +
					`freezes ${freezes.length}`,
				data: { endpoints: endpoints.length, freezes: freezes.length },
			});
			return document;
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/import",
			needs: "person",
			summary:
				"Applies an exported document: creates and changes by id, and never deletes. " +
				"When a part cannot be used, nothing is applied, and problems says which. " +
				"With dryRun it only reports",
			body: IMPORT_BODY_LIMIT,
			sample: {
				body: {
					document: {
						rollcall: { format: 1 },
						endpoints: [
							{
								id: "acme-demo-api",
								name: "Acme demo API",
								lifecycle: "live",
								meta: { region: "eu-1" },
								dependsOn: [{ to: "acme-db", required: true }],
							},
						],
					},
					dryRun: false,
				},
			},
		},
		async (_req, _info, c) => {
			const { document, dryRun, ...others } = c.locals.body as {
				document?: unknown;
				dryRun?: boolean;
			};
			// a dry run that is misspelled must not become a real one
			const [field] = Object.keys(others);
			if (field !== undefined) {
				const allowed = ["document", "dryRun"];
				throw invalid(
					"unknown_field",
					`${field} is not one of the fields: ${allowed.join(", ")}`,
					{ field, allowed },
				);
			}
			return await importCatalog(ctx, actorOf(c), document, { dryRun });
		},
	);
}
