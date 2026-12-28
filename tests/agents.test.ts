import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { inspect } from "node:util";
import { hashToken, newToken } from "@marianmeres/idgate";
import { sql } from "@marianmeres/sqlkit";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import type { RollcallOptions } from "../src/options.ts";
import {
	addAgent,
	type CallInit,
	type CallResult,
	makeApp,
	ORIGIN,
	PEOPLE,
	START,
	signIn,
	type TestApp,
} from "./helpers.ts";

const AT = new Date(START).toISOString();
const MINUTE = 60 * 1000;

const opened: TestApp[] = [];

afterEach(async () => {
	for (const t of opened.splice(0)) await t.rollcall.close();
});

async function make(options: RollcallOptions = PEOPLE): Promise<TestApp> {
	const t = await makeApp(options);
	opened.push(t);
	return t;
}

/** An app and what a signed-in person sends along. */
async function makeSignedIn(): Promise<{ t: TestApp; person: CallInit }> {
	const t = await make();
	return { t, person: { cookie: await signIn(t), origin: ORIGIN } };
}

const create = (t: TestApp, person: CallInit, body: unknown) =>
	t.call("POST", "/api/agents", { ...person, body });

const revoke = (t: TestApp, person: CallInit, id: string) =>
	t.call("POST", `/api/agents/${id}/revoke`, person);

const refused = ({ status, json }: CallResult) => [status, json.error?.code];

/** The log rows about agents, oldest first. */
async function logged(t: TestApp): Promise<LogEntry[]> {
	return (await queryLog(t.ctx.db, { action: "agent." })).items.reverse();
}

describe("a token", () => {
	test("is one of idgate's, kept as its hash and its first 8 characters", async () => {
		const t = await make();
		const { agent, token } = await addAgent(t, "read");
		assert.match(token, /^idg_[\w-]{43}$/);
		assert.equal(agent.tokenHint, token.slice(0, 8));
		const { rows } = await t.ctx.db.query(
			sql`select token_hash from agent where id = ${agent.id}`,
		);
		assert.deepEqual(rows, [{ token_hash: hashToken(token) }]);
	});
});

describe("creating an agent", () => {
	test("answers with the token once, and the list never shows it", async () => {
		const { t, person } = await makeSignedIn();
		const made = await create(t, person, { name: "deploy-bot", access: "write" });
		assert.equal(made.status, 201);
		const { agent, token } = made.json;
		assert.match(token, /^idg_[\w-]{43}$/);
		assert.deepEqual(agent, {
			id: agent.id,
			name: "deploy-bot",
			access: "write",
			tokenHint: token.slice(0, 8),
			createdAt: AT,
			createdBy: "jana",
			revokedAt: null,
			revokedBy: null,
			lastSeenAt: null,
		});
		assert.deepEqual(Object.keys(made.json), ["agent", "token"]);

		const list = await t.call("GET", "/api/agents", person);
		assert.equal(list.status, 200);
		assert.deepEqual(list.json, { items: [agent] });
	});

	test("is logged, without the token, its start or its hash", async () => {
		const { t, person } = await makeSignedIn();
		const { json } = await create(t, person, { name: "reader", access: "read" });
		const [row, ...rest] = await logged(t);
		assert.deepEqual(rest, []);
		assert.deepEqual(row, {
			id: row?.id,
			at: AT,
			actorKind: "user",
			actor: "jana",
			actorName: "Jana Nová",
			source: "ui",
			action: "agent.created",
			endpointId: null,
			summary: "Created the agent reader with read access",
			data: { id: json.agent.id, name: "reader", access: "read" },
		});
	});

	test("refuses a name that breaks the rule, and says which field it is", async () => {
		const { t, person } = await makeSignedIn();
		const names = ["", "Deploy", "a b", "a/b", "é", "a\n", "a".repeat(65), 1, null];
		for (const name of [...names, undefined]) {
			const answer = await create(t, person, { name, access: "read" });
			assert.deepEqual(refused(answer), [400, "bad_name"], String(name));
			assert.deepEqual(answer.json.error.details, { field: "name" });
		}
		for (const name of ["a".repeat(64), "0", "a.b_c-d", "-"]) {
			const { status } = await create(t, person, { name, access: "read" });
			assert.equal(status, 201, name);
		}
	});

	test("refuses an access other than read and write, also none", async () => {
		const { t, person } = await makeSignedIn();
		for (const access of ["admin", "", "READ", ["read"], null, undefined]) {
			const answer = await create(t, person, { name: "bot", access });
			assert.deepEqual(refused(answer), [400, "bad_access"]);
			const { details } = answer.json.error;
			assert.deepEqual(details, { field: "access", allowed: ["read", "write"] });
		}
		assert.deepEqual(await logged(t), []);
	});

	test("the id of a person is no name for an agent", async () => {
		const { t, person } = await makeSignedIn();
		const answer = await create(t, person, { name: "jana", access: "read" });
		assert.deepEqual(refused(answer), [409, "name_in_use"]);
	});

	test("a name is taken for good, also after a revoke", async () => {
		const { t, person } = await makeSignedIn();
		const body = { name: "deploy-bot", access: "write" };
		const { json } = await create(t, person, body);
		const again = async () =>
			assert.deepEqual(refused(await create(t, person, body)), [
				409,
				"name_in_use",
			]);
		await again();
		await revoke(t, person, json.agent.id);
		await again();
		assert.equal((await logged(t)).length, 2);
	});

	test("the list is by name, and has the revoked ones", async () => {
		const { t, person } = await makeSignedIn();
		const { agent } = await addAgent(t, "write", "b");
		await addAgent(t, "read", "c");
		await addAgent(t, "read", "a");
		await revoke(t, person, agent.id);
		const { json } = await t.call("GET", "/api/agents", person);
		assert.deepEqual(
			json.items.map((a: typeof agent) => [a.name, a.revokedAt]),
			[
				["a", null],
				["b", AT],
				["c", null],
			],
		);
	});
});

