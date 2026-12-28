/**
 * The errors a caller of the API gets to see. The data layer throws them, and the HTTP
 * layer turns each into a response with its status, code, message and details.
 *
 * @module
 */

/** A refusal with a stable code. Its message is shown to the caller as it is. */
export class ApiError extends Error {
	/** The HTTP status to answer with. */
	readonly status: number;
	/** Stable, for a program to test: `url_in_use`. */
	readonly code: string;
	/** Anything JSON can hold, or `null`. A refused field is named as `field`. */
	readonly details: unknown;

	constructor(status: number, code: string, message: string, details: unknown = null) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.code = code;
		this.details = details;
	}
}

type MakeError = (code: string, message: string, details?: unknown) => ApiError;

const withStatus =
	(status: number): MakeError =>
	(code, message, details) =>
		new ApiError(status, code, message, details);

// They return the error, so that the caller's own `throw` ends its control flow.

/** 400: what was sent cannot be used. */
export const invalid = withStatus(400);

/** 401: it is not known who asks, or what they show does not prove it. */
export const unauthorized = withStatus(401);

/** 403: this actor may not do it. */
export const forbidden = withStatus(403);

/** 404: what is asked for does not exist. */
export const notFound = withStatus(404);

/** 409: it clashes with what is stored. */
export const conflict = withStatus(409);

/** 423: a freeze is in the way. */
export const locked = withStatus(423);

/** 503: something that rollcall relies on does not answer, and may do so in a moment. */
export const unavailable = withStatus(503);
