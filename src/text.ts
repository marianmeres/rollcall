/**
 * Small text helpers shared across the package.
 *
 * @module
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Whether the text is shaped like an email address. Sign-in, owner links and mail
 * recipients all use this one test.
 */
export function isEmail(text: string): boolean {
	return typeof text === "string" && EMAIL.test(text);
}

/** The text on one line, with single spaces. */
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
