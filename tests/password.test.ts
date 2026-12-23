import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { DUMMY_HASH, hashPassword, verifyPassword } from "../src/auth/password.ts";
import { resolveOptions } from "../src/options.ts";

const PASSWORD = "correct horse – žltý kôň";
const FAST = { N: 1024 };

describe("hashPassword", () => {
	test("makes a hash that verifies, with the default cost written in it", async () => {
		const hash = await hashPassword(PASSWORD);
		assert.match(hash, /^scrypt\$32768\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
		assert.equal(await verifyPassword(PASSWORD, hash), true);
	});

	test("two hashes of one password differ, and both verify", async () => {
		const [a, b] = await Promise.all([
			hashPassword(PASSWORD, FAST),
			hashPassword(PASSWORD, FAST),
		]);
		assert.notEqual(a, b);
		assert.equal(await verifyPassword(PASSWORD, a), true);
		assert.equal(await verifyPassword(PASSWORD, b), true);
	});

	test("the options accept it", async () => {
		const passwordHash = await hashPassword(PASSWORD, FAST);
		resolveOptions({
			users: [{ login: "jana", passwordHash }],
			sessionSecret: "x".repeat(32),
		});
	});
});

describe("verifyPassword", () => {
	test("a wrong password does not verify", async () => {
		const hash = await hashPassword(PASSWORD, FAST);
		for (const wrong of ["", "correct", PASSWORD.toUpperCase(), `${PASSWORD} `]) {
			assert.equal(await verifyPassword(wrong, hash), false, wrong);
		}
	});

	test("the cost is read from the hash", async () => {
		const hash = await hashPassword(PASSWORD, { N: 2048, r: 4, p: 2 });
		assert.match(hash, /^scrypt\$2048\$4\$2\$/);
		assert.equal(await verifyPassword(PASSWORD, hash), true);
		const another = hash.replace("$2048$", "$1024$");
		assert.equal(await verifyPassword(PASSWORD, another), false);
	});

	test("a malformed hash is no password's, and never throws", async () => {
		const good = await hashPassword(PASSWORD, FAST);
		const [scheme, N, r, p, salt, key = ""] = good.split("$");
		const malformed = [
			"",
			"scrypt$",
			"scrypt$$$$$",
			PASSWORD,
			[scheme, N, r, p, salt].join("$"),
			[scheme, N, r, p, salt, ""].join("$"),
			// the first bytes of the right key are not the key
			[scheme, N, r, p, salt, key.slice(0, 22)].join("$"),
			[scheme, N, r, p, "", key].join("$"),
			["bcrypt", N, r, p, salt, key].join("$"),
			// costs scrypt refuses: no power of two, zero, more memory than allowed
			[scheme, 1000, r, p, salt, key].join("$"),
			[scheme, N, 0, 0, salt, key].join("$"),
			[scheme, 2 ** 26, 128, p, salt, key].join("$"),
			[scheme, "many", r, p, salt, key].join("$"),
			`${good}\n`,
			`${good}$`,
			` ${good}`,
		];
		for (const stored of malformed) {
			assert.equal(await verifyPassword(PASSWORD, stored), false, stored);
		}
	});

	test("the dummy hash costs as much as a real one and is no password's", async () => {
		const cost = (hash: string) => hash.split("$").slice(0, 4);
		assert.deepEqual(cost(DUMMY_HASH), cost(await hashPassword(PASSWORD)));
		assert.equal(await verifyPassword("", DUMMY_HASH), false);
	});
});

describe("the hash-password command", () => {
	/** Runs it on this input. A program that does not end by itself is stopped: code null. */
	async function run(input: string, args: string[] = [], { keepOpen = false } = {}) {
		const file = fileURLToPath(
			new URL("../src/cli/hash-password.ts", import.meta.url),
		);
		const child = spawn(process.execPath, [file, ...args], { timeout: 10_000 });
		const seen = { out: "", err: "" };
		child.stdout.on("data", (chunk) => (seen.out += chunk));
		child.stderr.on("data", (chunk) => (seen.err += chunk));
		child.stdin.on("error", () => {}); // it may end without reading
		child.stdin.write(input);
		if (!keepOpen) child.stdin.end();
		const code = await new Promise((resolve) => child.once("close", resolve));
		return { code, ...seen };
	}

	for (const [how, end] of [
		["with", "\n"],
		["without", ""],
	]) {
		test(`prints the hash of a line ${how} its end, and nothing else`, async () => {
			const { code, out, err } = await run(PASSWORD + end);
			assert.equal(code, 0);
			assert.equal(err, "");
			assert.match(out, /^scrypt\$[^\n]+\n$/);
			assert.equal(await verifyPassword(PASSWORD, out.trimEnd()), true);
		});
	}

	test("ends after one line, though more could come, as at a terminal", async () => {
		const { code, out } = await run(`${PASSWORD}\n`, [], { keepOpen: true });
		assert.equal(code, 0);
		assert.equal(await verifyPassword(PASSWORD, out.trimEnd()), true);
	});

	test("refuses to hash nothing", async () => {
		for (const input of ["", "\n"]) {
			const { code, out, err } = await run(input);
			assert.deepEqual([code, out], [1, ""]);
			assert.match(err, /No password/);
		}
	});

	test("refuses a password given as an argument, and does not repeat it", async () => {
		const { code, out, err } = await run("other\n", [PASSWORD]);
		assert.deepEqual([code, out], [1, ""]);
		assert.match(err, /standard input/);
		assert.ok(!err.includes(PASSWORD));
	});
});
