/**
 * What a check can be (PRODUCT 5.1): the built-in adapters `http`, `json`, `html` and
 * `grpc`, the custom ones next to them, and the one way any of them is run.
 *
 * @module
 */

import type { Logger } from "@marianmeres/clog";
import { pick, toText } from "@marianmeres/html-extract";
import { MAX_VALUE_LENGTH, KEY as METADATA_KEY } from "../db/metadata.ts";
import type { ResolvedOptions } from "../options.ts";
import { realTimers, type TimerHandle, type Timers } from "../time.ts";
import { parseUrl } from "../url.ts";
import { parseTarget, targetOf } from "./grpc.ts";
import { valueAt } from "./path.ts";
import type { AdapterField, CheckAdapter, CheckContext, CheckResult } from "./types.ts";

/** What a reader needs to offer an adapter and to draw its form. */
export interface AdapterDescription {
	name: string;
	/** The name when the adapter has no label. */
	label: string;
	description: string | null;
	/** Empty when the adapter declares none. */
	fields: AdapterField[];
}

const MAX_MESSAGE_LENGTH = 300;

// --- the built-in adapters ------------------------------------------------------------

// `validate` has seen the settings before they are stored, so `run` takes these as given

interface HttpSettings {
	/** A form that is drawn from the fields alone sends the numbers as text. */
	expectStatus?: (number | string)[];
}

interface JsonSettings {
	path?: string;
	equals?: string;
	/** Metadata key to path. */
	read?: Record<string, string>;
	contract?: boolean;
}

interface HtmlSettings {
	selector?: string;
	contains?: string;
}

interface GrpcSettings {
	target?: string;
	service?: string;
}

const URL_FIELD: AdapterField = {
	key: "url",
	label: "URL",
	type: "text",
	placeholder: "https://",
	help: "The endpoint's own URL when empty.",
};

const HTTP_FIELDS: AdapterField[] = [
	URL_FIELD,
	{
		key: "expectStatus",
		label: "Other statuses that pass",
		type: "list",
		placeholder: "401",
		help: "Any 2xx status passes. These pass too.",
	},
];

const http: CheckAdapter = {
	label: "HTTP status",
	description: "Passes on a 2xx status, or on another one you list.",
	fields: HTTP_FIELDS,
	validate(settings) {
		const refusal = checkSettings(HTTP_FIELDS, settings);
		if (refusal) return refusal;
		const { expectStatus = [] } = settings as HttpSettings;
		return expectStatus.every((status) => /^[1-5]\d\d$/.test(String(status)))
			? null
			: "expectStatus must hold HTTP statuses, such as 401";
	},
	async run(ctx) {
		const { expectStatus = [] } = ctx.settings as HttpSettings;
		return (await request(ctx, expectStatus.map(Number))).result;
	},
};

/** What `contract: true` reads: metadata key to path. */
const CONTRACT_VALUES = { version: "version", commit: "commit", bootTime: "bootTime" };

const JSON_FIELDS: AdapterField[] = [
	URL_FIELD,
	{
		key: "contract",
		label: "Follows the rollcall contract",
		type: "boolean",
		help:
			'Expects "ok" at status, and reads version, commit and bootTime. ' +
			"Path and expected value below can stay empty: they add one more condition.",
	},
	{
		key: "path",
		label: "Path",
		type: "text",
		placeholder: "db.status",
		help: "Where in the body the expected value is.",
	},
	{
		key: "equals",
		label: "Expected value",
		type: "text",
		placeholder: "ok",
		help: "Needed with a path.",
	},
	{
		key: "read",
		label: "Values to read",
		type: "map",
		help: "A key of the agents' metadata, and the path its value is at.",
	},
];

const json: CheckAdapter = {
	label: "JSON",
	description:
		"Passes on a 2xx status with a JSON body and, with a path, the expected value there.",
	fields: JSON_FIELDS,
	validate(settings) {
		const refusal = checkSettings(JSON_FIELDS, settings);
		if (refusal) return refusal;
		const { path, equals, read = {} } = settings as JsonSettings;
		if ((path === undefined) !== (equals === undefined)) {
			return "path and equals are needed together";
		}
		for (const key of Object.keys(read)) {
			if (!METADATA_KEY.test(key)) return `read: "${key}" cannot be a metadata key`;
		}
		return null;
	},
	async run(ctx) {
		const { path, equals, read, contract } = ctx.settings as JsonSettings;
		const { result, text } = await request(ctx);
		if (!result.ok) return result;

		let body: unknown;
		try {
			body = JSON.parse(await text());
		} catch {
			return { ...result, ok: false, message: "the body is not JSON" };
		}

		// read also when the value below is wrong: the version of what fails is worth knowing
		const declared: Record<string, string> = {};
		const wanted = { ...(contract && CONTRACT_VALUES), ...read };
		for (const [key, from] of Object.entries(wanted)) {
			const value = asText(valueAt(body, from));
			if (value !== undefined) declared[key] = cut(value, MAX_VALUE_LENGTH);
		}

		const id = contract ? asText(valueAt(body, "id")) : undefined;
		const flags = id !== undefined && id !== ctx.endpoint.id ? ["id_mismatch"] : [];

		const expected: [path: string, equals: string][] = [];
		if (contract) expected.push(["status", "ok"]);
		if (path !== undefined && equals !== undefined) expected.push([path, equals]);
		for (const [at, value] of expected) {
			const found = valueAt(body, at);
			if (asText(found) === value) continue;
			const message = `expected "${value}" at ${at}, got ${JSON.stringify(found) ?? "nothing"}`;
			return { ...result, ok: false, message, declared, flags };
		}
		return { ...result, declared, flags };
	},
};

