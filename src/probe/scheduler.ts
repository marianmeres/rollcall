/**
 * Runs every check when it is due, and stores what it found.
 *
 * A run has two parts: first the request, outside any transaction, because the database has
 * one connection and everything else would wait for the answer; then one transaction with
 * all that follows from the result.
 *
 * @module
 */

import type { Driver } from "@marianmeres/sqlkit";
import { HEALTH_CHECK } from "../actor.ts";
import type { AppContext } from "../context.ts";
import { type AppliedCheck, applyDefaults, getCheck } from "../db/checks.ts";
import { getEndpoint, requireEndpoint } from "../db/endpoints.ts";
import { getMetadata, setMetadata } from "../db/metadata.ts";
import { ApiError, conflict } from "../errors.ts";
import {
	type CheckState,
	getCheckState,
	listDue,
	prepareStates,
	recordResult,
	restartState,
} from "../health.ts";
import { type ReadChanges, recordRestart } from "../script-events.ts";
import type { TimerHandle } from "../time.ts";
import { resolveAdapters, runCheck } from "./adapters.ts";
import { createProbe } from "./fetch.ts";
import type { CheckContext, CheckResult } from "./types.ts";

export interface Scheduler {
	/** Runs the checks from now on, each at its interval. */
	start(): void;
	/** Starts no run any more, and waits for those that are out. */
	stop(): Promise<void>;
	/**
	 * Starts the checks that are due, as many as may be out at once. The rest wait for the
	 * next call.
	 *
	 * @returns when the runs it started have ended.
	 */
	tick(): Promise<void>;
	/**
	 * Runs the check of an endpoint at once, due or not, and also when as many are out as may
	 * be. It counts like any other run. When one is out already, its result is the answer.
	 *
	 * @throws {ApiError} `unknown_endpoint`, `no_check`.
	 */
	runNow(endpointId: string): Promise<RunOutcome>;
}

export interface RunOutcome {
	result: {
		ok: boolean;
		status: number | null;
		elapsedMs: number;
		message: string | null;
		flags: string[];
		/** What it read for the agents' metadata. */
		declared: Record<string, string>;
	};
	/** What the endpoint's state is after it. */
	state: CheckState;
}

/** What a run asks, and of which address. */
interface Target {
	endpoint: CheckContext["endpoint"];
	check: AppliedCheck;
}

const TICK_MS = 1000;

