/**
 * The instance that the browser tests look at. `playwright.config.ts` starts it, and stops it
 * with SIGTERM.
 *
 * It is the real server with the client that was just built. All specs of a run share it, the
 * desktop project first and then the phone, and nothing is put back in between. So a spec
 * that changes something works on an endpoint or a freeze of its own, or undoes the change.
 *
 * @module
 */

import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { CheckAdapter } from "../../src/options.ts";
import { buildRollcall } from "../../src/rollcall.ts";
import { startServer } from "../../src/server.ts";
import {
	ANNA,
	BACKGROUND,
	cookieFile,
	dataDir,
	HOST,
	MOUNT_PATH,
	origin,
	targetUrl,
} from "./instance.ts";
import { seed, signIn } from "./seed.ts";

/** What a check can ask. Every other path is answered 404. */
const PAGES: Record<string, { status: number; type: string; body: string }> = {
	"/ok": { status: 200, type: "text/plain", body: "ok" },
	"/down": { status: 503, type: "text/plain", body: "down" },
	"/health": {
		status: 200,
		type: "application/json",
		// the same answer every time: another version or boot time would mean a restart
		body: JSON.stringify({
			status: "ok",
			id: "acme-demo-api",
			version: "2.4.1",
			commit: "a1b2c3d",
			bootTime: new Date().toISOString(),
		}),
	},
	"/page": {
		status: 200,
		type: "text/html",
		body: '<!doctype html><title>Acme</title><p id="status">All systems go</p>',
	},
};

const target = createServer((req, res) => {
	const { pathname } = new URL(req.url ?? "/", targetUrl("/"));
	const page = PAGES[pathname] ?? { status: 404, type: "text/plain", body: "" };
	res.writeHead(page.status, { "content-type": page.type }).end(page.body);
});

/** An adapter that rollcall does not have by itself. */
const heartbeat: CheckAdapter = {
	label: "Acme heartbeat",
	description: "Passes while the worker's heartbeat page answers.",
	fields: [{ key: "url", label: "Heartbeat URL", type: "text", required: true }],
	validate: ({ url }) => (typeof url === "string" ? null : "url is needed"),
	async run({ settings, probe, timeoutMs }) {
		const { status, elapsedMs } = await probe(String(settings.url), { timeoutMs });
		const ok = status === 200;
		return { ok, status, elapsedMs, message: ok ? "alive" : "no heartbeat" };
	},
};

const HOUR_SEC = 60 * 60;

const { rollcall, ctx } = await buildRollcall({
	publicUrl: origin(),
	mountPath: MOUNT_PATH,
	dataDir: dataDir(),
	clientDir: fileURLToPath(new URL("../../dist/client/", import.meta.url)),
	idgate: {
		configDir: fileURLToPath(new URL("./config/", import.meta.url)),
		sessionSecret: "a secret for the browser tests and nothing else",
		// a run signs in more often than a person does
		limits: { passwordPerEmail: { max: 100, perSeconds: HOUR_SEC } },
	},
	accessGroups: ["ops"],
	adapters: { "acme-heartbeat": heartbeat },
	// During a run nothing happens by itself: a check runs when it is new or asked to, and
	// no alert adds a row to the log.
	probe: { intervalSec: HOUR_SEC },
	alerts: { settleSec: HOUR_SEC },
	// a check that names a host leaves this machine, so no name is found
	lookup: async (host) => {
		throw Object.assign(new Error(`${host} is not looked up`), { code: "ENOTFOUND" });
	},
	ui: {
		themes: ["monokai-pink", "slate-teal-ocean", "stone-orange-earth"],
		themeCss: `:root { --stuic-color-background: ${BACKGROUND}; }`,
	},
});

await new Promise<void>((resolve, reject) => {
	target.once("error", reject);
	target.listen(Number(new URL(targetUrl("/")).port), HOST, resolve);
});
await writeFile(cookieFile(), await signIn(rollcall, ANNA));
await seed(rollcall, ctx);
const server = await startServer(rollcall, {
	host: HOST,
	port: Number(new URL(origin()).port),
});

process.once("SIGTERM", async () => {
	await server.close();
	target.closeAllConnections();
	target.close();
});
