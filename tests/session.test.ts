import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, test } from "node:test";
import {
	createSessionToken,
	sessionCookieName,
	verifySessionToken,
} from "../src/auth/session.ts";
import { type RollcallOptions, resolveOptions } from "../src/options.ts";
import { PEOPLE, START } from "./helpers.ts";

const HOUR = 60 * 60 * 1000;

const withOptions = (more: RollcallOptions = {}) =>
	resolveOptions({ ...PEOPLE, ...more });
const options = withOptions({ sessionTtlHours: 2 });
const token = createSessionToken(options, "jana", START);

/** A token with any content, signed as the real ones are. */
function forge(content: string, secret = String(options.sessionSecret), version = "v1") {
	const signed = `${version}.${Buffer.from(content).toString("base64url")}`;
	return `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
}

const GOOD = { l: "jana", i: START, x: START + 2 * HOUR };

describe("the session token", () => {
	test("verifies, and says who and until when", () => {
		assert.match(token, /^v1\.[\w-]+\.[\w-]{43}$/);
		assert.deepEqual(verifySessionToken(options, token, START), GOOD);
		assert.equal(token, forge(JSON.stringify(GOOD)));
	});

	test("expires", () => {
		assert.ok(verifySessionToken(options, token, START + 2 * HOUR - 1));
		assert.equal(verifySessionToken(options, token, START + 2 * HOUR), null);
	});

	test("does not verify when any part of it is changed", () => {
		const [version, , signature] = token.split(".");
		const other = Buffer.from(JSON.stringify({ ...GOOD, l: "petr@example.com" }));
		const longer = Buffer.from(JSON.stringify({ ...GOOD, x: GOOD.x + HOUR }));
		const tampered = [
			`${version}.${other.toString("base64url")}.${signature}`,
			`${version}.${longer.toString("base64url")}.${signature}`,
			token.slice(0, -1),
			`${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}`,
			`${token}A`,
			`${token}.`,
			`${token}.x`,
			token.replace("v1.", "v2."),
			token.replace("v1.", ""),
		];
		for (const text of tampered) {
			assert.equal(verifySessionToken(options, text, START), null, text);
		}
	});

	test("does not verify when signed with another secret", () => {
		const other = withOptions({
			sessionSecret: "another secret for the tests, long enough",
		});
		assert.equal(verifySessionToken(other, token, START), null);
		const forged = forge(JSON.stringify(GOOD), "");
		assert.equal(verifySessionToken(options, forged, START), null);
	});

	test("does not verify when its login is no longer configured", () => {
		const users = PEOPLE.users?.filter((u) => u.login !== "jana");
		assert.equal(verifySessionToken(withOptions({ users }), token, START), null);
	});

	test("does not verify without people, whatever signed it", () => {
		const open = resolveOptions();
		for (const secret of ["", "null"]) {
			const forged = forge(JSON.stringify(GOOD), secret);
			assert.equal(verifySessionToken(open, forged, START), null);
		}
		assert.throws(() => createSessionToken(open, "jana", START), /session secret/);
	});

	test("is refused without an error when it is not a token at all", () => {
		const texts = [undefined, "", ".", "..", "...", "v1", "v1..", "v1.a.b", "ž.ž.ž"];
		for (const text of texts) {
			assert.equal(verifySessionToken(options, text, START), null, text);
		}
	});

	test("is refused without an error when what was signed is no session", () => {
		const contents = [
			"",
			"{",
			"null",
			"7",
			"[]",
			"{}",
			JSON.stringify({ ...GOOD, l: 1 }),
			JSON.stringify({ ...GOOD, i: undefined }),
			JSON.stringify({ ...GOOD, x: "tomorrow" }),
			JSON.stringify({ ...GOOD, x: null }),
		];
		for (const content of contents) {
			assert.equal(
				verifySessionToken(options, forge(content), START),
				null,
				content,
			);
		}
		const next = forge(JSON.stringify(GOOD), undefined, "v2");
		assert.equal(verifySessionToken(options, next, START), null);
	});
});

test("the cookie's name differs with the public URL and with the mount path", () => {
	const names = [
		{},
		{ publicUrl: "https://a.example.com" },
		{ publicUrl: "https://b.example.com" },
		{ publicUrl: "https://a.example.com", mountPath: "/one" },
		{ publicUrl: "https://a.example.com", mountPath: "/two" },
	].map((more) => sessionCookieName(withOptions(more)));
	for (const name of names) assert.match(name, /^rollcall_[0-9a-f]{8}$/);
	assert.equal(new Set(names).size, names.length);
	assert.equal(sessionCookieName(withOptions()), names[0]);
});
