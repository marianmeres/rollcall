// The list of log actions against the source: every action that is written is listed, every
// listed one is written, and nothing in the source changes or removes a row of the log.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { LOG_ACTIONS } from "../src/log-actions.ts";

const SRC = join(import.meta.dirname, "..", "src");

const sources = readdirSync(SRC, { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".ts"))
	.map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

/**
 * The action of every `appendLog` call in a source text. `null` stands for a call whose
 * action cannot be read here, because it is not a string literal and the first key of an
 * object written in the call.
 */
function actionsIn(text: string): (string | null)[] {
	const calls = text.split(/(?<!function )\bappendLog\(/).slice(1);
	return calls.map((rest) => /^[^;{]*\{\s*action: "([^"]+)"/.exec(rest)?.[1] ?? null);
}

/** The statements that change or remove rows of the log, as SQL or through the toolkit. */
function rewritesIn(text: string): string[] {
	const statements = [
		/\b(?:update|delete\s+from)\s+"?log\b/gi,
		/\b(?:update|upsert|deleteFrom)\(\s*"log"/g,
	];
	return statements.flatMap((pattern) => text.match(pattern) ?? []);
}

const written = sources.flatMap(({ file, text }) =>
	actionsIn(text).map((action) => ({ file, action })),
);
const listed = LOG_ACTIONS.map(({ action }) => action);

describe("the list of log actions", () => {
	test("every appendLog call names its action as a string literal, first", () => {
		assert.ok(written.length > 0);
		const unreadable = written.filter(({ action }) => action === null);
		assert.deepEqual(unreadable, []);
	});

	test("holds every action that is written", () => {
		const missing = written.filter(
			({ action }) => action !== null && !listed.includes(action),
		);
		assert.deepEqual(missing, []);
	});

	test("holds no action that is never written", () => {
		const actions = new Set(written.map(({ action }) => action));
		assert.deepEqual(
			listed.filter((action) => !actions.has(action)),
			[],
		);
	});

	test("holds each action once, with a label of its own", () => {
		assert.equal(new Set(listed).size, LOG_ACTIONS.length);
		const labels = LOG_ACTIONS.map(({ label }) => label);
		assert.equal(new Set(labels).size, LOG_ACTIONS.length);
	});
});

test("no source file changes or removes a row of the log", () => {
	const found = sources.flatMap(({ file, text }) =>
		rewritesIn(text).map((statement) => ({ file, statement })),
	);
	assert.deepEqual(found, []);
});

// The checks above pass on a source they cannot read, so the reading has tests too.
describe("reading the source", () => {
	test("finds the action of each call", () => {
		const text = `
			import { appendLog } from "./log.ts";
			export async function appendLog(db: Driver) {}
			await appendLog(db, now, actor, { action: "a.one", summary: "One" });
			await appendLog(tx, () => time, actor, {
				action: "a.two",
				summary: \`Two \${word(x)}\`,
			});`;
		assert.deepEqual(actionsIn(text), ["a.one", "a.two"]);
	});

	test("reports a call whose action it cannot read", () => {
		const calls = [
			"appendLog(db, now, actor, { action, summary });",
			"appendLog(db, now, actor, { action: ok ? 'a.one' : 'a.two', summary });",
			"appendLog(db, now, actor, { action: `a.$" + "{kind}`, summary });",
			'appendLog(db, now, actor, entry); other({ action: "a.one" });',
		];
		for (const call of calls) assert.deepEqual(actionsIn(call), [null], call);
	});

	test("finds a statement that rewrites the log", () => {
		const statements = [
			"update log set summary = ''",
			"DELETE FROM log",
			'delete\n\tfrom "log" where id = 1',
			'update("log", { summary: "" }, { id })',
			'deleteFrom("log", { id })',
			'upsert(\n\t"log", { id })',
		];
		for (const statement of statements) {
			assert.equal(rewritesIn(statement).length, 1, statement);
		}
		assert.deepEqual(rewritesIn('insert("log", {}); select id from log'), []);
		assert.deepEqual(rewritesIn("update login set a = 1; the update logs it"), []);
	});
});
