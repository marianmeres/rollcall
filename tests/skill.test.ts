// The skill that people copy for their AI agent: its script against a real server, and that what
// it says of the routes is so.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type RollcallServer, startServer } from "../src/server.ts";
import { seed } from "./fixture.ts";
import { addAgent, makeApp, PEOPLE, type TestApp } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const DIR = join(ROOT, "docs/skills/rollcall");
const SCRIPT = join(DIR, "rollcall.sh");
const SKILL = readFileSync(join(DIR, "SKILL.md"), "utf8");
const PAGE = readFileSync(join(ROOT, "docs/agents.md"), "utf8");

interface Ran {
	code: number | null;
	stdout: string;
	stderr: string;
}

describe("rollcall.sh", () => {
	let t: TestApp;
	let server: RollcallServer;
	let token: string;
	let dir: string;

	before(async () => {
		t = await makeApp({ ...PEOPLE, mountPath: "/rollcall" });
		await seed(t);
		token = (await addAgent(t, "write", "claude-jana")).token;
		server = await startServer(t.rollcall, { host: "127.0.0.1", port: 0 });
		dir = mkdtempSync(join(tmpdir(), "rollcall-skill-"));
	});
	after(async () => {
		await server.close();
		rmSync(dir, { recursive: true });
	});

	/** Runs it with a file that has these lines, by default the right ones. */
	function run(args: string[], { lines = "", stdin = "" } = {}): Promise<Ran> {
		const file = join(dir, "env");
		writeFileSync(
			file,
			lines || `# mine\nROLLCALL_URL=${server.url}\nROLLCALL_TOKEN=${token}\n`,
		);
		return new Promise((resolve, reject) => {
			const child = spawn("sh", [SCRIPT, ...args], {
				env: { PATH: process.env.PATH, HOME: dir, ROLLCALL_ENV_FILE: file },
			});
			const ran: Ran = { code: null, stdout: "", stderr: "" };
			child.stdout.on("data", (chunk) => {
				ran.stdout += chunk;
			});
			child.stderr.on("data", (chunk) => {
				ran.stderr += chunk;
			});
			child.on("error", reject);
			child.on("close", (code) => resolve({ ...ran, code }));
			// one that refuses its arguments may be gone before this, which is no failure
			child.stdin.on("error", () => {});
			child.stdin.end(stdin);
		});
	}

	test("asks as the agent, and shows the answer and the status apart", async () => {
		const { code, stdout, stderr } = await run(["GET", "/api/boot"]);
		assert.equal(code, 0);
		assert.equal(JSON.parse(stdout).actor.name, "claude-jana");
		assert.equal(stderr.trim(), "HTTP 200");
	});

	test("sends the JSON as it is, from an argument and from stdin", async () => {
		const path = "/api/endpoints/acme-demo-api/agent-meta";
		const values = { logs: `it's "here": $HOME \\n [1-3] {a,b}`, city: "Žilina" };
		const json = JSON.stringify({ values });

		for (const [args, stdin] of [
			[["PUT", path, json], ""],
			[["PUT", path, "-"], json],
		] as const) {
			await run(["PUT", path, '{"values":{"logs":null,"city":null}}']);
			const { code, stderr } = await run([...args], { stdin });
			assert.equal(code, 0, stderr);
			const { json: endpoint } = await t.call(
				"GET",
				"/api/endpoints/acme-demo-api",
				{ token },
			);
			const meta = JSON.stringify(endpoint);
			for (const value of Object.values(values)) {
				assert.ok(meta.includes(JSON.stringify(value)), value);
			}
		}
	});

	test("fails on a refusal, and still shows why", async () => {
		const { code, stdout, stderr } = await run(["GET", "/api/endpoints/none/guard"]);
		assert.equal(code, 22);
		assert.equal(JSON.parse(stdout).error.code, "unknown_endpoint");
		assert.match(stderr, /^HTTP 404$/m);
	});

	test("fails with 423 on a frozen endpoint", async () => {
		const freeze = {
			endpoints: ["acme-demo-api"],
			to: "2026-01-03T00:00:00Z",
			reason: "client demo",
		};
		const made = await run(["POST", "/api/freezes", JSON.stringify(freeze)]);
		assert.equal(made.code, 0, made.stdout);

		// the database is frozen through the API that requires it
		const { code, stdout, stderr } = await run([
			"GET",
			"/api/endpoints/acme-db/guard",
		]);
		assert.equal(code, 22);
		assert.match(stdout, /client demo/);
		assert.match(stderr, /^HTTP 423$/m);
	});

	test("sends nothing when it is called wrongly", async () => {
		for (const [args, message] of [
			[[], /^Usage: /],
			[["GET"], /^Usage: /],
			[["GET", "/api/boot", "{}", "x"], /^Usage: /],
			[["get", "/api/boot"], /not a method/],
			[["GET", "api/boot"], /begin with a slash/],
			[["GET", "@example.com/"], /begin with a slash/],
		] as const) {
			const { code, stdout, stderr } = await run([...args]);
			assert.equal(code, 2);
			assert.equal(stdout, "");
			assert.match(stderr, message);
		}
	});

	test("sends the token nowhere when the file is not right, and never shows it", async () => {
		const right = `ROLLCALL_TOKEN=${token}`;
		for (const [lines, message] of [
			[right, /has to begin with https/],
			[`ROLLCALL_URL=http://rollcall.example\n${right}`, /has to begin with https/],
			[
				`ROLLCALL_URL=http://localhost.example\n${right}`,
				/has to begin with https/,
			],
			[`ROLLCALL_URL='${server.url}'\n${right}`, /without quotes/],
			[`ROLLCALL_URL=${server.url}`, /is empty/],
			[`ROLLCALL_URL=${server.url}\nROLLCALL_TOKEN="${token}"`, /without quotes/],
		] as const) {
			const { code, stdout, stderr } = await run(["GET", "/api/boot"], { lines });
			assert.equal(code, 2, lines);
			assert.equal(stdout, "");
			assert.match(stderr, message);
			assert.ok(!stderr.includes(token));
		}
	});
});

