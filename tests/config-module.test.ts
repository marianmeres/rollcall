import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import { loadConfigModule, mergeOptions } from "../src/config-module.ts";
import { ConfigError, type RollcallOptions, resolveOptions } from "../src/options.ts";

let dir = "";
let n = 0;

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "rollcall-config-"));
});

after(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
});

/** Writes a module under a fresh name, so the import cache never hands back an old one. */
async function moduleFile(source: string, ext = ".mjs"): Promise<string> {
	const file = join(dir, `config-${++n}${ext}`);
	await writeFile(file, source);
	return file;
}

function refuses(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
	return assert.rejects(promise, (e: unknown) => {
		assert.ok(e instanceof ConfigError, `expected a ConfigError, got ${String(e)}`);
		assert.equal(e.option, "ROLLCALL_CONFIG");
		assert.match(e.message, pattern);
		return true;
	});
}

const fromEnv: RollcallOptions = {
	instanceName: "from-env",
	publicUrl: "https://ops.example.com",
	probe: { targets: "public" },
	alerts: { ntfy: { topic: "ops" } },
	ui: { theme: "slate" },
};

describe("loadConfigModule", () => {
	test("with no path there is no config module", async () => {
		for (const path of [undefined, null, "", "   "]) {
			const r = await loadConfigModule(path, fromEnv);
			assert.deepEqual(r, fromEnv);
			assert.notEqual(r, fromEnv);
		}
	});

	test("a path that does not exist is a ConfigError", async () => {
		await refuses(
			loadConfigModule(join(dir, "missing.js"), fromEnv),
			/does not exist/,
		);
	});

	test("a directory is not a config module", async () => {
		const sub = join(dir, "a-directory");
		await mkdir(sub);
		await refuses(loadConfigModule(sub, fromEnv), /does not exist/);
	});

	test("an object export merges over the environment", async () => {
		const file = await moduleFile(`
			export default {
				instanceName: "from-module",
				kinds: ["api", "db"],
				probe: { intervalSec: 30 },
				alerts: { settleSec: 5 },
				ui: { themeCss: ":root{}" },
				backup: false,
			};
		`);
		assert.deepEqual(await loadConfigModule(file, fromEnv), {
			instanceName: "from-module",
			publicUrl: "https://ops.example.com",
			kinds: ["api", "db"],
			probe: { targets: "public", intervalSec: 30 },
			alerts: { ntfy: { topic: "ops" }, settleSec: 5 },
			ui: { theme: "slate", themeCss: ":root{}" },
			backup: false,
		});
	});

	test("a nested section merges one level deep only", async () => {
		const file = await moduleFile(
			`export default { alerts: { ntfy: { topic: "other", token: "tk" } } };`,
		);
		const r = await loadConfigModule(file, {
			alerts: {
				settleSec: 9,
				ntfy: { topic: "ops", server: "https://ntfy.example.com" },
			},
		});
		assert.deepEqual(r.alerts, {
			settleSec: 9,
			ntfy: { topic: "other", token: "tk" },
		});
	});

	test("a key set to undefined changes nothing", async () => {
		const file = await moduleFile(
			`export default { publicUrl: undefined, probe: { targets: undefined, downAfter: 5 } };`,
		);
		const r = await loadConfigModule(file, fromEnv);
		assert.equal(r.publicUrl, "https://ops.example.com");
		assert.deepEqual(r.probe, { targets: "public", downAfter: 5 });
	});

	test("a function export receives the environment's options, and its result is merged", async () => {
		const file = await moduleFile(`
			export default (env) => ({
				instanceName: env.instanceName + "+module",
				probe: { concurrency: 2 },
			});
		`);
		const r = await loadConfigModule(file, fromEnv);
		assert.equal(r.instanceName, "from-env+module");
		assert.deepEqual(r.probe, { targets: "public", concurrency: 2 });
		assert.equal(r.publicUrl, "https://ops.example.com");
	});

	test("an async function export is awaited", async () => {
		const file = await moduleFile(
			`export default async () => ({ instanceName: "later" });`,
		);
		assert.equal((await loadConfigModule(file, fromEnv)).instanceName, "later");
	});

	test("the function cannot change the caller's object", async () => {
		const file = await moduleFile(
			`export default (env) => { env.instanceName = "mutated"; return {}; };`,
		);
		const base: RollcallOptions = { instanceName: "kept" };
		await loadConfigModule(file, base);
		assert.equal(base.instanceName, "kept");
	});

	test("a plain .js file loads, as the image mounts it", async () => {
		const file = await moduleFile(
			`export default { instanceName: "plain-js" };`,
			".js",
		);
		assert.equal((await loadConfigModule(file, {})).instanceName, "plain-js");
	});

	test("a relative path is resolved against the working directory", async () => {
		const file = await moduleFile(`export default { instanceName: "relative" };`);
		const r = await loadConfigModule(relative(process.cwd(), file), {});
		assert.equal(r.instanceName, "relative");
	});

	test("a custom adapter defined in the module reaches the resolved options", async () => {
		const file = await moduleFile(`
			export default {
				adapters: {
					tcp: { label: "TCP", run: async () => ({ ok: true, message: "open" }) },
				},
			};
		`);
		const o = resolveOptions({
			...(await loadConfigModule(file, {})),
			logger: createNoopClog(),
		});
		assert.equal(o.adapters.tcp?.label, "TCP");
	});

	for (const [label, source] of [
		["a default export of a number", "export default 42;"],
		["a default export of a list", "export default [];"],
		["a default export of null", "export default null;"],
		["a function export returning a number", "export default () => 1;"],
		["a module without a default export", "export const options = {};"],
	] as const) {
		test(`${label} is a ConfigError`, async () => {
			await refuses(
				loadConfigModule(await moduleFile(source), {}),
				/default-export/,
			);
		});
	}

	test("a module that fails to load is a ConfigError with the reason", async () => {
		const file = await moduleFile("export default {");
		await refuses(loadConfigModule(file, {}), /failed to load/);
	});
});

describe("mergeOptions", () => {
	test("replaces top-level keys and merges the five sections", () => {
		const r = mergeOptions(
			{ kinds: ["api"], freeze: { graceSec: 60 }, retention: { sampleDays: 7 } },
			{ kinds: ["ui"], freeze: { graceSec: 120 }, backup: { keep: 3 } },
		);
		assert.deepEqual(r, {
			kinds: ["ui"],
			freeze: { graceSec: 120 },
			retention: { sampleDays: 7 },
			backup: { keep: 3 },
		});
	});

	test("replaces a section that is not an object on one side", () => {
		const r = mergeOptions({ backup: { keep: 3 } }, { backup: false });
		assert.equal(r.backup, false);
	});
});
