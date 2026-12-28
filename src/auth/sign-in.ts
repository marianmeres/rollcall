/**
 * How people sign in. rollcall has no sign-in of its own: it asks an idgate whom a request
 * belongs to. That is the one of the site rollcall is a part of, or one that runs inside this
 * process. Without either, rollcall is open, and nobody signs in.
 *
 * @module
 */

import { stat } from "node:fs/promises";
import {
	type AccessHook,
	createIdgate,
	type IdentityKit,
	type Idgate,
} from "@marianmeres/idgate";
import { createIdentityKit } from "@marianmeres/idgate/kit";
import { ROLLCALL } from "../actor.ts";
import type { AppContext } from "../context.ts";
import { appendLog } from "../db/log.ts";
import { ConfigError } from "../options.ts";
import { person } from "./guard.ts";

export interface SignIn {
	/** Tells whom a request belongs to. `null` when rollcall is open. */
	kit: IdentityKit | null;
	/** The one inside this process, for the server to serve beside the app. */
	idgate: Idgate | null;
}

/** @throws {ConfigError} when rollcall's own idgate cannot be made. */
export async function createSignIn(
	ctx: Pick<AppContext, "db" | "options" | "now">,
): Promise<SignIn> {
	const { identityUrl, idgate: own, fetch } = ctx.options;
	if (identityUrl !== null) {
		return { kit: createIdentityKit({ url: identityUrl, fetch }), idgate: null };
	}
	if (own === null) return { kit: null, idgate: null };

	const found = await stat(own.configDir).catch(() => null);
	if (!found?.isDirectory()) {
		throw new ConfigError(
			`there is no such directory: ${own.configDir}`,
			"idgate.configDir",
		);
	}
	const idgate = createIdgate({ ...own, onAccess: accessLog(ctx) });
	return { kit: idgate.kit, idgate };
}

/**
 * Puts what happens at rollcall's own idgate into the log. idgate waits for it, and nobody is
 * signed in when it fails. Only a person who has signed in is named as the actor.
 */
function accessLog({ db, now }: Pick<AppContext, "db" | "now">): AccessHook {
	return async ({ event, email, id = "", method, reason }) => {
		// what somebody typed can have line breaks
		const typed = JSON.stringify(email);
		switch (event) {
			case "login_ok":
				await appendLog(db, now, person(id, "ui"), {
					action: "auth.login",
					summary: "Signed in",
					data: { email, method },
				});
				break;
			case "logout":
				await appendLog(db, now, person(id, "ui"), {
					action: "auth.logout",
					summary: "Signed out",
				});
				break;
			case "login_failed":
				await appendLog(db, now, ROLLCALL, {
					action: "auth.login_failed",
					summary: `Failed sign-in as ${typed}`,
					data: { email, method, reason },
				});
				break;
			case "otp_requested":
				await appendLog(db, now, ROLLCALL, {
					action: "auth.code_requested",
					summary: `Sign-in code asked for by ${typed}`,
					data: { email },
				});
				break;
		}
	};
}
