import assert from "node:assert/strict";
import { test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import { createBus } from "../src/bus.ts";

// typed as plain text, so the bus takes it without an entry in its event map
const EVENT: string = "test.event";

test("a subscriber that fails is logged and stops nobody", async () => {
	const errors: unknown[][] = [];
	const bus = createBus({
		...createNoopClog(),
		error: (...args: unknown[]) => errors.push(args),
	});
	const got: unknown[] = [];
	bus.subscribe(EVENT, () => {
		throw new Error("at once");
	});
	bus.subscribe(EVENT, async () => {
		throw new Error("later");
	});
	bus.subscribe(EVENT, (data) => got.push(data));

	bus.publish(EVENT, { id: "shop-api" });
	assert.deepEqual(got, [{ id: "shop-api" }]);

	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(
		errors.map(([message, e]) => [message, (e as Error).message]),
		[
			["a subscriber of the event test.event failed", "at once"],
			["a subscriber of the event test.event failed", "later"],
		],
	);
});
