// How a message goes out, and what the log says of it. The ntfy server is a function that
// answers, and the mail transport keeps what it is given.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createMockTransport, type MockEmailTransport } from "@marianmeres/send-email";
import { type Driver, sql } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import type { Message } from "../src/alerts/messages.ts";
import { emailNotifier, ntfyNotifier } from "../src/alerts/notifiers.ts";
import { upsertEndpoint } from "../src/db/endpoints.ts";
import { createFreeze } from "../src/db/freezes.ts";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import type { RollcallOptions, Timers } from "../src/options.ts";
import { reportEvent } from "../src/script-events.ts";
import { type LogLine, makeApp, START, type TestApp } from "./helpers.ts";

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;

const TOPIC = "a-secret-topic";
const TOKEN = "tk_a_secret_token";
const FROM = "rollcall@acme.example";

const DOWN: Message = {
	kind: "down",
	title: "Orders is down",
	text: "Orders (api) is down.\nAffected: deck.",
	priority: "high",
	endpointId: "api",
	link: "https://rc.example/#/endpoints/api",
	mailTo: ["petr@acme.example", "ops@acme.example"],
};

/** The requests to the ntfy server, and how it answers. */
let requests: { url: string; init: RequestInit }[];
let answer: () => Response | Promise<Response>;

const ntfyServer: typeof fetch = async (input, init = {}) => {
	requests.push({ url: String(input), init });
	return await answer();
};

async function until(isSo: () => boolean | Promise<boolean>): Promise<void> {
	for (let turns = 0; !(await isSo()); turns++) {
		assert.ok(turns < 1000, "it never happened");
		await new Promise((resolve) => setImmediate(resolve));
	}
}

const forbidden = () =>
	Response.json({ code: 40301, http: 403, error: "forbidden" }, { status: 403 });

beforeEach(() => {
	requests = [];
	answer = () => Response.json({ id: "1" });
});

const bodyOf = (request = requests[0]) => JSON.parse(String(request?.init.body));

