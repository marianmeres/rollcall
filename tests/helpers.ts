// An app to test against: in memory, called in process, with its clock and logger in hand.
import type { Logger } from "@marianmeres/clog";
import type { AppContext } from "../src/context.ts";
import type { RollcallOptions } from "../src/options.ts";
import { buildRollcall, type Rollcall } from "../src/rollcall.ts";

/** Where the clock stands when an app is made. */
export const START = Date.UTC(2026, 0, 2, 3, 4, 5);

/** The origin of every request `call` sends. */
export const ORIGIN = "http://localhost";

export interface LogLine {
	level: keyof Logger;
	args: unknown[];
}

export interface CallInit {
	/** Sent as JSON. */
	body?: unknown;
	/** The whole header: `name=value`. */
	cookie?: string;
	/** Sent as `Authorization: Bearer <token>`. */
	token?: string;
	/** The `Origin` header. Not sent unless given. */
	origin?: string;
	/** Replace the headers above. */
	headers?: Record<string, string>;
}

export interface CallResult {
	status: number;
	headers: Headers;
	/** The parsed body, or `null` when the response is not JSON. */
	// biome-ignore lint/suspicious/noExplicitAny: a test states what it expects to find
	json: any;
}

export interface TestApp {
	rollcall: Rollcall;
	ctx: AppContext;
	/** Sends one request. The path is below the mount path. */
	call(method: string, path: string, init?: CallInit): Promise<CallResult>;
	/** The app's `now`. It moves only by `advance`. */
	clock: { (): number; advance(ms: number): void };
	/** Everything the logger received, oldest first. */
	logs: LogLine[];
}

export async function makeApp(overrides: RollcallOptions = {}): Promise<TestApp> {
	let time = START;
	const clock = Object.assign(() => time, {
		advance(ms: number) {
			time += ms;
		},
	});

	const logs: LogLine[] = [];
	const record =
		(level: LogLine["level"]) =>
		(...args: unknown[]) =>
			void logs.push({ level, args });
	const logger: Logger = {
		debug: record("debug"),
		log: record("log"),
		warn: record("warn"),
		error: record("error"),
	};

	const { rollcall, ctx } = await buildRollcall({ now: clock, logger, ...overrides });

	const call: TestApp["call"] = async (method, path, init = {}) => {
		const headers = new Headers();
		let body: string | undefined;
		if (init.body !== undefined) {
			body = JSON.stringify(init.body);
			headers.set("content-type", "application/json");
			headers.set("content-length", String(Buffer.byteLength(body)));
		}
		if (init.cookie !== undefined) headers.set("cookie", init.cookie);
		if (init.token !== undefined)
			headers.set("authorization", `Bearer ${init.token}`);
		if (init.origin !== undefined) headers.set("origin", init.origin);
		for (const [name, value] of Object.entries(init.headers ?? {})) {
			headers.set(name, value);
		}

		const response = await rollcall.app(
			new Request(ORIGIN + rollcall.options.mountPath + path, {
				method,
				headers,
				body,
			}),
			{ remoteAddr: { hostname: "127.0.0.1", port: 40000 } },
		);
		const text = await response.text();
		const isJson = response.headers.get("content-type")?.includes("application/json");
		return {
			status: response.status,
			headers: response.headers,
			json: isJson && text ? JSON.parse(text) : null,
		};
	};

	return { rollcall, ctx, call, clock, logs };
}
