/**
 * What deploy scripts call: whether an endpoint may be touched, and what they do to it.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import { guard, type NewScriptEvent, reportEvent } from "../script-events.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

const SAMPLE_ID = "acme-demo-api";

const SAMPLE_EVENT: NewScriptEvent = {
	type: "deploy",
	version: "2.4.1",
	commit: "a1b2c3d",
};

/** Without the first option the command succeeds on a 423, and the script goes on. */
const CURL = 'curl --fail-with-body -sS -H "Authorization: Bearer $ROLLCALL_TOKEN"';

const SAMPLE_URL = `$ROLLCALL_URL/api/endpoints/${SAMPLE_ID}`;

export function registerEventRoutes(app: Demino, ctx: AppContext): void {
	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/endpoints/[id]/guard",
			needs: "read",
			summary:
				"Asks whether an endpoint may be touched: 200 when it may, 423 with the " +
				"freezes when it is frozen",
			sample: { params: { id: SAMPLE_ID } },
			curl: `${CURL} "${SAMPLE_URL}/guard"`,
		},
		(_req, _info, c) => guard(ctx, c.params.id ?? ""),
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/endpoints/[id]/events",
			needs: "write",
			summary:
				"Reports a deploy or a shutdown before it, or a boot after it. On a frozen " +
				"endpoint the first two answer 423, unless override gives a reason",
			body: DEFAULT_BODY_LIMIT,
			sample: { params: { id: SAMPLE_ID }, body: SAMPLE_EVENT },
			curl:
				`${CURL} -H "Content-Type: application/json" ` +
				`-d '${JSON.stringify(SAMPLE_EVENT)}' "${SAMPLE_URL}/events"`,
		},
		(_req, _info, c) => {
			const event = c.locals.body as unknown as NewScriptEvent;
			return reportEvent(ctx, actorOf(c), c.params.id ?? "", event);
		},
	);
}
