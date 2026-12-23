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

/** Every event by its name, with what it carries. None yet. */
export type BusEvents = Record<never, never>;

export type Bus = PubSub<BusEvents>;

/** A subscriber that fails is logged. The publisher and the other subscribers go on. */
export function createBus(logger: Logger): Bus {
	return createPubSub<BusEvents>({
		onError: (error, event) =>
			logger.error(`a subscriber of the event ${event} failed`, error),
	});
}
