import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { absoluteTime, percentage, relativeTime } from "../client/src/lib/format.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("relativeTime", () => {
	const NOW = Date.UTC(2026, 0, 2);
	const after = (ms: number) => relativeTime(new Date(NOW + ms).toISOString(), NOW);

	test("tells how long ago it was", () => {
		assert.equal(after(-20 * SECOND), "20 s ago");
		assert.equal(after(-MINUTE), "1 min ago");
		assert.equal(after(-HOUR + SECOND), "59 min ago");
		assert.equal(after(-3 * HOUR), "3 h ago");
		assert.equal(after(-400 * DAY), "400 d ago");
	});

	test("tells how long until it is", () => {
		assert.equal(after(20 * SECOND), "in 20 s");
		assert.equal(after(3 * DAY), "in 3 d");
	});

	test("counts in hours up to two days", () => {
		assert.equal(after(-2 * DAY + SECOND), "47 h ago");
		assert.equal(after(-2 * DAY), "2 d ago");
	});

	test("a few seconds either way are now", () => {
		assert.equal(after(0), "now");
		assert.equal(after(-4 * SECOND), "now");
		assert.equal(after(4 * SECOND), "now");
		assert.equal(after(-5 * SECOND), "5 s ago");
	});
});

describe("absoluteTime", () => {
	// these are in local time, as the function's answers are
	const iso = (...parts: [number, number, number, number, number]) =>
		new Date(...parts).toISOString();
	const NOW = new Date(2026, 11, 23).getTime();

	test("is the day and the hour, in the time zone of who reads it", () => {
		assert.equal(absoluteTime(iso(2026, 11, 24, 17, 0), NOW), "Thu 24 Dec 17:00");
		assert.equal(absoluteTime(iso(2026, 2, 5, 9, 5), NOW), "Thu 5 Mar 09:05");
	});

	test("midnight is 00:00", () => {
		assert.equal(absoluteTime(iso(2026, 11, 24, 0, 0), NOW), "Thu 24 Dec 00:00");
	});

	test("has the year when it is not this one", () => {
		assert.equal(absoluteTime(iso(2027, 0, 1, 8, 30), NOW), "Fri 1 Jan 2027 08:30");
	});
});

describe("percentage", () => {
	test("has one decimal place, when it is not zero", () => {
		assert.equal(percentage(0.992), "99.2 %");
		assert.equal(percentage(0.57), "57 %");
		assert.equal(percentage(1 / 3), "33.3 %");
		assert.equal(percentage(0), "0 %");
	});

	test("is 100 only for the whole", () => {
		assert.equal(percentage(1), "100 %");
		assert.equal(percentage(0.99999), "99.9 %");
	});
});
