/**
 * Who sends a request, and whether they may. `identify` and `ownOrigin` run before every
 * route of the app; `requires` is put before each one by `register`.
 *
 * @module
 */

import type { DeminoContext, DeminoHandler } from "@marianmeres/demino";
import type { Actor } from "../actor.ts";
import type { AppContext } from "../context.ts";
import { findAgentByToken, touchAgent } from "../db/agents.ts";
import { forbidden, unauthorized } from "../errors.ts";
import type { ResolvedOptions } from "../options.ts";
import type { Needs } from "../routes/registry.ts";
import { attempts } from "./attempts.ts";
import { readSession } from "./session.ts";

/** Finds the actor a bearer token belongs to, or `null` when it is nobody's. */
export type BearerResolver = (token: string) => Actor | null | Promise<Actor | null>;

/** What `identify` leaves in `ctx.locals`. */
interface Caller {
	actor?: Actor;
	/** What the actor was recognized by. Not set for `local`, who shows nothing. */
	signedInBy?: "cookie" | "token";
}

/** Who sent the request, or `null` when it is not known. */
export function findActor(c: DeminoContext): Actor | null {
	return callerOf(c).actor ?? null;
}

/**
 * Who sent the request, in a route that needs someone.
 *
 * @throws {ApiError} `unauthorized` when it is not known.
 */
export function actorOf(c: DeminoContext): Actor {
	const actor = findActor(c);
	if (!actor) throw unauthorized("unauthorized", "Sign in first");
	return actor;
}

/** Whether a person signed in with a password sent the request. */
export function hasSession(c: DeminoContext): boolean {
	return callerOf(c).signedInBy === "cookie";
}

/**
 * Finds out who sends the request.
 *
 * A bearer token goes first, and one that is not known is refused at once: a request that
 * shows one is never taken for the person whose cookie came with it. Without a token it is
 * the person whose session the cookie holds. When no people are configured, everyone is
 * the person `local`.
 *
 * An address that keeps sending tokens nobody has is answered 429 instead. A token that
 * is known works from there all the same.
 */
export function identify(
	{ options, now }: AppContext,
	resolveBearer: BearerResolver,
): DeminoHandler {
	const isOpen = options.users.length === 0;
	const limitUnknown = attempts(10, (_req, _info, c) => `address ${c.ip}`);
	return async (req, info, c) => {
		const caller = callerOf(c);
		const token = bearerToken(req);
		if (token !== null) {
			const actor = await resolveBearer(token);
			if (!actor) {
				await limitUnknown(req, info, c);
				throw unauthorized("unknown_token", "The access token is not valid");
			}
			caller.actor = actor;
			caller.signedInBy = "token";
		} else if (isOpen) {
			const fromPage = req.headers.get("sec-fetch-site") === "same-origin";
			caller.actor = person("local", fromPage ? "ui" : "api");
		} else {
			const session = readSession(options, c, now());
			if (!session) return;
			caller.actor = person(session.l, "ui");
			caller.signedInBy = "cookie";
		}
	};
}

/** Finds the agent whose token it is, and marks it as seen. */
export function agentByToken({
	db,
	now,
}: Pick<AppContext, "db" | "now">): BearerResolver {
	return async (token) => {
		const agent = await findAgentByToken(db, token);
		if (!agent) return null;
		await touchAgent(db, { now }, agent);
		return { kind: "agent", name: agent.name, source: "api", access: agent.access };
	};
}

/** A person as an actor. All people have the same rights. */
export function person(login: string, source: "ui" | "api"): Actor {
	return { kind: "user", name: login, source, access: "write" };
}

/**
 * Refuses a request that a page of another site made the browser send.
 *
 * It looks at every method that may change something. An `Origin` that is sent must be
 * rollcall's own, and with a session cookie one must be sent. A bearer token is exempt,
 * because a browser never adds one by itself.
 */
export function ownOrigin(options: Pick<ResolvedOptions, "publicUrl">): DeminoHandler {
	const publicOrigin = options.publicUrl ? new URL(options.publicUrl).origin : null;
	return (req, _info, c) => {
		if (req.method === "GET" || req.method === "HEAD") return;
		if (callerOf(c).signedInBy === "token") return;
		const origin = req.headers.get("origin");
		const own = publicOrigin ?? c.url.origin;
		if (origin === null ? hasSession(c) : origin !== own) {
			throw forbidden("bad_origin", `The request must come from a page of ${own}`);
		}
	};
}

/** Lets through only those who may call a route with these needs. */
export function requires(needs: Needs): DeminoHandler {
	return (_req, _info, c) => {
		if (needs === "none") return;
		const actor = actorOf(c);
		if (needs === "read") return;
		if (needs === "person" && actor.kind !== "user") {
			throw forbidden("person_only", "Only a person may do this");
		}
		if (actor.access !== "write") {
			throw forbidden("read_only", "This needs write access");
		}
	};
}

function callerOf(c: DeminoContext): Caller {
	return c.locals;
}

/** The token of an `Authorization: Bearer` header, or `null` when there is no such header. */
function bearerToken(req: Request): string | null {
	const header = req.headers.get("authorization") ?? "";
	const found = /^bearer(?:\s+(.*))?$/i.exec(header);
	return found ? (found[1] ?? "") : null;
}
