import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { detailsOf, valueText } from "../client/src/lib/log-details.ts";

describe("detailsOf", () => {
	test("an entry can hold nothing more", () => {
		const nothing = { changes: [], rest: [] };
		assert.deepEqual(detailsOf({ action: "auth.login", data: null }), nothing);
	});

	test("the changed fields of an endpoint or a freeze, beside what names it", () => {
		const data = {
			id: "019b5a3c",
			forWhom: { before: null, after: "Jana" },
			endpoints: { before: ["shop"], after: ["shop", "api"] },
		};
		assert.deepEqual(detailsOf({ action: "freeze.updated", data }), {
			changes: [
				{ field: "forWhom", before: null, after: "Jana" },
				{ field: "endpoints", before: ["shop"], after: ["shop", "api"] },
			],
			rest: [["id", "019b5a3c"]],
		});
	});

	test("the changed keys of metadata, whatever they are called", () => {
		const data = {
			changes: {
				before: { before: "1", after: "2" },
				after: { before: null, after: "3" },
			},
			confirmed: true,
		};
		assert.deepEqual(detailsOf({ action: "agentmeta.set", data }), {
			changes: [
				{ field: "before", before: "1", after: "2" },
				{ field: "after", before: null, after: "3" },
			],
			rest: [["confirmed", true]],
		});
	});

	test("a check is compared field by field", () => {
		const before = { adapter: "http", settings: { url: "a" }, intervalSec: 60 };
		const after = { adapter: "http", settings: { url: "b" }, intervalSec: 60 };
		assert.deepEqual(detailsOf({ action: "check.set", data: { before, after } }), {
			changes: [{ field: "settings", before: { url: "a" }, after: { url: "b" } }],
			rest: [
				["adapter", "http"],
				["intervalSec", 60],
			],
		});
	});

	test("a check that is new or gone has only one side", () => {
		const check = { adapter: "http", intervalSec: 60 };
		const added = { before: null, after: check, auto: true };
		assert.deepEqual(detailsOf({ action: "check.set", data: added }), {
			changes: [
				{ field: "adapter", before: null, after: "http" },
				{ field: "intervalSec", before: null, after: 60 },
			],
			rest: [["auto", true]],
		});
		const removed = { before: check, after: null };
		assert.deepEqual(detailsOf({ action: "check.removed", data: removed }).changes, [
			{ field: "adapter", before: "http", after: null },
			{ field: "intervalSec", before: 60, after: null },
		]);
	});

	test("a declared list is one change", () => {
		const data = { before: [], after: [{ to: "db", required: true }] };
		assert.deepEqual(detailsOf({ action: "dependency.declared", data }), {
			changes: [{ field: null, ...data }],
			rest: [],
		});
	});

	test("a change of health has its two states", () => {
		const data = { from: "up", to: "down", message: "HTTP 503" };
		assert.deepEqual(detailsOf({ action: "health.changed", data }), {
			changes: [{ field: "state", before: "up", after: "down" }],
			rest: [["message", "HTTP 503"]],
		});
	});

	test("what is no change is told as it is, also a time from and to", () => {
		const data = { from: "2026-12-24", to: "2026-12-25", reason: null };
		assert.deepEqual(detailsOf({ action: "freeze.created", data }), {
			changes: [],
			rest: [
				["from", "2026-12-24"],
				["to", "2026-12-25"],
				["reason", null],
			],
		});
		assert.deepEqual(detailsOf({ action: "x", data: ["a"] }).rest, [["data", ["a"]]]);
	});
});

test("valueText", () => {
	const texts: [value: unknown, text: string][] = [
		[null, ""],
		[undefined, ""],
		["", '""'],
		["two\nlines", "two\nlines"],
		[0, "0"],
		[false, "false"],
		[[], ""],
		[["demo", "acme"], "demo, acme"],
		[{ url: "a" }, '{\n  "url": "a"\n}'],
		[[{ to: "db" }], '[\n  {\n    "to": "db"\n  }\n]'],
	];
	for (const [value, text] of texts) assert.equal(valueText(value), text);
});
