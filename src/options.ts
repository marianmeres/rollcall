/**
 * The options object every module reads: its shape, its defaults and its validation.
 *
 * `resolveOptions` is pure: it applies every default and refuses a bad value with a
 * `ConfigError` that names the option. Nothing here reads the environment, opens a
 * database, a socket or a file.
 *
 * @module
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIPv4 } from "node:net";
import { fileURLToPath } from "node:url";
import { createClog, type Logger } from "@marianmeres/clog";
import {
	ConfigError as IdgateConfigError,
	type IdgateOptions,
	resolveOptions as resolveIdgateOptions,
} from "@marianmeres/idgate";
import type { EmailTransport } from "@marianmeres/send-email";
import type { Driver } from "@marianmeres/sqlkit";
import type { CheckAdapter } from "./probe/types.ts";
import { isEmail } from "./text.ts";
import { realTimers, type Timers } from "./time.ts";

export type {
	AdapterField,
	CheckAdapter,
	CheckContext,
	CheckResult,
	GrpcHealthResponse,
	ProbeResponse,
} from "./probe/types.ts";
export type { Timers } from "./time.ts";

/**
 * The settings of rollcall's own idgate, as `createIdgate` takes them. Those that follow from
 * rollcall's own options are not among them, and none is required by its type, because the
 * environment and the config module can each bring a part.
 */
export type OwnIdgateOptions = Partial<
	Omit<
		IdgateOptions,
		| "publicUrl"
		| "cookiePath"
		| "cookieDomain"
		| "allowedOrigins"
		| "mainSiteUrl"
		| "logDir"
		| "logGroups"
		| "ipCountryDb"
		| "logRetentionMonths"
		| "onAccess"
		| "logger"
		| "now"
	>
>;

/** A lifecycle state. Code never tests a state by name, only by its two flags. */
export interface LifecycleState {
	name: string;
	label?: string;
	alertWhenDown: boolean;
	zombieWhenUp: boolean;
}

/** Everything rollcall can be told. Every key is optional. */
export interface RollcallOptions {
	/** Where the database file and the backups live. Default: an in-memory database. */
	dataDir?: string;
	/** A SQLite driver supplied by the host, instead of `dataDir`. */
	db?: Driver;
	instanceName?: string;
	/** The address people reach rollcall at, `http` or `https`. */
	publicUrl?: string;
	/** Empty, or `/segment…` without a trailing slash. */
	mountPath?: string;
	trustProxy?: boolean | { allowedHosts?: string[] };
	/**
	 * Where this server reaches the idgate of the site that rollcall is a part of. People sign
	 * in there, and `idgate` counts for nothing.
	 */
	identityUrl?: string;
	/** An idgate of rollcall's own, below its address at `/id`. `configDir` turns it on. */
	idgate?: OwnIdgateOptions;
	/** `"none"` runs without a sign-in on any address. */
	auth?: "users" | "none";
	/** Only who is in one of these groups may use rollcall. Empty: everyone idgate knows. */
	accessGroups?: string[];
	/**
	 * The agents idgate knows may write when they are in one of these groups, and else only
	 * read. It is not about people, nor about the agents made in rollcall.
	 */
	agentWriteGroups?: string[];
	/** Suggestions for an endpoint's kind; any other value is accepted too. */
	kinds?: string[];
	lifecycleStates?: LifecycleState[];
	/** The headings a new endpoint's notes start from. */
	notesTemplate?: string[];
	/** Custom check adapters by name, next to the built-in `http`, `json`, `html` and `grpc`. */
	adapters?: Record<string, CheckAdapter>;
	probe?: {
		intervalSec?: number;
		timeoutSec?: number;
		downAfter?: number;
		concurrency?: number;
		targets?: "any" | "public";
		maxBodyBytes?: number;
		userAgent?: string;
	};
	alerts?: {
		settleSec?: number;
		ntfy?: { server?: string; topic: string; token?: string };
		email?: { transport: EmailTransport; from: string; to?: string[] };
	};
	freeze?: { graceSec?: number };
	retention?: { sampleDays?: number };
	backup?: false | { everyHours?: number; keep?: number };
	ui?: {
		refreshSec?: number;
		/** The name of a bundled theme. */
		theme?: string;
		/** The other bundled themes that a person may choose for their browser. */
		themes?: string[];
		/** CSS after `theme`. The ones in `themes` go without it. */
		themeCss?: string;
	};
	logger?: Logger;
	/** The built client. Default: `dist/client` next to the package. */
	clientDir?: string;
	// test seams
	now?: () => number;
	timers?: Timers;
	fetch?: typeof fetch;
	lookup?: (host: string) => Promise<string[]>;
}

