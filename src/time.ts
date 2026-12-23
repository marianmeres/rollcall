/**
 * The timer seam. Everything periodic takes its timers from the options, so a test can
 * drive time by hand.
 *
 * @module
 */

/** An opaque timer handle: whatever `setTimeout` returned. */
export type TimerHandle = unknown;

/** The two timer functions rollcall uses, with the global signatures. */
export interface Timers {
	setTimeout(fn: () => void, ms: number): TimerHandle;
	clearTimeout(handle: TimerHandle): void;
}

/** The real timers. The handle is Node's `Timeout`, so a caller may `unref()` it. */
export const realTimers: Timers = {
	setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
	clearTimeout: (handle) =>
		globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};