const HTML_FIELDS: AdapterField[] = [
	URL_FIELD,
	{
		key: "selector",
		label: "CSS selector",
		type: "text",
		placeholder: "#status",
		help: "The first element it matches is used. The whole page when empty.",
	},
	{
		key: "contains",
		label: "Contains the text",
		type: "text",
		help: "Upper and lower case differ. Needed without a selector.",
	},
];

const html: CheckAdapter = {
	label: "HTML",
	description:
		"Passes on a 2xx status when the page has an element or a text. " +
		"It sees the HTML the server sends, not what JavaScript draws.",
	fields: HTML_FIELDS,
	validate(settings) {
		const refusal = checkSettings(HTML_FIELDS, settings);
		if (refusal) return refusal;
		const { selector, contains } = settings as HtmlSettings;
		if (selector === undefined && contains === undefined) {
			return "selector or contains is needed";
		}
		if (selector !== undefined && !isSelector(selector)) {
			return `"${selector}" is not a selector that can be used`;
		}
		return null;
	},
	async run(ctx) {
		const { selector, contains } = ctx.settings as HtmlSettings;
		const { result, text } = await request(ctx);
		if (!result.ok) return result;

		const page = await text();
		const found =
			selector === undefined
				? oneLine(toText(page))
				: pick<{ found?: string }>(page, { found: selector }).found;
		if (found === undefined) {
			return { ...result, ok: false, message: `nothing matches ${selector}` };
		}
		if (contains !== undefined && !found.includes(oneLine(contains))) {
			const message = `"${contains}" is not in ${selector ?? "the page"}`;
			return { ...result, ok: false, message };
		}
		return result;
	},
};

const GRPC_FIELDS: AdapterField[] = [
	{
		key: "target",
		label: "Host and port",
		type: "text",
		placeholder: "grpc.example.com:50051",
		help: "The ones in the endpoint's own URL when empty.",
	},
	{
		key: "service",
		label: "Service",
		type: "text",
		help: "The name of one service on that server. The whole server when empty.",
	},
];

const grpc: CheckAdapter = {
	label: "gRPC health",
	description:
		"Passes when the server answers SERVING to the standard gRPC health check " +
		"(grpc.health.v1). Without TLS.",
	fields: GRPC_FIELDS,
	validate(settings) {
		const refusal = checkSettings(GRPC_FIELDS, settings);
		if (refusal) return refusal;
		const { target } = settings as GrpcSettings;
		return target === undefined || parseTarget(target)
			? null
			: "Host and port (target) must be like grpc.example.com:50051";
	},
	async run(ctx) {
		const { target: own, service } = ctx.settings as GrpcSettings;
		const { timeoutMs } = ctx;
		// whatever the scheme of the URL is: an address that was added without one got https
		const target = own ?? targetOf(ctx.endpoint.url);
		if (target === null) {
			return failed("Host and port is needed: the endpoint has no URL with a port");
		}
		const answer = await ctx.grpcHealth(target, { service, timeoutMs });
		const { status, elapsedMs, error } = answer;
		const message = error?.message ?? status ?? undefined;
		return { ok: status === "SERVING", elapsedMs, message };
	},
};

const BUILT_IN = { http, json, html, grpc };

// --- all of them ----------------------------------------------------------------------

/** Every adapter a check can name: the built-in ones, then the custom ones. */
export function resolveAdapters(
	options: Pick<ResolvedOptions, "adapters">,
): ReadonlyMap<string, CheckAdapter> {
	return new Map([...Object.entries(BUILT_IN), ...Object.entries(options.adapters)]);
}

/** What `resolveAdapters` returned, as data. */
export function describeAdapters(
	adapters: ReadonlyMap<string, CheckAdapter>,
): AdapterDescription[] {
	return [...adapters].map(([name, { label, description, fields }]) => ({
		name,
		label: label ?? name,
		description: description ?? null,
		fields: fields ?? [],
	}));
}

