/**
 * Reads the JSON body of a request. The framework has a size check but no parser.
 *
 * @module
 */

import { bodyLimit, type DeminoHandler } from "@marianmeres/demino";
import { ApiError, invalid } from "../errors.ts";

/** What a route accepts unless it has a reason to accept more: 64 KiB. */
export const DEFAULT_BODY_LIMIT = 64 * 1024;

/**
 * A middleware that reads a JSON object of up to `maxBytes` into `ctx.locals.body`.
 * Anything else is refused: another content type, a longer body, one of unknown length,
 * text that is not JSON, and JSON that is not an object.
 */
export function jsonBody(maxBytes: number = DEFAULT_BODY_LIMIT): DeminoHandler {
	const checkDeclaredSize = bodyLimit({ maxSize: maxBytes });
	return async (req, info, ctx) => {
		if (mediaType(req) !== "application/json") {
			throw new ApiError(
				415,
				"unsupported_media_type",
				"The body must be sent with the content type application/json",
			);
		}
		await checkDeclaredSize(req, info, ctx);
		ctx.locals.body = parseObject(await readUpTo(req, maxBytes));
	};
}

/** The content type without its parameters. */
function mediaType(req: Request): string {
	const [type = ""] = (req.headers.get("content-type") ?? "").split(";");
	return type.trim().toLowerCase();
}

/** Counts what arrives, because the declared length is only what the sender says. */
async function readUpTo(req: Request, maxBytes: number): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of req.body ?? []) {
		size += chunk.byteLength;
		if (size > maxBytes) {
			throw new ApiError(
				413,
				"payload_too_large",
				`The body is longer than ${maxBytes} bytes`,
			);
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

function parseObject(bytes: Uint8Array): Record<string, unknown> {
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		throw invalid("bad_body", "The body is not valid JSON");
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw invalid("bad_body", "The body must be a JSON object");
	}
	return value as Record<string, unknown>;
}
