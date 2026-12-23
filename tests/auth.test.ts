import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import type { DeminoContext } from "@marianmeres/demino";
import type { Actor } from "../src/actor.ts";
import { findActor, identify, requires } from "../src/auth/guard.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { LOG_ACTIONS } from "../src/log-actions.ts";
import type { RollcallOptions } from "../src/options.ts";
import { type Needs, register } from "../src/routes/registry.ts";
import { VERSION } from "../src/version.ts";
import {
	type CallInit,
	type CallResult,
	cookieFrom,
	JANA,
	makeApp,
	ORIGIN,
	PEOPLE,
	signIn,
	type TestApp,
} from "./helpers.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const opened: TestApp[] = [];

afterEach(async () => {
	for (const t of opened.splice(0)) await t.rollcall.close();
});

/** An app with people, and two routes: one says who calls, the other changes something. */
async function make(options: RollcallOptions = PEOPLE): Promise<TestApp> {
	const t = await makeApp(options);
	opened.push(t);
	const { app } = t.rollcall;
	const add = (method: "GET" | "POST", path: string, needs: Needs) =>
		register(
			app,
			t.ctx,
			{ method, path, needs, summary: "Says who" },
			(_r, _i, c) => ({
				actor: findActor(c),
			}),
		);
	add("GET", "/api/who", "read");
	add("POST", "/api/change", "write");
	return t;
}

/** The log, oldest first: who, what, and what about. */
async function logged(t: TestApp): Promise<Partial<LogEntry>[]> {
	const { items } = await queryLog(t.ctx.db);
	return items.reverse().map(({ actorKind, actor, source, action, data }) => ({
		actorKind,
		actor,
		source,
		action,
		data,
	}));
}

const refused = ({ status, json }: CallResult) => [status, json.error?.code];

const login = (t: TestApp, body: unknown = JANA, init: CallInit = {}) =>
	t.call("POST", "/api/login", { body, ...init });

const jana: Actor = { kind: "user", name: "jana", source: "ui", access: "write" };
const local: Actor = { kind: "user", name: "local", source: "api", access: "write" };

describe("signing in", () => {
	test("sets the cookie, which then names the person", async () => {
		const t = await make();
		const { status, headers, json } = await login(t);
		assert.equal(status, 200);
		assert.deepEqual(json, {
			actor: {
				kind: "user",
				name: "jana",
				displayName: "Jana Nová",
				access: "write",
			},
		});
		const [cookie = ""] = headers.getSetCookie();
		assert.match(
			cookie,
			/^rollcall_[0-9a-f]{8}=v1\.[\w-]+\.[\w-]+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/,
		);

		const who = await t.call("GET", "/api/who", { cookie: cookieFrom(headers) });
		assert.deepEqual(who.json, { actor: jana });
		assert.deepEqual(who.headers.getSetCookie(), []);
		assert.deepEqual(await logged(t), [
			{
				actorKind: "user",
				actor: "jana",
				source: "ui",
				action: "auth.login",
				data: null,
			},
		]);
	});

	test("on https the cookie is Secure, and its path is the mount path", async () => {
		const publicUrl = "https://ops.example.com/tools";
		const t = await make({ ...PEOPLE, publicUrl, mountPath: "/tools" });
		const { headers } = await login(t);
		const [cookie = ""] = headers.getSetCookie();
		assert.match(cookie, /; Path=\/tools; Secure; HttpOnly; SameSite=Lax$/);
	});

	test("takes the login in any case, and an email address", async () => {
		const t = await make();
		const upper = await login(t, { ...JANA, login: " JANA " });
		assert.equal(upper.json.actor.name, "jana");
		const body = { login: "Petr@Example.com", password: "battery staple" };
		const { json } = await login(t, body);
		assert.equal(json.actor.name, "petr@example.com");
		assert.equal(json.actor.displayName, null);
	});

	test("a wrong password and an unknown login answer alike, and each is logged", async () => {
		const t = await make();
		const wrong = await login(t, { ...JANA, password: "wrong" });
		const unknown = await login(t, { ...JANA, login: "nobody" });
		assert.deepEqual(refused(wrong), [401, "bad_credentials"]);
		assert.equal(unknown.status, wrong.status);
		assert.deepEqual(unknown.json, wrong.json);
		assert.deepEqual([...unknown.headers.keys()], [...wrong.headers.keys()]);
		assert.equal(wrong.headers.get("set-cookie"), null);

		const row = {
			actorKind: "system",
			actor: "rollcall",
			source: "system",
			action: "auth.login_failed",
		};
		assert.deepEqual(await logged(t), [
			{ ...row, data: { login: "jana" } },
			{ ...row, data: { login: "nobody" } },
		]);
	});

	test("the password is never in the log nor in what the logger gets", async () => {
		const t = await make();
		await login(t);
		await login(t, { ...JANA, password: "wrong horse" });
		const { items } = await queryLog(t.ctx.db);
		assert.equal(items.length, 2);
		assert.doesNotMatch(JSON.stringify([items, t.logs]), /horse/);
	});

	test("the log keeps 64 characters of a login that failed, on one line", async () => {
		const t = await make();
		await login(t, { login: `a\n${"b".repeat(100)}`, password: "x" });
		const [entry] = (await queryLog(t.ctx.db)).items;
		assert.deepEqual(entry?.data, { login: `a\n${"b".repeat(62)}` });
		assert.doesNotMatch(String(entry?.summary), /\n/);
	});

	test("the login and the password must be text", async () => {
		const t = await make();
		const bodies = {
			login: [
				{ password: "x" },
				{ login: " ", password: "x" },
				{ login: ["jana"] },
			],
			password: [
				{ login: "jana" },
				{ ...JANA, password: "" },
				{ login: "a", password: 1 },
			],
		};
		for (const [field, wrong] of Object.entries(bodies)) {
			for (const [i, body] of wrong.entries()) {
				const { status, json } = await login(t, body, { ip: `10.0.0.${i}` });
				assert.equal(status, 400);
				assert.deepEqual(json.error.details, { field });
			}
		}
		assert.deepEqual(await logged(t), []);
	});

	test("without people nobody can sign in", async () => {
		const t = await make({});
		assert.deepEqual(refused(await login(t)), [401, "bad_credentials"]);
	});
});

