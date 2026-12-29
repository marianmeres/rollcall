import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { DeminoContext } from "@marianmeres/demino";
import { createIdgate } from "@marianmeres/idgate";
import { createMockTransport } from "@marianmeres/send-email";
import type { Actor } from "../src/actor.ts";
import { findActor, requires } from "../src/auth/guard.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import { LOG_ACTIONS } from "../src/log-actions.ts";
import type { RollcallOptions } from "../src/options.ts";
import { type Needs, register } from "../src/routes/registry.ts";
import { themeCookieName } from "../src/theme.ts";
import { VERSION } from "../src/version.ts";
import {
	addAgent,
	type CallInit,
	type CallResult,
	CONFIG_DIR,
	cookieFrom,
	JANA,
	makeApp,
	ORIGIN,
	PEOPLE,
	PETR,
	SITE_DIR,
	signIn,
	type TestApp,
} from "./helpers.ts";

const DAY = 24 * 60 * 60 * 1000;

const cleanup: (() => unknown)[] = [];

afterEach(async () => {
	for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** An app with people, and two routes: one says who calls, the other changes something. */
async function make(options: RollcallOptions = PEOPLE): Promise<TestApp> {
	const t = await makeApp(options);
	cleanup.push(() => t.rollcall.close());
	const add = (method: "GET" | "POST", path: string, needs: Needs) =>
		register(
			t.api,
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

/** A config directory of a test's own, which it may change. */
async function tempConfigDir(files: Record<string, string>): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "rollcall-config-"));
	cleanup.push(() => rm(dir, { recursive: true }));
	for (const [name, text] of Object.entries(files))
		await writeFile(join(dir, name), text);
	return dir;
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

/** Sends an address and a password to rollcall's own idgate, as its page does. */
const login = (
	t: TestApp,
	{ email, password }: { email: string; password: string } = JANA,
	init: CallInit = {},
) =>
	t.call("POST", "/id/api/password/verify", {
		body: { email, password },
		origin: ORIGIN,
		...init,
	});

const jana: Actor = { kind: "user", name: JANA.id, source: "ui", access: "write" };
const local: Actor = { kind: "user", name: "local", source: "api", access: "write" };
const system = { actorKind: "system", actor: "rollcall", source: "system" };

describe("signing in at rollcall's own idgate", () => {
	test("sets the cookie, which then names the person", async () => {
		const t = await make();
		const { status, headers } = await login(t);
		assert.equal(status, 200);
		const [cookie = ""] = headers.getSetCookie();
		assert.match(
			cookie,
			/^idgate_[0-9a-f]{8}=v1\.[\w-]+\.[\w-]+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/,
		);

		const who = await t.call("GET", "/api/who", { cookie: cookieFrom(headers) });
		assert.deepEqual(who.json, { actor: jana });
		assert.deepEqual(who.headers.getSetCookie(), []);
		assert.deepEqual(await logged(t), [
			{
				actorKind: "user",
				actor: JANA.id,
				source: "ui",
				action: "auth.login",
				data: { email: JANA.email, method: "password" },
			},
		]);
	});

	test("on https the cookie is Secure, and its path is the mount path", async () => {
		const publicUrl = "https://ops.example.com/tools";
		const t = await make({ ...PEOPLE, publicUrl, mountPath: "/tools" });
		const { headers } = await login(t, JANA, { origin: "https://ops.example.com" });
		const [cookie = ""] = headers.getSetCookie();
		assert.match(cookie, /; Path=\/tools; Secure; HttpOnly; SameSite=Lax$/);
		const who = await t.call("GET", "/api/who", { cookie: cookieFrom(headers) });
		assert.deepEqual(who.json, { actor: jana });
	});

	test("its page is there, and leads back to rollcall", async () => {
		const t = await make({
			...PEOPLE,
			mountPath: "/tools",
			publicUrl: `${ORIGIN}/tools`,
		});
		const page = await t.call("GET", "/id/");
		assert.equal(page.status, 200);
		assert.match(String(page.headers.get("content-type")), /^text\/html/);
		const boot = await t.call("GET", "/id/api/boot");
		assert.match(boot.text, /"http:\/\/localhost\/tools\/"/);
	});

	test("a failed one is logged, and signs nobody in", async () => {
		const t = await make();
		const wrong = await login(t, { ...JANA, password: "wrong" });
		const unknown = await login(t, { email: "no\nbody@example.com", password: "x" });
		assert.equal(wrong.status, 401);
		assert.deepEqual(wrong.headers.getSetCookie(), []);
		assert.notEqual(unknown.status, 200);
		assert.deepEqual((await logged(t))[0], {
			...system,
			action: "auth.login_failed",
			data: { email: JANA.email, method: "password", reason: "mismatch" },
		});
		for (const { summary } of (await queryLog(t.ctx.db)).items) {
			assert.doesNotMatch(summary, /\n/);
		}
	});

	test("the password is never in the log nor in what the logger gets", async () => {
		const t = await make();
		await login(t);
		await login(t, { ...JANA, password: "wrong horse" });
		const { items } = await queryLog(t.ctx.db);
		assert.equal(items.length, 2);
		assert.doesNotMatch(JSON.stringify([items, t.logs]), /horse/);
	});

	test("the sixth attempt for one address is refused", async () => {
		const t = await make();
		const attempt = (n: number, who = JANA) =>
			login(t, { ...who, password: "wrong" }, { ip: `10.0.0.${n}` });
		for (let n = 1; n <= 5; n++) assert.equal((await attempt(n)).status, 401);
		assert.equal((await login(t, JANA, { ip: "10.0.0.6" })).status, 429);
		assert.equal((await attempt(7, PETR)).status, 401);
	});

	test("behind a proxy an attempt counts for the address the proxy names", async () => {
		const limits = { passwordPerIp: { max: 1, perSeconds: 3600 } };
		const idgate = { ...PEOPLE.idgate, limits };
		const attempt = async (t: TestApp, address: string) => {
			const headers = { "x-client-ip": address };
			return (await login(t, JANA, { headers })).status;
		};
		const behind = await make({ ...PEOPLE, idgate, trustProxy: true });
		assert.equal(await attempt(behind, "10.0.0.1"), 200);
		assert.equal(await attempt(behind, "10.0.0.1"), 429);
		assert.equal(await attempt(behind, "10.0.0.2"), 200);
		// what anyone can send is not believed
		const alone = await make({ ...PEOPLE, idgate });
		assert.equal(await attempt(alone, "10.0.0.1"), 200);
		assert.equal(await attempt(alone, "10.0.0.2"), 429);
	});

	test("with a mail server a person signs in with a code from a mail, and not a password", async () => {
		const transport = createMockTransport();
		const email = {
			transport,
			from: "rollcall@example.com",
			to: ["ops@example.com"],
		};
		const t = await make({ ...PEOPLE, alerts: { email } });
		assert.notEqual((await login(t)).status, 200);
		const asked = await t.call("POST", "/id/api/otp/request", {
			body: { email: JANA.email },
			origin: ORIGIN,
		});
		const [pending] = asked.headers.getSetCookie();
		for (let i = 0; transport.sentEmails.length === 0 && i < 100; i++) {
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.equal(transport.sentEmails[0]?.from, email.from);
		assert.deepEqual([transport.sentEmails[0]?.to].flat(), [JANA.email]);
		const [code = ""] = /\b\d{6}\b/.exec(String(transport.sentEmails[0]?.text)) ?? [];
		const { status, headers } = await t.call("POST", "/id/api/otp/verify", {
			body: { email: JANA.email, code },
			origin: ORIGIN,
			cookie: pending?.split(";")[0],
		});
		assert.equal(status, 200);
		const session = headers
			.getSetCookie()
			.map((cookie) => cookie.split(";")[0] ?? "")
			.find((cookie) => !cookie.endsWith("="));
		const who = await t.call("GET", "/api/who", { cookie: session });
		assert.deepEqual(who.json, { actor: jana });

		const { email: address } = JANA;
		assert.deepEqual(await logged(t), [
			{ ...system, action: "auth.code_requested", data: { email: address } },
			{
				actorKind: "user",
				actor: JANA.id,
				source: "ui",
				action: "auth.login",
				data: { email: address, method: "code" },
			},
		]);
		assert.ok(!JSON.stringify([await logged(t), t.logs]).includes(code));
	});

	test("without its config directory rollcall does not start", async () => {
		const configDir = join(CONFIG_DIR, "missing");
		const idgate = { ...PEOPLE.idgate, configDir };
		await assert.rejects(makeApp({ ...PEOPLE, idgate }), {
			name: "ConfigError",
			option: "idgate.configDir",
			message: /no such directory: .*missing/,
		});
	});
});

describe("the session", () => {
	test("ends when it expires", async () => {
		const idgate = { ...PEOPLE.idgate, sessionDays: 1 };
		const t = await make({ ...PEOPLE, idgate });
		const cookie = await signIn(t);
		t.clock.advance(DAY - 1);
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 200);
		t.clock.advance(1);
		const late = await t.call("GET", "/api/who", { cookie });
		assert.deepEqual(refused(late), [401, "unauthorized"]);
	});

	test("is renewed after a day, by an answer of rollcall", async () => {
		const idgate = { ...PEOPLE.idgate, sessionDays: 2 };
		const t = await make({ ...PEOPLE, idgate });
		const cookie = await signIn(t);
		t.clock.advance(DAY);
		const early = await t.call("GET", "/api/who", { cookie });
		assert.deepEqual(early.headers.getSetCookie(), []);

		t.clock.advance(1);
		const { headers } = await t.call("GET", "/api/who", { cookie });
		const renewed = cookieFrom(headers);
		assert.notEqual(renewed, cookie);
		assert.match(String(headers.get("set-cookie")), /Max-Age=172800;.*HttpOnly/);

		t.clock.advance(DAY);
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 401);
		const later = await t.call("GET", "/api/who", { cookie: renewed });
		assert.equal(later.status, 200);
	});

	test("a cookie that was changed signs nobody in", async () => {
		const t = await make();
		const cookie = `${await signIn(t)}x`;
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 401);
	});

	test("ends at once for a person who is taken out of people.csv", async () => {
		const head = "id;email;name\n";
		const line = `${JANA.id};${JANA.email};${JANA.name}\n`;
		const configDir = await tempConfigDir({
			"people.csv": head + line,
			"passwords.csv": await readFile(join(CONFIG_DIR, "passwords.csv"), "utf8"),
		});
		const t = await make({ ...PEOPLE, idgate: { ...PEOPLE.idgate, configDir } });
		const cookie = await signIn(t);
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 200);
		await writeFile(join(configDir, "people.csv"), head);
		assert.equal((await t.call("GET", "/api/who", { cookie })).status, 401);
	});

	test("signing out clears the cookie and is logged", async () => {
		const t = await make();
		const cookie = await signIn(t);
		const out = { cookie, origin: ORIGIN };
		const { status, headers } = await t.call("POST", "/id/api/logout", out);
		assert.equal(status, 200);
		assert.match(cookieFrom(headers), /^idgate_[0-9a-f]{8}=$/);
		const last = (await logged(t)).at(-1);
		assert.deepEqual([last?.action, last?.actor], ["auth.logout", JANA.id]);
	});
});

