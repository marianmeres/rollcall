/**
 * What the instance of the browser tests holds when it starts: an endpoint in every state,
 * and at least one of everything else.
 *
 * It is written through the API, in process, as anna and as an agent would write it.
 *
 * @module
 */

import assert from "node:assert/strict";
import type { AppContext } from "../../src/context.ts";
import type { NewCheck } from "../../src/db/checks.ts";
import type { EndpointPatch } from "../../src/db/endpoints.ts";
import type { Health } from "../../src/graph.ts";
import type { Rollcall } from "../../src/rollcall.ts";
import { buildView } from "../../src/view.ts";
import { ANNA, MOUNT_PATH, origin, sessionCookie, targetUrl } from "./instance.ts";

interface Entry {
	fields: EndpointPatch;
	/** Its URL is never asked: every check has an address of its own. */
	check?: NewCheck;
	/** Whether it is required, by id. */
	dependsOn?: Record<string, boolean>;
	/** What its health is once its check has run. */
	health: Health;
}

const OPS = "ops@acme.example";

const http = (path: string): NewCheck => ({
	adapter: "http",
	settings: { url: targetUrl(path) },
});

const NOTES = `## Deploy

1. Run \`pnpm run build\`.
2. Run \`./scripts/deploy.sh 2.4.1\`.

## Rollback

Deploy the version before. The [runbook](https://docs.acme.example/runbook) has the details.

## Configuration and where secrets live

In the vault, under \`acme/demo-api\`.
`;

const ENTRIES: Record<string, Entry> = {
	"acme-cache": {
		fields: {
			url: "https://cache.acme.example",
			kind: "app",
			lifecycle: "live",
			tags: ["cache"],
			deployOwners: [OPS],
		},
		check: http("/down"),
		health: "down",
	},
	// without a URL there is no check
	"acme-db": {
		fields: { kind: "host", lifecycle: "live", deployOwners: [OPS] },
		health: "none",
	},
	"acme-demo-api": {
		fields: {
			name: "Acme demo API",
			url: "https://api.acme.example/v2",
			kind: "api",
			lifecycle: "live",
			folder: "acme",
			tags: ["demo", "acme"],
			appOwners: [ANNA.email],
			deployOwners: [OPS],
			hosting: "Hetzner, fsn1",
			links: [
				{ label: "repo", url: "https://git.acme.example/demo-api" },
				{ label: "logs", url: "https://logs.acme.example/demo-api" },
			],
			notes: NOTES,
		},
		check: {
			adapter: "json",
			settings: { url: targetUrl("/health"), contract: true },
		},
		dependsOn: { "acme-db": true, "acme-cache": false },
		health: "up",
	},
	"acme-sales-deck": {
		fields: {
			name: "Acme sales deck",
			url: "https://demo.acme.example",
			kind: "ui",
			lifecycle: "live",
			folder: "acme",
			tags: ["demo"],
			appOwners: [ANNA.email],
		},
		check: {
			adapter: "html",
			settings: { url: targetUrl("/page"), selector: "#status", contains: "go" },
		},
		dependsOn: { "acme-demo-api": true },
		health: "up",
	},
	// the second parent of acme-cache, which here is required
	"acme-shop": {
		fields: {
			name: "Acme shop",
			url: "https://shop.acme.example",
			kind: "ui",
			lifecycle: "live",
			folder: "acme",
			appOwners: ["petr"],
		},
		check: http("/ok"),
		dependsOn: { "acme-cache": true },
		health: "impaired",
	},
	// the two need each other
	"billing-api": {
		fields: {
			name: "Billing API",
			url: "https://billing.acme.example",
			kind: "api",
			lifecycle: "live",
			deployOwners: [OPS],
		},
		check: http("/ok"),
		dependsOn: { "billing-worker": true },
		health: "up",
	},
	"billing-worker": {
		fields: {
			name: "Billing worker",
			kind: "app",
			lifecycle: "retiring",
			deployOwners: [OPS],
		},
		check: { adapter: "acme-heartbeat", settings: { url: targetUrl("/ok") } },
		dependsOn: { "billing-api": true },
		health: "up",
	},
	// not triaged, and nobody's
	"horizon-portal": {
		fields: { name: "Horizon portal", url: "https://horizon.acme.example" },
		check: http("/ok"),
		health: "up",
	},
	// a zombie
	"old-landing": {
		fields: {
			url: "https://old.acme.example",
			kind: "ui",
			lifecycle: "retired",
			deployOwners: [OPS],
		},
		check: http("/ok"),
		health: "up",
	},
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Signs in as the page of idgate does, and returns the cookie as `name=value`. */
export async function signIn(
	{ app }: Rollcall,
	{ email, password }: { email: string; password: string },
): Promise<string> {
	const body = JSON.stringify({ email, password });
	const response = await app(
		new Request(`${origin()}${MOUNT_PATH}/id/api/password/verify`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"content-length": String(Buffer.byteLength(body)),
				origin: origin(),
			},
			body,
		}),
	);
	const [cookie = ""] = response.headers.getSetCookie();
	assert.equal(response.status, 200);
	return cookie.split(";")[0] ?? "";
}

