import assert from "node:assert/strict";
import { describe, type TestContext, test } from "node:test";
import { type Page, startPoll } from "../client/src/lib/poll.ts";

const EVERY = 30_000;

/** A page that a test shows and hides. */
class FakePage implements Page {
	hidden = false;
	readonly listeners = new Set<() => void>();

	addEventListener(_type: string, listener: () => void): void {
		this.listeners.add(listener);
	}

	removeEventListener(_type: string, listener: () => void): void {
		this.listeners.delete(listener);
	}

	show(visible: boolean): void {
		this.hidden = !visible;
		for (const listener of this.listeners) listener();
	}
}

/** A poll whose job ends only when the test says so. */
function setUp(c: TestContext, page = new FakePage()) {
	c.mock.timers.enable({ apis: ["setTimeout"] });
	const runs: { signal: AbortSignal; end: () => void }[] = [];
	const poll = startPoll(
		(signal) => {
			const { promise, resolve } = Promise.withResolvers<void>();
			runs.push({ signal, end: resolve });
			return promise;
		},
		EVERY,
		page,
	);
	return {
		page,
		poll,
		runs,
		/** Ends the last run, and lets everything that waited for it go on. */
		async end() {
			runs.at(-1)?.end();
			await new Promise(setImmediate);
		},
		wait: (ms: number) => c.mock.timers.tick(ms),
	};
}

describe("startPoll", () => {
	test("runs at once, and then again some time after the last run ended", async (c) => {
		const { runs, end, wait } = setUp(c);
		assert.equal(runs.length, 1);
		wait(EVERY * 2);
		assert.equal(runs.length, 1, "a slow run is not joined by another");
		await end();
		wait(EVERY - 1);
		assert.equal(runs.length, 1);
		wait(1);
		assert.equal(runs.length, 2);
	});

	test("waits while the page is hidden, and runs as soon as it is seen", async (c) => {
		const { page, runs, end, wait } = setUp(c);
		await end();
		page.show(false);
		wait(EVERY * 10);
		assert.equal(runs.length, 1);
		page.show(true);
		assert.equal(runs.length, 2);
		await end();
		wait(EVERY);
		assert.equal(runs.length, 3);
	});

	test("a run that ends while the page is hidden is the last until it is seen", async (c) => {
		const { page, runs, end, wait } = setUp(c);
		page.show(false);
		await end();
		wait(EVERY * 10);
		assert.equal(runs.length, 1);
	});

	test("refresh runs now, and the wait begins again", async (c) => {
		const { poll, runs, end, wait } = setUp(c);
		await end();
		wait(EVERY - 1);
		void poll.refresh();
		assert.equal(runs.length, 2);
		await end();
		wait(EVERY - 1);
		assert.equal(runs.length, 2);
		wait(1);
		assert.equal(runs.length, 3);
	});

	test("refresh during a run asks once more after it, however often it is called", async (c) => {
		const { poll, runs, end } = setUp(c);
		let done = false;
		void poll.refresh();
		void poll.refresh().then(() => {
			done = true;
		});
		assert.equal(runs.length, 1);
		await end();
		assert.equal(runs.length, 2);
		assert.equal(done, false, "the answer to the first run may be too old");
		await end();
		assert.equal(runs.length, 2);
		assert.equal(done, true);
	});

	test("stop aborts the run, and nothing runs after it", async (c) => {
		const { page, poll, runs, end, wait } = setUp(c);
		void poll.refresh();
		poll.stop();
		assert.equal(runs[0]?.signal.aborted, true);
		await end();
		wait(EVERY * 2);
		page.show(true);
		await poll.refresh();
		assert.equal(runs.length, 1);
		assert.equal(page.listeners.size, 0);
	});
});
