// What can be said of the image and the deployment without Docker. That they work is shown by
// `pnpm run smoke:image`, which needs its daemon and so is not among the tests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import { loadPasswords, loadPeople } from "@marianmeres/idgate";
import { resolveSmtpOptions } from "@marianmeres/send-email";
import { loadConfigModule } from "../src/config-module.ts";
import { ENV_VARS, resolveEnvOptions } from "../src/env.ts";
import { DEFAULT_LIFECYCLE_STATES, resolveOptions } from "../src/options.ts";
import { runCheck } from "../src/probe/adapters.ts";
import type { CheckAdapter, ProbeResponse } from "../src/probe/types.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** The lines that say something: no comments, nothing empty. */
const code = (text: string): string[] =>
	text.split("\n").filter((line) => line.trim() !== "" && !/^\s*#/.test(line));

const dockerfile = code(read("Dockerfile")).join("\n");
const compose = `${code(read("docker-compose.yaml")).join("\n")}\n`;

/** Every variable of `.env.example`, also of a line that is commented out. */
const example = new Map<string, { value: string; isSet: boolean; above: string }>();
const exampleLines = read(".env.example").split("\n");
for (const [n, line] of exampleLines.entries()) {
	const [, hash, name = "", value = ""] = /^(# )?([A-Z_]+)=(.*)$/.exec(line) ?? [];
	if (name === "") continue;
	assert.ok(!example.has(name), `${name} is there twice`);
	example.set(name, { value, isSet: !hash, above: exampleLines[n - 1] ?? "" });
}

/** The port of the container, which is also the default one on the host. */
const PORT = "21489";

/** What the image decides, because its port and its volume depend on it. */
const FIXED = { HOST: "0.0.0.0", PORT, ROLLCALL_DATA_DIR: "/data" };

/** What compose refuses to start without. */
const REQUIRED = ["APP_IMAGE", "APP_IMAGE_TAG", "PUBLIC_URL"];

/** What the example leaves empty. The secret only rollcall can miss: a site's idgate needs none. */
const TO_FILL_IN = ["APP_IMAGE_TAG", "PUBLIC_URL", "SESSION_SECRET"];

/** What only compose reads. */
const FOR_COMPOSE = ["APP_IMAGE", "APP_IMAGE_TAG", "APP_PORT", "COMPOSE_PROJECT_NAME"];

/** The lines below a key of the service. */
const below = (key: string): string[] =>
	(new RegExp(`^ {4}${key}:\\n((?: {6}.+\\n)+)`, "m").exec(compose)?.[1] ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

describe("the image", () => {
	test("needs no token and no argument to build", () => {
		assert.doesNotMatch(dockerfile, /token|secret|npmrc/i);
		assert.doesNotMatch(dockerfile, /^\s*ARG\b/im);
	});

	test("has the production dependencies of the lockfile", () => {
		assert.match(dockerfile, /^RUN pnpm install --prod --frozen-lockfile$/m);
	});

	test("runs the build as `node`, and asks it whether it is well", () => {
		const bases = [...dockerfile.matchAll(/^FROM (\S+)/gm)].map(([, name]) => name);
		assert.deepEqual(bases, ["node:26-slim", "node:26-slim"]);
		assert.match(dockerfile, /^USER node$/m);
		assert.match(dockerfile, /^CMD \["node", "dist\/main\.js"\]$/m);
		assert.match(
			dockerfile,
			/^HEALTHCHECK .*\\\n\s+CMD \["node", "dist\/healthcheck\.js"\]$/m,
		);
		assert.match(dockerfile, new RegExp(`^EXPOSE ${PORT}$`, "m"));
		assert.match(dockerfile, /^VOLUME \/data$/m);
	});

	test("names no config module, because a path that is set must exist", () => {
		assert.doesNotMatch(dockerfile, /ROLLCALL_CONFIG/);
	});

	test("is built from what the Dockerfile copies, and nothing else gets there", () => {
		const copied = [...dockerfile.matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap(
			([, sources = ""]) => sources.split(" "),
		);
		const files = [...new Set(copied)].sort();
		assert.deepEqual(files, [
			"client/package.json",
			"dist/",
			"package.json",
			"pnpm-lock.yaml",
			"pnpm-workspace.yaml",
		]);

		const [first, ...allowed] = code(read(".dockerignore"));
		assert.equal(first, "*");
		assert.deepEqual(
			allowed.sort(),
			files.map((path) => `!${path}`),
		);
	});

	test("the manifest of every workspace member is copied: the lockfile names it", () => {
		const list = /^packages:\n((?: +- .+\n)+)/m.exec(read("pnpm-workspace.yaml"));
		const members = [...(list?.[1] ?? "").matchAll(/- (\S+)/g)].map(([, m]) => m);
		assert.deepEqual(members, ["client"]);
	});
});

describe("the compose file", () => {
	test("is one service, with no database and no network", () => {
		assert.deepEqual(compose.match(/^\S.*/gm), ["services:"]);
		assert.deepEqual(compose.match(/^ {2}\S.*/gm), ["  app:"]);
		assert.doesNotMatch(compose, /^\s*(postgres|networks|build):/m);
	});

	test("is reached from the host only", () => {
		assert.deepEqual(below("ports"), [`- "127.0.0.1:\${APP_PORT:-${PORT}}:${PORT}"`]);
		assert.equal(example.get("APP_PORT")?.value, PORT);
	});

	test("mounts the data, and the config read-only", () => {
		assert.deepEqual(below("volumes"), [
			'- "./data:/data"',
			'- "./config:/config:ro"',
		]);
	});

	test("refuses to start without what has no default", () => {
		const required = [...compose.matchAll(/\$\{([A-Z_]+):\?[^}]+\}/g)];
		assert.deepEqual(required.map(([, name]) => name).sort(), REQUIRED);
	});

	test("passes all of `.env` on", () => {
		assert.match(compose, /^ {4}env_file: \.env$/m);
	});

	test("what the image decides is the same here and in `.env.example`", () => {
		for (const [name, value] of Object.entries(FIXED)) {
			assert.match(dockerfile, new RegExp(`\\s${name}=${value}(\\s|$)`), name);
			assert.ok(below("environment").includes(`${name}: "${value}"`), name);
			assert.partialDeepStrictEqual(example.get(name), { value, isSet: false });
		}
	});
});

describe(".env.example", () => {
	test("has every variable that is read, and no other, each with a comment", () => {
		assert.deepEqual(
			[...example.keys()].sort(),
			[...ENV_VARS, ...FOR_COMPOSE].sort(),
		);
		for (const [name, { above }] of example) assert.match(above, /^# .+\.$/, name);
	});

	test("leaves empty what only a person can decide, so that nobody forgets it", () => {
		const empty = [...example].filter(([, v]) => v.isSet && v.value === "");
		assert.deepEqual(
			empty.map(([name]) => name),
			TO_FILL_IN,
		);
	});

	test("shows values that can be used", () => {
		const filled: Record<string, string> = {
			PUBLIC_URL: "https://rollcall.example.com",
			SESSION_SECRET: "a secret for the tests, long enough",
			NTFY_TOPIC: "ops",
		};
		const env = (name: string) => filled[name] ?? example.get(name)?.value;
		const { options, port } = resolveEnvOptions(env);
		assert.equal(String(port), PORT);
		const { auth, identityUrl, ...own } = options;
		resolveOptions({ ...own, logger: createNoopClog() });
		resolveOptions({ ...own, identityUrl, logger: createNoopClog() });
		assert.equal(auth, "users");
		resolveSmtpOptions(env);
	});
});

describe("the example of a config directory", () => {
	const DIR = join(ROOT, "examples/config");
	const load = () =>
		loadConfigModule(join(DIR, "rollcall.config.js"), { logger: createNoopClog() });

	test("lets nobody in before the hashes are in it, and then everyone", async () => {
		const warnings: unknown[] = [];
		const logger = {
			...createNoopClog(),
			warn: (line: unknown) => warnings.push(line),
		};
		const people = await loadPeople(DIR, logger);
		assert.deepEqual(
			people.map(({ email }) => email),
			["jana@example.com", "petr@example.com"],
		);
		assert.deepEqual(warnings, []);
		const ids = people.map(({ id }) => id);
		assert.equal((await loadPasswords(DIR, logger)).length, 0);
		assert.equal(warnings.length, 1);

		const rows = read("examples/config/passwords.csv").trim().split("\n").slice(1);
		assert.deepEqual(
			rows,
			ids.map((id) => `${id};PUT A HASH HERE`),
		);
	});

	test("calls the page to sign in by the name of the program", () => {
		const texts = JSON.parse(read("examples/config/lang/en.json"));
		assert.deepEqual(texts, { "app.title": "rollcall" });
	});

	test("has the lifecycle states that are the default", async () => {
		const { lifecycleStates } = resolveOptions(await load());
		assert.deepEqual(lifecycleStates, DEFAULT_LIFECYCLE_STATES);
	});

	test("has an adapter that works", async () => {
		const { fast } = (await load()).adapters as { fast: CheckAdapter };
		assert.equal(fast.validate?.({ maxMs: 200 }), null);
		assert.equal(typeof fast.validate?.({}), "string");

		const run = (response: Partial<ProbeResponse>) =>
			runCheck(fast, {
				endpoint: { id: "acme-demo-api", url: "https://api.example.com" },
				settings: { maxMs: 200 },
				timeoutMs: 1000,
				now: () => 0,
				grpcHealth: async () => assert.fail("no gRPC server is asked"),
				probe: async () => ({
					ok: true,
					status: 200,
					headers: null,
					finalUrl: null,
					redirects: [],
					elapsedMs: 150,
					text: async () => "",
					...response,
				}),
			});
		assert.deepEqual(await run({}), {
			ok: true,
			status: 200,
			elapsedMs: 150,
			message: "HTTP 200 in 150 ms",
		});
		assert.equal((await run({ elapsedMs: 250 })).ok, false);
		assert.equal((await run({ status: 500 })).ok, false);
		const error = { kind: "timeout", message: "timeout after 1 s" } as const;
		assert.partialDeepStrictEqual(await run({ ok: false, status: null, error }), {
			ok: false,
			message: error.message,
		});
	});
});

test("`sh` can read the scripts", () => {
	for (const name of ["build-image", "deploy", "smoke-image"]) {
		execFileSync("sh", ["-n", join(ROOT, `scripts/${name}.sh`)]);
	}
});