/**
 * Runs an adapter once. Whatever it does, this resolves with a result, at the latest when
 * `ctx.timeoutMs` has passed; an adapter that throws or takes longer has failed. Only one
 * that blocks the process cannot be stopped.
 */
export async function runCheck(
	adapter: CheckAdapter,
	ctx: CheckContext,
	timers: Timers = realTimers,
): Promise<CheckResult & { elapsedMs: number }> {
	const startedAt = ctx.now();
	let timer: TimerHandle;
	const limit = new Promise<CheckResult>((resolve) => {
		timer = timers.setTimeout(
			// the words the request module uses for its own time limit
			() => resolve(failed(`timeout after ${ctx.timeoutMs / 1000} s`)),
			ctx.timeoutMs,
		);
	});

	let result: CheckResult;
	try {
		// `run` is called inside a function, so that one that is not async may throw too
		result = await Promise.race([(async () => adapter.run(ctx))(), limit]);
		if (typeof result?.ok !== "boolean")
			result = failed("the adapter gave no result");
	} catch (error) {
		result = failed(error instanceof Error ? error.message : String(error));
	} finally {
		timers.clearTimeout(timer);
	}

	const message = cut(oneLine(String(result.message ?? "")), MAX_MESSAGE_LENGTH);
	return {
		...result,
		elapsedMs: result.elapsedMs ?? ctx.now() - startedAt,
		message: message || undefined,
	};
}

// --- the parts ------------------------------------------------------------------------

const failed = (message: string): CheckResult => ({ ok: false, message });

/**
 * Makes the request of a built-in adapter. The result passes when the status is 2xx or one
 * of `alsoPass`; the body is there for an adapter that asks for more.
 */
async function request(
	ctx: CheckContext,
	alsoPass: number[] = [],
): Promise<{ result: CheckResult; text: () => Promise<string> }> {
	const url = (ctx.settings.url as string | undefined) ?? ctx.endpoint.url;
	if (url === null) {
		return { result: failed("there is no URL to check"), text: async () => "" };
	}
	const { status, elapsedMs, error, text } = await ctx.probe(url, {
		timeoutMs: ctx.timeoutMs,
	});
	const passes =
		status !== null && ((status >= 200 && status < 300) || alsoPass.includes(status));
	return {
		result: {
			ok: passes,
			status,
			elapsedMs,
			message: error?.message ?? `HTTP ${status}`,
		},
		text,
	};
}

/** What a value of each type has to be, in the words of a refusal. */
const TYPES: Record<
	AdapterField["type"],
	{ words: string; has: (value: unknown) => boolean }
> = {
	text: { words: "a text that is not empty", has: isFilledText },
	number: { words: "a number", has: (value) => typeof value === "number" },
	boolean: { words: "true or false", has: (value) => typeof value === "boolean" },
	list: { words: "a list", has: Array.isArray },
	map: {
		words: "an object whose values are texts that are not empty",
		has: (value) =>
			typeof value === "object" &&
			value !== null &&
			!Array.isArray(value) &&
			Object.values(value).every(isFilledText),
	},
};

function isFilledText(value: unknown): boolean {
	return typeof value === "string" && value.trim() !== "";
}

/**
 * What every built-in adapter refuses: a setting it does not know, one of another type, and
 * a URL that cannot be checked. Returns the refusal, or `null`.
 */
function checkSettings(
	fields: AdapterField[],
	settings: Record<string, unknown>,
): string | null {
	for (const [key, value] of Object.entries(settings)) {
		const field = fields.find((f) => f.key === key);
		if (!field) return `"${key}" is not a setting of this adapter`;
		const { words, has } = TYPES[field.type];
		if (!has(value)) return `${key} must be ${words}`;
		if (key === "url" && !parseUrl(String(value), ["http:", "https:"])) {
			return "url must be an http or https address";
		}
	}
	return null;
}

/**
 * Whether the library can use the selector. When a check runs, a selector that is wrong
 * looks the same as one that matches nothing; only the library's warning tells them apart.
 */
function isSelector(selector: string): boolean {
	let usable = true;
	const ignore = () => {};
	const logger: Logger = {
		debug: ignore,
		log: ignore,
		warn: () => {
			usable = false;
		},
		error: ignore,
	};
	pick("<p>text</p>", { found: selector }, { logger });
	return usable;
}

/** A value of a JSON body as text. Only strings, numbers and booleans have one. */
function asText(value: unknown): string | undefined {
	return ["string", "number", "boolean"].includes(typeof value)
		? String(value)
		: undefined;
}

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * The first `max` characters. Half of a character that takes two, left by the cut or by an
 * escape in a body, is replaced: the database would, and the value would then never equal
 * the stored one.
 */
const cut = (text: string, max: number): string => text.slice(0, max).toWellFormed();
