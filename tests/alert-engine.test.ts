// When an endpoint that is down becomes an alert. The results of the checks are written
// straight into the database, as the scheduler would, and time moves by `pass`: from timer to
// timer, so that nothing happens here that no timer or event has caused.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { type Driver, type Row, sql } from "@marianmeres/sqlkit";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import { type AlertEngine, createAlertEngine } from "../src/alerts/engine.ts";
import type { Message } from "../src/alerts/messages.ts";
import { removeCheck, setCheck } from "../src/db/checks.ts";
import { putDependency } from "../src/db/dependencies.ts";
import {
	deleteEndpoint,
	type EndpointPatch,
	upsertEndpoint,
} from "../src/db/endpoints.ts";
import { createFreeze, endFreeze } from "../src/db/freezes.ts";
import { openIncident } from "../src/db/incidents.ts";
import { queryLog } from "../src/db/log.ts";
import { recordResult } from "../src/health.ts";
import type { RollcallOptions, Timers } from "../src/options.ts";
import { makeApp, START, type TestApp } from "./helpers.ts";

const JANA = { kind: "user", name: "jana", source: "ui", access: "write" } as const;

const SECOND = 1000;
const HOUR = 3600;
/** Not the default, so that a number written into the code would be found. */
const SETTLE = 45;
/** How often the engine looks without being told. */
const EVERY = 30;

const at = (seconds: number): string => new Date(START + seconds * SECOND).toISOString();

interface FakeTimer {
	fn: () => void;
	at: number;
	unrefs: number;
}

/** One rollcall with its engine. Only the engine sets timers, because the app is not started. */
interface Instance extends TestApp {
	engine: AlertEngine;
	waiting: Set<FakeTimer>;
	messages: Message[];
}

let db: Driver;
let t: Instance;
/** Those that a test starts, to be closed after it. */
let instances: Instance[];

/** On the database of the test, with the clock where the last one had it. */
async function open(options: RollcallOptions = {}): Promise<Instance> {
	const waiting = new Set<FakeTimer>();
	const timers: Timers = {
		setTimeout(fn, ms) {
			const due = app.clock() + ms;
			const timer = { fn, at: due, unrefs: 0, unref: () => void timer.unrefs++ };
			waiting.add(timer);
			return timer;
		},
		clearTimeout: (timer) => void waiting.delete(timer as FakeTimer),
	};
	const app = await makeApp({ db, timers, alerts: { settleSec: SETTLE }, ...options });
	const previous = instances.at(-1);
	if (previous) app.clock.advance(previous.clock() - START);
	const messages: Message[] = [];
	app.ctx.dispatch = (message) => void messages.push(message);
	const instance = { ...app, engine: createAlertEngine(app.ctx), waiting, messages };
	instances.push(instance);
	return instance;
}

async function close({ engine, rollcall }: Instance): Promise<void> {
	await engine.stop();
	await rollcall.close();
}

/** As the process that ends and starts again. */
async function restart(options?: RollcallOptions): Promise<void> {
	await close(t);
	t = await open(options);
	t.engine.start();
	await idle();
}

beforeEach(async () => {
	db = openSqlite();
	instances = [];
	t = await open();
	t.engine.start();
	await idle();
});

afterEach(async () => {
	for (const instance of instances) await close(instance);
	await db.close();
	// a run that fails does no harm, so it would not show in what was sent
	assert.deepEqual(instances.flatMap(errors), []);
});

/** Waits until the engine has nothing to do: its timer is set when no run is out. */
async function idle(): Promise<void> {
	for (let turns = 0; t.waiting.size === 0; turns++) {
		assert.ok(turns < 1000, "the engine did not set its timer");
		await new Promise((resolve) => setImmediate(resolve));
	}
	assert.equal(t.waiting.size, 1);
}

/** Lets time go by, with every timer at its moment. */
async function pass(seconds: number): Promise<void> {
	const end = t.clock() + seconds * SECOND;
	for (;;) {
		await idle();
		const [timer] = t.waiting;
		if (!timer || timer.at > end) break;
		t.clock.advance(timer.at - t.clock());
		t.waiting.delete(timer);
		timer.fn();
	}
	t.clock.advance(end - t.clock());
}

