/**
 * The session of a signed-in person: a signed token in a cookie. Nothing is stored on the
 * server, so a session ends when it expires, when the person is taken out of the options,
 * or, for everyone at once, when the session secret changes.
 *
 * The token is `v1.<payload>.<signature>`: JSON in base64url, and the HMAC-SHA256 of all
 * that is before the last dot.
 *
 * @module
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { CookieOptions, CookiesLocals, DeminoContext } from "@marianmeres/demino";
import type { ResolvedOptions } from "../options.ts";

export interface SessionPayload {
	/** The person's login. */
	l: string;
	/** When it was issued, in milliseconds. */
	i: number;
	/** When it expires, in milliseconds. */
	x: number;
}

/** A token older than this is replaced, so a person who keeps coming back stays signed in. */
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

const VERSION = "v1";

// --- the token --------------------------------------------------------------------------

type SessionOptions = Pick<
	ResolvedOptions,
	"sessionSecret" | "sessionTtlHours" | "users"
>;

/** Makes a token for a person, valid from `now` for the configured time. */
export function createSessionToken(
	options: SessionOptions,
	login: string,
	now: number,
): string {
	if (!options.sessionSecret) throw new Error("There is no session secret");
	const payload: SessionPayload = { l: login, i: now, x: now + ttlMs(options) };
	const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
	const signed = `${VERSION}.${encoded}`;
	return `${signed}.${sign(signed, options.sessionSecret)}`;
}

/**
 * What the token says, or `null` unless it was signed with this secret, has not expired
 * and its login is still in the options. It never throws.
 */
export function verifySessionToken(
	options: SessionOptions,
	token: string | undefined,
	now: number,
): SessionPayload | null {
	if (!token || !options.sessionSecret) return null;
	const [version, encoded, signature, ...rest] = token.split(".");
	if (version !== VERSION || !encoded || !signature || rest.length > 0) return null;
	if (!sameText(signature, sign(`${version}.${encoded}`, options.sessionSecret))) {
		return null;
	}
	const payload = parsePayload(encoded);
	if (!payload || payload.x <= now) return null;
	return options.users.some((user) => user.login === payload.l) ? payload : null;
}

function sign(text: string, secret: string): string {
	return createHmac("sha256", secret).update(text).digest("base64url");
}

/** Compares in constant time. Only the length can be learned, and it is no secret. */
function sameText(a: string, b: string): boolean {
	const [x, y] = [Buffer.from(a), Buffer.from(b)];
	return x.length === y.length && timingSafeEqual(x, y);
}

function parsePayload(encoded: string): SessionPayload | null {
	try {
		const { l, i, x } = JSON.parse(Buffer.from(encoded, "base64url").toString());
		const ok =
			typeof l === "string" && typeof i === "number" && typeof x === "number";
		return ok ? { l, i, x } : null;
	} catch {
		return null;
	}
}

function ttlMs(options: SessionOptions): number {
	return options.sessionTtlHours * 60 * 60 * 1000;
}

// --- the cookie -------------------------------------------------------------------------

/** Differs between two instances on one host, which would else sign each other out. */
export function sessionCookieName(
	options: Pick<ResolvedOptions, "publicUrl" | "mountPath">,
): string {
	const instance = `${options.publicUrl ?? ""} ${options.mountPath}`;
	const hash = createHash("sha256").update(instance).digest("hex");
	return `rollcall_${hash.slice(0, 8)}`;
}

/** The session of the request, or `null`. An old token is replaced on the way. */
export function readSession(
	options: ResolvedOptions,
	c: DeminoContext,
	now: number,
): SessionPayload | null {
	const token = cookiesOf(c).cookies[sessionCookieName(options)];
	const session = verifySessionToken(options, token, now);
	if (session && now - session.i > RENEW_AFTER_MS) {
		setSessionCookie(options, c, session.l, now);
	}
	return session;
}

/** Signs the person in: the response carries a new token. */
export function setSessionCookie(
	options: ResolvedOptions,
	c: DeminoContext,
	login: string,
	now: number,
): void {
	const maxAge = Math.ceil(ttlMs(options) / 1000);
	writeCookie(options, c, createSessionToken(options, login, now), maxAge);
}

/** Signs out: the browser drops its token. */
export function clearSessionCookie(options: ResolvedOptions, c: DeminoContext): void {
	writeCookie(options, c, "", 0);
}

function writeCookie(
	options: ResolvedOptions,
	c: DeminoContext,
	value: string,
	maxAge: number,
): void {
	const attributes: CookieOptions = {
		httpOnly: true,
		sameSite: "Lax",
		secure: options.publicUrl
			? new URL(options.publicUrl).protocol === "https:"
			: false,
		path: options.mountPath || "/",
		maxAge,
	};
	// It is the only cookie there is, and the last word on it counts: signing out must not
	// also send the token that was renewed on the way in.
	c.headers.delete("set-cookie");
	cookiesOf(c).setCookie(sessionCookieName(options), value, attributes);
}

/** What the framework's cookie middleware left in the context. */
function cookiesOf(c: DeminoContext): CookiesLocals {
	return c.locals as unknown as CookiesLocals;
}