describe("the limit on signing in", () => {
	test("the eleventh attempt from one address is refused, whoever it is for", async () => {
		const t = await make();
		const attempt = (n: number, ip = "10.0.0.1") =>
			login(t, { login: `user${n}`, password: "x" }, { ip });
		for (let n = 1; n <= 10; n++) assert.equal((await attempt(n)).status, 401);

		const eleventh = await login(t, JANA, { ip: "10.0.0.1" });
		assert.deepEqual(refused(eleventh), [429, "rate_limited"]);
		assert.ok(Number(eleventh.headers.get("retry-after")) > 0);
		assert.equal((await logged(t)).length, 10);

		assert.equal((await attempt(12, "10.0.0.2")).status, 401);
	});

	test("the sixth attempt for one login is refused from any address", async () => {
		const t = await make();
		const attempt = (n: number, name = "jana") =>
			login(t, { login: name, password: "wrong" }, { ip: `10.0.0.${n}` });
		for (let n = 1; n <= 5; n++) assert.equal((await attempt(n)).status, 401);
		assert.deepEqual(refused(await attempt(6)), [429, "rate_limited"]);
		assert.deepEqual(refused(await attempt(7, " Jana")), [429, "rate_limited"]);
		assert.equal((await attempt(8, "petr@example.com")).status, 401);
	});

	test("holds also when the address is not known", async () => {
		const t = await make();
		for (let n = 1; n <= 10; n++) {
			await login(t, { login: `user${n}`, password: "x" }, { ip: "" });
		}
		assert.equal((await login(t, JANA, { ip: "" })).status, 429);
	});
});

describe("the session", () => {
	test("ends when it expires", async () => {
		const t = await make({ ...PEOPLE, sessionTtlHours: 2 });
		const cookie = await signIn(t);
		t.clock.advance(2 * HOUR - 1);
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 200);
		t.clock.advance(1);
		const late = await t.call("GET", "/api/who", { cookie });
		assert.deepEqual(refused(late), [401, "unauthorized"]);
	});

	test("is renewed after a day, and the new one lasts as long again", async () => {
		const t = await make({ ...PEOPLE, sessionTtlHours: 48 });
		const cookie = await signIn(t);
		t.clock.advance(DAY);
		const early = await t.call("GET", "/api/who", { cookie });
		assert.deepEqual(early.headers.getSetCookie(), []);

		t.clock.advance(1);
		const { headers } = await t.call("GET", "/api/who", { cookie });
		const renewed = cookieFrom(headers);
		assert.notEqual(renewed, cookie);
		assert.match(String(headers.get("set-cookie")), /Max-Age=172800;.*HttpOnly/);

		t.clock.advance(2 * DAY - 1);
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 401);
		const later = await t.call("GET", "/api/who", { cookie: renewed });
		assert.equal(later.status, 200);
	});

	test("a cookie that was changed signs nobody in", async () => {
		const t = await make();
		const cookie = `${await signIn(t)}x`;
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 401);
	});
});

