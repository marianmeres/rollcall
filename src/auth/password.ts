/**
 * Password hashes, as they stand in the options: `scrypt$N$r$p$salt$hash`.
 *
 * @module
 */

import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/** scrypt's cost: the work, the block size and the parallelization. */
export interface PasswordCost {
	N: number;
	r: number;
	p: number;
}

const DEFAULT_COST: Readonly<PasswordCost> = Object.freeze({ N: 32_768, r: 8, p: 1 });
const SALT_BYTES = 16;
const KEY_BYTES = 32;

/** Node's own limit is too low for the default cost. This one leaves room for a higher one. */
const MAX_MEMORY = 256 * 1024 * 1024;

/**
 * The lengths are fixed: 16 and 32 bytes in base64url. A hash cut short never verifies. No
 * part of the cost is 0, which Node would take for its own default.
 */
const STORED =
	/^scrypt\$([1-9]\d{0,7})\$([1-9]\d{0,2})\$([1-9]\d{0,2})\$([\w-]{22})\$([\w-]{43})$/;

/**
 * A hash no known password has, at the default cost. Verifying against it takes as long
 * as against a real one, so the time does not tell whether a login exists.
 */
export const DUMMY_HASH: string = format(
	DEFAULT_COST,
	Buffer.alloc(SALT_BYTES),
	Buffer.alloc(KEY_BYTES),
);

/** Hashes a password with a fresh salt. Give a cost only to make a test fast. */
export async function hashPassword(
	password: string,
	cost: Partial<PasswordCost> = {},
): Promise<string> {
	const fullCost = { ...DEFAULT_COST, ...cost };
	const salt = randomBytes(SALT_BYTES);
	return format(fullCost, salt, await derive(password, salt, fullCost));
}

/** Whether the password is the one that was hashed. A malformed hash is no password's. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
	const parts = STORED.exec(stored);
	if (!parts) return false;
	const [, N, r, p, salt = "", hash = ""] = parts;
	const cost = { N: Number(N), r: Number(r), p: Number(p) };
	let key: Buffer;
	try {
		key = await derive(password, Buffer.from(salt, "base64url"), cost);
	} catch {
		return false; // a cost scrypt refuses
	}
	return timingSafeEqual(key, Buffer.from(hash, "base64url"));
}

function format({ N, r, p }: PasswordCost, salt: Buffer, key: Buffer): string {
	return ["scrypt", N, r, p, base64url(salt), base64url(key)].join("$");
}

function base64url(bytes: Buffer): string {
	return bytes.toString("base64url");
}

function derive(password: string, salt: Buffer, cost: PasswordCost): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(
			password,
			salt,
			KEY_BYTES,
			{ ...cost, maxmem: MAX_MEMORY },
			(error, key) => (error ? reject(error) : resolve(key)),
		);
	});
}