/** A lifecycle state after resolving: the label falls back to the name. */
export interface ResolvedLifecycleState {
	name: string;
	label: string;
	alertWhenDown: boolean;
	zombieWhenUp: boolean;
}

/** The options with every default applied. Every module reads this, never the raw input. */
export interface ResolvedOptions {
	dataDir: string | null;
	db: Driver | null;
	instanceName: string;
	/** Without a trailing slash. */
	publicUrl: string | null;
	mountPath: string;
	trustProxy: boolean | { allowedHosts?: string[] };
	/** Without a trailing slash. */
	identityUrl: string | null;
	/** All that `createIdgate` needs, or `null` when rollcall runs none of its own. */
	idgate: IdgateOptions | null;
	auth: "users" | "none";
	/** In lower case, as idgate gives them. */
	accessGroups: string[];
	agentWriteGroups: string[];
	kinds: string[];
	lifecycleStates: ResolvedLifecycleState[];
	notesTemplate: string[];
	adapters: Record<string, CheckAdapter>;
	probe: {
		intervalSec: number;
		timeoutSec: number;
		downAfter: number;
		concurrency: number;
		targets: "any" | "public";
		maxBodyBytes: number;
		userAgent: string | null;
	};
	alerts: {
		settleSec: number;
		ntfy: { server: string; topic: string; token: string | null } | null;
		email: { transport: EmailTransport; from: string; to: string[] } | null;
	};
	freeze: { graceSec: number };
	retention: { sampleDays: number };
	backup: false | { everyHours: number; keep: number };
	ui: {
		refreshSec: number;
		theme: string;
		/** All that a person can choose from, each once. The first is always `theme`. */
		themes: string[];
		themeCss: string | null;
	};
	logger: Logger;
	clientDir: string;
	now: () => number;
	timers: Timers;
	fetch: typeof fetch;
	lookup: (host: string) => Promise<string[]>;
}

/** A setting that cannot be used. The message starts with the option's name. */
export class ConfigError extends Error {
	/** The option or environment variable the error is about, when there is one. */
	readonly option: string | null;

	constructor(message: string, option: string | null = null) {
		super(option ? `${option}: ${message}` : message);
		this.name = "ConfigError";
		this.option = option;
	}
}

/** The default `kinds`. */
export const DEFAULT_KINDS: readonly string[] = Object.freeze([
	"api",
	"ui",
	"app",
	"host",
]);

/** The default `lifecycleStates`. */
export const DEFAULT_LIFECYCLE_STATES: readonly Readonly<ResolvedLifecycleState>[] =
	Object.freeze([
		Object.freeze({
			name: "live",
			label: "Live",
			alertWhenDown: true,
			zombieWhenUp: false,
		}),
		Object.freeze({
			name: "retiring",
			label: "Retiring",
			alertWhenDown: false,
			zombieWhenUp: false,
		}),
		Object.freeze({
			name: "retired",
			label: "Retired",
			alertWhenDown: false,
			zombieWhenUp: true,
		}),
	]);

/** The default `notesTemplate`. */
export const DEFAULT_NOTES_TEMPLATE: readonly string[] = Object.freeze([
	"Deploy",
	"Rollback",
	"Configuration and where secrets live",
	"Shutdown checklist",
	"Gotchas",
]);

/** Names a custom adapter may not take: the built-in adapters, and `none` (no check). */
export const RESERVED_ADAPTER_NAMES: readonly string[] = Object.freeze([
	"http",
	"json",
	"html",
	"grpc",
	"none",
]);

const DEFAULT_NTFY_SERVER = "https://ntfy.sh";
const MOUNT_PATH = /^(\/[A-Za-z0-9._~-]+)+$/;
const NTFY_TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
const THEME = /^[a-z0-9-]+$/;
const GROUP = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** Where rollcall's own idgate is, below the address of rollcall. */
const IDGATE_PATH = "/id";