describe("GET /api/boot", () => {
	const instanceName = "ops";
	const loginUrl = `${ORIGIN}/id/`;
	const logoutUrl = `${ORIGIN}/id/api/logout`;

	test("shows an unknown caller the name and where to sign in only", async () => {
		const t = await make({ ...PEOPLE, instanceName });
		const { status, json } = await t.call("GET", "/api/boot");
		assert.equal(status, 200);
		assert.deepEqual(json, { instanceName, auth: "users", loginUrl, logoutUrl });
	});

	test("shows a signed-in person who they are, the people and the options", async () => {
		const t = await make({ ...PEOPLE, instanceName, kinds: ["api"] });
		const { json } = await t.call("GET", "/api/boot", { cookie: await signIn(t) });
		const { lifecycleStates, notesTemplate } = t.rollcall.options;
		const listed = ({ id, name, email }: typeof JANA) => ({
			id,
			name,
			email,
			current: true,
		});
		assert.deepEqual(json, {
			instanceName,
			auth: "users",
			loginUrl,
			logoutUrl,
			actor: {
				kind: "user",
				name: JANA.id,
				displayName: JANA.name,
				email: JANA.email,
				access: "write",
			},
			people: [listed(JANA), listed(PETR)],
			options: {
				kinds: ["api"],
				lifecycleStates,
				logActions: LOG_ACTIONS,
				notesTemplate,
				refreshSec: 15,
				themes: ["zinc"],
				themeCookie: themeCookieName(t.rollcall.options),
				version: VERSION,
			},
		});
		assert.doesNotMatch(JSON.stringify(json), /scrypt/);
	});

	test("in the open mode everyone is local, and there is nowhere to sign in", async () => {
		const t = await make({});
		const { json } = await t.call("GET", "/api/boot");
		assert.equal(json.auth, "open");
		assert.deepEqual([json.loginUrl, json.logoutUrl], [null, null]);
		assert.deepEqual(json.people, []);
		assert.deepEqual(json.actor, {
			kind: "user",
			name: "local",
			displayName: null,
			email: null,
			access: "write",
		});
	});
});

