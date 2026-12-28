import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import { resolveSmtpOptions } from "@marianmeres/send-email";
import { ENV_VARS, resolveEnvOptions, SMTP_ENV_VARS } from "../src/env.ts";
import { ConfigError, resolveOptions } from "../src/options.ts";

const envOf =
	(vars: Record<string, string>) =>
	(key: string): string | undefined =>
		vars[key];

function refuses(vars: Record<string, string>, option: string): void {
	assert.throws(
		() => resolveEnvOptions(envOf(vars)),
		(e: unknown) => {
			assert.ok(
				e instanceof ConfigError,
				`expected a ConfigError, got ${String(e)}`,
			);
			assert.equal(e.option, option);
			return true;
		},
	);
}

describe("resolveEnvOptions", () => {
	test("an empty environment sets no option and listens on loopback, port 21480", () => {
		assert.deepEqual(resolveEnvOptions(envOf({})), {
			options: {},
			host: "127.0.0.1",
			port: 21480,
			configPath: null,
			smtp: false,
			mailFrom: null,
			mailTo: [],
		});
	});

	test("every variable maps to its option", () => {
		const r = resolveEnvOptions(
			envOf({
				HOST: "0.0.0.0",
				PORT: "8080",
				ROLLCALL_CONFIG: "/config/rollcall.config.js",
				ROLLCALL_DATA_DIR: "/data",
				ROLLCALL_NAME: "ops",
				PUBLIC_URL: "https://ops.example.com",
				MOUNT_PATH: "/rollcall",
				TRUST_PROXY: "yes",
				IDENTITY_URL: "http://idgate:21499/id",
				ROLLCALL_CONFIG_DIR: "/config",
				SESSION_SECRET: "s".repeat(40),
				PASSWORDS: "on",
				ACCESS_GROUPS: "ops, board",
				AGENT_WRITE_GROUPS: "deployers",
				ROLLCALL_AUTH: "none",
				ROLLCALL_PROBE_TARGETS: "public",
				ROLLCALL_THEME: "slate",
				NTFY_SERVER: "https://ntfy.example.com",
				NTFY_TOPIC: "ops-alerts",
				NTFY_TOKEN: "tk_123",
				SMTP_HOST: "smtp.example.com",
				MAIL_FROM: "rollcall@example.com",
				MAIL_TO: "ops@example.com, oncall@example.com,",
			}),
		);
		assert.deepEqual(r, {
			options: {
				dataDir: "/data",
				instanceName: "ops",
				publicUrl: "https://ops.example.com",
				mountPath: "/rollcall",
				trustProxy: true,
				auth: "none",
				identityUrl: "http://idgate:21499/id",
				idgate: {
					configDir: "/config",
					sessionSecret: "s".repeat(40),
					passwords: true,
				},
				accessGroups: ["ops", "board"],
				agentWriteGroups: ["deployers"],
				probe: { targets: "public" },
				ui: { theme: "slate" },
				alerts: {
					ntfy: {
						server: "https://ntfy.example.com",
						topic: "ops-alerts",
						token: "tk_123",
					},
				},
			},
			host: "0.0.0.0",
			port: 8080,
			configPath: "/config/rollcall.config.js",
			smtp: true,
			mailFrom: "rollcall@example.com",
			mailTo: ["ops@example.com", "oncall@example.com"],
		});
	});

	test("the options it returns resolve", () => {
		const r = resolveEnvOptions(
			envOf({ MOUNT_PATH: "/rollcall", TRUST_PROXY: "off", NTFY_TOPIC: "ops" }),
		);
		const o = resolveOptions({ ...r.options, logger: createNoopClog() });
		assert.equal(o.mountPath, "/rollcall");
		assert.equal(o.trustProxy, false);
		assert.equal(o.alerts.ntfy?.topic, "ops");
	});

	test("an empty or blank value counts as not set, and values are trimmed", () => {
		const r = resolveEnvOptions(
			envOf({
				ROLLCALL_CONFIG: "",
				PORT: "  ",
				HOST: " ",
				ROLLCALL_NAME: "  ops  ",
			}),
		);
		assert.equal(r.configPath, null);
		assert.equal(r.port, 21480);
		assert.equal(r.host, "127.0.0.1");
		assert.deepEqual(r.options, { instanceName: "ops" });
	});

	test("ntfy needs only the topic", () => {
		assert.deepEqual(resolveEnvOptions(envOf({ NTFY_TOPIC: "ops" })).options, {
			alerts: { ntfy: { topic: "ops" } },
		});
	});

	test("PORT 0 is allowed: the operating system picks one", () => {
		assert.equal(resolveEnvOptions(envOf({ PORT: "0" })).port, 0);
	});

	test("TRUST_PROXY is parsed strictly", () => {
		assert.equal(
			resolveEnvOptions(envOf({ TRUST_PROXY: "1" })).options.trustProxy,
			true,
		);
		assert.equal(
			resolveEnvOptions(envOf({ TRUST_PROXY: "false" })).options.trustProxy,
			false,
		);
		refuses({ TRUST_PROXY: "maybe" }, "TRUST_PROXY");
	});

	test("PASSWORDS is parsed strictly", () => {
		const { idgate } = resolveEnvOptions(envOf({ PASSWORDS: "off" })).options;
		assert.deepEqual(idgate, { passwords: false });
		refuses({ PASSWORDS: "maybe" }, "PASSWORDS");
	});

	test("ROLLCALL_AUTH is users or none", () => {
		refuses({ ROLLCALL_AUTH: "open" }, "ROLLCALL_AUTH");
	});

	test("ROLLCALL_PROBE_TARGETS is any or public", () => {
		refuses({ ROLLCALL_PROBE_TARGETS: "private" }, "ROLLCALL_PROBE_TARGETS");
	});

	for (const port of ["abc", "70000", "-1", "1.5", "80a"]) {
		test(`a PORT of "${port}" is refused`, () => refuses({ PORT: port }, "PORT"));
	}

	test("NTFY_SERVER or NTFY_TOKEN without NTFY_TOPIC is refused", () => {
		refuses({ NTFY_SERVER: "https://ntfy.example.com" }, "NTFY_TOPIC");
		refuses({ NTFY_TOKEN: "tk" }, "NTFY_TOPIC");
	});

	test("SMTP_HOST without MAIL_FROM is refused", () => {
		refuses({ SMTP_HOST: "smtp.example.com" }, "MAIL_FROM");
	});

	test("it builds no mail transport, it only says whether to", () => {
		const r = resolveEnvOptions(
			envOf({ SMTP_HOST: "smtp.example.com", MAIL_FROM: "a@b.co" }),
		);
		assert.equal(r.smtp, true);
		assert.equal(r.options.alerts, undefined);
	});
});

describe("ENV_VARS", () => {
	test("is exactly what the mapper and the mail transport read", () => {
		const read = new Set<string>();
		const set: Record<string, string> = {
			SMTP_HOST: "smtp.example.com",
			MAIL_FROM: "rollcall@example.com",
		};
		const recording = (key: string): string | undefined => {
			read.add(key);
			return set[key];
		};
		resolveEnvOptions(recording);
		resolveSmtpOptions(recording);
		assert.deepEqual([...read].sort(), [...ENV_VARS].sort());
	});

	test("lists each name once, and the SMTP names are part of it", () => {
		assert.equal(new Set(ENV_VARS).size, ENV_VARS.length);
		for (const name of SMTP_ENV_VARS) assert.ok(ENV_VARS.includes(name), name);
	});
});