/** An endpoint with a check, live unless the patch says otherwise. */
async function add(id: string, patch: EndpointPatch = {}, ...requires: string[]) {
	const url = `https://${id}.acme.example/`;
	const fields = { url, lifecycle: "live", ...patch };
	await upsertEndpoint(db, t.ctx, JANA, id, fields);
	for (const other of requires) await putDependency(db, t.ctx, JANA, id, other);
}

/** The check of each endpoint finds that, all at one moment. */
async function find(state: "up" | "down", ...ids: string[]): Promise<void> {
	const ok = state === "up";
	const sample = { ok, status: ok ? 200 : 503, ms: 1, message: "a secret", flags: [] };
	const check = { intervalSec: 60, downAfter: 1 };
	for (const id of ids) {
		const { change } = await db.transaction((tx) =>
			recordResult(tx, t.clock(), id, check, sample),
		);
		if (change) t.ctx.bus.publish("health.changed", change);
	}
	await idle();
}

const up = (...ids: string[]) => find("up", ...ids);
const down = (...ids: string[]) => find("down", ...ids);

/** What was sent since the last look, in short. */
const sent = (): [Message["kind"], string | null][] =>
	t.messages.splice(0).map(({ kind, endpointId }) => [kind, endpointId]);

const incidents = async (): Promise<Row[]> =>
	(await db.query(sql`select * from incident order by rowid`)).rows;

/** An event without the result behind it. */
const DOWN = { endpointId: "api", from: "up", to: "down", message: null } as const;

/** The log rows of incidents, oldest first. */
const logged = async () => (await queryLog(db, { action: "incident." })).items.reverse();

const errors = ({ logs }: TestApp) => logs.filter(({ level }) => level === "error");

describe("one endpoint", () => {
	beforeEach(() => add("api", { name: "Orders" }));

	test("that goes down gives one message, after the settle time and not before", async () => {
		await pass(10);
		await down("api");
		await pass(SETTLE - 1);
		assert.deepEqual(t.messages, []);
		assert.deepEqual(await incidents(), []);

		await pass(1);
		assert.deepEqual(t.messages, [
			{
				kind: "down",
				title: "Orders is down",
				text: "Orders (api) is down.",
				priority: "high",
				endpointId: "api",
				link: null,
				mailTo: [],
			},
		]);
		const [incident, ...rest] = await incidents();
		assert.deepEqual(rest, []);
		assert.match(String(incident?.id), /^[0-9a-f-]{36}$/);
		assert.deepEqual(
			{ ...incident, id: "" },
			{
				id: "",
				root_id: "api",
				opened_at: at(10 + SETTLE),
				closed_at: null,
				affected: "[]",
				frozen: 0,
				open_notified: 1,
				close_notified: 0,
			},
		);
		const [row, ...more] = await logged();
		assert.deepEqual(more, []);
		assert.deepEqual(
			[row?.action, row?.actorKind, row?.actor, row?.endpointId, row?.summary],
			["incident.opened", "system", "rollcall", "api", "Alert: api is down"],
		);
		assert.deepEqual(row?.data, {
			id: incident?.id,
			root: "api",
			affected: [],
			frozen: false,
		});
	});

	test("that is up again inside the settle time gives none", async () => {
		await down("api");
		await pass(SETTLE - 1);
		await up("api");
		await pass(HOUR);
		assert.deepEqual(sent(), []);
		assert.deepEqual(await logged(), []);
	});

	test("that goes down again settles from the start", async () => {
		await down("api");
		await pass(SETTLE - 1);
		await up("api");
		await down("api");
		await pass(SETTLE - 1);
		assert.deepEqual(sent(), []);
		await pass(1);
		assert.deepEqual(sent(), [["down", "api"]]);
	});

	test("that stays down gives no second message", async () => {
		await down("api");
		await pass(6 * HOUR);
		assert.deepEqual(sent(), [["down", "api"]]);
		assert.equal((await logged()).length, 1);
	});

	test("that recovers gives one message, and alerts again the next time", async () => {
		await down("api");
		await pass(SETTLE);
		sent();
		await pass(5);
		await up("api");
		assert.deepEqual(t.messages, [
			{
				kind: "recovered",
				title: "Orders is up again",
				text: "Orders (api) is up again.",
				priority: "default",
				endpointId: "api",
				link: null,
				mailTo: [],
			},
		]);
		const [incident] = await incidents();
		assert.deepEqual(
			[incident?.closed_at, incident?.close_notified],
			[at(SETTLE + 5), 1],
		);
		const row = (await logged()).at(-1);
		assert.deepEqual(
			[row?.action, row?.actor, row?.endpointId, row?.summary],
			["incident.closed", "rollcall", "api", "End of alert: api is up again"],
		);
		await pass(HOUR);
		assert.equal(sent().length, 1);

		await down("api");
		await pass(SETTLE);
		assert.deepEqual(sent(), [["down", "api"]]);
		assert.equal((await incidents()).length, 2);
	});
});

