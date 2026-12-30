/**
 * Asks a gRPC server for its health, by the standard protocol `grpc.health.v1`, without TLS.
 *
 * `fetch` cannot do it: it has no HTTP/2 without TLS, and does not give the trailers, which is
 * where gRPC says how a call ended. The messages are written and read here by hand, because the
 * request is one text and the answer one number.
 *
 * @module
 */

import { connect as connectHttp2, type IncomingHttpHeaders } from "node:http2";
import { connect as connectSocket, isIP } from "node:net";
import type { ResolvedOptions } from "../options.ts";
import { parseUrl } from "../url.ts";
import { VERSION } from "../version.ts";
import { networkMessage, type ProbeError, untilAborted } from "./network.ts";
import { resolveAllowed, TargetRefusedError } from "./target-guard.ts";
import type { CheckContext } from "./types.ts";

export interface GrpcHealth {
	/**
	 * Makes one call of `Health/Check`. An answer with any status is `ok: true`. Whatever goes
	 * wrong comes back as `error`; it never throws.
	 */
	grpcHealth: CheckContext["grpcHealth"];
	/** Ends the calls that are out. After this every one ends as an error. */
	dispose(): Promise<void>;
}

/** `HealthCheckResponse.ServingStatus`, by its number. */
const SERVING_STATUS = ["UNKNOWN", "SERVING", "NOT_SERVING", "SERVICE_UNKNOWN"];

/** What a `grpc-status` means, by its number. */
const STATUS_CODES = [
	"OK",
	"CANCELLED",
	"UNKNOWN",
	"INVALID_ARGUMENT",
	"DEADLINE_EXCEEDED",
	"NOT_FOUND",
	"ALREADY_EXISTS",
	"PERMISSION_DENIED",
	"RESOURCE_EXHAUSTED",
	"FAILED_PRECONDITION",
	"ABORTED",
	"OUT_OF_RANGE",
	"UNIMPLEMENTED",
	"INTERNAL",
	"UNAVAILABLE",
	"DATA_LOSS",
	"UNAUTHENTICATED",
];

/** A gRPC message has one byte before it for the compression and four for its length. */
const PREFIX_LENGTH = 5;
/** Field 1 of a message, as a text and as a number. */
const FIELD_1_TEXT = 0x0a;
const FIELD_1_NUMBER = 0x08;

/** The call ended without a health status. The message is shown to people. */
class CallError extends Error {
	readonly kind: ProbeError["kind"];

	constructor(kind: ProbeError["kind"], message: string) {
		super(message);
		this.name = "CallError";
		this.kind = kind;
	}
}

export function createGrpcHealth(
	options: Pick<ResolvedOptions, "probe" | "now" | "timers" | "lookup">,
): GrpcHealth {
	const { now, timers, lookup } = options;
	const { targets, maxBodyBytes } = options.probe;
	const userAgent = options.probe.userAgent ?? `rollcall/${VERSION}`;
	/** Of each call that is out. To abort one ends it and closes its connection. */
	const calls = new Set<AbortController>();
	let isDisposed = false;

	async function call(target: string, service: string, signal: AbortSignal) {
		const at = parseTarget(target);
		if (!at) throw new CallError("other", "the target is not a host and a port");
		const addresses = await resolveAllowed(at.host, { targets, lookup });
		signal.throwIfAborted();

		const { promise, resolve, reject } = Promise.withResolvers<string>();
		// The addresses that were looked at are the ones it connects to: no second lookup. It is
		// not left to the session either, which leaves a socket that never connects open.
		const socket = connectSocket({
			host: at.host,
			port: at.port,
			autoSelectFamily: true,
			lookup: (_host, _options, done) =>
				done(
					null,
					addresses.map((address) => ({ address, family: isIP(address) })),
				),
		});
		socket.on("error", reject);
		const session = connectHttp2(at.origin, { createConnection: () => socket });
		signal.addEventListener("abort", () => {
			session.destroy();
			socket.destroy();
		});

		const stream = session.request({
			":method": "POST",
			":path": "/grpc.health.v1.Health/Check",
			"content-type": "application/grpc",
			te: "trailers",
			"user-agent": userAgent,
		});
		// the stream closes after either of them, and by then all that came is known
		session.on("error", () => {});
		stream.on("error", () => {});

		// an answer without a body has everything in its first headers
		const headers: IncomingHttpHeaders = {};
		stream.on("response", (first) => Object.assign(headers, first));
		stream.on("trailers", (last) => Object.assign(headers, last));
		const chunks: Buffer[] = [];
		let length = 0;
		stream.on("data", (chunk: Buffer) => {
			length += chunk.length;
			if (length <= maxBodyBytes) chunks.push(chunk);
			else {
				const message = `response larger than ${maxBodyBytes} bytes`;
				reject(new CallError("too_large", message));
			}
		});
		stream.on("close", () => {
			try {
				resolve(readAnswer(headers, Buffer.concat(chunks)));
			} catch (error) {
				reject(error);
			}
		});
		stream.end(writeRequest(service));
		return await promise;
	}

	return {
		async grpcHealth(target, init = {}) {
			const timeoutMs = init.timeoutMs ?? options.probe.timeoutSec * 1000;
			const startedAt = now();
			const ending = new AbortController();
			const { signal } = ending;
			calls.add(ending);
			if (isDisposed) ending.abort(closed());
			const timer = timers.setTimeout(() => {
				const message = `timeout after ${timeoutMs / 1000} s`;
				ending.abort(new CallError("timeout", message));
			}, timeoutMs);

			try {
				const answer = call(target, init.service ?? "", signal);
				// a lookup cannot be aborted, so the time limit has to stop waiting for it
				const status = await untilAborted(answer, signal);
				return { ok: true, status, elapsedMs: now() - startedAt };
			} catch (error) {
				const elapsedMs = now() - startedAt;
				return { ok: false, status: null, elapsedMs, error: describe(error) };
			} finally {
				timers.clearTimeout(timer);
				calls.delete(ending);
				// closes the connection, also after an answer
				ending.abort();
			}
		},

		async dispose() {
			isDisposed = true;
			for (const ending of calls) ending.abort(closed());
		},
	};
}

