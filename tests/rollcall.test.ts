import assert from "node:assert/strict";
import { test } from "node:test";
import { name } from "../src/rollcall.ts";

test("sanity check", () => {
	assert.equal(name(), "it works");
});