/**
 * Applies every default and validates every value.
 *
 * An empty string counts as not set.
 *
 * @throws {ConfigError} naming the first option that cannot be used.
 */
export function resolveOptions(options: RollcallOptions = {}): ResolvedOptions {
	// not the type guard: narrowing to a record would lose the option types below
	if (!isPlainObject(options as unknown)) {
		throw new ConfigError("must be an object", "options");
	}

	const dataDir = optString(options.dataDir, "dataDir");
	const db = options.db ?? null;
	if (db && dataDir) throw new ConfigError("set either db or dataDir, not both", "db");

	const mountPath = optString(options.mountPath, "mountPath") ?? "";
	if (mountPath !== "" && !MOUNT_PATH.test(mountPath)) {
		throw new ConfigError(
			`must be empty or "/segment" without a trailing slash (got "${mountPath}")`,
			"mountPath",
		);
	}

	const probe = section(options.probe, "probe");
	const alerts = section(options.alerts, "alerts");
	const freeze = section(options.freeze, "freeze");
	const retention = section(options.retention, "retention");
	const ui = section(options.ui, "ui");

	const theme = themeName(optString(ui.theme, "ui.theme") ?? "zinc", "ui.theme");
	const otherThemes = stringList(ui.themes, [], "ui.themes").map((name, i) =>
		themeName(name, `ui.themes[${i}]`),
	);

	const publicUrl = resolveHttpUrl(options.publicUrl, "publicUrl");
	const trustProxy = resolveTrustProxy(options.trustProxy);
	const email = resolveEmail(alerts.email);
	const logger = options.logger ?? createClog("rollcall");
	const now = fn(options.now, "now") ?? Date.now;

	const auth = oneOf(options.auth, ["users", "none"] as const, "users", "auth");
	const identityUrl = resolveHttpUrl(options.identityUrl, "identityUrl");
	const idgate = identityUrl
		? null
		: resolveIdgate(options.idgate, {
				publicUrl,
				mountPath,
				trustProxy,
				email,
				theme,
				logger,
				now,
			});
	if (auth === "none" && (identityUrl || idgate)) {
		throw new ConfigError(
			`"none" lets everyone in without signing in, so it goes with neither ` +
				"identityUrl nor idgate.configDir",
			"auth",
		);
	}

	return {
		dataDir,
		db,
		instanceName: optString(options.instanceName, "instanceName") ?? "rollcall",
		publicUrl,
		mountPath,
		trustProxy,
		identityUrl,
		idgate,
		auth,
		accessGroups: groupList(options.accessGroups, "accessGroups"),
		agentWriteGroups: groupList(options.agentWriteGroups, "agentWriteGroups"),
		kinds: stringList(options.kinds, DEFAULT_KINDS, "kinds"),
		lifecycleStates: resolveLifecycleStates(options.lifecycleStates),
		notesTemplate: stringList(
			options.notesTemplate,
			DEFAULT_NOTES_TEMPLATE,
			"notesTemplate",
		),
		adapters: resolveAdapters(options.adapters),
		probe: {
			intervalSec: positive(probe.intervalSec, 60, "probe.intervalSec"),
			timeoutSec: positive(probe.timeoutSec, 10, "probe.timeoutSec"),
			downAfter: positive(probe.downAfter, 3, "probe.downAfter", true),
			concurrency: positive(probe.concurrency, 8, "probe.concurrency", true),
			targets: oneOf(
				probe.targets,
				["any", "public"] as const,
				"any",
				"probe.targets",
			),
			maxBodyBytes: positive(
				probe.maxBodyBytes,
				1_048_576,
				"probe.maxBodyBytes",
				true,
			),
			userAgent: optString(probe.userAgent, "probe.userAgent"),
		},
		alerts: {
			settleSec: positive(alerts.settleSec, 60, "alerts.settleSec"),
			ntfy: resolveNtfy(alerts.ntfy),
			email,
		},
		freeze: { graceSec: positive(freeze.graceSec, 900, "freeze.graceSec") },
		retention: {
			sampleDays: positive(retention.sampleDays, 30, "retention.sampleDays"),
		},
		backup: resolveBackup(options.backup),
		ui: {
			refreshSec: positive(ui.refreshSec, 15, "ui.refreshSec"),
			theme,
			themes: [...new Set([theme, ...otherThemes])],
			themeCss: optString(ui.themeCss, "ui.themeCss"),
		},
		logger,
		clientDir:
			optString(options.clientDir, "clientDir") ??
			fileURLToPath(new URL("../dist/client/", import.meta.url)),
		now,
		timers: options.timers ?? realTimers,
		fetch:
			fn(options.fetch, "fetch") ??
			((input, init) => globalThis.fetch(input, init)),
		lookup: fn(options.lookup, "lookup") ?? systemLookup,
	};
}

