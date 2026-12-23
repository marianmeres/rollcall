/**
 * Puts a rollcall on an address.
 *
 * @module
 */

import { serve } from "@marianmeres/demino/node";
import { assertMayServe } from "./options.ts";
import type { Rollcall } from "./rollcall.ts";

export interface RollcallServer {
	/** The address with the mount path, without a trailing slash. */
	url: string;
	/** The port it listens on, also when it was asked for port 0. */
	port: number;
	/** Lets the requests in progress finish, then closes the listener and the rollcall. */
	close(): Promise<void>;
}

/**
 * Listens for requests, then starts the background work. Port 0 takes a free port.
 *
 * When it rejects, nothing listens, and the caller still has the rollcall to close.
 *
 * @throws {ConfigError} when the options do not allow it to be reached at `host`.
 */
export async function startServer(
	rollcall: Rollcall,
	{ host, port }: { host: string; port: number },
): Promise<RollcallServer> {
	const { options } = rollcall;
	assertMayServe(options, host);
	if (options.users.length === 0 && options.auth === "none") {
		options.logger.warn(
			`no people are configured and auth is "none": ` +
				`whoever reaches ${host} may read and change everything`,
		);
	}

	const listener = await serve(rollcall.app, {
		hostname: host,
		port,
		webSockets: false,
		onListen: () => {},
	});
	try {
		rollcall.start();
	} catch (e) {
		await listener.shutdown();
		throw e;
	}

	return {
		url: listener.url.replace(/\/$/, "") + options.mountPath,
		port: listener.port,
		async close() {
			await listener.shutdown();
			await rollcall.close();
		},
	};
}
