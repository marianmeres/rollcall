/**
 * What every route and every service of one running rollcall shares. It is made once, by
 * the app factory, and nothing else is passed around.
 *
 * @module
 */

import type { Logger } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import type { Dispatch } from "./alerts/messages.ts";
import type { Bus } from "./bus.ts";
import type { ResolvedOptions } from "./options.ts";
import type { Scheduler } from "./probe/scheduler.ts";
import type { RouteDef } from "./routes/registry.ts";
import type { Search } from "./search.ts";

export interface AppContext {
	options: ResolvedOptions;
	db: Driver;
	/** The clock, in milliseconds. Never `Date.now()` directly. */
	now: () => number;
	logger: Logger;
	bus: Bus;
	/** Sends a message to people. */
	dispatch: Dispatch;
	/** Runs the health checks. */
	scheduler: Scheduler;
	/** Finds endpoints, freezes, agents and log rows. */
	search: Search;
	/** The route manifest. `register()` fills it. */
	routes: RouteDef[];
	/** Background work begins here and nowhere else, so an app that is not started has none. */
	onStart(fn: () => void): void;
	/** Runs when the app closes, also when it never started. The last one added runs first. */
	onClose(fn: () => void | Promise<void>): void;
}
