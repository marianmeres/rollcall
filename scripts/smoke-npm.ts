/**
 * `pnpm run smoke:npm`: does the package work for somebody who installs it?
 *
 * It builds and packs the package, checks what is in the tarball, installs that into an empty
 * project outside this repository, and from there starts a server and uses it.
 *
 * It is not a part of `ci`, because npm fetches the dependencies from the registry. It never
 * publishes anything.
 *
 * @module
 */

import assert from "node:assert/strict";
import { type ExecFileException, execFile } from "node:child_process";
import {
	access,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as sourceIndex from "../src/index.ts";
import * as sourceKit from "../src/kit.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const NAME = "@marianmeres/rollcall";

/** What the tarball may hold. */
const ALLOWED = [/^dist\//, /^docs\//, /^package\.json$/, /^LICENSE$/, /^README\.md$/];

/** What it may not hold, not even below a directory that is allowed. */
const DENIED = [
	/(^|\/)tmp\//,
	/(^|\/)tests\//,
	/(^|\/)client\/src\//,
	/(^|\/)\.env/,
	/\.sqlite/,
];

/** What it is of no use without. */
const REQUIRED = [
	"package.json",
	"LICENSE",
	"README.md",
	"docs/contract.md",
	"dist/index.js",
	"dist/index.d.ts",
	"dist/kit.js",
	"dist/kit.d.ts",
	"dist/main.js",
	"dist/healthcheck.js",
	"dist/cli/hash-password.js",
	"dist/client/index.html",
];

const COMMAND_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** Runs a command to its end and returns what it printed, which is only shown if it fails. */
function run(
	command: string,
	args: string[],
	{ cwd = ROOT, env = process.env }: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
	return new Promise((resolve, reject) => {
		const options = { cwd, env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 2 ** 26 };
		const done = (e: ExecFileException | null, stdout: string, stderr: string) => {
			if (!e) return resolve(stdout);
			const how = e.killed ? `was ended by ${e.signal}` : `failed (${e.code})`;
			const line = [command, ...args].join(" ");
			reject(new Error(`${line} ${how}\n${stdout}${stderr}`));
		};
		execFile(command, args, options, done);
	});
}

/** Without what `pnpm run` adds, which npm would take for its own configuration. */
function envOfAStranger(): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !/^p?npm_/i.test(key)),
	);
}

/** Packs the package into `dir` and returns the path of the tarball. */
async function pack(dir: string): Promise<string> {
	await run("pnpm", ["pack", "--pack-destination", dir]);
	const [file = "", ...others] = await readdir(dir);
	assert.ok(file.endsWith(".tgz") && others.length === 0, "there is not one tarball");
	return join(dir, file);
}

async function checkFiles(tarball: string): Promise<void> {
	const files = (await run("tar", ["-tzf", tarball]))
		.split("\n")
		.filter((line) => line !== "" && !line.endsWith("/"))
		.map((line) => line.replace(/^package\//, ""));
	const tooMany = files.filter(
		(file) =>
			!ALLOWED.some((allowed) => allowed.test(file)) ||
			DENIED.some((denied) => denied.test(file)),
	);
	assert.deepEqual(tooMany, [], "the tarball holds what must not be published");
	const missing = REQUIRED.filter((file) => !files.includes(file));
	assert.deepEqual(missing, [], "the tarball lacks what it needs");

	const { size } = await stat(tarball);
	console.log(`the tarball has ${files.length} files and ${Math.ceil(size / 1024)} kB`);
}

/** Installs the tarball into a new project in `dir`. */
async function install(tarball: string, dir: string): Promise<void> {
	const manifest = { name: "smoke", version: "1.0.0", private: true, type: "module" };
	await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
	await run(
		"npm",
		["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball],
		{ cwd: dir, env: envOfAStranger() },
	);
}

/** Imports what a module in `dir` gets for `specifier`, which has to be the installed one. */
async function importFrom<T extends object>(
	dir: string,
	specifier: string,
	source: T,
): Promise<T> {
	const file = createRequire(join(dir, "package.json")).resolve(specifier);
	assert.ok(
		file.startsWith(dir + sep),
		`${specifier} is not the installed one: ${file}`,
	);
	const installed = await import(pathToFileURL(file).href);
	assert.deepEqual(Object.keys(installed), Object.keys(source), specifier);
	return installed;
}

async function get(url: string | URL): Promise<Response> {
	const response = await fetch(url, {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	assert.equal(response.status, 200, `GET ${url}`);
	return response;
}

/** Starts the installed package with its data in `dataDir`, and uses it over HTTP. */
async function use(project: string, dataDir: string): Promise<void> {
	const { createRollcall, startServer } = await importFrom(project, NAME, sourceIndex);
	const { createReporter } = await importFrom(project, `${NAME}/kit`, sourceKit);
	const { version } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));

	const rollcall = await createRollcall({ dataDir, instanceName: "smoke" });
	let server: sourceIndex.RollcallServer;
	try {
		server = await startServer(rollcall, { host: "127.0.0.1", port: 0 });
	} catch (e) {
		await rollcall.close();
		throw e;
	}
	try {
		const pageUrl = `${server.url}/`;
		const page = await (await get(pageUrl)).text();
		const asset = /src="(\.\/assets\/[^"]+\.js)"/.exec(page)?.[1];
		assert.ok(asset, "the page names no script in assets/");
		assert.notEqual(await (await get(new URL(asset, pageUrl))).text(), "", asset);

		const theme = await get(`${server.url}/theme.css`);
		assert.match(await theme.text(), /--stuic-color-background:/);

		const health = (await (await get(`${server.url}/health`)).json()) as object;
		assert.partialDeepStrictEqual(health, { status: "ok", version });

		const boot = (await (await get(`${server.url}/api/boot`)).json()) as object;
		assert.partialDeepStrictEqual(boot, { instanceName: "smoke", auth: "open" });

		// without a URL it gets no check, so nothing here asks another host
		const id = "acme-demo-api";
		const fields = { name: "Acme demo API", kind: "api" };
		const created = await createReporter({ url: server.url, id }).register(fields);
		assert.deepEqual(created, { ok: true, status: 201, frozen: false });
		const endpoint = await (await get(`${server.url}/api/endpoints/${id}`)).json();
		assert.partialDeepStrictEqual(endpoint as object, { id, ...fields });
	} finally {
		await server.close();
	}
	await access(join(dataDir, "rollcall.sqlite"));
}

async function smoke(work: string): Promise<void> {
	const dir = async (name: string): Promise<string> => {
		const path = join(work, name);
		await mkdir(path);
		return path;
	};

	console.log("building");
	await run("pnpm", ["run", "build"]);
	const tarball = await pack(await dir("pack"));
	await checkFiles(tarball);

	console.log("installing it into an empty project");
	const project = await dir("project");
	await install(tarball, project);

	console.log("starting the installed package");
	await use(project, join(work, "data"));
}

// the real path, because that is the one a module is resolved to
const work = await realpath(await mkdtemp(join(tmpdir(), "rollcall-smoke-npm-")));
try {
	await smoke(work);
	console.log("smoke:npm passed");
} catch (e) {
	console.error("smoke:npm failed:", e);
	process.exitCode = 1;
} finally {
	await rm(work, { recursive: true, force: true });
}
