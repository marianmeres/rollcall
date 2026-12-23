/**
 * The access tokens of agents. A token is shown once, when it is made, and only its hash
 * is stored.
 *
 * @module
 */

import { createHash, randomBytes } from "node:crypto";

/** Says what the text is to a person, and to a scanner that looks for leaked secrets. */
const PREFIX = "rc_";

const HINT_LENGTH = 7;

/** A new token: `rc_` and 32 random bytes in base64url. */
export function newToken(): string {
	return PREFIX + randomBytes(32).toString("base64url");
}

/**
 * What is stored of a token, and what it is found by: its SHA-256, in hex. A fast hash is
 * enough, because a token is random and too long to guess, which a password is not.
 */
export function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

/** The start of a token, for a person to tell one from another. */
export function tokenHint(token: string): string {
	return token.slice(0, HINT_LENGTH);
}
