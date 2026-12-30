/**
 * The app factory: options in, a request handler with its database out.
 *
 * @module
 */

import {
	type Demino,
	type DeminoResponseHook,
	type DeminoServeHandler,
	demino,
	deminoCompose,
} from "@marianmeres/demino";
import type { Driver } from "@marianmeres/sqlkit";
import { createAlertEngine } from "./alerts/engine.ts";
import { createFreezeWatch } from "./alerts/freeze-watch.ts";
import {
	createDispatch,
	emailNotifier,
	type Notifier,
	ntfyNotifier,
	verifyMail,
} from "./alerts/notifiers.ts";
import { identify, ownOrigin } from "./auth/guard.ts";
import { createSignIn, type SignIn } from "./auth/sign-in.ts";
import { createBus } from "./bus.ts";
import { registerClientRoutes } from "./client-assets.ts";
import type { AppContext } from "./context.ts";
import { openDatabase } from "./db/open.ts";
import { type ResolvedOptions, type RollcallOptions, resolveOptions } from "./options.ts";
import { createScheduler } from "./probe/scheduler.ts";
import { registerAgentRoutes } from "./routes/agents.ts";
import { registerBootRoute } from "./routes/boot.ts";
import { registerCheckRoutes } from "./routes/checks.ts";
import { registerDependencyRoutes } from "./routes/dependencies.ts";
import { registerEndpointRoutes } from "./routes/endpoints.ts";
import { errorHandler } from "./routes/errors.ts";
import { registerEventRoutes } from "./routes/events.ts";
import { registerFreezeRoutes } from "./routes/freezes.ts";
import { registerHealthRoute } from "./routes/health.ts";
import { registerLogRoute } from "./routes/log.ts";
import { registerMetadataRoutes } from "./routes/metadata.ts";
import { registerSearchRoute } from "./routes/search.ts";
import { registerSnapshotRoutes } from "./routes/snapshot.ts";
import { registerTransferRoutes } from "./routes/transfer.ts";
import { createSearch } from "./search.ts";
import { buildThemes, registerThemeRoute } from "./theme.ts";
import { createUpkeep } from "./upkeep.ts";
import { registerWebManifestRoute } from "./web-manifest.ts";

export interface Rollcall {
	/**
	 * The request handler: `app(request, info)` answers without a server. rollcall's own
	 * idgate is in it, when there is one.
	 */
	app: DeminoServeHandler;
	options: ResolvedOptions;
	db: Driver;
	/** Begins the background work. Nothing runs before it, and a second call does nothing. */
	start(): void;
	/** Stops the background work and closes the database, unless the host supplied it. */
	close(): Promise<void>;
}

/**
 * Creates one rollcall. It opens the database and brings its schema up to date, but
 * listens nowhere and runs nothing: see `startServer` and `Rollcall.start`.
 *
 * @throws {ConfigError} naming the first option that cannot be used.
 */
export async function createRollcall(options?: RollcallOptions): Promise<Rollcall> {
	return (await buildRollcall(options)).rollcall;
}

