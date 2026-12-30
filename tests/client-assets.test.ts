// The client's files, from the fixture in `fixtures/client/`, and from a directory with
// neighbours that nobody may get at.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import type { RollcallOptions } from "../src/options.ts";
import {
	type CallResult,
	CLIENT_DIR,
	makeApp,
	ORIGIN,
	PEOPLE,
	signIn,
	type TestApp,
} from "./helpers.ts";

const POLICY =
	"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data:; font-src 'self' data:; connect-src 'self'; " +
	"object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const ASSET = "/assets/app-1a2b3c4d.js";
const DAY = 24 * 60 * 60 * 1000;

let t: TestApp;

async function start(options: RollcallOptions = {}): Promise<void> {
	t = await makeApp(options);
}

afterEach(() => t.rollcall.close());

const fixture = (path: string): Promise<string> =>
	readFile(join(CLIENT_DIR, path), "utf8");

function assertPage({ status, headers }: CallResult): void {
	assert.equal(status, 200);
	assert.equal(headers.get("content-type"), "text/html; charset=utf-8");
	assert.equal(headers.get("content-security-policy"), POLICY);
	assert.equal(headers.get("cache-control"), "no-cache");
}

function assertRefused(res: CallResult, status: number, code: string): void {
	assert.deepEqual([res.status, res.json?.error?.code], [status, code]);
	assert.deepEqual(Object.keys(res.json), ["error"]);
	assert.deepEqual(Object.keys(res.json.error), ["code", "message", "details"]);
	assert.equal(res.headers.get("cache-control"), "no-store");
}

/** Sends a path as it is, which `call` does too, but outside the mount path. */
const get = async (path: string): Promise<Response> =>
	await t.rollcall.app(new Request(ORIGIN + path));

describe("the page", () => {
	test("is the client's index.html, with the policy", async () => {
		await start();
		const page = await t.call("GET", "/");
		assertPage(page);
		assert.equal(page.text, await fixture("index.html"));
	});

	test("needs nobody to be signed in", async () => {
		await start(PEOPLE);
		assertPage(await t.call("GET", "/"));
		assert.equal((await t.call("GET", ASSET)).status, 200);
	});

	test("has the policy by its file name too", async () => {
		await start();
		assertPage(await t.call("GET", "/index.html"));
	});

	test("is not sent again while it is the same", async () => {
		await start();
		const etag = (await t.call("GET", "/")).headers.get("etag");
		assert.ok(etag);
		const headers = { "if-none-match": etag };
		const again = await t.call("GET", "/", { headers });
		assert.equal(again.status, 304);
		assert.equal(again.text, "");
	});

	test("answers HEAD without a body", async () => {
		await start();
		const head = await t.call("HEAD", "/");
		assertPage(head);
		assert.equal(head.text, "");
	});
});

describe("an asset", () => {
	test("is sent once and kept for good", async () => {
		await start();
		const { status, headers, text } = await t.call("GET", ASSET);
		assert.equal(status, 200);
		assert.match(headers.get("content-type") ?? "", /^text\/javascript/);
		assert.equal(headers.get("cache-control"), "public, max-age=31536000, immutable");
		assert.equal(text, await fixture(ASSET));
	});

	test("that does not exist is a 404 that is not kept", async () => {
		await start();
		assertRefused(await t.call("GET", "/assets/gone.js"), 404, "not_found");
		assertRefused(await t.call("GET", "/gone.js"), 404, "not_found");
	});
});

describe("what is not the client's", () => {
	let root = "";
	let clientDir = "";

	before(async () => {
		root = await mkdtemp(join(tmpdir(), "rollcall-client-"));
		clientDir = join(root, "client");
		await mkdir(join(clientDir, "assets", "deep.er"), { recursive: true });
		await mkdir(join(clientDir, "other.d"));
		for (const file of [
			"secret.txt",
			"client/index.html",
			"client/scheme.js",
			"client/data.json",
			"client/.env",
			"client/.hidden.js",
			"client/assets/data.json",
			"client/assets/.hidden.js",
			"client/other.d/file.js",
		]) {
			await writeFile(join(root, file), `{ "file": "${file}" }`);
		}
	});

	after(async () => {
		if (root) await rm(root, { recursive: true, force: true });
	});

	const paths = [
		// outside the directory
		"/../secret.txt",
		"/..%2fsecret.txt",
		"/%2e%2e%2fsecret.txt",
		"/..%5csecret.txt",
		"/assets/../../secret.txt",
		"/assets/..%2f..%2fsecret.txt",
		"/assets/%2e%2e/%2e%2e/secret.txt",
		"/assets/..%2f..%2f..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd",
		"/assets/a%00.js",
		// inside it, by a path that leaves its part of it
		"/assets/..%2fscheme.js",
		// dot files
		"/.env",
		"/.hidden.js",
		"/assets/.hidden.js",
		// directories, and a file in one that is not the assets'
		"/assets",
		"/assets/",
		"/assets/deep.er",
		"/other.d",
		"/other.d/file.js",
	];
	for (const mountPath of ["", "/tools"]) {
		for (const path of paths) {
			test(`${mountPath}${path} is a 404`, async () => {
				await start({ clientDir, mountPath });
				const res = await t.call("GET", path);
				assertRefused(res, 404, "not_found");
				assert.doesNotMatch(res.text, /secret|hidden/);
			});
		}
	}

	test("a path that cannot be decoded is a 400", async () => {
		await start({ clientDir });
		assertRefused(await t.call("GET", "/assets/%zz.js"), 400, "bad_request");
	});

	test("a file at the top is asked for again, because its name does not change", async () => {
		await start({ clientDir });
		for (const path of ["/scheme.js", "/data.json"]) {
			const { status, headers, text } = await t.call("GET", path);
			assert.equal(status, 200);
			assert.equal(text, `{ "file": "client${path}" }`);
			assert.equal(headers.get("cache-control"), "no-cache");
		}
	});

	test("an asset that is JSON is kept like the others", async () => {
		await start({ clientDir });
		const { headers } = await t.call("GET", "/assets/data.json");
		assert.match(headers.get("cache-control") ?? "", /immutable/);
	});
});