describe("signing out", () => {
	test("clears the cookie and logs who it was", async () => {
		const t = await make();
		const cookie = await signIn(t);
		const { status, headers, json } = await t.call("POST", "/api/logout", {
			cookie,
			origin: ORIGIN,
		});
		assert.equal(status, 200);
		assert.deepEqual(json, { ok: true });
		const [name] = cookie.split("=");
		assert.deepEqual(headers.getSetCookie(), [
			`${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`,
		]);
		const last = (await logged(t)).at(-1);
		assert.deepEqual([last?.action, last?.actor], ["auth.logout", "jana"]);
	});

	test("sends no renewed token along", async () => {
		const t = await make();
		const cookie = await signIn(t);
		t.clock.advance(2 * DAY);
		const { headers } = await t.call("POST", "/api/logout", {
			cookie,
			origin: ORIGIN,
		});
		assert.match(cookieFrom(headers), /=$/);
	});

	test("logs nothing when nobody was signed in", async () => {
		for (const options of [PEOPLE, {}]) {
			const t = await make(options);
			const { status, headers } = await t.call("POST", "/api/logout");
			assert.equal(status, 200);
			assert.match(cookieFrom(headers), /=$/);
			assert.deepEqual(await logged(t), []);
		}
	});
});

describe("GET /api/boot", () => {
	const instanceName = "ops";

	test("shows an unknown caller the name and the sign-in mode only", async () => {
		const t = await make({ ...PEOPLE, instanceName });
		const { status, json } = await t.call("GET", "/api/boot");
		assert.equal(status, 200);
		assert.deepEqual(json, { instanceName, auth: "users" });
	});

	test("shows a signed-in person who they are, the people and the options", async () => {
		const t = await make({ ...PEOPLE, instanceName, kinds: ["api"] });
		const { json } = await t.call("GET", "/api/boot", { cookie: await signIn(t) });
		const { lifecycleStates, notesTemplate } = t.rollcall.options;
		assert.deepEqual(json, {
			instanceName,
			auth: "users",
			actor: {
				kind: "user",
				name: "jana",
				displayName: "Jana Nová",
				access: "write",
			},
			people: [
				{ login: "jana", displayName: "Jana Nová" },
				{ login: "petr@example.com", displayName: null },
			],
			options: {
				kinds: ["api"],
				lifecycleStates,
				logActions: LOG_ACTIONS,
				notesTemplate,
				refreshSec: 15,
				version: VERSION,
			},
		});
		assert.doesNotMatch(JSON.stringify(json), /scrypt/);
	});

	test("in the open mode everyone is local", async () => {
		const t = await make({});
		const { json } = await t.call("GET", "/api/boot");
		assert.equal(json.auth, "open");
		assert.deepEqual(json.people, []);
		assert.deepEqual(json.actor, {
			kind: "user",
			name: "local",
			displayName: null,
			access: "write",
		});
	});
});

describe("the own-origin rule", () => {
	const change = (t: TestApp, init: CallInit) => t.call("POST", "/api/change", init);
	const BAD = [403, "bad_origin"];
	const foreign = [
		"https://evil.example.com",
		"null",
		"",
		"https://localhost",
		`${ORIGIN}:8080`,
		`${ORIGIN}.example.com`,
	];

	test("a change with the cookie needs rollcall's own Origin", async () => {
		const t = await make();
		const cookie = await signIn(t);
		assert.equal((await change(t, { cookie, origin: ORIGIN })).status, 200);
		assert.deepEqual(refused(await change(t, { cookie })), BAD);
		for (const origin of foreign) {
			assert.deepEqual(refused(await change(t, { cookie, origin })), BAD, origin);
		}
	});

	test("reading with the cookie does not", async () => {
		const t = await make();
		const cookie = await signIn(t);
		for (const origin of [undefined, ...foreign]) {
			const { status } = await t.call("GET", "/api/who", { cookie, origin });
			assert.equal(status, 200);
		}
	});

	test("the public URL's origin is the own one when it is set", async () => {
		const publicUrl = "https://ops.example.com/tools";
		const t = await make({ ...PEOPLE, publicUrl });
		const cookie = await signIn(t);
		const own = await change(t, { cookie, origin: "https://ops.example.com" });
		assert.equal(own.status, 200);
		assert.deepEqual(refused(await change(t, { cookie, origin: ORIGIN })), BAD);
	});

	test("signing in is covered too, and needs no Origin", async () => {
		const t = await make();
		const evil = await login(t, JANA, { origin: "https://evil.example.com" });
		assert.deepEqual(refused(evil), BAD);
		assert.equal(evil.headers.get("set-cookie"), null);
		assert.equal((await login(t, JANA, { origin: ORIGIN })).status, 200);
		assert.equal((await login(t)).status, 200);
	});

	test("the open mode refuses a foreign Origin, and needs none", async () => {
		const t = await make({});
		assert.equal((await change(t, {})).status, 200);
		assert.equal((await change(t, { origin: ORIGIN })).status, 200);
		for (const origin of foreign) {
			assert.deepEqual(refused(await change(t, { origin })), BAD, origin);
		}
	});
});