describe("endpoints that depend on each other", () => {
	test("give one message, with the cause and what it affects", async () => {
		await add("api", { name: "Orders" });
		await add("deck", { name: "Deck" }, "api");
		await add("shop", {}, "deck");
		await up("shop");
		// the one that is affected is noticed first
		await down("deck");
		await pass(20);
		await down("api");
		await pass(HOUR);
		assert.equal(t.messages.length, 1);
		const [message] = t.messages;
		assert.equal(message?.endpointId, "api");
		assert.equal(message?.title, "Orders is down");
		assert.equal(
			message?.text,
			"Orders (api) is down.\nAffected: Deck (deck), shop.",
		);
		assert.equal((await incidents())[0]?.opened_at, at(20 + SETTLE));
		const [row] = await logged();
		assert.equal(row?.summary, "Alert: api is down, which affects deck, shop");
		const id = (await incidents())[0]?.id;
		const affected = ["deck", "shop"];
		assert.deepEqual(row?.data, { id, root: "api", affected, frozen: false });
	});

	test("an impaired one is affected, and one whose state is not known is not", async () => {
		await add("api");
		await add("deck", {}, "api");
		await add("new", {}, "api");
		await add("paper", { url: null }, "api");
		await add("loose");
		await putDependency(db, t.ctx, JANA, "loose", "api", false);
		await up("deck", "loose");
		await down("api");
		await pass(SETTLE);
		assert.equal(t.messages[0]?.text, "api is down.\nAffected: deck.");
	});

	test("two causes give one message each", async () => {
		await add("api");
		await add("db");
		await add("deck", {}, "api", "db");
		await down("api", "db", "deck");
		await pass(HOUR);
		assert.deepEqual(sent(), [
			["down", "api"],
			["down", "db"],
		]);
	});

	test("a cause that recovers makes an alert of what stays down", async () => {
		await add("api");
		await add("deck", {}, "api");
		await down("api", "deck");
		await pass(SETTLE);
		assert.deepEqual(sent(), [["down", "api"]]);

		await up("api");
		assert.match(t.messages[0]?.text ?? "", /It had affected: deck\.$/);
		assert.deepEqual(sent(), [["recovered", "api"]]);
		await pass(SETTLE - 1);
		assert.deepEqual(sent(), []);
		await pass(1);
		assert.deepEqual(sent(), [["down", "deck"]]);
	});

	test("a deeper cause that comes later has an alert of its own", async () => {
		await add("api");
		await add("deck", {}, "api");
		await down("deck");
		await pass(SETTLE);
		assert.deepEqual(sent(), [["down", "deck"]]);
		await down("api");
		await pass(HOUR);
		assert.deepEqual(sent(), [["down", "api"]]);
		// the first one is still open, so it is not sent again
		await up("api");
		await pass(HOUR);
		assert.deepEqual(sent(), [["recovered", "api"]]);
		await up("deck");
		assert.deepEqual(sent(), [["recovered", "deck"]]);
	});

	test("in a circle do not hide each other", async () => {
		await add("api");
		await add("deck", {}, "api");
		await putDependency(db, t.ctx, JANA, "api", "deck");
		await down("api", "deck");
		await pass(HOUR);
		assert.deepEqual(sent(), [
			["down", "api"],
			["down", "deck"],
		]);
	});
});

