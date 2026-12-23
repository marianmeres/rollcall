/**
 * Reads a password from standard input and prints its hash, ready for `passwordHash` in
 * the options. `pnpm run hash-password` runs it.
 *
 * The password is never an argument, which would leave it in the shell's history and in
 * the list of processes. At a terminal it is not shown while it is typed.
 *
 * @module
 */

import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { hashPassword } from "../auth/password.ts";

/** The first line of standard input, without its end. Empty when there is none. */
async function readPassword(): Promise<string> {
	const { stdin, stderr } = process;
	const terminal = stdin.isTTY === true;
	// readline echoes what is typed to its output, so it gets one that shows nothing
	const output = new Writable({ write: (_chunk, _encoding, done) => done() });
	if (terminal) stderr.write("Password: ");
	const lines = createInterface({ input: stdin, output, terminal });
	try {
		for await (const line of lines) return line;
		return "";
	} finally {
		// leaving the loop does not close it, and an open terminal keeps the program running
		lines.close();
		if (terminal) stderr.write("\n");
	}
}

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

if (import.meta.main) {
	if (process.argv.length > 2) {
		fail("Give the password on standard input, not as an argument.");
	}
	const password = await readPassword();
	if (password === "") fail("No password was given.");
	console.log(await hashPassword(password));
}