/**
 * Whether everyone who reaches rollcall is the person `local`, because there is no idgate to
 * sign in through.
 */
export function isOpen(
	options: Pick<ResolvedOptions, "identityUrl" | "idgate">,
): boolean {
	return options.identityUrl === null && options.idgate === null;
}

/**
 * Refuses to serve an open instance on a reachable address (PRODUCT 3.2).
 *
 * When nobody has to sign in and `auth` is not `"none"`, rollcall serves only when `host` is
 * a loopback address and `publicUrl`, when set, has a loopback host.
 *
 * @throws {ConfigError} when it may not serve.
 */
export function assertMayServe(options: ResolvedOptions, host: string): void {
	if (!isOpen(options) || options.auth === "none") return;
	const howTo = `set idgate.configDir or identityUrl for people to sign in`;
	if (!isLoopbackHost(host)) {
		throw new ConfigError(
			`nobody has to sign in, so rollcall listens only on a loopback address ` +
				`(got "${host}"); ${howTo}, or set auth to "none" to run open on purpose`,
			"auth",
		);
	}
	if (options.publicUrl && !isLoopbackHost(new URL(options.publicUrl).hostname)) {
		throw new ConfigError(
			`nobody has to sign in, so the public URL must have a loopback host ` +
				`(got "${options.publicUrl}"); ${howTo}, or set auth to "none"`,
			"publicUrl",
		);
	}
}

/**
 * The address people and agents reach this instance at: the public URL with the mount path,
 * without a trailing slash. `null` without a public URL.
 */
export function publicAddress({
	publicUrl,
	mountPath,
}: Pick<ResolvedOptions, "publicUrl" | "mountPath">): string | null {
	if (publicUrl === null) return null;
	// it may have been given with the mount path in it
	const isMounted = new URL(publicUrl).pathname.endsWith(mountPath);
	return isMounted ? publicUrl : publicUrl + mountPath;
}

