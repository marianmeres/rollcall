/**
 * Tells people about the freezes: that there is one, that one announced before has started,
 * and that somebody touched what is frozen.
 *
 * @module
 */

import type { BusEvents } from "../bus.ts";
import type { AppContext } from "../context.ts";
import { listEdges } from "../db/dependencies.ts";
import { type Endpoint, listEndpoints } from "../db/endpoints.ts";
import { type Freeze, takeStarted } from "../db/freezes.ts";
import { listKnownPeople } from "../db/people.ts";
import { phase } from "../freeze-state.ts";
import { buildGraph, protectedBy } from "../graph.ts";
import { namer } from "../people.ts";
import type { TimerHandle } from "../time.ts";
import {
	freezeNotice,
	type Message,
	type Named,
	overrideMessage,
	type Touch,
	violationMessage,
} from "./messages.ts";

export interface FreezeWatch {
	/** Listens from now on, and looks at once and every minute for a freeze that started. */
	start(): void;
	/** Listens no more, and waits for the messages that are being put together. */
	stop(): Promise<void>;
}

const LOOK_EVERY_MS = 60_000;
/** One created later than this before its start has been told of just now. */
const AHEAD_MS = 60 * 60_000;

export function createFreezeWatch(
	ctx: Pick<AppContext, "db" | "options" | "now" | "logger" | "bus" | "dispatch">,
): FreezeWatch {
	const { db, options, now, logger, bus } = ctx;
	const { timers } = options;

	/** What still needs the database. */
	const busy = new Set<Promise<void>>();
	let subscriptions: (() => void)[] = [];
	let timer: TimerHandle = null;
	let started = false;
	let stopped = false;

	/** Nobody waits for the work but `stop`: the publisher of an event goes on. */
	function run(work: () => Promise<void>): void {
		const done = work()
			.catch((e) => logger.error("a message about a freeze could not be sent", e))
			.finally(() => busy.delete(done));
		busy.add(done);
	}

	const send = (build: () => Promise<Message>): void =>
		run(async () => ctx.dispatch(await build()));

	async function noticeOf(
		what: "created" | "started",
		freeze: Freeze,
	): Promise<Message> {
		const endpoints = await listEndpoints(db);
		const graph = buildGraph({ endpoints, edges: await listEdges(db) });
		const listed = freeze.endpoints;
		const covered = [...protectedBy(graph, listed).keys()];
		const required = covered.filter((id) => !listed.includes(id));
		return freezeNotice(
			options,
			what,
			freeze,
			named(listed, endpoints),
			named(required, endpoints),
		);
	}

	async function touchOf({
		actor,
		frozen: { by },
	}: BusEvents["freeze.violation"]): Promise<Touch> {
		const through = new Set(by.flatMap(({ via }) => via ?? []));
		const nameOf = namer(await listKnownPeople(db));
		return {
			affected: named([...through], await listEndpoints(db)),
			frozenFor: [...new Set(by.flatMap(({ forWhom }) => forWhom ?? []))],
			by: actor.kind === "system" ? `the ${actor.name}` : nameOf(actor.name),
		};
	}

	/** Each start is taken once, so it is told once at most, also over a restart. */
	async function look(): Promise<void> {
		try {
			const at = new Date(now()).toISOString();
			for (const freeze of await takeStarted(db, at)) {
				const { from, createdAt, endpoints } = freeze;
				const isAhead = Date.parse(from) - Date.parse(createdAt) > AHEAD_MS;
				// it can be over by now, or its endpoints can be gone
				const isOn = phase(freeze, at) === "running" && endpoints.length > 0;
				if (isAhead && isOn) send(() => noticeOf("started", freeze));
			}
		} finally {
			arm();
		}
	}

	function arm(): void {
		if (stopped) return;
		timer = timers.setTimeout(() => run(look), LOOK_EVERY_MS);
		// the notices alone are no reason for the process to go on
		(timer as { unref?: () => void } | null)?.unref?.();
	}

	return {
		start() {
			if (started || stopped) return;
			started = true;
			subscriptions = [
				bus.subscribe("freeze.changed", ({ change, freeze }) => {
					if (change === "created") send(() => noticeOf("created", freeze));
				}),
				bus.subscribe("freeze.override", (event) =>
					send(async () => {
						const { endpoint, type } = event;
						const touch = await touchOf(event);
						return overrideMessage(options, endpoint, type, touch);
					}),
				),
				bus.subscribe("freeze.violation", (event) =>
					send(async () => {
						const touch = await touchOf(event);
						return violationMessage(options, event.endpoint, touch);
					}),
				),
			];
			run(look);
		},

		async stop() {
			stopped = true;
			for (const unsubscribe of subscriptions) unsubscribe();
			if (timer !== null) timers.clearTimeout(timer);
			while (busy.size > 0) await Promise.all(busy);
		},
	};
}

/** The endpoints for a message. One that was deleted since still has its id. */
function named(ids: string[], endpoints: Endpoint[]): Named[] {
	const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
	return ids.map((id) => byId.get(id) ?? { id, name: null });
}