/** `createRollcall` for the package's own tests, which also need what is inside it. */
export async function buildRollcall(input?: RollcallOptions): Promise<{
	rollcall: Rollcall;
	ctx: AppContext;
	/** rollcall's own routes, without those of an idgate. */
	api: Demino;
}> {
	const options = resolveOptions(input);
	const { logger, now, trustProxy } = options;
	// before the database is open, so that a theme that is refused leaves nothing to close
	const themes = await buildThemes(options.ui);
	const { db, close: closeDatabase } = await openDatabase(options);
	let signIn: SignIn;
	try {
		signIn = await createSignIn({ db, options, now });
	} catch (e) {
		await closeDatabase();
		throw e;
	}

	const onStart: Parameters<AppContext["onStart"]>[0][] = [];
	const onClose: Parameters<AppContext["onClose"]>[0][] = [];
	const services: Pick<AppContext, "db" | "options" | "now" | "logger" | "onClose"> = {
		options,
		db,
		now,
		logger,
		onClose: (fn) => void onClose.push(fn),
	};
	const base: Omit<AppContext, "scheduler"> = {
		...services,
		bus: createBus(logger),
		dispatch: createDispatch(services, notifiersOf(options)),
		search: createSearch(services),
		routes: [],
		onStart: (fn) => void onStart.push(fn),
	};
	const ctx: AppContext = { ...base, scheduler: createScheduler(base) };
	const mail = options.alerts.email?.transport;
	if (mail) ctx.onStart(() => void verifyMail(mail, logger));
	const freezes = createFreezeWatch(ctx);
	ctx.onStart(freezes.start);
	// it stops after the checks do: the last of them can still find a violation
	ctx.onClose(freezes.stop);
	ctx.onStart(ctx.scheduler.start);
	ctx.onClose(ctx.scheduler.stop);
	const alerts = createAlertEngine(ctx);
	ctx.onStart(alerts.start);
	// It stops before the checks do. What the last of them find is told after the restart,
	// and not by a process that is about to end.
	ctx.onClose(alerts.stop);
	const upkeep = createUpkeep(ctx);
	ctx.onStart(upkeep.start);
	ctx.onClose(upkeep.stop);

	const beforeEveryRoute = [identify(ctx, signIn.kit), ownOrigin(options)];
	const api = demino(options.mountPath, beforeEveryRoute, {
		logger,
		errorHandler,
		onResponse: [noStoreJson, securityHeaders],
		noXPoweredBy: true,
		trustProxy,
	});
	registerHealthRoute(api, ctx);
	registerBootRoute(api, ctx);
	registerAgentRoutes(api, ctx);
	registerEndpointRoutes(api, ctx);
	registerMetadataRoutes(api, ctx);
	registerDependencyRoutes(api, ctx);
	registerCheckRoutes(api, ctx);
	registerFreezeRoutes(api, ctx);
	registerEventRoutes(api, ctx);
	registerLogRoute(api, ctx);
	registerSnapshotRoutes(api, ctx);
	registerSearchRoute(api, ctx);
	registerTransferRoutes(api, ctx);
	registerThemeRoute(api, ctx, themes);
	registerWebManifestRoute(api, ctx);
	registerClientRoutes(api, ctx);

	// idgate answers its paths alone: nothing that is before or after a route of rollcall is
	// before or after one of idgate
	const { idgate } = signIn;
	const app = idgate ? deminoCompose([api, idgate.app], api) : api;
	if (idgate) ctx.onClose(() => idgate.close());

	const stop = async (): Promise<void> => {
		for (const fn of onClose.reverse()) {
			try {
				await fn();
			} catch (e) {
				logger.error("a part of rollcall failed to close", e);
			}
		}
		await closeDatabase();
	};

	let started = false;
	let closing: Promise<void> | null = null;
	const rollcall: Rollcall = {
		app,
		options,
		db,
		start() {
			if (started || closing) return;
			started = true;
			for (const fn of onStart) fn();
		},
		close() {
			closing ??= stop();
			return closing;
		},
	};
	return { rollcall, ctx, api };
}

/** The channels that are configured. */
function notifiersOf({ alerts, fetch, logger }: ResolvedOptions): Notifier[] {
	const notifiers: Notifier[] = [];
	if (alerts.ntfy) notifiers.push(ntfyNotifier(alerts.ntfy, { fetch, logger }));
	if (alerts.email) notifiers.push(emailNotifier(alerts.email));
	return notifiers;
}

/** What the API answers is true only now, and mostly not for everyone to see. */
const noStoreJson: DeminoResponseHook = (_req, _info, _ctx, { headers }) => {
	// a JSON file of the client says for itself how long it may be kept
	if (headers.has("cache-control")) return;
	if (headers.get("content-type")?.startsWith("application/json")) {
		headers.set("cache-control", "no-store");
	}
};

/** On every response: nothing is run as another type, framed, or told to another site. */
const securityHeaders: DeminoResponseHook = (_req, _info, _ctx, { headers }) => {
	headers.set("x-content-type-options", "nosniff");
	headers.set("referrer-policy", "same-origin");
	headers.set("x-frame-options", "DENY");
};
