/**
 * What the runner, the server and the specs have to agree on: where the instance is, and who
 * can sign in to it.
 *
 * The runner chooses the ports and the data directory once, and hands them on in the
 * environment, which its workers and the server inherit: see `playwright.config.ts`.
 *
 * @module
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

export const HOST = "127.0.0.1";
export const MOUNT_PATH = "/rc";

/** The one who does everything here. She is in `config/people.csv`, as is karol. */
export const ANNA = {
	id: "p-7k3q9x2a",
	email: "anna@example.com",
	password: "correct horse",
	name: "Anna Nová",
};

/** Can sign in, and is in no group that may use rollcall. */
export const KAROL = {
	email: "karol@example.com",
	password: "battery staple",
	name: "Karol Bez",
};

/** The page's background in light mode. No theme has it. */
export const BACKGROUND = "rgb(1, 2, 3)";

/** Where the instance is, without the mount path. */
export const origin = (): string => `http://${HOST}:${fromRunner("ROLLCALL_E2E_PORT")}`;

/** An address on the small server that the checks ask: `/ok`, `/down`, `/health`, `/page`. */
export const targetUrl = (path: string): string =>
	`http://${HOST}:${fromRunner("ROLLCALL_E2E_TARGET_PORT")}${path}`;

/** Empty when the server starts, and removed when the run ends. */
export const dataDir = (): string => fromRunner("ROLLCALL_E2E_DATA");

/** Where the server leaves the cookie of anna's session. */
export const cookieFile = (): string => join(dataDir(), "anna.cookie");

/** That cookie, so that a spec need not sign in: idgate takes only a few attempts an hour. */
export function sessionCookie(): { name: string; value: string } {
	const [name = "", value = ""] = readFileSync(cookieFile(), "utf8").split("=");
	return { name, value };
}

function fromRunner(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not set: playwright.config.ts sets it`);
	return value;
}
