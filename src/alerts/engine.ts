/**
 * Decides when an endpoint that is down becomes an alert, and when the alert is over.
 *
 * It reads the present state and acts on the difference from the stored incidents. It keeps
 * no list of what happened, so it may run at any time and any number of times, and a run
 * that finds nothing new does nothing.
 *
 * @module
 */

import type { Driver } from "@marianmeres/sqlkit";
import type { AppContext } from "../context.ts";
import { listEdges } from "../db/dependencies.ts";
import { type Endpoint, listEndpoints } from "../db/endpoints.ts";
import { listFreezes } from "../db/freezes.ts";
import {
	closeIncident,
	type Incident,
	listCurrentIncidents,
	markNotified,
	openIncident,
} from "../db/incidents.ts";
import { type FrozenBy, frozenNow } from "../freeze-state.ts";
import { buildGraph, effectiveHealth, type OwnState } from "../graph.ts";
import { ownStates } from "../health.ts";
import type { TimerHandle } from "../time.ts";
import { downMessage, howItEnded, recoveredMessage } from "./messages.ts";

export interface AlertEngine {
	/** Looks at once, on every change of health, and now and then without one. */
	start(): void;
	/** Looks no more, and waits for the run that is out. */
	stop(): Promise<void>;
	/**
	 * Opens and closes the incidents that the present state asks for, and sends their
	 * messages. There is one run at a time: a call during one has another follow it.
	 *
	 * @returns when that is done. A run that fails is logged, and the next one makes up for it.
	 */
	evaluate(): Promise<void>;
}

/** What a run found, and the incidents that may have a message to send. */
interface Findings {
	endpoints: Map<string, Endpoint>;
	own: Map<string, OwnState>;
	frozen: Map<string, FrozenBy[]>;
	incidents: Incident[];
}

/** Not every change is told: a lifecycle can be set on an endpoint that is down already. */
const LOOK_EVERY_MS = 30_000;