export function createScheduler(ctx: Omit<AppContext, "scheduler">): Scheduler {
	const { db, now, options, logger, bus } = ctx;
	const { timers } = options;
	const adapters = resolveAdapters(options);
	const { probe, grpcHealth, dispose } = createProbe(options);

	/** The run of each endpoint that has one out. `null` is one without a result. */
	const running = new Map<string, Promise<RunOutcome | null>>();
	/** Everything that still needs the database or the network. */
	const busy = new Set<Promise<void>>();
	let ready: Promise<void> = Promise.resolve();
	let timer: TimerHandle = null;
	let stopped = false;

	/** Has `stop` wait for the work, however it ends. */
	function track<T>(work: Promise<T>): Promise<T> {
		const done = work.then(
			() => {},
			() => {},
		);
		busy.add(done);
		void done.then(() => busy.delete(done));
		return work;
	}

	// The state belongs to the check, so it follows also in an app that is not started. The
	// bus logs a failure. The check then runs all the same, over the state it finds.
	const unsubscribe = bus.subscribe("check.changed", ({ endpointId }) =>
		track(follow(endpointId)),
	);

	async function follow(endpointId: string): Promise<void> {
		const change = await restartState(db, now, endpointId);
		if (change) bus.publish("health.changed", change);
	}

	async function readTarget(db: Driver, id: string): Promise<Target | null> {
		const endpoint = await getEndpoint(db, id);
		const check = await getCheck(db, id);
		if (!endpoint || !check) return null;
		return {
			endpoint: { id, url: endpoint.url },
			check: applyDefaults(check, options.probe),
		};
	}

	/** Starts a run. The caller has made sure that the endpoint has none out. */
	function launch(id: string, onlyIfDue = false): Promise<RunOutcome | null> {
		const run = track(execute(id, onlyIfDue)).finally(() => running.delete(id));
		running.set(id, run);
		return run;
	}

	/**
	 * @returns `null` when there is no result to keep: the check is gone, is not due any
	 *   more, or is another one by the time the answer is there.
	 */
	async function execute(id: string, onlyIfDue: boolean): Promise<RunOutcome | null> {
		const target = await readTarget(db, id);
		if (!target) return null;
		// a run that ended while the caller was reading what is due has moved it
		if (onlyIfDue && !(await isDue(id))) return null;

		const result = toResult(await ask(target));

		const recorded = await db.transaction(async (tx) => {
			if (!isSame(await readTarget(tx, id), target)) return null;
			const time = now();
			const read = await keepDeclared(tx, id, time, result.declared);
			const { graceSec } = options.freeze;
			const violation = await recordRestart(tx, time, id, read, graceSec);
			const { ok, status, elapsedMs: ms, message, flags } = result;
			const found = { ok, status, ms, message, flags };
			const kept = await recordResult(tx, time, id, target.check, found);
			return { ...kept, violation };
		});
		if (!recorded) return null;

		const { state, change, violation } = recorded;
		if (change) bus.publish("health.changed", change);
		if (violation) bus.publish("freeze.violation", violation);
		return { result, state };
	}

	async function isDue(id: string): Promise<boolean> {
		const state = await getCheckState(db, id);
		return state === null || Date.parse(state.nextAt) <= now();
	}

	async function ask({ endpoint, check }: Target): Promise<CheckResult> {
		const adapter = adapters.get(check.adapter);
		// a custom one can be gone from the options since the check was saved
		if (!adapter) return { ok: false, message: `no adapter ${check.adapter}` };
		const { settings, timeoutSec } = check;
		const timeoutMs = timeoutSec * 1000;
		return await runCheck(
			adapter,
			{ endpoint, settings, timeoutMs, probe, grpcHealth, now },
			timers,
		);
	}

	/**
	 * Puts what the check read into the agents' metadata. Values that are refused there are
	 * lost, and the result is kept all the same.
	 *
	 * @returns what is another value now than before.
	 */
	async function keepDeclared(
		tx: Driver,
		id: string,
		time: number,
		declared: Record<string, string>,
	): Promise<ReadChanges> {
		const { agentMeta } = await getMetadata(tx, id);
		const changes: ReadChanges = {};
		try {
			const at = { now: () => time };
			const actor = HEALTH_CHECK;
			for (const key of await setMetadata(tx, at, actor, id, "agents", declared)) {
				const before = agentMeta[key]?.value ?? null;
				changes[key] = { before, after: declared[key] ?? null };
			}
		} catch (e) {
			if (!(e instanceof ApiError)) throw e;
			logger.warn(`what the check of ${id} read is not kept: ${e.message}`);
		}
		return changes;
	}

	async function runDue(): Promise<void> {
		await ready;
		const due = await listDue(db, now());
		const started: Promise<unknown>[] = [];
		for (const id of due) {
			if (stopped || running.size >= options.probe.concurrency) break;
			if (running.has(id)) continue;
			const run = launch(id, true).catch((e) =>
				logger.error(`the check of ${id} could not be run`, e),
			);
			started.push(run);
		}
		await Promise.all(started);
	}

	async function tick(): Promise<void> {
		if (!stopped) await track(runDue());
	}

	/** One timer after the other, so that a run that takes long holds up no tick. */
	function arm(): void {
		timer = timers.setTimeout(() => {
			arm();
			tick().catch((e) => logger.error("the checks could not be run", e));
		}, TICK_MS);
		// the checks alone are no reason for the process to go on
		(timer as { unref?: () => void } | null)?.unref?.();
	}

	return {
		start() {
			if (stopped) return;
			ready = track(prepareStates(db, now, options.probe)).catch((e) =>
				logger.error("the states of the checks could not be prepared", e),
			);
			arm();
		},

		async stop() {
			stopped = true;
			if (timer !== null) timers.clearTimeout(timer);
			unsubscribe();
			while (busy.size > 0) await Promise.all(busy);
			await dispose();
		},

		tick,

		async runNow(id) {
			for (;;) {
				await requireEndpoint(db, id);
				if (!(await getCheck(db, id))) {
					throw conflict("no_check", `${id} has no check to run`, { id });
				}
				if (stopped) throw new Error("the checks have stopped");
				const outcome = await (running.get(id) ?? launch(id));
				if (outcome) return outcome;
				// its check was changed meanwhile, so the answer is still to be found
			}
		},
	};
}

/** Whether a result for the one is a result for the other. */
function isSame(a: Target | null, b: Target): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The result with every value there and of its type. A custom adapter can be plain
 * JavaScript, and a value the database refuses would have its check run again and again.
 */
function toResult(found: CheckResult): RunOutcome["result"] {
	const { ok, status, elapsedMs, message, flags, declared } = found;
	return {
		ok,
		status: Number.isInteger(status) ? Number(status) : null,
		elapsedMs: Math.round(Number(elapsedMs)) || 0,
		message: message ?? null,
		flags: Array.isArray(flags) ? flags.map(String) : [],
		declared: declared ?? {},
	};
}