describe("SKILL.md", () => {
	test("has the name of its directory, and a description that is not too long", () => {
		const [, matter = ""] = /^---\n(.*?)\n---\n/s.exec(SKILL) ?? [];
		const fields = new Map(
			matter.split("\n").map((line) => {
				const [, key = "", value = ""] = /^([a-z-]+): (.+)$/.exec(line) ?? [];
				return [key, value];
			}),
		);
		assert.deepEqual([...fields.keys()], ["name", "description"]);
		assert.equal(fields.get("name"), "rollcall");
		// the limit of the format; a colon with a space would end the value in YAML
		const description = fields.get("description") ?? "";
		assert.ok(description.length <= 1024);
		assert.doesNotMatch(description, /: | #/);
	});

	test("names only routes that there are", async () => {
		const { rollcall, ctx } = await makeApp(PEOPLE);
		await rollcall.close();
		const there = ctx.routes.map(({ method, path }) => `${method} ${path}`);
		const named = [...SKILL.matchAll(/\b(GET|POST|PUT|PATCH) (\/api\/[^\s`]+)/g)];
		assert.ok(named.length > 5);
		for (const [, method, path = ""] of named) {
			const route = path.replace(/(?<=endpoints\/)[^/]+/, "[id]");
			assert.ok(there.includes(`${method} ${route}`), `${method} ${path}`);
		}
	});

	test("the page that says how to set it up copies all of its files", () => {
		const [, from = ""] = /^ *from=(\S+)$/m.exec(PAGE) ?? [];
		const base = "https://raw.githubusercontent.com/marianmeres/rollcall/master/";
		assert.ok(from.startsWith(base));
		const source = join(ROOT, from.slice(base.length));
		const copied = [...PAGE.matchAll(/"\$from\/([^"]+)"/g)].map(([, name]) => name);
		assert.deepEqual(copied, ["SKILL.md", "rollcall.sh"]);
		for (const name of copied) assert.ok(existsSync(join(source, name ?? "")));
	});
});
