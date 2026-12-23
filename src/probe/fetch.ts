/**
 * The one way a check makes a request: under the address rule, with a time limit and a size
 * limit, and never twice.
 *
 * @module
 */

import { createFetcher, PageFetchError } from "@marianmeres/page-fetcher";
import { createHttpAdapter } from "@marianmeres/page-fetcher/adapters";
import type { ResolvedOptions } from "../options.ts";
import { VERSION } from "../version.ts";
import { assertTargetAllowed, TargetRefusedError } from "./target-guard.ts";
import type { CheckContext, ProbeResponse } from "./types.ts";

export interface Probe {
	/**
	 * Makes one GET request and follows its redirects. A response with any status is
	 * `ok: true`. Whatever goes wrong comes back as `error`; it never throws.
	 */
	probe: CheckContext["probe"];
	/** After this every `probe()` ends as an error. */
	dispose(): Promise<void>;
}

type ProbeError = NonNullable<ProbeResponse["error"]>;

export function createProbe(
	options: Pick<ResolvedOptions, "probe" | "now" | "fetch" | "lookup">,
): Probe {
	const { now, lookup } = options;
	const { targets, maxBodyBytes } = options.probe;
	const defaultTimeoutMs = options.probe.timeoutSec * 1000;

	// The library follows redirects itself, one call for each, so this sees every hop.
	const guarded: typeof fetch = (input, init) => {
		const signal = init?.signal;
		const hop = async () => {
			const url = input instanceof Request ? input.url : String(input);
			await assertTargetAllowed(url, { targets, lookup });
			signal?.throwIfAborted();
			return await options.fetch(input, init);
		};
		// a lookup cannot be aborted, so the time limit has to stop waiting for it
		return signal ? untilAborted(hop(), signal) : hop();
	};

	const fetcher = createFetcher({
		retry: false,
		timeout: defaultTimeoutMs,
		userAgent: options.probe.userAgent ?? `rollcall/${VERSION}`,
		adapters: createHttpAdapter({
			maxBytes: maxBodyBytes,
			allowContentTypes: null,
			fetch: guarded,
		}),
	});

	/** The library's own messages quote the URL, which can hold a password. These do not. */
	function describe(error: unknown, timeoutMs: number): ProbeError {
		if (!PageFetchError.is(error))
			return { kind: "other", message: "request failed" };
		if (error.cause instanceof TargetRefusedError) {
			return { kind: "refused_target", message: error.cause.message };
		}
		switch (error.kind) {
			case "timeout":
				return {
					kind: "timeout",
					message: `timeout after ${timeoutMs / 1000} s`,
				};
			case "network":
				return { kind: "network", message: networkMessage(error.cause) };
			case "too-large":
				return {
					kind: "too_large",
					message: `response larger than ${maxBodyBytes} bytes`,
				};
			case "too-many-redirects":
				return { kind: "too_many_redirects", message: "too many redirects" };
			default:
				return { kind: "other", message: "request failed" };
		}
	}

	return {
		async probe(url, init = {}) {
			const timeoutMs = init.timeoutMs ?? defaultTimeoutMs;
			const startedAt = now();
			try {
				const result = await fetcher.fetch(url, { timeout: timeoutMs });
				return {
					ok: true,
					status: result.status,
					headers: result.headers,
					finalUrl: result.finalUrl,
					redirects: result.redirects,
					elapsedMs: now() - startedAt,
					text: async () => (result.hasBody ? await result.text() : ""),
				};
			} catch (error) {
				return {
					ok: false,
					status: null,
					headers: null,
					finalUrl: null,
					redirects: [],
					elapsedMs: now() - startedAt,
					text: async () => "",
					error: describe(error, timeoutMs),
				};
			}
		},
		dispose: () => fetcher.dispose(),
	};
}

/** Settles like `work`, or rejects with the signal's reason when that comes first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const abort = () => reject(signal.reason);
		if (signal.aborted) abort();
		signal.addEventListener("abort", abort, { once: true });
		work.then(resolve, reject).finally(() =>
			signal.removeEventListener("abort", abort),
		);
	});
}

/**
 * Names the reason by its code, such as `ECONNREFUSED`: the text next to a code holds the
 * address that a name resolved to.
 */
function networkMessage(cause: unknown): string {
	// `fetch` throws "fetch failed" and puts the reason below it
	const reason = cause instanceof Error ? cause.cause : undefined;
	const text =
		codeOf(cause) ??
		codeOf(reason) ??
		(reason instanceof Error ? reason.message : null);
	return text ? `network error (${text})` : "network error";
}

function codeOf(error: unknown): string | null {
	const code = error instanceof Error && "code" in error ? error.code : null;
	return typeof code === "string" ? code : null;
}
