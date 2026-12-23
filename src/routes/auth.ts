/**
 * Signing in and out, and what the client needs to know before it can show anything.
 *
 * @module
 */

import {
	type Demino,
	type DeminoContext,
	type DeminoHandler,
	rateLimit,
} from "@marianmeres/demino";
import { type Actor, ROLLCALL } from "../actor.ts";
import { findActor, hasSession, person } from "../auth/guard.ts";
import { DUMMY_HASH, verifyPassword } from "../auth/password.ts";
import { clearSessionCookie, setSessionCookie } from "../auth/session.ts";
import type { AppContext } from "../context.ts";
import { appendLog } from "../db/log.ts";
import { invalid, unauthorized } from "../errors.ts";
import { VERSION } from "../version.ts";
import { register } from "./registry.ts";

/** A login and a password, and nothing that needs more. */
const LOGIN_BODY_LIMIT = 4 * 1024;

/** How much of a login that failed is kept in the log. */
const LOGGED_LOGIN_LENGTH = 64;

export function registerAuthRoutes(app: Demino, ctx: AppContext): void {
	const { options, db, now } = ctx;

	const describe = ({ kind, name, access }: Actor) => ({
		kind,
		name,
		displayName:
			(kind === "user" && options.users.find((u) => u.login === name)?.name) ||
			null,
		access,
	});

	register(
		app,
		ctx,
		{
			method: "GET",
			path: "/api/boot",
			needs: "none",
			summary:
				"The instance's name and sign-in mode, who you are, and the option lists",
		},
		(_req, _info, c) => {
			const forAnyone = {
				instanceName: options.instanceName,
				auth: options.users.length > 0 ? "users" : "open",
			};
			const actor = findActor(c);
			if (!actor) return forAnyone;
			return {
				...forAnyone,
				actor: describe(actor),
				people: options.users.map(({ login, name }) => ({
					login,
					displayName: name,
				})),
				options: {
					kinds: options.kinds,
					lifecycleStates: options.lifecycleStates,
					notesTemplate: options.notesTemplate,
					refreshSec: options.ui.refreshSec,
					version: VERSION,
				},
			};
		},
	);

	// The framework turns the limit off for an empty key, so no key is ever empty.
	const limitByAddress = attempts(10, (_req, _info, c) => `address ${c.ip}`);
	const limitByLogin = attempts(5, (_req, _info, c) => `login ${credentials(c).login}`);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/login",
			needs: "none",
			summary: "Signs a person in with a login and a password",
			body: LOGIN_BODY_LIMIT,
			sample: { body: { login: "jana", password: "correct horse" } },
		},
		async (req, info, c) => {
			await limitByAddress(req, info, c);
			await limitByLogin(req, info, c);

			const { login, password } = credentials(c);
			const user = options.users.find((u) => u.login === login);
			const matches = await verifyPassword(
				password,
				user?.passwordHash ?? DUMMY_HASH,
			);
			if (!user || !matches) {
				const tried = [...login].slice(0, LOGGED_LOGIN_LENGTH).join("");
				// nobody has signed in, so the row must not name a person as the actor
				await appendLog(db, now, ROLLCALL, {
					action: "auth.login_failed",
					summary: `Failed sign-in as ${JSON.stringify(tried)}`,
					data: { login: tried },
				});
				throw unauthorized(
					"bad_credentials",
					"The login or the password is not right",
				);
			}

			const actor = person(user.login, "ui");
			await appendLog(db, now, actor, {
				action: "auth.login",
				summary: "Signed in",
			});
			setSessionCookie(options, c, user.login, now());
			return { actor: describe(actor) };
		},
	);

	register(
		app,
		ctx,
		{
			method: "POST",
			path: "/api/logout",
			needs: "none",
			summary: "Signs the person out",
		},
		async (_req, _info, c) => {
			const actor = findActor(c);
			if (actor && hasSession(c)) {
				await appendLog(db, now, actor, {
					action: "auth.logout",
					summary: "Signed out",
				});
			}
			clearSessionCookie(options, c);
			return { ok: true };
		},
	);
}

/** What was sent to sign in with. Logins are kept in lower case and have no spaces. */
function credentials(c: DeminoContext): { login: string; password: string } {
	const { login, password } = c.locals.body as Record<string, unknown>;
	if (typeof login !== "string" || login.trim() === "") {
		throw invalid("bad_value", "login must be text and not empty", {
			field: "login",
		});
	}
	if (typeof password !== "string" || password === "") {
		throw invalid("bad_value", "password must be text and not empty", {
			field: "password",
		});
	}
	return { login: login.trim().toLowerCase(), password };
}

/** So many attempts at once for each key, and as many again over the next five minutes. */
function attempts(max: number, key: Parameters<typeof rateLimit>[0]): DeminoHandler {
	return rateLimit(key, {
		maxSize: max,
		refillSizePerSecond: max / (5 * 60),
		// anyone can add keys, and sign-ins are rare, so forget the old ones often
		cleanupProbability: 0.05,
	});
}
