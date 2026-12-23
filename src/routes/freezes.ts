/**
 * The freezes: reading them, and creating, changing and ending one.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import {
	createFreeze,
	endFreeze,
	type Freeze,
	type FreezePatch,
	listFreezes,
	type NewFreeze,
	updateFreeze,
} from "../db/freezes.ts";
import { phase } from "../freeze-state.ts";
import { protectedBy } from "../graph.ts";
import { buildView } from "../view.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

/** How many past freezes are shown. */
const PAST_FREEZES = 50;

const SAMPLE_ID = "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20";

export function registerFreezeRoutes(app: Demino, ctx: AppContext): void {
	const { db, now } = ctx;

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/freezes",
			needs: "read",
			summary:
				"The running and upcoming freezes, each with what it protects through " +
				"dependencies, and the newest past ones",
		},
		async () => {
			const { graph } = await buildView(ctx);
			const at = new Date(now()).toISOString();
			const freezes = Map.groupBy(await listFreezes(db), (f) => phase(f, at));
			const withProtects = (freeze: Freeze) => {
				const covered = [...protectedBy(graph, freeze.endpoints).keys()];
				const protects = covered.filter((id) => !freeze.endpoints.includes(id));
				return { ...freeze, protects };
			};
			return {
				running: (freezes.get("running") ?? []).map(withProtects),
				upcoming: (freezes.get("upcoming") ?? []).map(withProtects),
				past: (freezes.get("past") ?? [])
					.sort((a, b) => endOf(b) - endOf(a))
					.slice(0, PAST_FREEZES),
			};
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/freezes",
			needs: "write",
			summary:
				"Freezes endpoints and everything they require until a moment; " +
				"without from it starts now",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				body: {
					endpoints: ["acme-demo-api"],
					from: "2030-05-14T08:00:00+02:00",
					to: "2030-05-14T17:00:00+02:00",
					forWhom: "Jana (sales)",
					reason: "client demo",
				},
			},
		},
		async (_req, _info, c) => {
			const input = c.locals.body as unknown as NewFreeze;
			const freeze = await createFreeze(db, ctx, actorOf(c), input);
			c.status = 201;
			return { freeze };
		},
	);

	register(
		app,
		ctx,
		{
			method: "PATCH",
			path: "/api/freezes/[id]",
			needs: "write",
			summary:
				"Changes a freeze: only the fields sent change. An earlier end, a later " +
				"start and an endpoint fewer need a person",
			body: DEFAULT_BODY_LIMIT,
			sample: {
				params: { id: SAMPLE_ID },
				body: { to: "2030-05-14T19:00:00+02:00" },
			},
		},
		async (_req, _info, c) => {
			const patch = c.locals.body as FreezePatch;
			const id = c.params.id ?? "";
			return { freeze: await updateFreeze(db, ctx, actorOf(c), id, patch) };
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/freezes/[id]/end",
			needs: "person",
			summary: "Ends a freeze now, or cancels one that has not started",
			sample: { params: { id: SAMPLE_ID } },
		},
		async (_req, _info, c) => ({
			freeze: await endFreeze(db, ctx, actorOf(c), c.params.id ?? ""),
		}),
	);
}

/** When a past freeze stopped protecting. */
const endOf = ({ endedAt, to }: Freeze): number => Date.parse(endedAt ?? to);
