/**
 * What the runner, the server and the specs have to agree on: where the instance is, and who
 * can sign in to it.
 *
 * The runner chooses the ports and the data directory once, and hands them on in the
 * environment, which its workers and the server inherit: see `playwright.config.ts`.
 *
 * @module
 */

import process from "node:process";
import { createSessionToken, sessionCookieName } from "../../src/auth/session.ts";

export const HOST = "127.0.0.1";
export const MOUNT_PATH = "/rc";

/** The one person. */
export const ANNA = {
	login: "anna@example.com",
	password: "correct horse",
	name: "Anna Nová",
};

export const SESSION_SECRET = "a secret for the browser tests and nothing else";

/** The page's background in light mode. No theme has it. */
export const BACKGROUND = "rgb(1, 2, 3)";

/** Where the instance is, without the mount path. */
export const origin = (): string => `http://${HOST}:${fromRunner("ROLLCALL_E2E_PORT")}`;

/** An address on the small server that the checks ask: `/ok`, `/down`, `/health`, `/page`. */
export const targetUrl = (path: string): string =>
	`http://${HOST}:${fromRunner("ROLLCALL_E2E_TARGET_PORT")}${path}`;

/** Empty when the server starts, and removed when the run ends. */
export const dataDir = (): string => fromRunner("ROLLCALL_E2E_DATA");

/**
 * The cookie of anna's session. It is made here and not by signing in, because an instance
 * accepts only a few sign-ins in five minutes.
 */
export function sessionCookie(): { name: string; value: string } {
	const options = { sessionSecret: SESSION_SECRET, sessionTtlHours: 1, users: [] };
	return {
		name: sessionCookieName({ publicUrl: origin(), mountPath: MOUNT_PATH }),
		value: createSessionToken(options, ANNA.login, Date.now()),
	};
}

function fromRunner(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set: playwright.config.ts sets it`);
	return value;
}
