/**
 * The browser tests: the built client, served by the real server under a mount path, in a
 * desktop and a phone size. `pnpm run test:e2e` builds the client first.
 *
 * Every worker reads this file again. What is chosen here is therefore kept in the
 * environment, which the workers and the server inherit:
 *
 * - `ROLLCALL_E2E_PORT` and `ROLLCALL_E2E_TARGET_PORT`: the ports of the instance and of the
 *   server that its checks ask. The operating system gives free ones, so that two runs do not
 *   meet. Set one to pin it.
 * - `ROLLCALL_E2E_DATA`: a temporary directory for the database, removed at the end. One that
 *   is set from outside is kept.
 *
 * @module
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { defineConfig, devices } from "@playwright/test";
import { HOST, MOUNT_PATH, origin } from "./e2e/instance.ts";

/** So many free ports. All are held until the last is known, so that no two are the same. */
async function freePorts(count: number): Promise<string[]> {
	const held = await Promise.all(
		Array.from({ length: count }, async () => {
			const server = createServer();
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(0, HOST, resolve);
			});
			return server;
		}),
	);
	const ports = held.map(portOf);
	await Promise.all(held.map((server) => new Promise((done) => server.close(done))));
	return ports;
}

function portOf(server: Server): string {
	const address = server.address();
	if (address === null || typeof address === "string") throw new Error("no port");
	return String(address.port);
}

if (!process.env.ROLLCALL_E2E_PORT || !process.env.ROLLCALL_E2E_TARGET_PORT) {
	const [port, targetPort] = await freePorts(2);
	process.env.ROLLCALL_E2E_PORT ||= port;
	process.env.ROLLCALL_E2E_TARGET_PORT ||= targetPort;
}

if (!process.env.ROLLCALL_E2E_DATA) {
	const dir = mkdtempSync(join(tmpdir(), "rollcall-e2e-"));
	process.env.ROLLCALL_E2E_DATA = dir;
	// by then the server has been stopped
	process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
}

const address = `${origin()}${MOUNT_PATH}`;

export default defineConfig({
	testDir: "./e2e",
	outputDir: "../tmp/test-results",
	// there is one instance, and the specs write to it
	workers: 1,
	fullyParallel: false,
	retries: 0,
	forbidOnly: Boolean(process.env.CI),
	globalTimeout: 10 * 60_000,
	reporter: "list",
	use: {
		// with the slash, so that `page.goto("./")` stays under the mount path
		baseURL: `${address}/`,
		// neither UTC nor the zone of whoever runs this: a time that is off shows everywhere
		timezoneId: "America/New_York",
		trace: "retain-on-failure",
	},
	projects: [
		{
			name: "desktop",
			use: { ...devices["Desktop Chrome"], channel: "chromium" },
		},
		{
			name: "phone",
			use: {
				...devices["Pixel 7"],
				// the narrowest that every screen has to work at
				viewport: { width: 390, height: 844 },
				channel: "chromium",
			},
		},
	],
	webServer: {
		command: "node e2e/server.ts",
		// it answers once the catalog is filled and every check has run
		url: `${address}/health`,
		reuseExistingServer: false,
		timeout: 30_000,
		gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
	},
});
