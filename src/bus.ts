/**
 * How one part of the server tells another that something happened.
 *
 * Publish after the transaction has committed, never inside it: a subscriber may read the
 * database, and what it is told about must be there.
 *
 * @module
 */

import type { Logger } from "@marianmeres/clog";
import { createPubSub, type PubSub } from "@marianmeres/pubsub";
import type { Actor } from "./actor.ts";
import type { Check } from "./db/checks.ts";
import type { Endpoint } from "./db/endpoints.ts";
import type { Freeze } from "./db/freezes.ts";
import type { Frozen } from "./freeze-state.ts";
import type { HealthChange } from "./health.ts";

/** Every event by its name, with what it carries. */
export type BusEvents = {
	/** The check of an endpoint was set, changed or removed, also along with the endpoint. */
	"check.changed": {
		endpointId: string;
		/** As it is after the change. `null` when there is none any more. */
		check: Check | null;
	};
	/** The own state of an endpoint changed: what its check says, whatever it depends on. */
	"health.changed": HealthChange;
	"freeze.changed": {
		/** `ended` is also a freeze that was cancelled before it started. */
		change: "created" | "updated" | "ended";
		/** As it is after the change. */
		freeze: Freeze;
	};
	/** A script goes ahead on a frozen endpoint, with a reason. */
	"freeze.override": FrozenEndpoint & { type: "deploy" | "shutdown"; reason: string };
	/**
	 * A frozen endpoint was started, and nobody had announced a deploy. The actor is the one
	 * who reported the start, or `health check` when only a check gave it away.
	 */
	"freeze.violation": FrozenEndpoint;
};

interface FrozenEndpoint {
	endpoint: Endpoint;
	actor: Readonly<Actor>;
	/** The freezes that cover the endpoint. */
	frozen: Frozen;
}

export type Bus = PubSub<BusEvents>;

/** A subscriber that fails is logged. The publisher and the other subscribers go on. */
export function createBus(logger: Logger): Bus {
	return createPubSub<BusEvents>({
		onError: (error, event) =>
			logger.error(`a subscriber of the event ${event} failed`, error),
	});
}

/**
 * A bus for writes inside a transaction. It keeps what they publish until `release` passes
 * it on, in order. After a rollback `release` is not called, and nobody is told.
 */
export function holdBack(bus: Pick<Bus, "publish">): {
	bus: Pick<Bus, "publish">;
	release(): void;
} {
	const held: (() => void)[] = [];
	const publish = (event: string, data?: unknown) => {
		held.push(() => bus.publish(event, data));
		return false;
	};
	return {
		bus: { publish },
		release() {
			for (const pass of held.splice(0)) pass();
		},
	};
}