/**
 * The host and the port of a text such as `grpc.example.com:50051` or `[::1]:50051`, or `null`
 * when it is anything else, also a URL. The host is as the URL parser writes it, which is what
 * `resolveAllowed` needs.
 */
export function parseTarget(
	text: string,
): { host: string; port: number; origin: string } | null {
	const target = text.trim();
	const port = Number(/^[^\s/\\?#@]+:(\d+)$/.exec(target)?.[1]);
	const url = port > 0 ? parseUrl(`http://${target}`, ["http:"]) : null;
	if (!url) return null;
	return { host: url.hostname.replace(/^\[|\]$/g, ""), port, origin: url.origin };
}

/**
 * The `host:port` in a URL that names its port, or `null`. It is read from the text, because
 * the URL parser drops a port that is the default of the scheme.
 */
export function targetOf(url: string | null): string | null {
	const found = /^https?:\/\/(?:[^/?#]*@)?([^/?#]+)/i.exec(url?.trim() ?? "")?.[1];
	return found && parseTarget(found) ? found : null;
}

const closed = () => new CallError("other", "request failed");

function describe(error: unknown): ProbeError {
	if (error instanceof CallError) return { kind: error.kind, message: error.message };
	if (error instanceof TargetRefusedError) {
		return { kind: "refused_target", message: error.message };
	}
	return { kind: "network", message: networkMessage(error) };
}

/** `HealthCheckRequest`, whose one field is the service. The empty one is left out. */
function writeRequest(service: string): Buffer {
	const text = Buffer.from(service);
	const field = text.length > 0 ? [FIELD_1_TEXT, ...varint(text.length)] : [];
	const prefix = Buffer.alloc(PREFIX_LENGTH);
	prefix.writeUInt32BE(field.length + text.length, 1);
	return Buffer.concat([prefix, Buffer.from(field), text]);
}

/** A number in groups of seven bits, the lowest first. All but the last have the high bit. */
function varint(value: number): number[] {
	const bytes: number[] = [];
	let rest = value;
	for (; rest > 0x7f; rest >>>= 7) bytes.push((rest & 0x7f) | 0x80);
	return [...bytes, rest];
}

/**
 * The status in a `HealthCheckResponse`.
 *
 * @throws {CallError} when the call failed, or this is no answer to it.
 */
function readAnswer(headers: IncomingHttpHeaders, body: Buffer): string {
	const { ":status": http, "grpc-status": code, "grpc-message": reason } = headers;
	if (code === undefined) {
		const more = http === undefined || Number(http) === 200 ? "" : ` (HTTP ${http})`;
		throw new CallError("other", `no gRPC answer${more}`);
	}
	if (code !== "0") {
		const name = STATUS_CODES[Number(code)] ?? `grpc-status ${code}`;
		const more = reason ? `: ${decodeReason(String(reason))}` : "";
		throw new CallError("other", name + more);
	}

	const message = body.subarray(PREFIX_LENGTH);
	const isWhole =
		body.length >= PREFIX_LENGTH && body.readUInt32BE(1) === message.length;
	// compressed is what no request here accepts
	if (!isWhole || body[0] !== 0) {
		throw new CallError("other", "the gRPC answer cannot be read");
	}
	// a number that is 0 is left out
	const status = message[0] === FIELD_1_NUMBER ? (message[1] ?? 0) : 0;
	return SERVING_STATUS[status] ?? `status ${status}`;
}

/** The reason is percent-encoded, or should be. */
function decodeReason(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}