/** Fills the catalog, and runs every check until it says how its endpoint is. */
export async function seed({ app }: Rollcall, ctx: AppContext): Promise<void> {
	const { name, value } = sessionCookie();
	const asAnna = { cookie: `${name}=${value}`, origin: origin() };

	async function send<T>(
		method: string,
		path: string,
		body: unknown,
		who: Record<string, string> = asAnna,
	): Promise<T> {
		const text = JSON.stringify(body);
		const request = new Request(`${origin()}${MOUNT_PATH}/api/${path}`, {
			method,
			headers: {
				"content-type": "application/json",
				"content-length": String(Buffer.byteLength(text)),
				...who,
			},
			body: text,
		});
		const response = await app(request, {
			remoteAddr: { hostname: "127.0.0.1", port: 0 },
		});
		const answer = await response.text();
		assert.ok(response.ok, `${method} ${path}: ${response.status} ${answer}`);
		return JSON.parse(answer);
	}

	const entries = Object.entries(ENTRIES);
	for (const [id, { fields, check }] of entries) {
		await send("PUT", `endpoints/${id}`, fields);
		if (check) await send("PUT", `endpoints/${id}/check`, check);
	}
	for (const [id, { dependsOn = {} }] of entries) {
		for (const [to, required] of Object.entries(dependsOn)) {
			await send("PUT", `endpoints/${id}/dependencies/${to}`, { required });
		}
	}

	await send("PUT", "endpoints/acme-demo-api/meta", { values: { region: "eu-1" } });
	const { token } = await send<{ token: string }>("POST", "agents", {
		name: "deploy-bot",
		access: "write",
	});
	const asAgent = { authorization: `Bearer ${token}` };
	const setAgentMeta = (id: string, values: Record<string, string>) =>
		send("PUT", `endpoints/${id}/agent-meta`, { values }, asAgent);
	await setAgentMeta("acme-demo-api", { runtime: "node 26" });
	await setAgentMeta("acme-sales-deck", { version: "1.9.0" });

	const inDays = (days: number) => new Date(ctx.now() + days * DAY_MS).toISOString();
	// it protects acme-demo-api too, and through that acme-db
	await send("POST", "freezes", {
		endpoints: ["acme-sales-deck"],
		to: inDays(2),
		forWhom: "Jana (sales)",
		reason: "client demo",
	});
	await send("POST", "freezes", {
		endpoints: ["horizon-portal"],
		from: inDays(5),
		to: inDays(6),
		forWhom: "Petr",
		reason: "pilot",
	});

	for (const [id, { check }] of entries) {
		if (!check) continue;
		// down takes several failures in a row
		while ((await ctx.scheduler.runNow(id)).state.state === "unknown");
	}
	const { items } = await buildView(ctx);
	assert.deepEqual(
		Object.fromEntries(items.map(({ id, health }) => [id, health.state])),
		Object.fromEntries(entries.map(([id, { health }]) => [id, health])),
	);
}
