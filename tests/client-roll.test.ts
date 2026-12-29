import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { rollOf } from "../client/src/lib/roll.ts";
import type { Health } from "../client/src/lib/types.ts";

const items = (...states: Health[]) => states.map((state) => ({ health: { state } }));

describe("rollOf", () => {
	test("says nothing of an empty catalog", () => {
		assert.equal(rollOf([]), "");
	});

	test("says that all are up", () => {
		assert.equal(rollOf(items("up", "up", "up")), "All 3 endpoints are up.");
		assert.equal(rollOf(items("up")), "The one endpoint is up.");
	});

	test("counts what is up, and names the others, the worst first", () => {
		assert.equal(
			rollOf(items("none", "up", "impaired", "up", "down", "unknown", "up")),
			"3 of 7 endpoints are up: 1 down, 1 impaired, 1 with no result yet, 1 not monitored.",
		);
		assert.equal(
			rollOf(items("up", "none", "none")),
			"1 of 3 endpoints are up: 2 not monitored.",
		);
	});

	test("counts also when none is up", () => {
		assert.equal(rollOf(items("down", "down")), "0 of 2 endpoints are up: 2 down.");
		assert.equal(rollOf(items("none")), "0 of 1 endpoint is up: 1 not monitored.");
	});
});