describe("whether it is worth an alert", () => {
	test("a retiring one, one with no lifecycle and one with no check are not", async () => {
		await add("old", { lifecycle: "retiring" });
		await add("new", { lifecycle: null });
		await add("paper", { url: null });
		await down("old", "new");
		await pass(HOUR);
		assert.deepEqual(sent(), []);
		assert.deepEqual(await incidents(), []);
	});

	test("one with no lifecycle is, when a live one requires it through any chain", async () => {
		await add("api", { lifecycle: null });
		await add("mid", { lifecycle: "retiring" }, "api");
		await add("deck", { url: null }, "mid");
		await down("api");
		await pass(SETTLE);
		assert.deepEqual(sent(), [["down", "api"]]);
	});

	test("one that a live one can do without is not", async () => {
		await add("api", { lifecycle: null });
		await add("deck");
		await putDependency(db, t.ctx, JANA, "deck", "api", false);
		await down("api");
		await pass(HOUR);
		assert.deepEqual(sent(), []);
	});

	test("goes by the flag of the state, whatever its name", async () => {
		await restart({
			alerts: { settleSec: SETTLE },
			lifecycleStates: [
				{ name: "live", alertWhenDown: false, zombieWhenUp: false },
				{ name: "gold", alertWhenDown: true, zombieWhenUp: false },
			],
		});
		await add("api");
		await add("deck", { lifecycle: "gold" });
		await down("api", "deck");
		await pass(HOUR);
		assert.deepEqual(sent(), [["down", "deck"]]);
	});

	test("one that is set to live while it is down is found without an event", async () => {
		await add("api", { lifecycle: null });
		await down("api");
		await pass(HOUR + 1);
		await add("api");
		await pass(EVERY);
		assert.deepEqual(sent(), [["down", "api"]]);
	});
});

describe("a frozen endpoint", () => {
	const freeze = (forWhom: string | null, ...endpoints: string[]) =>
		createFreeze(db, t.ctx, JANA, {
			endpoints,
			to: at(24 * HOUR),
			forWhom,
			reason: "a reason that stays here",
		});

	beforeEach(async () => {
		await add("api");
		await add("deck", {}, "api");
	});

	test("alerts as urgent, and the message says for whom", async () => {
		await freeze("Jana (sales)", "api");
		await down("api");
		await pass(SETTLE);
		const [message] = t.messages;
		assert.equal(message?.priority, "urgent");
		assert.equal(message?.title, "api is down while frozen");
		assert.equal(message?.text, "api is down.\nIt is frozen for Jana (sales).");
		assert.equal((await incidents())[0]?.frozen, 1);
		assert.equal((await logged())[0]?.summary, "Alert: api is down while frozen");
	});

	test("counts also when it is one that is affected", async () => {
		await freeze("Jana", "deck");
		await freeze("Jana", "api");
		await freeze("Petr", "deck");
		await freeze(null, "deck");
		await up("deck");
		await down("api");
		await pass(SETTLE);
		assert.equal(t.messages[0]?.priority, "urgent");
		assert.match(t.messages[0]?.text ?? "", /frozen for (Jana, Petr|Petr, Jana)\.$/);
	});

	test("does not count once the freeze is over", async () => {
		const { id } = await freeze("Jana", "api");
		await endFreeze(db, t.ctx, JANA, id);
		await down("api");
		await pass(SETTLE);
		assert.equal(t.messages[0]?.priority, "high");
	});
});

