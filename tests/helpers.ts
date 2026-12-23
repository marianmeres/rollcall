// An app to test against: in memory, called in process, with its clock and logger in hand.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import type { Logger } from "@marianmeres/clog";
import type { Actor } from "../src/actor.ts";
import { hashPassword } from "../src/auth/password.ts";
import type { AppContext } from "../src/context.ts";
import { type Agent, createAgent } from "../src/db/agents.ts";
import type { RollcallOptions } from "../src/options.ts";
import { buildRollcall, type Rollcall } from "../src/rollcall.ts";
import type { RouteDef } from "../src/routes/registry.ts";

/** Where the clock stands when an app is made. */
export const START = Date.UTC(2026, 0, 2, 3, 4, 5);

/** The origin of every request `call` sends. */
export const ORIGIN = "http://localhost";

/** Stands for the built client, which no test needs. */
export const CLIENT_DIR = fileURLToPath(new URL("./fixtures/client/", import.meta.url));

/** What signs in to an app made with `PEOPLE`. The sample of the sign-in route is the same. */
export const JANA = { login: "jana", password: "correct horse" };

/** The options of an app with people: `jana`, and `petr@example.com` without a name. */
export const PEOPLE: RollcallOptions = {
	sessionSecret: "a secret for the tests, long enough",
	users: [
		{
			login: JANA.login,
			// a low cost, so that signing in takes no time
			passwordHash: await hashPassword(JANA.password, { N: 1024 }),
			name: "Jana Nová",
		},
		{
			login: "petr@example.com",
			passwordHash: await hashPassword("battery staple", { N: 1024 }),
		},
	],
};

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
	/** The address the request comes from. */
	ip?: string;
	/** Replace the headers above. */
	headers?: Record<string, string>;
}

export interface CallResult {
	status: number;
	headers: Headers;
	/** The body as it came. */
	text: string;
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

/** Stands for the network, which no test reaches. */
const offline = async (): Promise<never> => {
	throw new Error("a test has no network");
};

/** A check in it finds nothing to reach, unless the test brings a `fetch` and a `lookup`. */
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

	const { rollcall, ctx } = await buildRollcall({
		now: clock,
		logger,
		fetch: offline,
		lookup: offline,
		clientDir: CLIENT_DIR,
		...overrides,
	});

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
			{ remoteAddr: { hostname: init.ip ?? "127.0.0.1", port: 40000 } },
		);
		const text = await response.text();
		const isJson = response.headers.get("content-type")?.includes("application/json");
		return {
			status: response.status,
			headers: response.headers,
			text,
			json: isJson && text ? JSON.parse(text) : null,
		};
	};

	return { rollcall, ctx, call, clock, logs };
}

/** Signs in and returns the cookie to send from then on. */
export async function signIn(t: TestApp, who = JANA): Promise<string> {
	const { status, headers } = await t.call("POST", "/api/login", { body: who });
	assert.equal(status, 200);
	return cookieFrom(headers);
}

/** The `name=value` of the one cookie a response sets. */
export function cookieFrom(headers: Headers): string {
	const cookies = headers.getSetCookie();
	assert.equal(cookies.length, 1);
	return (cookies[0] ?? "").split(";")[0] ?? "";
}

/** Adds an agent, as jana would, and returns it with its token. */
export function addAgent(
	t: TestApp,
	access: Agent["access"],
	name = `${access}-bot`,
): Promise<{ agent: Agent; token: string }> {
	const jana: Actor = { kind: "user", name: "jana", source: "ui", access: "write" };
	return createAgent(t.ctx.db, t.ctx, jana, { name, access });
}

/** The sample request of a route. It fails when the path has a parameter without a value. */
export function sampleOf({ method, path, sample }: RouteDef): {
	path: string;
	body: unknown;
} {
	const filled = path.replace(/\[([^\]]+)\]/g, (_, name: string) => {
		const value = sample?.params?.[name];
		assert.ok(value, `${method} ${path} has no sample value for ${name}`);
		return encodeURIComponent(value);
	});
	return {
		path: sample?.query ? `${filled}?${sample.query}` : filled,
		body: sample?.body,
	};
}
