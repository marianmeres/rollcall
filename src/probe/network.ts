/**
 * What the two ways of asking an endpoint share: `fetch.ts` and `grpc.ts`.
 *
 * @module
 */

import type { ProbeResponse } from "./types.ts";

/** Why no answer came, as an adapter gets it. */
export type ProbeError = NonNullable<ProbeResponse["error"]>;

/** Settles like `work`, or rejects with the signal's reason when that comes first. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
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
export function networkMessage(cause: unknown): string {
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