describe("signing in with a token", () => {
	test("makes the request the agent's, with its access", async () => {
		const t = await make();
		for (const access of ["read", "write"] as const) {
			const { token } = await addAgent(t, access);
			const { status, json } = await t.call("GET", "/api/boot", { token });
			assert.equal(status, 200);
			assert.deepEqual(json.actor, {
				kind: "agent",
				name: `${access}-bot`,
				displayName: null,
				email: null,
				access,
			});
		}
	});

	test("the cookie sent along is ignored, and no Origin is needed", async () => {
		const { t, person } = await makeSignedIn();
		const { token } = await addAgent(t, "write");
		const { json } = await t.call("GET", "/api/boot", { ...person, token });
		assert.equal(json.actor.name, "write-bot");

		const { cookie } = person;
		const body = { name: "another", access: "read" };
		for (const origin of [undefined, "https://evil.example.com"]) {
			const init = { cookie, token, origin };
			assert.deepEqual(refused(await create(t, init, body)), [403, "person_only"]);
		}
		assert.equal((await logged(t)).length, 1);
	});

	test("works also when nobody signs in", async () => {
		const t = await make({});
		const body = { name: "reader", access: "read" };
		const { status, json } = await create(t, {}, body);
		assert.equal(status, 201);
		assert.equal(json.agent.createdBy, "local");
		const { token } = json;
		const boot = await t.call("GET", "/api/boot", { token });
		assert.equal(boot.json.actor.name, "reader");
		assert.deepEqual(refused(await create(t, { token }, body)), [403, "person_only"]);
	});
});

describe("revoking an agent", () => {
	test("its token stops working, and nobody else's does", async () => {
		const { t, person } = await makeSignedIn();
		const { agent, token } = await addAgent(t, "write");
		const other = await addAgent(t, "read");
		assert.equal((await t.call("GET", "/api/agents", { token })).status, 200);

		t.clock.advance(MINUTE);
		const { status, json } = await revoke(t, person, agent.id);
		assert.equal(status, 200);
		assert.deepEqual(json, {
			agent: {
				...agent,
				lastSeenAt: AT,
				revokedAt: new Date(START + MINUTE).toISOString(),
				revokedBy: "jana",
			},
		});
		const after = await t.call("GET", "/api/agents", { token });
		assert.deepEqual(refused(after), [401, "unknown_token"]);
		const still = await t.call("GET", "/api/agents", { token: other.token });
		assert.equal(still.status, 200);

		const row = (await logged(t)).at(-1);
		assert.deepEqual(
			[row?.actor, row?.action, row?.summary, row?.data],
			[
				"jana",
				"agent.revoked",
				"Revoked the agent write-bot",
				{ id: agent.id, name: "write-bot" },
			],
		);
	});

	test("a second time changes nothing and logs nothing", async () => {
		const { t, person } = await makeSignedIn();
		const { agent } = await addAgent(t, "write");
		const first = await revoke(t, person, agent.id);
		const rows = await logged(t);
		t.clock.advance(MINUTE);
		const second = await revoke(t, person, agent.id);
		assert.equal(second.status, 200);
		assert.deepEqual(second.json, first.json);
		assert.deepEqual(await logged(t), rows);
	});

	test("an id nobody has is a 404", async () => {
		const { t, person } = await makeSignedIn();
		assert.deepEqual(refused(await revoke(t, person, "nobody")), [
			404,
			"unknown_agent",
		]);
	});
});