describe("who is calling", () => {
	test("nobody, without a session: 401 on a route that needs someone", async () => {
		const t = await make();
		const read = await t.call("GET", "/api/who");
		assert.deepEqual(refused(read), [401, "unauthorized"]);
		const write = await t.call("POST", "/api/change");
		assert.deepEqual(refused(write), [401, "unauthorized"]);
	});

	test("in the open mode it is local, through the UI when a page of ours asks", async () => {
		const t = await make({});
		const who = async (site?: string) => {
			const headers: Record<string, string> = site
				? { "sec-fetch-site": site }
				: {};
			return (await t.call("GET", "/api/who", { headers })).json.actor;
		};
		assert.deepEqual(await who(), local);
		assert.deepEqual(await who("same-origin"), { ...local, source: "ui" });
		for (const site of ["same-site", "cross-site", "none"]) {
			assert.deepEqual(await who(site), local);
		}
	});

	test("a bearer token nobody has is refused, whatever else is sent", async () => {
		const t = await make();
		const cookie = await signIn(t);
		for (const authorization of ["Bearer x", "bearer x", "BEARER", "Bearer  a b"]) {
			const headers = { authorization };
			const { status, json } = await t.call("GET", "/api/who", { cookie, headers });
			assert.deepEqual([status, json.error.code], [401, "unknown_token"]);
		}
		// the token does not lift the own-origin rule off the cookie
		const change = await t.call("POST", "/api/change", { cookie, token: "x" });
		assert.deepEqual(refused(change), [401, "unknown_token"]);
		const open = await (await make({})).call("GET", "/api/who", { token: "x" });
		assert.deepEqual(refused(open), [401, "unknown_token"]);
	});

	test("another kind of Authorization is not ours to judge", async () => {
		const t = await make();
		const headers = { authorization: "Basic amFuYTp4" };
		const cookie = await signIn(t);
		assert.equal((await t.call("GET", "/api/who", { cookie, headers })).status, 200);
		assert.equal((await t.call("GET", "/api/who", { headers })).status, 401);
	});

	test("a bearer token that is known gives its actor", async () => {
		const t = await make();
		const bot: Actor = { kind: "agent", name: "bot", source: "api", access: "read" };
		const handler = identify(t.ctx, async (token) => (token === "good" ? bot : null));
		const c = { locals: {} } as DeminoContext;
		const headers = { authorization: "Bearer good" };
		await handler(new Request(ORIGIN, { headers }), {}, c);
		assert.deepEqual(findActor(c), bot);
	});
});

describe("what a route needs", () => {
	const agent = (access: Actor["access"]): Actor => ({
		kind: "agent",
		name: "bot",
		source: "api",
		access,
	});
	const callers = {
		nobody: undefined,
		"a reading agent": agent("read"),
		"a writing agent": agent("write"),
		"a person": jana,
	};
	const table: Record<Needs, (string | null)[]> = {
		none: [null, null, null, null],
		read: ["unauthorized", null, null, null],
		write: ["unauthorized", "read_only", null, null],
		person: ["unauthorized", "person_only", "person_only", null],
	};

	for (const [needs, expected] of Object.entries(table)) {
		test(`${needs}: ${expected.map((code) => code ?? "passes").join(", ")}`, () => {
			for (const [i, [who, actor]] of Object.entries(callers).entries()) {
				const c = { locals: { actor } } as unknown as DeminoContext;
				const check = () => requires(needs as Needs)(new Request(ORIGIN), {}, c);
				const code = expected[i];
				if (!code) {
					assert.equal(check(), undefined, who);
				} else {
					const status = code === "unauthorized" ? 401 : 403;
					assert.throws(check, { name: "ApiError", code, status }, who);
				}
			}
		});
	}
});