export function createAlertEngine(
	ctx: Pick<AppContext, "db" | "options" | "now" | "logger" | "bus" | "dispatch">,
): AlertEngine {
	const { db, options, now, logger, bus } = ctx;
	const { timers } = options;
	const settleMs = options.alerts.settleSec * 1000;
	const alertStates = new Set(
		options.lifecycleStates.filter((s) => s.alertWhenDown).map((s) => s.name),
	);

	/**
	 * Since when each present root cause has been one, as far as this process has seen. After
	 * a restart they settle again, which delays an alert and neither loses nor repeats one.
	 */
	const candidates = new Map<string, number>();
	/** When the next of them has settled. */
	let settlesAt = Number.POSITIVE_INFINITY;

	let running: Promise<void> | null = null;
	let again = false;
	let started = false;
	let stopped = false;
	/** Set whenever the engine is started and no run is out. */
	let timer: TimerHandle = null;
	let unsubscribe = (): void => {};

	function evaluate(): Promise<void> {
		if (stopped) return running ?? Promise.resolve();
		if (running) {
			again = true;
			return running;
		}
		disarm();
		running = runUntilQuiet();
		return running;
	}

	async function runUntilQuiet(): Promise<void> {
		do {
			again = false;
			try {
				await run();
			} catch (e) {
				logger.error("the alerts could not be evaluated", e);
			}
		} while (again && !stopped);
		// in one step with the last look at `again`, so that no call falls in between
		running = null;
		arm();
	}

	async function run(): Promise<void> {
		settlesAt = Number.POSITIVE_INFINITY;
		const found = await db.transaction(updateIncidents);

		// The row says that a message went out only once it did. Should the process end in
		// between, the alert is sent again rather than lost.
		for (const incident of found.incidents) {
			const { id, closedAt, openNotified, closeNotified } = incident;
			if (closedAt === null && !openNotified) {
				ctx.dispatch(toDownMessage(incident, found));
				await markNotified(db, id, "open");
			}
			if (closedAt !== null && openNotified && !closeNotified) {
				ctx.dispatch(toRecoveredMessage(incident, found));
				await markNotified(db, id, "close");
			}
		}
	}

	async function updateIncidents(tx: Driver): Promise<Findings> {
		const time = now();
		const endpoints = await listEndpoints(tx);
		const own = await ownStates(tx);
		const graph = buildGraph({ endpoints, edges: await listEdges(tx) });
		const at = new Date(time).toISOString();
		const frozen = frozenNow(await listFreezes(tx), graph, at);
		const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));

		const incidents: Incident[] = [];
		const alerted = new Set<string>();
		for (const incident of await listCurrentIncidents(tx)) {
			const { rootId, closedAt } = incident;
			const state = own.get(rootId) ?? null;
			if (closedAt !== null) {
				incidents.push(incident);
			} else if (state === "down") {
				// also when something it requires is down by now: that is another root cause
				alerted.add(rootId);
				incidents.push(incident);
			} else {
				const why = howItEnded(state);
				incidents.push(await closeIncident(tx, time, incident, why));
			}
		}

		const health = effectiveHealth(graph, own);
		// Down endpoints that require each other are all root causes, so none goes unnoticed.
		const roots = [...own.keys()].filter(
			(id) => own.get(id) === "down" && health.get(id)?.rootCauses.includes(id),
		);
		for (const id of candidates.keys()) {
			if (!roots.includes(id)) candidates.delete(id);
		}
		for (const rootId of roots) {
			const since = candidates.get(rootId) ?? time;
			candidates.set(rootId, since);
			if (time < since + settleMs) {
				settlesAt = Math.min(settlesAt, since + settleMs);
				continue;
			}
			if (alerted.has(rootId)) continue;
			const dependents = [...graph.requiredBy(rootId)];
			const alerts = [rootId, ...dependents].some((id) => {
				const lifecycle = byId.get(id)?.lifecycle ?? null;
				return lifecycle !== null && alertStates.has(lifecycle);
			});
			if (!alerts) continue;
			const affected = dependents.filter((id) => {
				const state = health.get(id)?.health;
				return state === "down" || state === "impaired";
			});
			// a freeze that covers an affected endpoint covers what that requires: the root
			const isFrozen = frozen.has(rootId);
			incidents.push(
				await openIncident(tx, time, { rootId, affected, frozen: isFrozen }),
			);
		}
		return { endpoints: byId, own, frozen, incidents };
	}

	function toDownMessage(
		{ rootId, affected, frozen }: Incident,
		found: Findings,
	): ReturnType<typeof downMessage> {
		const whom = (found.frozen.get(rootId) ?? []).flatMap((by) => by.forWhom ?? []);
		return downMessage(
			options,
			nameOf(rootId, found),
			affected.map((id) => nameOf(id, found)),
			frozen ? [...new Set(whom)] : null,
		);
	}

	function toRecoveredMessage(
		{ rootId, affected }: Incident,
		found: Findings,
	): ReturnType<typeof recoveredMessage> {
		return recoveredMessage(
			options,
			nameOf(rootId, found),
			affected.map((id) => nameOf(id, found)),
			found.own.get(rootId) ?? null,
		);
	}

	function arm(): void {
		if (!started || stopped) return;
		const wait = Math.min(LOOK_EVERY_MS, Math.max(0, settlesAt - now()));
		timer = timers.setTimeout(() => void evaluate(), wait);
		// the alerts alone are no reason for the process to go on
		(timer as { unref?: () => void } | null)?.unref?.();
	}

	function disarm(): void {
		if (timer !== null) timers.clearTimeout(timer);
		timer = null;
	}

	return {
		start() {
			if (started || stopped) return;
			started = true;
			// not awaited: the publisher would wait for it
			unsubscribe = bus.subscribe("health.changed", () => void evaluate());
			void evaluate();
		},

		async stop() {
			stopped = true;
			unsubscribe();
			disarm();
			await running;
		},

		evaluate,
	};
}

/** An endpoint for a message. One that was deleted since still has its id. */
function nameOf(
	id: string,
	{ endpoints }: Pick<Findings, "endpoints">,
): Pick<Endpoint, "id" | "name" | "deployOwners"> {
	return endpoints.get(id) ?? { id, name: null, deployOwners: [] };
}
