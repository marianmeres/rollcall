/**
 * The limit on trying a password or a token.
 *
 * @module
 */

import { type DeminoHandler, rateLimit } from "@marianmeres/demino";

/**
 * So many attempts at once for each key, and as many again over the next five minutes. One
 * more is answered with 429.
 *
 * @param key never empty: the framework turns the limit off for an empty key.
 */
export function attempts(
	max: number,
	key: Parameters<typeof rateLimit>[0],
): DeminoHandler {
	return rateLimit(key, {
		maxSize: max,
		refillSizePerSecond: max / (5 * 60),
		// anyone can add keys, and attempts are rare, so forget the old ones often
		cleanupProbability: 0.05,
	});
}