describe("ntfy", () => {
	let logs: LogLine[];
	const logger = {
		debug: () => {},
		log: () => {},
		warn: (...args: unknown[]) => void logs.push({ level: "warn", args }),
		error: (...args: unknown[]) => void logs.push({ level: "error", args }),
	};

	beforeEach(() => {
		logs = [];
	});

	const ntfy = (server = "https://ntfy.example", token: string | null = null) =>
		ntfyNotifier({ server, topic: TOPIC, token }, { fetch: ntfyServer, logger });

	test("gets a message at its root, with the topic, title, priority and link", async () => {
		await ntfy().send(DOWN);
		assert.equal(requests.length, 1);
		assert.equal(requests[0]?.url, "https://ntfy.example/");
		assert.equal(requests[0]?.init.method, "POST");
		assert.deepEqual(bodyOf(), {
			topic: TOPIC,
			title: DOWN.title,
			message: DOWN.text,
			priority: 4,
			tags: ["red_circle"],
			click: DOWN.link,
		});
		assert.equal(new Headers(requests[0]?.init.headers).get("authorization"), null);
		assert.deepEqual(logs, []);
	});

	test("gets the token, and no link when there is none", async () => {
		await ntfy("https://ntfy.example/sub/", TOKEN).send({ ...DOWN, link: null });
		assert.equal(requests[0]?.url, "https://ntfy.example/sub/");
		assert.equal(
			new Headers(requests[0]?.init.headers).get("authorization"),
			`Bearer ${TOKEN}`,
		);
		assert.ok(!("click" in bodyOf()));
	});

	test("tells the kinds and the priorities apart", async () => {
		const kinds = [
			"down",
			"recovered",
			"freeze_notice",
			"freeze_override",
			"freeze_violation",
		] as const;
		for (const kind of kinds) await ntfy().send({ ...DOWN, kind });
		const tags = requests.map((request) => String(bodyOf(request).tags));
		assert.equal(new Set(tags).size, kinds.length);

		requests = [];
		for (const priority of ["default", "high", "urgent"] as const) {
			await ntfy().send({ ...DOWN, priority });
		}
		assert.deepEqual(
			requests.map((request) => bodyOf(request).priority),
			[3, 4, 5],
		);
	});

	test("gets the start of a text that is too long for it, still at its root", async () => {
		// three bytes each, so that the limit falls inside a character
		const long = "€".repeat(3000);
		await ntfy().send({ ...DOWN, title: long, text: long });
		assert.equal(requests[0]?.url, "https://ntfy.example/");
		const { title, message } = bodyOf();
		assert.match(title, /^€+…$/);
		assert.match(message, /^€+…$/);
		const sizes = [title, message].map((text) => Buffer.byteLength(text));
		assert.ok(Number(sizes[0]) <= 1024 && Number(sizes[0]) > 1018, `${sizes[0]}`);
		assert.ok(Number(sizes[1]) <= 4096 && Number(sizes[1]) > 4090, `${sizes[1]}`);
	});

	test("that refuses makes the send fail, with its reason", async () => {
		answer = forbidden;
		await assert.rejects(ntfy().send(DOWN), /403.*forbidden/);
		assert.equal(logs.length, 1);
		assert.equal(logs[0]?.level, "warn");
	});

	test("the topic and the token are in no error and in no log", async () => {
		const server = "https://ntfy.example/?auth=another-secret";
		const failures = [
			() => new Response(`no topic ${TOPIC} for ${TOKEN}`, { status: 404 }),
			() => Promise.reject(new Error(`cannot reach ${TOPIC} with ${TOKEN}`)),
		];
		for (const failure of failures) {
			answer = failure;
			const send = ntfy(server, TOKEN).send(DOWN);
			await assert.rejects(send, (e: Error) => {
				logs.push({ level: "error", args: [e.message] });
				return true;
			});
		}
		assert.equal(requests[0]?.url, server);
		assert.equal(logs.length, 4);
		assert.doesNotMatch(JSON.stringify(logs), /secret/);
	});
});

describe("mail", () => {
	test("goes to all recipients, as text and as HTML with the link", async () => {
		const transport = createMockTransport();
		await emailNotifier({ transport, from: FROM }).send({
			...DOWN,
			text: "<Orders> & (api) is down.\nAffected: deck.",
		});
		assert.equal(transport.sentEmails.length, 1);
		const { sentAt, ...mail } = transport.sentEmails[0] ?? {};
		assert.deepEqual(mail, {
			from: FROM,
			to: DOWN.mailTo,
			subject: DOWN.title,
			text: `<Orders> & (api) is down.\nAffected: deck.\n\n${DOWN.link}`,
			html:
				"<p>&lt;Orders&gt; &amp; (api) is down.<br>Affected: deck.</p>" +
				`<p><a href="${DOWN.link}">Open in rollcall</a></p>`,
		});
	});

	test("has no link when there is none, and is not sent to nobody", async () => {
		const transport = createMockTransport();
		const mail = emailNotifier({ transport, from: FROM });
		await mail.send({ ...DOWN, mailTo: [] });
		assert.deepEqual(transport.sentEmails, []);
		await mail.send({ ...DOWN, link: null });
		const { text, html } = transport.getLastEmail() ?? {};
		assert.equal(text, DOWN.text);
		assert.equal(html, "<p>Orders (api) is down.<br>Affected: deck.</p>");
	});

	test("that is not taken makes the send fail", async () => {
		const transport = createMockTransport({ failOnSend: true, errorMessage: "no" });
		await assert.rejects(
			emailNotifier({ transport, from: FROM }).send(DOWN),
			/^Error: no$/,
		);
	});
});