describe("a restart", () => {
	beforeEach(() => add("api"));

	test("sends nothing for an alert that is open, and later its end", async () => {
		await down("api");
		await pass(SETTLE);
		assert.equal(sent().length, 1);
		await restart();
		await pass(HOUR);
		assert.deepEqual(sent(), []);
		await up("api");
		assert.deepEqual(sent(), [["recovered", "api"]]);
	});

	test("sends the end of an alert that came while it was away", async () => {
		await down("api");
		await pass(SETTLE);
		await t.engine.stop();
		await db.exec("update check_state set state = 'up'");
		await restart();
		assert.deepEqual(sent(), [["recovered", "api"]]);
		await restart();
		await pass(HOUR);
		assert.deepEqual(sent(), []);
	});

	test("during the settle time still sends exactly one", async () => {
		await down("api");
		await pass(SETTLE - 5);
		await restart();
		await pass(SETTLE - 1);
		assert.deepEqual(sent(), []);
		await pass(1);
		assert.deepEqual(sent(), [["down", "api"]]);
		await restart();
		await pass(HOUR);
		assert.deepEqual(sent(), []);
	});

	test("sends an alert that was stored and did not go out", async () => {
		await down("api");
		await t.engine.stop();
		const incident = { rootId: "api", affected: [], frozen: false };
		await db.transaction((tx) => openIncident(tx, t.clock(), incident));
		await restart();
		assert.deepEqual(sent(), [["down", "api"]]);
		await pass(HOUR);
		assert.deepEqual(sent(), []);
	});

	test("tells no end of an alert that nobody got", async () => {
		await up("api");
		await t.engine.stop();
		const incident = { rootId: "api", affected: [], frozen: false };
		await db.transaction((tx) => openIncident(tx, t.clock(), incident));
		await restart();
		assert.notEqual((await incidents())[0]?.closed_at, null);
		await pass(HOUR);
		assert.deepEqual(sent(), []);
	});
});

describe("an alert whose endpoint is not down any more, and not up either", () => {
	beforeEach(async () => {
		await add("api", { name: "Orders" });
		await down("api");
		await pass(SETTLE);
		sent();
	});

	const cases: [what: string, change: () => Promise<unknown>, title: string][] = [
		[
			"its check was changed",
			() => setCheck(db, t.ctx, JANA, "api", { adapter: "http", intervalSec: 600 }),
			"Orders has a changed check, with no result yet",
		],
		[
			"its check was removed",
			() => removeCheck(db, t.ctx, JANA, "api"),
			"Orders is no longer monitored",
		],
		[
			"it was deleted",
			() => deleteEndpoint(db, t.ctx, JANA, "api"),
			"api is no longer in the catalog",
		],
	];
	for (const [what, change, title] of cases) {
		test(`ends, and does not say that it is up: ${what}`, async () => {
			await change();
			await pass(EVERY);
			assert.deepEqual(
				t.messages.map((message) => [message.kind, message.title]),
				[["recovered", title]],
			);
			await pass(HOUR);
			assert.equal(t.messages.length, 1);
		});
	}
});

describe("a message", () => {
	const email = {
		transport: { send: async () => assert.fail("a mail was sent") } as never,
		from: "rollcall@acme.example",
		to: ["Ops@acme.example", "all@acme.example"],
	};

	test("goes by mail to the deploy owners with an address and to the global list", async () => {
		await restart({ alerts: { settleSec: SETTLE, email } });
		const deployOwners = ["jana", "petr@acme.example", "ops@acme.example"];
		await add("api", { deployOwners, appOwners: ["boss@acme.example"] });
		await add("deck", { deployOwners: ["deck@acme.example"] }, "api");
		await down("api", "deck");
		await pass(SETTLE);
		await up("api");
		const mailTo = ["petr@acme.example", "ops@acme.example", "all@acme.example"];
		assert.deepEqual(
			t.messages.map((message) => [message.kind, message.mailTo]),
			[
				["down", mailTo],
				["recovered", mailTo],
			],
		);
	});

	const links: [publicUrl: string, mountPath: string, link: string][] = [
		["https://rc.example", "", "https://rc.example/#/endpoints/api"],
		["https://x.example", "/rc", "https://x.example/rc/#/endpoints/api"],
		["https://x.example/rc/", "/rc", "https://x.example/rc/#/endpoints/api"],
		["https://rc", "/rc", "https://rc/rc/#/endpoints/api"],
	];
	for (const [publicUrl, mountPath, link] of links) {
		test(`links to the page of the endpoint: ${publicUrl} and "${mountPath}"`, async () => {
			await restart({ alerts: { settleSec: SETTLE }, publicUrl, mountPath });
			await add("api");
			await down("api");
			await pass(SETTLE);
			assert.equal(t.messages[0]?.link, link);
		});
	}
});

