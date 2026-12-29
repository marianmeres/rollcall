/**
 * What the client needs to know before it can show anything.
 *
 * @module
 */

import type { Demino } from "@marianmeres/demino";
import { answerOf, findActor } from "../auth/guard.ts";
import type { AppContext } from "../context.ts";
import { LOG_ACTIONS } from "../log-actions.ts";
import { isOpen } from "../options.ts";
import { listPeople } from "../people.ts";
import { themeCookieName } from "../theme.ts";
import { VERSION } from "../version.ts";
import { register } from "./registry.ts";

export function registerBootRoute(app: Demino, ctx: AppContext): void {
	const { options } = ctx;

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/boot",
			needs: "none",
			tellsCaller: true,
			summary:
				"The instance's name, where to sign in, who you are, and the option lists",
		},
		async (_req, _info, c) => {
			const answer = answerOf(c);
			const forAnyone = {
				instanceName: options.instanceName,
				auth: isOpen(options) ? "open" : "users",
				loginUrl: answer?.loginUrl ?? null,
				logoutUrl: answer?.logoutUrl ?? null,
			};
			const identity = answer?.identity;
			const actor = findActor(c);
			if (!actor) {
				if (!identity) return forAnyone;
				const { name, email } = identity;
				return { ...forAnyone, refused: { name, email } };
			}
			const { kind, name, access } = actor;
			return {
				...forAnyone,
				actor: {
					kind,
					name,
					displayName: identity?.name ?? null,
					email: identity?.email ?? null,
					access,
				},
				people: await listPeople(ctx),
				options: {
					kinds: options.kinds,
					lifecycleStates: options.lifecycleStates,
					logActions: LOG_ACTIONS,
					notesTemplate: options.notesTemplate,
					refreshSec: options.ui.refreshSec,
					themes: options.ui.themes,
					themeCookie: themeCookieName(options),
					version: VERSION,
				},
			};
		},
	);
}