describe("the API next to the client", () => {
	test("an unknown path is still its 404", async () => {
		await start();
		for (const path of ["/api/nothing", "/api/nothing.md", "/nothing"]) {
			assertRefused(await t.call("GET", path), 404, "not_found");
		}
	});

	test("a wrong method is still its 405", async () => {
		await start();
		for (const path of ["/health", "/", ASSET, "/theme.css"]) {
			const res = await t.call("DELETE", path);
			assertRefused(res, 405, "method_not_allowed");
			assert.equal(res.headers.get("allow"), "GET, HEAD");
		}
	});
});

describe("under a mount path", () => {
	const mountPath = "/tools/rollcall";

	test("the page and its files answer there and nowhere else", async () => {
		await start({ mountPath });
		assertPage(await t.call("GET", "/"));
		assert.equal((await t.call("GET", ASSET)).status, 200);
		assert.equal((await t.call("GET", "/theme.css")).status, 200);
		for (const path of ["/", "/tools", "/index.html", ASSET]) {
			assert.equal((await get(path)).status, 404, path);
		}
	});

	test("the path without the final slash leads to the page", async () => {
		await start({ mountPath });
		const response = await get(`${mountPath}?from=mail`);
		assert.equal(response.status, 301);
		// without a host, which a proxy may have changed
		assert.equal(response.headers.get("location"), `${mountPath}/?from=mail`);
	});
});

describe("without a build", () => {
	for (const mountPath of ["", "/tools"]) {
		test(`the page is client_missing and the API works, at "${mountPath}/"`, async () => {
			await start({ clientDir: join(CLIENT_DIR, "assets"), mountPath });
			const res = await t.call("GET", "/");
			assertRefused(res, 404, "client_missing");
			// it is for anyone to read
			assert.ok(!res.text.includes(CLIENT_DIR));
			assert.equal((await t.call("GET", "/health")).status, 200);
			assert.equal((await t.call("GET", "/theme.css")).status, 200);
			assertRefused(await t.call("GET", ASSET), 404, "not_found");
		});
	}

	test("the start says so once, and where the build should be", async () => {
		const clientDir = join(CLIENT_DIR, "nowhere");
		await start({ clientDir });
		await t.call("GET", "/");
		assert.equal(t.logs.length, 0);
		t.rollcall.start();
		await t.call("GET", "/");
		assert.deepEqual(
			t.logs.map(({ level }) => level),
			["warn"],
		);
		assert.ok(String(t.logs[0]?.args[0]).includes(clientDir));
	});

	test("with one, the start says nothing", async () => {
		await start();
		t.rollcall.start();
		assert.deepEqual(t.logs, []);
	});
});

describe("every response", () => {
	test("has the headers that hold a browser back", async () => {
		await start({ mountPath: "/tools" });
		await t.rollcall.db.close();
		const seen: number[] = [];
		for (const path of [
			"/tools/",
			"/tools",
			`/tools${ASSET}`,
			"/tools/theme.css",
			"/tools/api/boot",
			"/tools/api/nothing",
			"/tools/health",
			"/tools/api/endpoints",
			"/outside",
		]) {
			const { status, headers } = await get(path);
			seen.push(status);
			assert.equal(headers.get("x-content-type-options"), "nosniff", path);
			assert.equal(headers.get("referrer-policy"), "same-origin", path);
			assert.equal(headers.get("x-frame-options"), "DENY", path);
		}
		assert.deepEqual(seen, [200, 301, 200, 200, 500, 404, 503, 500, 404]);
	});
});

describe("a session", () => {
	test("is renewed by the API, and never by a file that a cache may keep", async () => {
		await start(PEOPLE);
		const cookie = await signIn(t);
		t.clock.advance(2 * DAY);
		const renews = async (path: string): Promise<boolean> => {
			const { status, headers } = await t.call("GET", path, { cookie });
			assert.equal(status, 200, path);
			return headers.has("set-cookie");
		};
		assert.equal(await renews("/api/boot"), true);
		for (const path of ["/", "/index.html", ASSET, "/theme.css", "/manifest.json"]) {
			assert.equal(await renews(path), false, path);
		}
	});
});
