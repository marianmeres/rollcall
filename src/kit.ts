/**
 * What a service needs to take part in rollcall: the answer of its health endpoint, and the
 * reports it sends. `docs/contract.md` describes the same for any language.
 *
 * This module is the package's `./kit` entry. It imports nothing, not even a part of
 * rollcall, so a service that reports does not load a server.
 *
 * @module
 */

/** What a service says about itself. It is public, so none of it may be a secret. */
export interface HealthInfo {
	/** The service's id in rollcall, which then notices when another service answers. */
	id?: string;
	version?: string;
	commit?: string;
	/** When the service started. Without it, the moment this module was loaded. */
	bootTime?: string | Date;
	/** `ok` unless given. */
	status?: "ok" | "error";
}

export interface ReporterOptions {
	/** The address of rollcall, with its mount path when it has one. */
	url: string;
	/** An agent's token, with write access. A rollcall without a sign-in needs none. */
	token?: string;
	/** The id in rollcall of the service that reports. */
	id: string;
	/** How long a report may take: 3000 unless given. */
	timeoutMs?: number;
	/** In place of the global one. */
	fetch?: typeof fetch;
}

/** What became of a report. */
export interface ReportResult {
	/** rollcall accepted it. */
	ok: boolean;
	/** The HTTP status, or 0 when there was no answer in time. */
	status: number;
	/**
	 * A freeze is in the way, so do not go on. It is `false` when an override went through,
	 * and also when rollcall did not answer: `ok` tells that apart.
	 */
	frozen: boolean;
	/** Why it was refused, in rollcall's words. For a freeze `details` has until when and why. */
	error?: { code: string; message: string; details?: unknown };
}

const LOADED_AT = new Date().toISOString();

/** The JSON a health endpoint answers with. What is not known is left out. */
export function healthBody(info: HealthInfo): Record<string, string> {
	const { status = "ok", id, version, commit, bootTime = LOADED_AT } = info;
	const body = {
		status,
		id,
		version,
		commit,
		// `toJSON` gives null for a date that is none, where `toISOString` throws
		bootTime: bootTime instanceof Date ? bootTime.toJSON() : bootTime,
	};
	return Object.fromEntries(
		Object.entries(body).filter(
			(entry): entry is [string, string] => typeof entry[1] === "string",
		),
	);
}

/** The whole answer of a health endpoint: 200, or 503 when the status is `error`. */
export function healthResponse(info: HealthInfo): Response {
	return Response.json(healthBody(info), {
		status: info.status === "error" ? 503 : 200,
		headers: { "cache-control": "no-store" },
	});
}

/**
 * Sends the reports of one service. Every method resolves within the time limit and none of
 * them throws, whatever goes wrong.
 */
export interface Reporter {
	/** Creates the service's entry or changes it: only the fields given change. */
	register(fields?: Record<string, unknown>): Promise<ReportResult>;
	/** Sets keys of the agents' metadata. `null` removes one. */
	setAgentMeta(values: Record<string, string | null>): Promise<ReportResult>;
	/** Says what the service depends on, by id or URL. The list replaces the one before. */
	declareDependencies(
		list: { to: string; required?: boolean }[],
	): Promise<ReportResult>;
	/** Asks whether the service may be touched now. It changes nothing. */
	guard(): Promise<ReportResult>;
	/** Before a deploy. `override` is the reason to go on although it is frozen. */
	announceDeploy(info?: {
		version?: string;
		commit?: string;
		note?: string;
		override?: string;
	}): Promise<ReportResult>;
	/** After the start. */
	reportBoot(info?: { version?: string; commit?: string }): Promise<ReportResult>;
	/** Before the service is stopped. `override` is as for a deploy. */
	announceShutdown(info?: { note?: string; override?: string }): Promise<ReportResult>;
}

/**
 * Creates the reporter of one service. It sends nothing by itself, and options that cannot
 * work, such as an empty `url`, only show in the results.
 */
export function createReporter(options: ReporterOptions): Reporter {
	const put = (path: string, body: unknown) => send(options, "PUT", path, body);
	const event = (body: object) => send(options, "POST", "/events", body);

	// An event is refused when it has a field that rollcall does not know. Each one is made of
	// its own fields only, so that a caller may pass its `HealthInfo` along.
	return {
		register: (fields = {}) => put("", fields),
		// only a person has to confirm, and without a token the caller counts as one
		setAgentMeta: (values) => put("/agent-meta", { values, confirm: true }),
		declareDependencies: (list) => put("/dependencies", { dependencies: list }),
		guard: () => send(options, "GET", "/guard"),
		announceDeploy: (info) =>
			event({
				type: "deploy",
				version: info?.version,
				commit: info?.commit,
				note: info?.note,
				override: info?.override,
			}),
		reportBoot: (info) =>
			event({ type: "boot", version: info?.version, commit: info?.commit }),
		announceShutdown: (info) =>
			event({ type: "shutdown", note: info?.note, override: info?.override }),
	};
}

/** Makes one request, and gives up when the time limit has passed. */
async function send(
	options: ReporterOptions,
	method: string,
	path: string,
	body?: unknown,
): Promise<ReportResult> {
	const noAnswer: ReportResult = { ok: false, status: 0, frozen: false };
	const abort = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	// a `fetch` that does not listen to the signal must not hold the caller up either
	const limit = new Promise<ReportResult>((resolve) => {
		timer = setTimeout(() => {
			resolve(noAnswer);
			abort.abort();
		}, options.timeoutMs ?? 3000);
	});
	try {
		return await Promise.race([
			request(options, method, path, body, abort.signal),
			limit,
		]);
	} catch {
		return noAnswer;
	} finally {
		clearTimeout(timer);
	}
}

async function request(
	options: ReporterOptions,
	method: string,
	path: string,
	body: unknown,
	signal: AbortSignal,
): Promise<ReportResult> {
	const { url, token, id } = options;
	const headers: Record<string, string> = {};
	if (token) headers.authorization = `Bearer ${token}`;
	if (body !== undefined) headers["content-type"] = "application/json";

	const doFetch = options.fetch ?? fetch;
	const response = await doFetch(
		`${url.replace(/\/+$/, "")}/api/endpoints/${encodeURIComponent(id)}${path}`,
		{ method, headers, body: JSON.stringify(body), signal },
	);
	const { status } = response;
	const answer = parseObject(await response.text());
	const result: ReportResult = {
		// rollcall answers in JSON; a page with a 200 is from something in front of it
		ok: response.ok && answer !== null,
		status,
		frozen: status === 423,
	};
	const error = answer?.error;
	if (!response.ok && typeof error === "object" && error !== null) {
		result.error = error as ReportResult["error"];
	}
	return result;
}

function parseObject(text: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(text);
		return typeof value === "object" ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
