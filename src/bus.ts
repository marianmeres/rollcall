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
import type { Freeze } from "./db/freezes.ts";

/** Every event by its name, with what it carries. */
export type BusEvents = {
	"freeze.changed": {
		/** `ended` is also a freeze that was cancelled before it started. */
		change: "created" | "updated" | "ended";
		/** As it is after the change. */
		freeze: Freeze;
	};
};

export type Bus = PubSub<BusEvents>;

/** A subscriber that fails is logged. The publisher and the other subscribers go on. */
export function createBus(logger: Logger): Bus {
	return createPubSub<BusEvents>({
		onError: (error, event) =>
			logger.error(`a subscriber of the event ${event} failed`, error),
	});
}
