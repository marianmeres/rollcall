// An app to test against: in memory, called in process, with its clock and logger in hand.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Logger } from "@marianmeres/clog";
import type { Demino } from "@marianmeres/demino";
import type { Actor } from "../src/actor.ts";
import type { AppContext } from "../src/context.ts";
import { type Agent, createAgent } from "../src/db/agents.ts";
import type { RollcallOptions, Timers } from "../src/options.ts";
import { buildRollcall, type Rollcall } from "../src/rollcall.ts";
import type { RouteDef } from "../src/routes/registry.ts";

/** Where the clock stands when an app is made. */
export const START = Date.UTC(2026, 0, 2, 3, 4, 5);

/** The origin of every request `call` sends. */
export const ORIGIN = "http://localhost";

/** Stands for the built client, which no test needs. */
export const CLIENT_DIR = fileURLToPath(new URL("./fixtures/client/", import.meta.url));

/** The people files of an app made with `PEOPLE`. */
export const CONFIG_DIR = fileURLToPath(new URL("./fixtures/config/", import.meta.url));

/** Those of the idgate of a site, with the same people under ids of its own, and with agents. */
export const SITE_DIR = fileURLToPath(new URL("./fixtures/site/", import.meta.url));

/** Who is in them, with what each signs in with. */
export const JANA = {
	id: "jana",
	name: "Jana Nová",
	email: "jana@example.com",
	password: "correct horse",
};
export const PETR = {
	id: "petr",
	name: "Petr Malý",
	email: "petr@example.com",
	password: "battery staple",
};

/** The options of an app with people, who sign in with a password at its own idgate. */
export const PEOPLE = {
	publicUrl: ORIGIN,
	idgate: {
		configDir: CONFIG_DIR,
		sessionSecret: "a secret for the tests, long enough",
	},
} satisfies RollcallOptions;

/** What neither an answer nor the log may ever have in it, besides the tokens. */
export const SECRETS: string[] = [
	PEOPLE.idgate.sessionSecret,
	...[JANA, PETR].map(({ password }) => password),
	...readFileSync(new URL("./fixtures/config/passwords.csv", import.meta.url), "utf8")
		.split("\n")
		.flatMap((line) => line.match(/scrypt:.*/) ?? []),
];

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
	/** Takes more routes. Those of an idgate are not in it. */
	api: Demino;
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

	const { rollcall, ctx, api } = await buildRollcall({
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

	return { rollcall, ctx, api, call, clock, logs };
}

/** Signs in at rollcall's own idgate and returns the cookie to send from then on. */
export async function signIn(t: TestApp, who = JANA): Promise<string> {
	const { email, password } = who;
	const { status, headers } = await t.call("POST", "/id/api/password/verify", {
		body: { email, password },
		origin: new URL(t.rollcall.options.publicUrl ?? ORIGIN).origin,
	});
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
	const jana: Actor = { kind: "user", name: JANA.id, source: "ui", access: "write" };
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

/** Timers that fire by hand. */
export function handTimers() {
	const waiting = new Map<number, { fn: () => void; ms: number }>();
	let last = 0;
	const timers: Timers = {
		setTimeout(fn, ms) {
			waiting.set(++last, { fn, ms });
			return last;
		},
		clearTimeout: (handle) => void waiting.delete(handle as number),
	};
	return { timers, waiting };
}
