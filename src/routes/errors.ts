/**
 * The one shape every error is answered in: `{ "error": { code, message, details } }`.
 *
 * @module
 */

import type { DeminoHandler } from "@marianmeres/demino";
import { getErrorMessage } from "@marianmeres/http-utils";
import { ApiError } from "../errors.ts";

/** The code of an error that brings only a status, such as the framework's own 404. */
const CODES: Readonly<Record<number, string>> = {
	400: "bad_request",
	401: "unauthorized",
	403: "forbidden",
	404: "not_found",
	405: "method_not_allowed",
	409: "conflict",
	411: "length_required",
	413: "payload_too_large",
	415: "unsupported_media_type",
	429: "rate_limited",
};

/**
 * The app's error handler. The framework answers with the error's status and logs what was
 * thrown when that is 500 or more. Such an answer never says what went wrong inside, unless
 * the error was made for the caller to read.
 */
export const errorHandler: DeminoHandler = (_req, _info, ctx) => {
	const status = ctx.error?.status || 500;
	// the framework wraps what was thrown; an error a handler returned is not wrapped
	const thrown = ctx.error instanceof ApiError ? ctx.error : ctx.error?.cause;
	const known = thrown instanceof ApiError ? thrown : null;

	if (status >= 500 && !known) {
		return {
			error: {
				code: "internal",
				message: "Something went wrong on the server",
				details: null,
			},
		};
	}
	return {
		error: {
			code: known?.code ?? CODES[status] ?? "bad_request",
			message: known?.message ?? getErrorMessage(ctx.error),
			details: known?.details ?? null,
		},
	};
};
