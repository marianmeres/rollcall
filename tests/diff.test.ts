import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { diffFields } from "../src/db/diff.ts";

interface Thing {
	name?: string | null;
	tags: string[];
	size: number;
}

describe("diffFields", () => {
	const before: Thing = { name: "a", tags: ["x"], size: 1 };

	test("holds both values of each field that changed, and no other", () => {
		assert.deepEqual(
			diffFields(before, { name: "b", tags: ["x"], size: 1 }, ["name", "tags"]),
			{ name: { before: "a", after: "b" } },
		);
	});

	test("compares lists and objects by their content", () => {
		const after: Thing = { ...before, tags: ["x", "y"] };
		assert.deepEqual(diffFields(before, { ...before, tags: ["x"] }, ["tags"]), {});
		assert.deepEqual(diffFields(before, after, ["tags"]), {
			tags: { before: ["x"], after: ["x", "y"] },
		});
	});

	test("ignores a field that is not named", () => {
		assert.deepEqual(diffFields(before, { ...before, size: 2 }, ["name"]), {});
	});

	test("a missing field counts as null", () => {
		const bare: Thing = { tags: ["x"], size: 1 };
		assert.deepEqual(diffFields(bare, { ...bare, name: null }, ["name"]), {});
		assert.deepEqual(diffFields(bare, before, ["name"]), {
			name: { before: null, after: "a" },
		});
	});
});
