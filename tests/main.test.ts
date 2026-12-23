import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveBootSettings } from "../src/main.ts";
import { ConfigError } from "../src/options.ts";
import { CLIENT_DIR } from "./helpers.ts";

let dir = "";

before(async () => {
	dir = await mkdtemp(join(tmpdir(), "rollcall-main-"));
});

after(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
});

const boot = (vars: Record<string, string>) => resolveBootSettings((key) => vars[key]);

const SMTP = {
	SMTP_HOST: "smtp.example.com",
	MAIL_FROM: "rollcall@example.com",
	MAIL_TO: "ops@example.com,oncall@example.com",
};

describe("resolveBootSettings", () => {
	test("an empty environment sets no option", async () => {
		assert.deepEqual(await boot({}), { options: {}, host: "127.0.0.1", port: 21480 });
	});

	test("the environment becomes options, a host and a port", async () => {
		const vars = { HOST: "0.0.0.0", PORT: "0", ROLLCALL_NAME: "ops" };
		assert.deepEqual(await boot(vars), {
			options: { instanceName: "ops" },
			host: "0.0.0.0",
			port: 0,
		});
	});

	test("SMTP_HOST adds a mail transport, next to ntfy", async () => {
		const { alerts } = (await boot({ ...SMTP, NTFY_TOPIC: "ops" })).options;
		assert.deepEqual(alerts?.ntfy, { topic: "ops" });
		assert.equal(typeof alerts?.email?.transport.send, "function");
		assert.equal(alerts?.email?.from, "rollcall@example.com");
		assert.deepEqual(alerts?.email?.to, ["ops@example.com", "oncall@example.com"]);
	});

	test("without SMTP_HOST there is no mail", async () => {
		const { options } = await boot({ MAIL_FROM: SMTP.MAIL_FROM });
		assert.equal(options.alerts, undefined);
	});

	test("an SMTP value that cannot be used is a ConfigError that names it", async () => {
		await assert.rejects(boot({ ...SMTP, SMTP_PORT: "many" }), (e: unknown) => {
			assert.ok(e instanceof ConfigError, `expected a ConfigError, got ${e}`);
			assert.match(e.message, /SMTP_PORT/);
			return true;
		});
	});

	test("the config module is merged over the environment, and can read it", async () => {
		const file = join(dir, "rollcall.config.mjs");
		await writeFile(
			file,
			`export default (env) => ({
				instanceName: env.instanceName + " two",
				alerts: { settleSec: 5 },
			});`,
		);
		const { options } = await boot({
			...SMTP,
			ROLLCALL_CONFIG: file,
			ROLLCALL_NAME: "ops",
			MOUNT_PATH: "/rollcall",
		});
		assert.equal(options.instanceName, "ops two");
		assert.equal(options.mountPath, "/rollcall");
		assert.equal(options.alerts?.settleSec, 5);
		assert.equal(options.alerts?.email?.from, "rollcall@example.com");
	});
});

describe("the program", () => {
	/** Runs it with only these variables. */
	function run(env: Record<string, string>) {
		const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
		const child = spawn(process.execPath, [main], { env, cwd: dir });
		const seen = { out: "", err: "" };
		child.stdout.on("data", (chunk) => (seen.out += chunk));
		child.stderr.on("data", (chunk) => (seen.err += chunk));
		const exited = new Promise<number | null>((resolve) =>
			child.once("close", (code) => resolve(code)),
		);
		return { child, seen, exited };
	}

	test("says where it listens, answers there, and ends on SIGTERM", async () => {
		// without a client it would warn, and whether there is a build is not up to the test
		const config = join(dir, "client.config.mjs");
		const options = JSON.stringify({ clientDir: CLIENT_DIR });
		await writeFile(config, `export default ${options};`);
		const { child, seen, exited } = run({
			PORT: "0",
			MOUNT_PATH: "/rollcall",
			ROLLCALL_CONFIG: config,
		});
		try {
			const url = await new Promise<string>((resolve, reject) => {
				child.stdout.on("data", () => {
					const found = /http:\/\/127\.0\.0\.1:\d+\/rollcall/.exec(seen.out);
					if (found) resolve(found[0]);
				});
				exited.then((code) => reject(new Error(`exited ${code}: ${seen.err}`)));
			});
			const response = await fetch(`${url}/health`);
			assert.equal(response.status, 200);
			child.kill("SIGTERM");
			assert.equal(await exited, 0);
			assert.equal(seen.out.trim().split("\n").length, 1);
			assert.equal(seen.err, "");
		} finally {
			child.kill("SIGKILL");
		}
	});

	test("a setting that cannot be used ends it with one line and no stack", async () => {
		const { seen, exited } = run({ PORT: "0", HOST: "0.0.0.0" });
		assert.equal(await exited, 1);
		assert.match(seen.err, /^auth: no people are configured[^\n]*\n$/);
	});
});
