import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { OwnState } from "../src/graph.ts";
import type { Sample } from "../src/health.ts";
import { DAY_MS, responseTimes, uptime } from "../src/stats.ts";

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/** Where every window here begins. */
const FROM = Date.UTC(2026, 0, 2);

const iso = (ms: number): string => new Date(FROM + ms).toISOString();

describe("uptime", () => {
	/** Over ten hours. `[2, "down"]` is a change to `down` two hours after the start. */
	const share = (
		stateAtStart: OwnState,
		...changes: [hour: number, to: OwnState][]
	): number | null =>
		uptime(
			changes.map(([hour, to]) => ({ at: iso(hour * HOUR), to })),
			stateAtStart,
			FROM,
			FROM + 10 * HOUR,
		);

	test("a window that is all up is 1", () => {
		assert.equal(share("up"), 1);
	});

	test("a window that is all down is 0, which is not null", () => {
		assert.equal(share("down"), 0);
	});

	test("half and half", () => {
		assert.equal(share("up", [5, "down"]), 0.5);
		assert.equal(share("down", [5, "up"]), 0.5);
		assert.equal(share("up", [1, "down"], [3, "up"], [7, "down"]), 0.5);
	});

	test("the time before the first result counts for nothing", () => {
		assert.equal(share("unknown", [6, "up"]), 1);
		assert.equal(share("unknown", [6, "up"], [9, "down"]), 0.75);
	});

	test("nor does the time without a result or a check in between", () => {
		assert.equal(share("up", [3, "unknown"], [9, "down"]), 0.75);
		assert.equal(share("up", [1, "none"], [9, "down"]), 0.5);
	});

	test("no time spent up or down is null", () => {
		assert.equal(share("unknown"), null);
		assert.equal(share("none"), null);
		assert.equal(share("unknown", [4, "none"]), null);
		// the first result came at the very end
		assert.equal(share("unknown", [10, "up"]), null);
	});

	test("changes before the window only say how it begins", () => {
		assert.equal(share("up", [-9, "down"]), 0);
		assert.equal(share("unknown", [-9, "down"], [-1, "up"], [8, "down"]), 0.8);
	});

	test("changes after the window count for nothing", () => {
		assert.equal(share("up", [5, "down"], [12, "up"], [20, "down"]), 0.5);
	});

	test("of changes at the same moment the last one holds", () => {
		assert.equal(share("up", [5, "unknown"], [5, "down"]), 0.5);
	});
});

describe("responseTimes", () => {
	const TO = FROM + DAY_MS;

	const sample = (at: number, ms: number, ok = true): Sample => ({
		at: iso(at),
		ok,
		status: ok ? 200 : 503,
		ms,
		message: null,
	});

	test("nothing gives nothing", () => {
		assert.deepEqual(responseTimes([], TO), []);
	});

	test("keeps the slowest of every 5 minutes, passed or failed, oldest first", () => {
		const found = responseTimes(
			[
				sample(DAY_MS - 14 * MINUTE, 30),
				sample(DAY_MS - 9 * MINUTE, 20),
				sample(DAY_MS - 8 * MINUTE, 90, false),
				sample(DAY_MS - 6 * MINUTE, 40),
				sample(DAY_MS - 4 * MINUTE, 10),
				sample(DAY_MS, 11),
			],
			TO,
		);
		assert.deepEqual(found, [
			{ at: iso(DAY_MS - 14 * MINUTE), ms: 30, ok: true },
			{ at: iso(DAY_MS - 8 * MINUTE), ms: 90, ok: false },
			{ at: iso(DAY_MS), ms: 11, ok: true },
		]);
	});

	test("has at most 288 points, whenever the day begins", () => {
		for (const shift of [0, 1, 2 * MINUTE + 7]) {
			const samples: Sample[] = [];
			for (let at = -HOUR; at <= DAY_MS + shift; at += MINUTE) {
				samples.push(sample(at, 5));
			}
			assert.equal(responseTimes(samples, TO + shift).length, 288);
		}
	});

	test("leaves out what is a day old, and what is later", () => {
		const samples = [sample(0, 1), sample(1, 2), sample(DAY_MS + 1, 3)];
		assert.deepEqual(responseTimes(samples, TO), [{ at: iso(1), ms: 2, ok: true }]);
	});
});