/** Whether a host name or address is loopback: `localhost`, `127.0.0.0/8` or `::1`. */
export function isLoopbackHost(host: string): boolean {
	let h = String(host).trim().toLowerCase();
	if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
	if (h === "localhost" || h.endsWith(".localhost")) return true;
	if (h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
	if (h.startsWith("::ffff:")) {
		const rest = h.slice(7);
		// an IPv4 address written inside an IPv6 one, in either notation
		const hex = /^([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(rest);
		if (hex) return Number.parseInt(hex[1] ?? "", 16) >> 8 === 127;
		h = rest;
	}
	return isIPv4(h) && h.startsWith("127.");
}

// --- the parts ------------------------------------------------------------------------

/**
 * What rollcall's own idgate is made with: what was given, and what follows from rollcall's
 * options. idgate checks all of it. `null` without a `configDir`.
 */
function resolveIdgate(
	value: unknown,
	{
		publicUrl,
		mountPath,
		trustProxy,
		email,
		theme,
		logger,
		now,
	}: Pick<
		ResolvedOptions,
		"publicUrl" | "mountPath" | "trustProxy" | "logger" | "now"
	> & { email: ResolvedOptions["alerts"]["email"]; theme: string },
): IdgateOptions | null {
	const given: OwnIdgateOptions = section(value, "idgate");
	const configDir = optString(given.configDir, "idgate.configDir");
	if (configDir === null) return null;

	const address = publicAddress({ publicUrl, mountPath });
	if (address === null) {
		throw new ConfigError("is required for people to sign in", "publicUrl");
	}
	const { pathname } = new URL(`${address}/`);
	if (pathname !== `${mountPath}/`) {
		// its cookies and its page would be for a path that never gets here
		throw new ConfigError(
			`its path must be the mount path when people sign in here (got "${publicUrl}")`,
			"publicUrl",
		);
	}

	const mail = given.mail === undefined ? email : given.mail;
	const options: IdgateOptions = {
		// the one that the rest of the UI is in
		languages: ["en"],
		theme,
		// the first header that `trustProxy` believes, and the one the proxy is told to send
		clientIpHeader: trustProxy ? "x-client-ip" : null,
		// without mail there is no other way in
		passwords: !mail,
		...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)),
		mail: mail && { transport: mail.transport, from: mail.from },
		configDir,
		sessionSecret: given.sessionSecret ?? "",
		publicUrl: address + IDGATE_PATH,
		cookiePath: mountPath || "/",
		mainSiteUrl: `${address}/`,
		logger,
		now,
	};
	try {
		resolveIdgateOptions(options);
	} catch (e) {
		if (e instanceof IdgateConfigError) throw new ConfigError(e.message, "idgate");
		throw e;
	}
	return options;
}

function resolveLifecycleStates(value: unknown): ResolvedLifecycleState[] {
	if (value === undefined || value === null) {
		return DEFAULT_LIFECYCLE_STATES.map((s) => ({ ...s }));
	}
	if (!Array.isArray(value)) throw new ConfigError("must be a list", "lifecycleStates");
	const seen = new Set<string>();
	return value.map((state: unknown, i) => {
		const at = `lifecycleStates[${i}]`;
		if (!isPlainObject(state)) throw new ConfigError("must be an object", at);
		const name = state.name;
		if (typeof name !== "string" || name.trim() === "") {
			throw new ConfigError("must not be empty", `${at}.name`);
		}
		if (seen.has(name))
			throw new ConfigError(`duplicate name "${name}"`, `${at}.name`);
		seen.add(name);
		return {
			name,
			label: optString(state.label, `${at}.label`) ?? name,
			alertWhenDown: state.alertWhenDown === true,
			zombieWhenUp: state.zombieWhenUp === true,
		};
	});
}

function resolveAdapters(value: unknown): Record<string, CheckAdapter> {
	if (value === undefined || value === null) return {};
	if (!isPlainObject(value)) throw new ConfigError("must be an object", "adapters");
	const out: Record<string, CheckAdapter> = {};
	for (const [name, adapter] of Object.entries(value)) {
		const at = `adapters.${name}`;
		if (RESERVED_ADAPTER_NAMES.includes(name)) {
			throw new ConfigError("the name is reserved for a built-in adapter", at);
		}
		if (!isPlainObject(adapter) || typeof adapter.run !== "function") {
			throw new ConfigError("must be an object with a run function", at);
		}
		out[name] = adapter as unknown as CheckAdapter;
	}
	return out;
}

function resolveHttpUrl(value: unknown, name: string): string | null {
	const url = optString(value, name);
	if (url === null) return null;
	assertHttpUrl(url, name);
	return url.replace(/\/+$/, "");
}

function resolveTrustProxy(value: unknown): ResolvedOptions["trustProxy"] {
	if (value === undefined || value === null) return false;
	if (typeof value === "boolean") return value;
	if (isPlainObject(value)) {
		if (value.allowedHosts === undefined) return {};
		return {
			allowedHosts: stringList(value.allowedHosts, [], "trustProxy.allowedHosts"),
		};
	}
	throw new ConfigError("must be a boolean or { allowedHosts }", "trustProxy");
}

function resolveNtfy(value: unknown): ResolvedOptions["alerts"]["ntfy"] {
	if (value === undefined || value === null) return null;
	if (!isPlainObject(value)) throw new ConfigError("must be an object", "alerts.ntfy");
	const topic = value.topic;
	if (typeof topic !== "string" || !NTFY_TOPIC.test(topic)) {
		throw new ConfigError(
			"must be 1 to 64 letters, digits, dashes or underscores",
			"alerts.ntfy.topic",
		);
	}
	const server = optString(value.server, "alerts.ntfy.server") ?? DEFAULT_NTFY_SERVER;
	assertHttpUrl(server, "alerts.ntfy.server");
	return { server, topic, token: optString(value.token, "alerts.ntfy.token") };
}

function resolveEmail(value: unknown): ResolvedOptions["alerts"]["email"] {
	if (value === undefined || value === null) return null;
	if (!isPlainObject(value)) throw new ConfigError("must be an object", "alerts.email");
	const transport = value.transport;
	if (!isPlainObject(transport) || typeof transport.send !== "function") {
		throw new ConfigError("a mail transport is required", "alerts.email.transport");
	}
	const from = optString(value.from, "alerts.email.from");
	if (from === null) throw new ConfigError("a sender is required", "alerts.email.from");
	const to = stringList(value.to, [], "alerts.email.to");
	to.forEach((address, i) => {
		if (!isEmail(address)) {
			throw new ConfigError(
				`not an email address ("${address}")`,
				`alerts.email.to[${i}]`,
			);
		}
	});
	return { transport: transport as unknown as EmailTransport, from, to };
}

function resolveBackup(value: unknown): ResolvedOptions["backup"] {
	if (value === false) return false;
	if (value === undefined || value === null) return { everyHours: 24, keep: 7 };
	if (!isPlainObject(value)) {
		throw new ConfigError("must be false or { everyHours, keep }", "backup");
	}
	return {
		everyHours: positive(value.everyHours, 24, "backup.everyHours"),
		keep: positive(value.keep, 7, "backup.keep", true),
	};
}

async function systemLookup(host: string): Promise<string[]> {
	const found = await dnsLookup(host, { all: true });
	return found.map((a) => a.address);
}

// --- small validators -----------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string option; `undefined`, `null` and `""` all mean not set. */
function optString(value: unknown, name: string): string | null {
	if (value === undefined || value === null || value === "") return null;
	if (typeof value !== "string") throw new ConfigError("must be text", name);
	return value;
}

function fn<T>(value: T | undefined | null, name: string): T | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "function") throw new ConfigError("must be a function", name);
	return value;
}

