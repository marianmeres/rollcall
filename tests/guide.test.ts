// The guide is written from the route manifest, so these tests walk the manifest too: a route
// added later is covered without a change to this file. A shell reads each command, as it
// would for an agent, and what it makes of it must be the sample request of the route.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { afterEach, describe, test } from "node:test";
import type { RollcallOptions } from "../src/options.ts";
import { type RouteDef, register } from "../src/routes/registry.ts";
import { addAgent, makeApp, ORIGIN, PEOPLE, sampleOf, type TestApp } from "./helpers.ts";

const TOKEN = "the-token";
const BASE = "https://rollcall.example/tools";

let t: TestApp;

afterEach(() => t.rollcall.close());

async function start(options: RollcallOptions = PEOPLE): Promise<void> {
	t = await makeApp(options);
}

async function readGuide(): Promise<string> {
	const { token } = await addAgent(t, "read");
	const { status, headers, text } = await t.call("GET", "/api/guide.md", { token });
	assert.equal(status, 200);
	assert.equal(headers.get("content-type"), "text/markdown; charset=utf-8");
	assert.equal(headers.get("cache-control"), "no-store");
	assert.ok(!text.includes(token));
	return text;
}

/** What the guide says about a route: all that is under its heading. */
function partOf(guide: string, { method, path }: RouteDef): string {
	const [, after] = guide.split(`\n### \`${method} ${path}\`\n`);
	assert.ok(after !== undefined, `the guide does not name ${method} ${path}`);
	return after.split("\n### ")[0] ?? "";
}

const shellBlocks = (markdown: string): string[] =>
	[...markdown.matchAll(/^```sh\n(.*?)\n```$/gms)].map((found) => found[1] ?? "");

function shell(script: string, env: Record<string, string> = {}): string {
	return execFileSync("sh", ["-c", script], { env, encoding: "utf8" });
}

interface SentRequest {
	method: string;
	path: string;
	headers: Record<string, string>;
	body: unknown;
}

/** The request a `curl` command would send, by the options that the guide uses. */
function requestOf(command: string): SentRequest {
	// the shell calls this function in place of the program, so nothing is sent
	const script = `curl() { printf '%s\\0' "$@"; }\n${command}`;
	const args = shell(script, { ROLLCALL_URL: BASE, ROLLCALL_TOKEN: TOKEN }).split("\0");
	assert.equal(args.pop(), "");

	const sent: SentRequest = { method: "GET", path: "", headers: {}, body: undefined };
	let method: string | undefined;
	for (let arg = args.shift(); arg !== undefined; arg = args.shift()) {
		if (arg === "-X") {
			method = args.shift();
		} else if (arg === "-H") {
			const [name = "", value = ""] = (args.shift() ?? "").split(": ");
			sent.headers[name.toLowerCase()] = value;
		} else if (arg === "-d") {
			sent.method = "POST";
			sent.body = JSON.parse(args.shift() ?? "");
		} else if (arg !== "-sS" && arg !== "--fail-with-body") {
			assert.ok(arg.startsWith(BASE), `${arg} is not an address of the instance`);
			assert.equal(sent.path, "", "there is one address");
			sent.path = arg.slice(BASE.length);
		}
	}
	return { ...sent, method: method ?? sent.method };
}

function assertDescribed(guide: string, def: RouteDef): void {
	const part = partOf(guide, def);
	assert.ok(part.includes(def.summary), `${def.path} without its summary`);
	assert.match(part, /^Access: /m);

	const blocks = shellBlocks(part);
	assert.equal(blocks.length, 1, `${def.path} has one command`);
	const command = blocks[0] ?? "";
	assert.match(command, /^curl [^\n]*$/);
	const { method, path, headers, body } = requestOf(command);
	assert.deepEqual({ method, path, body }, { method: def.method, ...sampleOf(def) });
	assert.equal(
		headers.authorization,
		def.needs === "none" ? undefined : `Bearer ${TOKEN}`,
	);
	assert.equal(
		headers["content-type"],
		body === undefined ? undefined : "application/json",
	);
}