describe("the people rollcall can name", () => {
	const peopleOf = async (t: TestApp, cookie: string) =>
		(await t.call("GET", "/api/boot", { cookie })).json.people;

	test("one who is no longer listed keeps the name, and is not current", async () => {
		const read = (name: string) => readFile(join(CONFIG_DIR, name), "utf8");
		const people = await read("people.csv");
		const configDir = await tempConfigDir({
			"people.csv": people,
			"passwords.csv": await read("passwords.csv"),
		});
		const t = await make({ ...PEOPLE, idgate: { ...PEOPLE.idgate, configDir } });
		const petr = await signIn(t, PETR);
		await t.call("GET", "/api/who", { cookie: petr });
		const cookie = await signIn(t);
		await writeFile(
			join(configDir, "people.csv"),
			people.replace(/^petr;.*$/m, "").replace("Jana Nová", "Jana Malá"),
		);
		assert.deepEqual(await peopleOf(t, cookie), [
			{ id: JANA.id, name: "Jana Malá", email: JANA.email, current: true },
			{ id: PETR.id, name: PETR.name, email: PETR.email, current: false },
		]);
		// an address that has no owner any more is only an address
		const body = { appOwners: [JANA.email, PETR.email] };
		const path = "/api/endpoints/shop";
		await t.call("PUT", path, { cookie, origin: ORIGIN, body });
		const { json } = await t.call("GET", path, { cookie });
		assert.deepEqual(json.ownerLinks, { [JANA.email]: "Jana Malá" });
		// the log shows the name a person has now
		const { items } = await queryLog(t.ctx.db, { action: "auth." });
		assert.deepEqual(
			items.map(({ actorName }) => actorName),
			["Jana Malá", PETR.name],
		);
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

	test("the public URL's origin is the own one", async () => {
		const t = await make({ ...PEOPLE, publicUrl: "https://ops.example.com" });
		const cookie = await signIn(t);
		const own = await change(t, { cookie, origin: "https://ops.example.com" });
		assert.equal(own.status, 200);
		assert.deepEqual(refused(await change(t, { cookie, origin: ORIGIN })), BAD);
	});

	test("signing in is covered too", async () => {
		const t = await make();
		const evil = await login(t, JANA, { origin: "https://evil.example.com" });
		assert.equal(evil.status, 403);
		assert.deepEqual(evil.headers.getSetCookie(), []);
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
	test("nobody, without a session: 401 that says where to sign in", async () => {
		const t = await make();
		for (const call of [
			await t.call("GET", "/api/who"),
			await t.call("POST", "/api/change"),
		]) {
			assert.deepEqual(refused(call), [401, "unauthorized"]);
			assert.deepEqual(call.json.error.details, { loginUrl: `${ORIGIN}/id/` });
		}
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
});

/** The address of the site, whose idgate is at `/id`, and rollcall at `/rollcall`. */
const SITE = "https://ops.example.com";

/** A site with an idgate of its own, and rollcall as a part of it. */
async function makeSite(options: RollcallOptions = {}) {
	const down = { yes: false };
	const site = createIdgate({
		configDir: SITE_DIR,
		sessionSecret: "a secret of the site, long enough too",
		publicUrl: `${SITE}/id`,
		passwords: true,
		mail: null,
	});
	cleanup.push(() => site.close());
	const asked: string[] = [];
	const t = await make({
		identityUrl: "http://idgate:21499/id",
		publicUrl: `${SITE}/rollcall`,
		mountPath: "/rollcall",
		fetch: async (input, init) => {
			const request = new Request(input, init);
			asked.push(request.url);
			if (down.yes) throw new Error("connection refused");
			return await site.app(request, {
				remoteAddr: { hostname: "10.0.0.1", port: 1 },
			});
		},
		...options,
	});
	const signInAtSite = async ({ email, password } = JANA) => {
		const body = JSON.stringify({ email, password });
		const response = await site.app(
			new Request(`${SITE}/id/api/password/verify`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"content-length": String(Buffer.byteLength(body)),
					origin: SITE,
				},
				body,
			}),
			{ remoteAddr: { hostname: "10.0.0.1", port: 1 } },
		);
		assert.equal(response.status, 200);
		return cookieFrom(response.headers);
	};
	return { t, signInAtSite, down, asked };
}

const JANA_AT_SITE = "m-7k3q9x2a";
const tokenOf = (id: string) => `token-of-${id}`;

describe("as a part of a site", () => {
	test("the site's idgate says who a person is, and rollcall has none of its own", async () => {
		const { t, signInAtSite, asked } = await makeSite();
		const cookie = await signInAtSite();
		const { json } = await t.call("GET", "/api/who", { cookie });
		assert.deepEqual(json.actor, { ...jana, name: JANA_AT_SITE });
		assert.deepEqual(asked, ["http://idgate:21499/id/api/whoami"]);
		assert.equal((await t.call("GET", "/id/api/whoami")).json?.identity, undefined);
	});

	test("boot sends people to the site, and knows those who have been here", async () => {
		const { t, signInAtSite } = await makeSite();
		const nobody = (await t.call("GET", "/api/boot")).json;
		assert.equal(nobody.loginUrl, `${SITE}/id/`);
		assert.equal(nobody.logoutUrl, `${SITE}/id/api/logout`);
		const { json } = await t.call("GET", "/api/boot", {
			cookie: await signInAtSite(),
		});
		const { name, email } = JANA;
		assert.deepEqual(json.people, [{ id: JANA_AT_SITE, name, email, current: true }]);
		assert.equal(json.actor.displayName, name);
	});

	test("an agent of the site reads, and writes only with a group for it", async () => {
		const { t } = await makeSite({ agentWriteGroups: ["Deployers"] });
		const as = async (id: string, method: string, path: string) => {
			const { status, json } = await t.call(method, path, { token: tokenOf(id) });
			return json.error?.code ?? status;
		};
		assert.equal(await as("site-reader", "GET", "/api/who"), 200);
		assert.equal(await as("site-reader", "POST", "/api/change"), "read_only");
		assert.equal(await as("site-deployer", "POST", "/api/change"), 200);
		assert.equal(await as("nobody", "GET", "/api/who"), "unknown_token");
	});

	test("an agent of the site is no person, and is not listed as one", async () => {
		const { t } = await makeSite();
		const token = tokenOf("site-reader");
		const { json } = await t.call("GET", "/api/boot", { token });
		assert.deepEqual(json.actor, {
			kind: "agent",
			name: "site-reader",
			displayName: "Reader",
			email: null,
			access: "read",
		});
		assert.deepEqual(json.people, []);
	});

	test("with accessGroups only those in one of them get in", async () => {
		const { t, signInAtSite } = await makeSite({ accessGroups: ["ops"] });
		const own = await signInAtSite();
		assert.equal((await t.call("GET", "/api/who", { cookie: own })).status, 200);

		const cookie = await signInAtSite(PETR);
		const who = await t.call("GET", "/api/who", { cookie });
		assert.deepEqual(refused(who), [403, "no_access"]);
		const change = await t.call("POST", "/api/change", { cookie, origin: SITE });
		assert.deepEqual(refused(change), [403, "no_access"]);
		const boot = (await t.call("GET", "/api/boot", { cookie })).json;
		assert.deepEqual(boot.refused, { name: PETR.name, email: PETR.email });
		assert.ok(!("actor" in boot) && !("people" in boot) && !("options" in boot));

		const other = await t.call("GET", "/api/who", { token: tokenOf("site-other") });
		assert.deepEqual(refused(other), [403, "no_access"]);
		const reader = await t.call("GET", "/api/who", { token: tokenOf("site-reader") });
		assert.equal(reader.status, 200);
	});

	test("an agent made in rollcall works there, whatever the groups", async () => {
		const { t, asked } = await makeSite({ accessGroups: ["ops"] });
		const { token } = await addAgent(t, "write");
		assert.equal((await t.call("POST", "/api/change", { token })).status, 200);
		assert.deepEqual(asked, []);
	});

	test("while its idgate is down nobody is taken for signed out", async () => {
		const { t, signInAtSite, down } = await makeSite();
		const { token } = await addAgent(t, "read");
		const cookie = await signInAtSite();
		down.yes = true;
		for (const path of ["/api/who", "/api/boot"]) {
			const answer = await t.call("GET", path, { cookie });
			assert.deepEqual(refused(answer), [503, "identity_unavailable"], path);
			assert.doesNotMatch(answer.text, /connection refused/);
		}
		// only the one who runs rollcall is told why
		assert.match(
			String(t.logs[0]?.args[0]),
			/^idgate cannot .*: connection refused$/,
		);
		const strange = await t.call("GET", "/api/who", { token: "x" });
		assert.deepEqual(refused(strange), [503, "identity_unavailable"]);

		// none of these depends on who is asking, or on the site
		assert.equal((await t.call("GET", "/api/who", { token })).status, 200);
		for (const path of ["/health", "/theme.css", "/"]) {
			assert.equal((await t.call("GET", path, { cookie })).status, 200, path);
		}
	});
});

describe("accessGroups at rollcall's own idgate", () => {
	test("keep out a person who is in none of them", async () => {
		const t = await make({ ...PEOPLE, accessGroups: ["ops"] });
		const petr = await t.call("GET", "/api/who", { cookie: await signIn(t, PETR) });
		assert.deepEqual(refused(petr), [403, "no_access"]);
		const own = await t.call("GET", "/api/who", { cookie: await signIn(t) });
		assert.equal(own.status, 200);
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
