/**
 * Who sends a request, and whether they may. `identify` and `ownOrigin` run before every
 * route of the app; `requires` is put before each one by `register`.
 *
 * @module
 */

import type { DeminoContext, DeminoHandler } from "@marianmeres/demino";
import {
	type Identity,
	type IdentityAnswer,
	type IdentityKit,
	passCookies,
} from "@marianmeres/idgate/kit";
import type { Actor } from "../actor.ts";
import type { AppContext } from "../context.ts";
import { findAgentByToken, touchAgent } from "../db/agents.ts";
import { rememberPerson } from "../db/people.ts";
import { forbidden, unauthorized, unavailable } from "../errors.ts";
import type { ResolvedOptions } from "../options.ts";
import type { Needs, RouteDef } from "../routes/registry.ts";
import { attempts } from "./attempts.ts";

/** What `identify` leaves in `ctx.locals`. */
interface Caller {
	actor?: Actor;
	/** What the actor was recognized by. Not set for `local`, who shows nothing. */
	signedInBy?: "cookie" | "token";
	/** What idgate said, when it was asked. */
	answer?: IdentityAnswer;
}

/** Who sent the request, or `null` when it is not known or may not use rollcall. */
export function findActor(c: DeminoContext): Actor | null {
	return callerOf(c).actor ?? null;
}

/** What idgate said about the request, or `null` when it was not asked. */
export function answerOf(c: DeminoContext): IdentityAnswer | null {
	return callerOf(c).answer ?? null;
}

/**
 * Who sent the request, in a route that needs someone.
 *
 * @throws {ApiError} `unauthorized` when it is not known, with the address to sign in at when
 *   there is one, and `no_access` when it is somebody who may not use rollcall.
 */
export function actorOf(c: DeminoContext): Actor {
	const { actor, answer } = callerOf(c);
	if (actor) return actor;
	if (answer?.identity) {
		throw forbidden("no_access", `${answer.identity.name} may not use this rollcall`);
	}
	throw unauthorized(
		"unauthorized",
		"Sign in first",
		answer ? { loginUrl: answer.loginUrl } : null,
	);
}

/**
 * Finds out who sends the request, for the routes that want to know. For the others nobody is
 * asked, so that they work when idgate does not.
 *
 * A bearer token goes first, and one that is not known is refused at once: a request that
 * shows one is never taken for the person whose cookie came with it. The agents made here are
 * looked for before idgate is asked, so their tokens work however people sign in, and also
 * while idgate cannot answer.
 *
 * Whom else a request belongs to is for idgate to say, each time anew. When there is none,
 * everyone is the person `local`.
 *
 * An address that keeps sending tokens nobody has is answered 429 instead. A token that
 * is known works from there all the same.
 */
export function identify(
	ctx: Pick<AppContext, "db" | "options" | "now">,
	kit: IdentityKit | null,
): DeminoHandler {
	const { db, options } = ctx;
	const limitUnknown = attempts(10, (_req, _info, c) => `address ${c.ip}`);
	return async (req, info, c) => {
		if (!wantsCaller(c)) return;
		const caller = callerOf(c);
		const token = bearerToken(req);
		if (token !== null) {
			const agent = await agentByToken(ctx, token);
			if (agent) {
				caller.actor = agent;
				caller.signedInBy = "token";
				return;
			}
		}
		if (kit !== null) {
			const answer = await ask(options, kit, req);
			passCookies(answer, c.headers);
			caller.answer = answer;
			const { identity } = answer;
			if (identity) {
				caller.signedInBy = token === null ? "cookie" : "token";
				if (!mayUse(options, identity)) return;
				if (identity.kind === "person") await rememberPerson(db, identity);
				caller.actor = actorFor(options, identity);
				return;
			}
		} else if (token === null) {
			const fromPage = req.headers.get("sec-fetch-site") === "same-origin";
			caller.actor = person("local", fromPage ? "ui" : "api");
			return;
		}
		if (token !== null) {
			await limitUnknown(req, info, c);
			throw unauthorized("unknown_token", "The access token is not valid");
		}
	};
}

/**
 * What a route has to say about its callers. `register` puts it on the handler, where
 * `identify` finds it before the route runs. The client's files say nothing.
 */
export function routeMeta({
	needs,
	tellsCaller,
}: Pick<RouteDef, "needs" | "tellsCaller">): Record<string, unknown> {
	return { wantsCaller: needs !== "none" || tellsCaller === true };
}

const wantsCaller = (c: DeminoContext): boolean => c.routeMeta.wantsCaller === true;

async function ask(
	{ logger }: Pick<ResolvedOptions, "logger">,
	kit: IdentityKit,
	req: Request,
): Promise<IdentityAnswer> {
	try {
		return await kit.ask(req);
	} catch (e) {
		// the caller is not told why, so the one who runs rollcall has to be
		logger.error(reasonsOf(e));
		// not a 401, which would send a person who is signed in to sign in again and again
		throw unavailable(
			"identity_unavailable",
			"It cannot be found out now who is asking. Try again in a moment",
		);
	}
}

/** What went wrong, and what led to it, on one line. `fetch` tells the cause only that way. */
function reasonsOf(error: unknown): string {
	const messages: string[] = [];
	for (let e = error; e instanceof Error; e = e.cause) messages.push(e.message);
	return messages.join(": ");
}

/** Finds the agent made here whose token it is, and marks it as seen. */
async function agentByToken(
	{ db, now }: Pick<AppContext, "db" | "now">,
	token: string,
): Promise<Actor | null> {
	const agent = await findAgentByToken(db, token);
	if (!agent) return null;
	await touchAgent(db, { now }, agent);
	return { kind: "agent", name: agent.name, source: "api", access: agent.access };
}

function mayUse({ accessGroups }: ResolvedOptions, identity: Identity): boolean {
	return accessGroups.length === 0 || isInOneOf(accessGroups, identity);
}

/** An identity of idgate as an actor. An agent only reads, unless a group of it may write. */
function actorFor({ agentWriteGroups }: ResolvedOptions, identity: Identity): Actor {
	if (identity.kind === "person") return person(identity.id, "ui");
	const access = isInOneOf(agentWriteGroups, identity) ? "write" : "read";
	return { kind: "agent", name: identity.id, source: "api", access };
}

const isInOneOf = (groups: string[], identity: Identity): boolean =>
	groups.some((group) => identity.groups.includes(group));

/** A person as an actor. All people have the same rights. */
export function person(id: string, source: "ui" | "api"): Actor {
	return { kind: "user", name: id, source, access: "write" };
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
		const { signedInBy } = callerOf(c);
		if (signedInBy === "token") return;
		const origin = req.headers.get("origin");
		const own = publicOrigin ?? c.url.origin;
		if (origin === null ? signedInBy === "cookie" : origin !== own) {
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
