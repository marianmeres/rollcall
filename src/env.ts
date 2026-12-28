/**
 * The environment, mapped to options. Pure: it reads only through the getter it is
 * given, so only the boot wrapper and the health check touch `process.env`.
 *
 * @module
 */

import { parseBoolean } from "@marianmeres/parse-boolean";
import { ConfigError, type RollcallOptions } from "./options.ts";

/** A `key → value` lookup; `undefined` for an unset key. */
export type EnvGetter = (key: string) => string | undefined;

/** The mail transport's variables, read by the boot wrapper through the mail package. */
export const SMTP_ENV_VARS: readonly string[] = Object.freeze([
	"SMTP_HOST",
	"SMTP_PORT",
	"SMTP_SECURE",
	"SMTP_USER",
	"SMTP_PASS",
	"SMTP_REPLY_TO",
	"SMTP_EHLO_NAME",
	"SMTP_SERVERNAME",
	"SMTP_TLS_REJECT_UNAUTHORIZED",
	"SMTP_CONNECTION_TIMEOUT_MS",
	"SMTP_SOCKET_TIMEOUT_MS",
]);

/** Every environment variable the package reads. */
export const ENV_VARS: readonly string[] = Object.freeze([
	"HOST",
	"PORT",
	"ROLLCALL_CONFIG",
	"ROLLCALL_DATA_DIR",
	"ROLLCALL_NAME",
	"PUBLIC_URL",
	"MOUNT_PATH",
	"TRUST_PROXY",
	"IDENTITY_URL",
	"ROLLCALL_CONFIG_DIR",
	"SESSION_SECRET",
	"PASSWORDS",
	"ACCESS_GROUPS",
	"AGENT_WRITE_GROUPS",
	"ROLLCALL_AUTH",
	"ROLLCALL_PROBE_TARGETS",
	"ROLLCALL_THEME",
	"NTFY_SERVER",
	"NTFY_TOPIC",
	"NTFY_TOKEN",
	"MAIL_FROM",
	"MAIL_TO",
	...SMTP_ENV_VARS,
]);

/** The default listen address: loopback, so a fresh start is never reachable from outside. */
export const DEFAULT_HOST = "127.0.0.1";
/** The default port. */
export const DEFAULT_PORT = 21480;

/** What the environment says: options, plus what only the boot wrapper uses. */
export interface EnvSettings {
	/** Only the options the environment sets; nothing else is present. */
	options: RollcallOptions;
	host: string;
	port: number;
	/** The config module's path, or `null` for none. */
	configPath: string | null;
	/** `SMTP_HOST` is set: the boot wrapper builds a mail transport from `SMTP_*`. */
	smtp: boolean;
	mailFrom: string | null;
	mailTo: string[];
}

/**
 * Maps the environment to options.
 *
 * Values are trimmed, and an empty value counts as not set. Booleans are parsed strictly.
 * No mail transport is built here; `smtp` says whether the boot wrapper should.
 *
 * @throws {ConfigError} naming the variable whose value cannot be used.
 */
export function resolveEnvOptions(env: EnvGetter): EnvSettings {
	// every variable is read once, up front, so ENV_VARS can be checked against this
	const v: Record<string, string | null> = {};
	for (const key of ENV_VARS) {
		if (SMTP_ENV_VARS.includes(key) && key !== "SMTP_HOST") continue;
		const raw = env(key);
		const value = typeof raw === "string" ? raw.trim() : "";
		v[key] = value === "" ? null : value;
	}
	const get = (key: string): string | null => v[key] ?? null;

	const options: RollcallOptions = {};
	const dataDir = get("ROLLCALL_DATA_DIR");
	if (dataDir) options.dataDir = dataDir;
	const name = get("ROLLCALL_NAME");
	if (name) options.instanceName = name;
	const publicUrl = get("PUBLIC_URL");
	if (publicUrl) options.publicUrl = publicUrl;
	const mountPath = get("MOUNT_PATH");
	if (mountPath) options.mountPath = mountPath;
	const trustProxy = get("TRUST_PROXY");
	if (trustProxy) options.trustProxy = bool(trustProxy, "TRUST_PROXY");
	const auth = get("ROLLCALL_AUTH");
	if (auth) options.auth = oneOf(auth, ["users", "none"] as const, "ROLLCALL_AUTH");
	const identityUrl = get("IDENTITY_URL");
	if (identityUrl) options.identityUrl = identityUrl;
	const configDir = get("ROLLCALL_CONFIG_DIR");
	const sessionSecret = get("SESSION_SECRET");
	const passwords = get("PASSWORDS");
	if (configDir || sessionSecret || passwords) {
		options.idgate = {
			...(configDir ? { configDir } : {}),
			...(sessionSecret ? { sessionSecret } : {}),
			...(passwords ? { passwords: bool(passwords, "PASSWORDS") } : {}),
		};
	}
	const accessGroups = list(get("ACCESS_GROUPS"));
	if (accessGroups.length > 0) options.accessGroups = accessGroups;
	const agentWriteGroups = list(get("AGENT_WRITE_GROUPS"));
	if (agentWriteGroups.length > 0) options.agentWriteGroups = agentWriteGroups;
	const targets = get("ROLLCALL_PROBE_TARGETS");
	if (targets) {
		options.probe = {
			targets: oneOf(targets, ["any", "public"] as const, "ROLLCALL_PROBE_TARGETS"),
		};
	}
	const theme = get("ROLLCALL_THEME");
	if (theme) options.ui = { theme };

	const topic = get("NTFY_TOPIC");
	const server = get("NTFY_SERVER");
	const token = get("NTFY_TOKEN");
	if (topic) {
		options.alerts = {
			ntfy: {
				topic,
				...(server ? { server } : {}),
				...(token ? { token } : {}),
			},
		};
	} else if (server || token) {
		throw new ConfigError(
			`${server ? "NTFY_SERVER" : "NTFY_TOKEN"} is set but NTFY_TOPIC is not`,
			"NTFY_TOPIC",
		);
	}

	const smtp = get("SMTP_HOST") !== null;
	const mailFrom = get("MAIL_FROM");
	if (smtp && !mailFrom) {
		throw new ConfigError("SMTP_HOST is set, so a sender is required", "MAIL_FROM");
	}
	return {
		options,
		host: get("HOST") ?? DEFAULT_HOST,
		port: port(get("PORT")),
		configPath: get("ROLLCALL_CONFIG"),
		smtp,
		mailFrom,
		mailTo: list(get("MAIL_TO")),
	};
}

/** What is between the commas. */
function list(value: string | null): string[] {
	return (value ?? "")
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

function bool(value: string, name: string): boolean {
	try {
		return parseBoolean(value, { strict: true });
	} catch {
		throw new ConfigError(`not a yes or no value ("${value}")`, name);
	}
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
	if ((allowed as readonly string[]).includes(value)) return value as T;
	throw new ConfigError(
		`must be one of ${allowed.map((a) => `"${a}"`).join(", ")} (got "${value}")`,
		name,
	);
}

function port(value: string | null): number {
	if (value === null) return DEFAULT_PORT;
	const n = Number(value);
	if (!/^\d+$/.test(value) || !Number.isInteger(n) || n > 65535) {
		throw new ConfigError(
			`must be a whole number from 0 to 65535 (got "${value}")`,
			"PORT",
		);
	}
	return n;
}
