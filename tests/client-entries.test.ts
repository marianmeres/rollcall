import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { addEntries, linesOf, splitTyped, suggest } from "../client/src/lib/entries.ts";

describe("addEntries", () => {
	test("puts new ones at the end, with single spaces", () => {
		assert.deepEqual(addEntries(["b"], ["  a ", "two \t words"]), [
			"b",
			"a",
			"two words",
		]);
	});

	test("leaves out empty ones, and those that are there in any case", () => {
		const list = ["Demo"];
		assert.deepEqual(addEntries(list, ["demo", " ", "", "x", "X"]), ["Demo", "x"]);
		assert.deepEqual(list, ["Demo"]);
	});

	test("keeps what is there as it is", () => {
		assert.deepEqual(addEntries(["Smith,  John"], []), ["Smith,  John"]);
	});
});

describe("splitTyped", () => {
	const cases: [text: string, complete: string[], rest: string][] = [
		["", [], ""],
		["dem", [], "dem"],
		["two words ", [], "two words "],
		["demo,", ["demo"], ""],
		["a, b,c", ["a", " b"], "c"],
		["a, b", ["a"], "b"],
		[",", [""], ""],
	];
	for (const [text, complete, rest] of cases) {
		test(JSON.stringify(text), () => {
			assert.deepEqual(splitTyped(text), { complete, rest });
		});
	}
});

describe("suggest", () => {
	const people = [
		{ value: "anna@example.com", label: "Anna Nová (anna@example.com)" },
		{ value: "petr" },
	];
	const values = (text: string, taken: string[] = []) =>
		suggest(people, text, taken).map(({ value }) => value);

	test("finds the text in the value and in the label, in any case", () => {
		assert.deepEqual(values("EXAMPLE"), ["anna@example.com"]);
		assert.deepEqual(values(" nov"), ["anna@example.com"]);
		assert.deepEqual(values("e"), ["anna@example.com", "petr"]);
		assert.deepEqual(values("x-ray"), []);
	});

	test("offers everything for an empty text", () => {
		assert.deepEqual(values(" "), ["anna@example.com", "petr"]);
	});

	test("leaves out what is taken", () => {
		assert.deepEqual(values("", ["Petr", ""]), ["anna@example.com"]);
	});

	test("offers no more than eight, the first ones", () => {
		const many = Array.from({ length: 20 }, (_, i) => ({ value: `tag-${i}` }));
		assert.deepEqual(suggest(many, "tag", ["tag-0"]), many.slice(1, 9));
	});
});

describe("linesOf", () => {
	const lines = (text: string) => linesOf(text).map(({ line }) => line);

	test("gives every line that is not empty, trimmed", () => {
		assert.deepEqual(lines("  https://a.example \r\n\n\t\nBilling worker\n"), [
			"https://a.example",
			"Billing worker",
		]);
		assert.deepEqual(lines(" \n "), []);
	});

	test("tells equal lines apart, and keeps the key of a line that moves", () => {
		const [first, second] = linesOf("Shop\nShop");
		assert.notEqual(first?.key, second?.key);
		const moved = linesOf("New\nShop\nOther\nShop");
		assert.deepEqual([moved[1], moved[3]], [first, second]);
	});
});
