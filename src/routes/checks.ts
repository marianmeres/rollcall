/**
 * How an endpoint is checked: setting its check, removing it, running it at once, trying one
 * out, and what a check can be made of.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { actorOf } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import {
	applyDefaults,
	type NewCheck,
	removeCheck,
	requireAdapter,
	setCheck,
	validateCheck,
} from "../db/checks.ts";
import { requireEndpoint } from "../db/endpoints.ts";
import { appendLog } from "../db/log.ts";
import { describeAdapters, resolveAdapters, runCheck } from "../probe/adapters.ts";
import { createProbe } from "../probe/fetch.ts";
import { DEFAULT_BODY_LIMIT } from "./body.ts";
import { register } from "./registry.ts";

const SAMPLE = {
	params: { id: "acme-demo-api" },
	body: {
		adapter: "json",
		settings: { url: "https://api.acme.example/health", contract: true },
		intervalSec: 30,
		timeoutSec: 5,
	},
};

export function registerCheckRoutes(app: Demino, ctx: AppContext): void {
	const { db, now, options, scheduler } = ctx;
	const { probe, grpcHealth, dispose } = createProbe(options);
	ctx.onClose(dispose);

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/adapters",
			needs: "read",
			summary:
				"The adapters a check can use, each with its settings, the default timings, " +
				"and whether a check may reach any address or only public ones",
		},
		() => {
			const { intervalSec, timeoutSec, downAfter, targets } = options.probe;
			return {
				items: describeAdapters(resolveAdapters(options)),
				defaults: { intervalSec, timeoutSec, downAfter },
				targets,
			};
		},
	);

	register(
		app,
		ctx,
		{
			method: "PUT",
			path: "/api/endpoints/[id]/check",
			needs: "write",
			summary:
				"Sets how an endpoint is checked, in place of the check it has; a timing " +
				"left out follows the default",
			body: DEFAULT_BODY_LIMIT,
			sample: SAMPLE,
		},
		async (_req, _info, c) => {
			const input = c.locals.body as unknown as NewCheck;
			const id = c.params.id ?? "";
			const check = await setCheck(db, ctx, actorOf(c), id, input);
			return { check: applyDefaults(check, options.probe) };
		},
	);

	register(
		app,
		ctx,
		{
			method: "DELETE",
			path: "/api/endpoints/[id]/check",
			needs: "write",
			summary: "Removes the check, so that the endpoint is not monitored",
			sample: { params: SAMPLE.params },
		},
		async (_req, _info, c) => ({
			removed: await removeCheck(db, ctx, actorOf(c), c.params.id ?? ""),
		}),
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/endpoints/[id]/check/test",
			needs: "write",
			summary:
				"Runs a check once without saving it, and answers with the result and the " +
				"values it would put into the agents' metadata",
			body: DEFAULT_BODY_LIMIT,
			sample: SAMPLE,
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const check = validateCheck(options, c.locals.body as unknown as NewCheck);
			const { url } = await requireEndpoint(db, id);

			const { ok, status, elapsedMs, message, declared, flags } = await runCheck(
				requireAdapter(options, check.adapter),
				{
					endpoint: { id, url },
					settings: check.settings,
					timeoutMs: applyDefaults(check, options.probe).timeoutSec * 1000,
					probe,
					grpcHealth,
					now,
				},
				options.timers,
			);
			const result = {
				ok,
				status: status ?? null,
				elapsedMs,
				message: message ?? null,
				flags: flags ?? [],
			};
			await appendLog(db, now, actorOf(c), {
				action: "check.tested",
				endpointId: id,
				summary: `Tested a check of ${id} (${check.adapter}): ${inWords(result)}`,
				// without the values it read, which can be long and were not kept
				data: { check, result },
			});
			return { result: { ...result, declared: declared ?? {} } };
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/endpoints/[id]/check-now",
			needs: "write",
			summary:
				"Runs the check of an endpoint at once, and answers with the result and the " +
				"state after it; the run counts like a scheduled one",
			sample: { params: SAMPLE.params },
		},
		async (_req, _info, c) => {
			const id = c.params.id ?? "";
			const { result, state } = await scheduler.runNow(id);
			// what it read is in the log already, as a change of the metadata
			const { declared: _, ...found } = result;
			await appendLog(db, now, actorOf(c), {
				action: "check.run",
				endpointId: id,
				summary: `Ran the check of ${id}: ${inWords(result)}`,
				data: { result: found, state: state.state },
			});
			return { result, state };
		},
	);
}

/** `failed, HTTP 503` */
function inWords({ ok, message }: { ok: boolean; message: string | null }): string {
	const outcome = ok ? "passed" : "failed";
	return message ? `${outcome}, ${message}` : outcome;
}
