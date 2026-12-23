import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	filledRows,
	type MetaRow,
	repeatedAt,
	rowChanges,
	rowsOf,
} from "../client/src/lib/metadata-rows.ts";

const VALUES = { region: { value: "eu-1" }, version: { value: "2.10" } };

const row = (key: string, value: string): MetaRow => ({ key, value });

/** What is sent when the rows of `VALUES` have become these. */
const changes = (...after: MetaRow[]) => rowChanges(rowsOf(VALUES), after);

test("rowsOf gives a copy that can be changed", () => {
	const rows = rowsOf(VALUES);
	assert.deepEqual(rows, [row("region", "eu-1"), row("version", "2.10")]);
	for (const each of rows) each.value = "other";
	assert.equal(VALUES.region.value, "eu-1");
});

describe("filledRows", () => {
	test("leaves out those that nothing was typed into", () => {
		assert.deepEqual(filledRows([row("", ""), row(" ", "\n"), row("a", "1")]), [
			row("a", "1"),
		]);
	});

	test("trims a key, and keeps a value as it was typed", () => {
		assert.deepEqual(filledRows([row(" a ", " two\nlines ")]), [
			row("a", " two\nlines "),
		]);
	});

	test("keeps what has only a key, or only a value", () => {
		const rows = [row("a", ""), row("", "1")];
		assert.deepEqual(filledRows(rows), rows);
	});
});

describe("repeatedAt", () => {
	test("is the later one of two equal keys", () => {
		assert.equal(repeatedAt([row("a", "1"), row("b", "1"), row("a", "2")]), 2);
	});

	test("is -1 when every key is there once, and case counts", () => {
		assert.equal(repeatedAt([]), -1);
		assert.equal(repeatedAt([row("a", "1"), row("A", "1")]), -1);
	});
});

describe("rowChanges", () => {
	test("is empty when nothing was changed", () => {
		assert.deepEqual(changes(...rowsOf(VALUES)), {});
		assert.deepEqual(changes(row("version", "2.10"), row(" region ", "eu-1")), {});
	});

	test("has what was added, changed and removed, and nothing else", () => {
		assert.deepEqual(changes(row("region", "eu-2"), row("tier", "1")), {
			region: "eu-2",
			tier: "1",
			version: null,
		});
	});

	test("of a key with another name removes the old one", () => {
		assert.deepEqual(changes(row("zone", "eu-1"), row("version", "2.10")), {
			zone: "eu-1",
			region: null,
		});
	});

	test("an empty value is a value, and does not remove the key", () => {
		assert.deepEqual(changes(row("region", ""), row("version", "2.10")), {
			region: "",
		});
	});

	test("sends a key that no object has by itself, for the API to refuse", () => {
		const sent = JSON.stringify(
			rowChanges([], [row("__proto__", "x"), row("", "y")]),
		);
		assert.equal(sent, '{"__proto__":"x","":"y"}');
	});
});