describe("a run", () => {
	beforeEach(() => add("api"));

	test("that is asked for during another one follows it", async () => {
		await down("api");
		t.clock.advance(SETTLE * SECOND);
		await Promise.all([
			t.engine.evaluate(),
			t.engine.evaluate(),
			t.engine.evaluate(),
		]);
		assert.deepEqual(sent(), [["down", "api"]]);
		assert.equal((await incidents()).length, 1);

		// A message goes out in the middle of a run, which has read the state before. This
		// one brings the next change, and no timer is needed to see it.
		t.ctx.dispatch = (message) => {
			t.messages.push(message);
			if (message.kind !== "recovered") return;
			void db.exec("update check_state set state = 'down'");
			t.ctx.bus.publish("health.changed", DOWN);
		};
		await up("api");
		await pass(SETTLE);
		assert.deepEqual(sent(), [
			["recovered", "api"],
			["down", "api"],
		]);
	});

	test("that fails is logged, leaves nothing behind, and the next one makes up for it", async () => {
		await down("api");
		await db.exec(
			`create trigger no_log before insert on log begin select raise(abort, 'log is full'); end`,
		);
		await pass(SETTLE);
		assert.deepEqual(sent(), []);
		assert.deepEqual(await incidents(), []);
		const [error, ...others] = errors(t);
		assert.deepEqual(others, []);
		assert.match(String(error?.args), /alerts could not be evaluated.*log is full/);

		t.logs.length = 0;
		await db.exec("drop trigger no_log");
		await pass(EVERY);
		assert.deepEqual(sent(), [["down", "api"]]);
	});

	test("finds the incident stored when its message goes out", async () => {
		const stored: Promise<Row[]>[] = [];
		t.ctx.dispatch = () => void stored.push(incidents());
		await down("api");
		await pass(SETTLE);
		assert.equal(stored.length, 1);
		assert.equal((await stored[0])?.[0]?.root_id, "api");
	});
});

describe("the timer", () => {
	test("does not keep the process alive, and is gone after the stop", async () => {
		const [timer] = t.waiting;
		assert.equal(timer?.unrefs, 1);
		assert.equal(timer?.at, START + EVERY * SECOND);
		await t.engine.stop();
		assert.equal(t.waiting.size, 0);
		t.engine.start();
		await t.engine.evaluate();
		assert.equal(t.waiting.size, 0);
	});

	test("nothing is sent after the stop", async () => {
		await add("api");
		await down("api");
		await t.engine.stop();
		t.clock.advance(HOUR * SECOND);
		t.ctx.bus.publish("health.changed", DOWN);
		await t.engine.evaluate();
		assert.deepEqual(sent(), []);
	});
});

test("the app runs the engine from its start to its close", async () => {
	await add("api");
	await down("api");
	await close(t);

	t = await open();
	const { rollcall, ctx, clock, waiting } = t;
	/** The checks have a timer too, and theirs is never this far away. */
	const timer = () => [...waiting].find((timer) => timer.at === START + EVERY * SECOND);
	const until = async (isDone: () => boolean) => {
		for (let turns = 0; !isDone(); turns++) {
			assert.ok(turns < 1000, "it never happened");
			await new Promise((resolve) => setImmediate(resolve));
		}
	};
	ctx.bus.publish("health.changed", DOWN);
	assert.equal(waiting.size, 0);

	rollcall.start();
	await until(() => timer() !== undefined);
	clock.advance(SETTLE * SECOND);
	timer()?.fn();
	await until(() => t.messages.length > 0);
	assert.deepEqual(sent(), [["down", "api"]]);
	await rollcall.close();
	assert.equal(waiting.size, 0);
});

test("without a channel, a message is only logged", async () => {
	const app = await makeApp();
	try {
		app.ctx.dispatch({
			kind: "down",
			title: "api is down",
			text: "api is down.",
			priority: "high",
			endpointId: "api",
			link: null,
			mailTo: ["petr@acme.example"],
		});
		assert.deepEqual(app.logs, [
			{ level: "log", args: ["message: api is down", "api is down."] },
		]);
	} finally {
		await app.rollcall.close();
	}
});