describe("an app", () => {
	/** Its own, so that the log can be read once the app is closed. */
	let db: Driver;
	let t: TestApp;
	let transport: MockEmailTransport;

	beforeEach(() => {
		db = openSqlite();
		transport = createMockTransport();
	});

	afterEach(async () => {
		await t.rollcall.close();
		await db.close();
	});

	async function open(
		alerts: RollcallOptions["alerts"] = {},
		options: RollcallOptions = {},
	): Promise<void> {
		t = await makeApp({
			db,
			fetch: ntfyServer,
			alerts: {
				ntfy: { server: "https://ntfy.example", topic: TOPIC },
				email: { transport, from: FROM, to: ["ops@acme.example"] },
				...alerts,
			},
			...options,
		});
	}

	/** The log of the messages, once the app has closed and so none is on its way. */
	async function logged(): Promise<LogEntry[]> {
		await t.rollcall.close();
		const { items } = await queryLog(db, { action: "message." });
		return items.sort((a, b) => a.summary.localeCompare(b.summary));
	}

	const inShort = (rows: LogEntry[]) =>
		rows.map(({ action, data }) => [action, (data as { channel: string }).channel]);

	const warnings = () => t.logs.filter(({ level }) => level !== "log");

	test("sends a message through both channels, and logs each", async () => {
		await open();
		t.ctx.dispatch(DOWN);
		const rows = await logged();
		assert.equal(bodyOf().title, DOWN.title);
		assert.equal(transport.getLastEmail()?.subject, DOWN.title);
		assert.deepEqual(
			rows.map(({ id, at, ...row }) => row),
			[
				{
					actorKind: "system",
					actor: "rollcall",
					actorName: "rollcall",
					source: "system",
					action: "message.sent",
					endpointId: "api",
					summary: "Sent by email: Orders is down",
					data: {
						channel: "email",
						kind: "down",
						title: DOWN.title,
						to: DOWN.mailTo,
					},
				},
				{
					actorKind: "system",
					actor: "rollcall",
					actorName: "rollcall",
					source: "system",
					action: "message.sent",
					endpointId: "api",
					summary: "Sent by ntfy: Orders is down",
					data: { channel: "ntfy", kind: "down", title: DOWN.title },
				},
			],
		);
		assert.deepEqual(warnings(), []);
	});

	test("a mail that fails is logged with its reason, and ntfy still sends", async () => {
		const errorMessage = "connection\nrefused";
		transport = createMockTransport({ failOnSend: true, errorMessage });
		await open();
		t.ctx.dispatch(DOWN);
		const [failed, sent, ...others] = await logged();
		assert.deepEqual(others, []);
		assert.equal(failed?.action, "message.failed");
		assert.equal(failed?.endpointId, "api");
		assert.equal(
			failed?.summary,
			"Not sent by email: Orders is down (connection refused)",
		);
		assert.deepEqual(failed?.data, {
			channel: "email",
			kind: "down",
			title: DOWN.title,
			to: DOWN.mailTo,
			error: "connection refused",
		});
		assert.equal(sent?.summary, "Sent by ntfy: Orders is down");
		assert.equal(requests.length, 1);
	});

	test("an ntfy that fails is logged, and the mail still goes out", async () => {
		await open();
		answer = forbidden;
		t.ctx.dispatch(DOWN);
		const rows = await logged();
		assert.deepEqual(inShort(rows), [
			["message.failed", "ntfy"],
			["message.sent", "email"],
		]);
		assert.match(
			String(rows[0]?.summary),
			/^Not sent by ntfy: Orders is down \(HTTP 403/,
		);
		assert.equal(transport.sentEmails.length, 1);
	});

	test("a message with no recipient sends no mail, and logs none", async () => {
		await open();
		t.ctx.dispatch({ ...DOWN, mailTo: [] });
		assert.deepEqual(inShort(await logged()), [["message.sent", "ntfy"]]);
		assert.deepEqual(transport.sentEmails, []);
	});

	test("with one channel uses that one", async () => {
		await open({ ntfy: undefined });
		t.ctx.dispatch(DOWN);
		assert.deepEqual(inShort(await logged()), [["message.sent", "email"]]);
		assert.deepEqual(requests, []);
	});

	test("mails the deploy owners with an address and the global list, once each", async () => {
		await open({
			email: {
				transport,
				from: FROM,
				to: ["Ops@acme.example", "all@acme.example"],
			},
		});
		const { ctx } = t;
		await upsertEndpoint(db, ctx, JANA, "api", {
			deployOwners: ["jana", "petr@acme.example", "ops@acme.example"],
			appOwners: ["boss@acme.example"],
		});
		await createFreeze(db, ctx, JANA, {
			endpoints: ["api"],
			to: new Date(START + 3600_000).toISOString(),
		});
		t.rollcall.start();
		await reportEvent(ctx, JANA, "api", { type: "deploy", override: "a hotfix" });
		const rows = await logged();
		assert.deepEqual(inShort(rows), [
			["message.sent", "email"],
			["message.sent", "ntfy"],
		]);
		assert.equal(bodyOf().title, "Deploy of api while frozen");
		assert.deepEqual(
			transport.sentEmails.map(({ to }) => to),
			[["petr@acme.example", "ops@acme.example", "all@acme.example"]],
		);
	});

	test("goes on when the log cannot be written", async () => {
		await open({ email: undefined });
		await db.exec(
			`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
		);
		t.ctx.dispatch(DOWN);
		assert.deepEqual(await logged(), []);
		assert.equal(requests.length, 1);
		const [error, ...others] = warnings();
		assert.deepEqual(others, []);
		assert.equal(error?.level, "error");
		assert.match(String(error?.args), /message could not be logged.*log is full/);
	});

	describe("that closes", () => {
		/** The timer of the wait. No other is set, because the app is not started. */
		let waiting: (() => void)[];
		const timers: Timers = {
			setTimeout: (fn) => waiting.push(fn),
			clearTimeout: () => void waiting.pop(),
		};
		let arrive: () => void;

		beforeEach(async () => {
			waiting = [];
			const { promise, resolve } = Promise.withResolvers<Response>();
			answer = () => promise;
			arrive = () => resolve(Response.json({ id: "1" }));
			await open({ email: undefined }, { timers });
			t.ctx.dispatch(DOWN);
		});

		test("waits for a message on its way", async () => {
			const rows = logged();
			await until(() => waiting.length > 0);
			arrive();
			assert.deepEqual(inShort(await rows), [["message.sent", "ntfy"]]);
			assert.deepEqual(waiting, []);
			assert.deepEqual(warnings(), []);
		});

		test("does not wait for long", async () => {
			const rows = logged();
			await until(() => waiting.length > 0);
			waiting[0]?.();
			assert.deepEqual(await rows, []);
			assert.match(String(warnings()[0]?.args), /still on their way: 1/);
			// it ends here all the same, so that nothing is left behind
			arrive();
			const sent = sql`select id from log where action = 'message.sent'`;
			await until(async () => (await db.query(sent)).rows.length === 1);
		});
	});

	describe("that starts", () => {
		test("asks the mail server once whether it is there", async () => {
			await open();
			assert.equal(transport.verifyCount, 0);
			t.rollcall.start();
			assert.equal(transport.verifyCount, 1);
			await t.rollcall.close();
			assert.deepEqual(warnings(), []);
		});

		test("warns when it is not, and starts all the same", async () => {
			transport = createMockTransport({ failOnVerify: true, errorMessage: "gone" });
			await open();
			t.rollcall.start();
			t.ctx.dispatch(DOWN);
			assert.equal((await logged()).length, 2);
			assert.deepEqual(warnings(), [
				{ level: "warn", args: ["mail cannot be sent for now: gone"] },
			]);
		});

		test("takes a transport that cannot be asked", async () => {
			const send = async () => ({ externalId: "1" });
			await open({ email: { transport: { name: "plain", send }, from: FROM } });
			t.rollcall.start();
			await t.rollcall.close();
			assert.deepEqual(warnings(), []);
		});
	});
});