function section(value: unknown, name: string): Record<string, unknown> {
	if (value === undefined || value === null) return {};
	if (!isPlainObject(value)) throw new ConfigError("must be an object", name);
	return value;
}

function positive(
	value: unknown,
	fallback: number,
	name: string,
	integer = false,
): number {
	if (value === undefined || value === null) return fallback;
	const ok =
		typeof value === "number" &&
		Number.isFinite(value) &&
		value > 0 &&
		(!integer || Number.isInteger(value));
	if (!ok) {
		throw new ConfigError(
			`must be a positive ${integer ? "whole number" : "number"} (got ${String(value)})`,
			name,
		);
	}
	return value;
}

function oneOf<T extends string>(
	value: unknown,
	allowed: readonly T[],
	fallback: T,
	name: string,
): T {
	if (value === undefined || value === null || value === "") return fallback;
	if (typeof value === "string" && (allowed as readonly string[]).includes(value)) {
		return value as T;
	}
	throw new ConfigError(
		`must be one of ${allowed.map((a) => `"${a}"`).join(", ")} (got "${String(value)}")`,
		name,
	);
}

function stringList(value: unknown, fallback: readonly string[], name: string): string[] {
	if (value === undefined || value === null) return [...fallback];
	if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
		throw new ConfigError("must be a list of text", name);
	}
	return [...value];
}

function themeName(name: string, option: string): string {
	if (!THEME.test(name)) {
		throw new ConfigError(
			`must be lower-case letters, digits and dashes (got "${name}")`,
			option,
		);
	}
	return name;
}

/** A name that idgate never gives would keep everyone out, so it is refused. */
function groupList(value: unknown, name: string): string[] {
	return stringList(value, [], name).map((entry) => {
		const group = entry.trim().toLowerCase();
		if (!GROUP.test(group)) {
			throw new ConfigError(
				`a group is 1 to 64 letters, digits, dashes and underscores (got "${entry}")`,
				name,
			);
		}
		return group;
	});
}

function assertHttpUrl(url: string, name: string): void {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new ConfigError(`must be an http or https URL (got "${url}")`, name);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ConfigError(`must be an http or https URL (got "${url}")`, name);
	}
}