describe("a token nobody has", () => {
	test("is refused, also one that is almost right", async () => {
		const t = await make();
		const { token } = await addAgent(t, "read");
		const wrong = [
			newToken(),
			hashToken(token),
			token.slice(0, -1),
			token.toUpperCase(),
		];
		for (const made of wrong) {
			const answer = await t.call("GET", "/api/agents", { token: made });
			assert.deepEqual(refused(answer), [401, "unknown_token"]);
		}
	});

	test("the eleventh from one address is a 429, and a right one still works", async () => {
		const t = await make();
		const { token } = await addAgent(t, "read");
		const send = (token: string, ip = "10.0.0.1") =>
			t.call("GET", "/api/agents", { token, ip });
		for (let n = 1; n <= 10; n++) {
			assert.equal((await send(newToken())).status, 401);
			// what works does not count
			assert.equal((await send(token)).status, 200);
		}
		const eleventh = await send(newToken());
		assert.deepEqual(refused(eleventh), [429, "rate_limited"]);
		assert.ok(Number(eleventh.headers.get("retry-after")) > 0);
		assert.equal((await send(newToken(), "10.0.0.2")).status, 401);
		assert.equal((await send(token)).status, 200);
	});
});

describe("when an agent was last seen", () => {
	test("moves with its requests, at most once a minute", async () => {
		const { t, person } = await makeSignedIn();
		const { token } = await addAgent(t, "read");
		await addAgent(t, "write");
		const seen = async () => {
			const { json } = await t.call("GET", "/api/agents", person);
			return json.items.map((a: { lastSeenAt: string | null }) => a.lastSeenAt);
		};
		assert.deepEqual(await seen(), [null, null]);

		await t.call("GET", "/api/boot", { token });
		assert.deepEqual(await seen(), [AT, null]);

		t.clock.advance(MINUTE - 1);
		await t.call("GET", "/api/boot", { token });
		assert.deepEqual(await seen(), [AT, null]);

		t.clock.advance(1);
		await t.call("GET", "/api/boot", { token });
		assert.deepEqual(await seen(), [new Date(START + MINUTE).toISOString(), null]);
	});
});

describe("the token is a secret", () => {
	test("it is not in the database files, the log or what the logger got", async (test) => {
		const dataDir = await mkdtemp(join(tmpdir(), "rollcall-agents-"));
		test.after(() => rm(dataDir, { recursive: true, force: true }));
		const t = await makeApp({ ...PEOPLE, dataDir });
		const onDisk = async () => {
			const names = await readdir(dataDir);
			const files = names.map((name) => readFile(join(dataDir, name), "latin1"));
			return (await Promise.all(files)).join("\n");
		};

		let token = "";
		let rows: LogEntry[] = [];
		let whileOpen = "";
		try {
			const person = { cookie: await signIn(t), origin: ORIGIN };
			const { json } = await create(t, person, { name: "bot", access: "write" });
			token = json.token;
			await t.call("GET", "/api/agents", { token });
			await create(t, { token }, { name: "x", access: "read" });
			await revoke(t, person, json.agent.id);
			await t.call("GET", "/api/agents", { token });
			rows = (await queryLog(t.ctx.db)).items;
			whileOpen = await onDisk();
			// a request that fails inside is logged, with what was thrown
			await t.rollcall.db.close();
			const broken = await t.call("GET", "/api/agents", { token });
			assert.equal(broken.status, 500);
		} finally {
			await t.rollcall.close();
		}

		const hash = hashToken(token);
		for (const files of [whileOpen, await onDisk()]) {
			assert.ok(files.includes(hash), "the search looks in the wrong place");
			assert.ok(!files.includes(token));
		}
		assert.ok(t.logs.length > 0);
		const lines = inspect([rows, t.logs], { depth: null, maxStringLength: null });
		assert.ok(lines.includes("agent.revoked"));
		assert.ok(!lines.includes(token));
		assert.ok(!lines.includes(hash));
	});
});