describe("the guide", () => {
	test("names every route, with a command that sends its sample", async () => {
		await start();
		const guide = await readGuide();
		assert.ok(t.ctx.routes.length > 0);
		for (const def of t.ctx.routes) assertDescribed(guide, def);
		assert.equal(guide.match(/^### /gm)?.length, t.ctx.routes.length);
	});

	test("every route with a body that is no GET has a command that sends one", async () => {
		await start();
		const guide = await readGuide();
		const routes = t.ctx.routes.filter((r) => r.method !== "GET" && r.body);
		assert.ok(routes.length > 0);
		for (const def of routes) {
			const [command = ""] = shellBlocks(partOf(guide, def));
			assert.match(command, /^curl .* -d '/, `${def.method} ${def.path}`);
		}
	});

	test("has a route that is added, whatever is in its sample", async () => {
		await start();
		const def: RouteDef = {
			method: "PATCH",
			path: "/api/things/[id]/[to]",
			needs: "write",
			summary: "Changes a thing",
			body: 1024,
			sample: {
				params: { id: "it's", to: 'https://a.example/?q="$HOME"' },
				query: "a=1&b=2",
				body: { text: 'it\'s `id` $HOME \\ "x"\n!' },
			},
		};
		register(t.rollcall.app, t.ctx, def, () => ({}));
		assertDescribed(await readGuide(), def);
	});

	test("says who may call a route", async () => {
		await start();
		const guide = await readGuide();
		const access = (method: string, path: string): string => {
			const def = t.ctx.routes.find((r) => r.method === method && r.path === path);
			assert.ok(def);
			return /^Access: (.*)$/m.exec(partOf(guide, def))?.[1] ?? "";
		};
		assert.match(access("GET", "/health"), /^anyone/);
		assert.match(access("GET", "/api/endpoints"), /^every agent/);
		assert.match(access("PUT", "/api/endpoints/[id]"), /`write` access/);
		assert.match(access("DELETE", "/api/endpoints/[id]"), /^only a person/);
	});

	test("has the rules", async () => {
		await start();
		const [, rules = ""] = (await readGuide()).split("\n## Rules\n");
		const text = (rules.split("\n## ")[0] ?? "").replace(/\s+/g, " ");
		for (const rule of [
			/Ask before you touch .*`GET \/api\/endpoints\/\[id\]\/guard`/,
			/`423` means stop.* frozen.*`"override": "<the reason>"`/,
			/Announce a deploy before it.*`POST \/api\/endpoints\/\[id\]\/events`/,
			/Report a boot after it/,
			/Write down what you learn.*`PUT \/api\/endpoints\/\[id\]\/agent-meta`/,
			/Never store a secret/,
		]) {
			assert.match(text, rule);
		}
	});

	test("names no route in its text that is not there", async () => {
		await start();
		const [text = ""] = (await readGuide()).split("\n## Routes\n");
		const named = [...text.matchAll(/`([A-Z]+ \/[^`]*)`/g)].map((found) => found[1]);
		assert.ok(named.length > 0);
		const routes = t.ctx.routes.map(({ method, path }) => `${method} ${path}`);
		for (const route of named) assert.ok(routes.includes(route ?? ""), route);
	});

	test("tells of the person local only where no people are configured", async () => {
		await start({});
		assert.match(
			await readGuide(),
			/without a token is taken for the person\s+`local`/,
		);
		await t.rollcall.close();
		await start();
		assert.doesNotMatch(await readGuide(), /`local`/);
	});
});

describe("the address in the guide", () => {
	/** What the shell has in `$ROLLCALL_URL` after the first block. */
	async function address(options: RollcallOptions): Promise<string> {
		await start({ ...PEOPLE, ...options });
		const [exports = ""] = shellBlocks(await readGuide());
		return shell(`${exports}\nprintf %s "$ROLLCALL_URL"`);
	}

	const publicUrl = "https://rollcall.example";
	const mountPath = "/tools";
	const cases: [what: string, options: RollcallOptions, expected: string][] = [
		["is the public URL", { publicUrl: `${publicUrl}/` }, publicUrl],
		["has the mount path", { publicUrl, mountPath }, publicUrl + mountPath],
		[
			"has it once, when the public URL has it already",
			{ publicUrl: publicUrl + mountPath, mountPath },
			publicUrl + mountPath,
		],
		["is where the request came to, without a public URL", {}, ORIGIN],
		["then with the mount path too", { mountPath }, ORIGIN + mountPath],
		[
			"is one word for the shell",
			{ publicUrl: `${publicUrl}/it's$HOME` },
			`${publicUrl}/it's$HOME`,
		],
	];
	for (const [what, options, expected] of cases) {
		test(what, async () => assert.equal(await address(options), expected));
	}
});
