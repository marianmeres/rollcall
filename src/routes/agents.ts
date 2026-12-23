/**
 * Managing the agents: who there is, a new one, and taking a token back.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import { type Agent, createAgent, listAgents, revokeAgent } from "../db/agents.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

export function registerAgentRoutes(app: Demino, ctx: AppContext): void {
	const { db } = ctx;

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/agents",
			needs: "read",
			summary:
				"Every agent with its access and when it was last seen, without tokens",
		},
		async () => ({ items: await listAgents(db) }),
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/agents",
			needs: "person",
			summary:
				"Creates an agent and answers with its token, which is shown only once",
			body: DEFAULT_BODY_LIMIT,
			sample: { body: { name: "deploy-bot", access: "write" } },
		},
		async (_req, _info, c) => {
			const { name, access } = c.locals.body as Pick<Agent, "name" | "access">;
			const created = await createAgent(db, ctx, actorOf(c), { name, access });
			c.status = 201;
			return created;
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/agents/[id]/revoke",
			needs: "person",
			summary: "Revokes an agent: its token stops working for good",
			sample: { params: { id: "019b5a3c-7d10-7c4e-9a51-3f2b8c6d7e80" } },
		},
		async (_req, _info, c) => ({
			agent: await revokeAgent(db, ctx, actorOf(c), c.params.id ?? ""),
		}),
	);
}
