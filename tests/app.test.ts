import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, test } from "node:test";
import { createHttpError } from "@marianmeres/http-utils";
import { openSqlite } from "@marianmeres/sqlkit/sqlite";
import { ApiError, conflict } from "../src/errors.ts";
import { ConfigError } from "../src/options.ts";
import { createRollcall } from "../src/rollcall.ts";
import { DEFAULT_BODY_LIMIT } from "../src/routes/body.ts";
import { type RouteDef, register } from "../src/routes/registry.ts";
import { type CallResult, makeApp, ORIGIN, START, type TestApp } from "./helpers.ts";

const manifest = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

let t: TestApp;

beforeEach(async () => {
	t = await makeApp();
});

afterEach(() => t.rollcall.close());

/** Adds a route that throws what it is given. */
function throwing(error: unknown, { rollcall, ctx } = t): void {
	register(
		rollcall.app,
		ctx,
		{ method: "GET", path: "/api/throws", needs: "none", summary: "Throws" },
		() => {
			throw error;
		},
	);
}

describe("GET /health", () => {
	const healthy = {
		status: "ok",
		version: manifest.version,
		bootTime: new Date(START).toISOString(),
	};

	test("answers in the contract's shape", async () => {
		const { status, headers, json } = await t.call("GET", "/health");
		assert.equal(status, 200);
		assert.deepEqual(json, healthy);
		assert.equal(headers.get("cache-control"), "no-store");
		assert.equal(headers.get("x-powered-by"), null);
	});

	test("the boot time is when the app was made, not now", async () => {
		t.clock.advance(60_000);
		assert.deepEqual((await t.call("GET", "/health")).json, healthy);
	});

	test("answers 503 when the database does not, and logs why", async () => {
		await t.rollcall.db.close();
		const { status, json } = await t.call("GET", "/health");
		assert.equal(status, 503);
		assert.deepEqual(json, { ...healthy, status: "error" });
		const [line] = t.logs;
		assert.equal(line?.level, "error");
		assert.ok(line?.args[1] instanceof Error);
	});
});

describe("errors", () => {
	test("an unknown path is a 404 in the error shape", async () => {
		const { status, headers, json } = await t.call("GET", "/nothing/here");
		assert.equal(status, 404);
		assert.deepEqual(json, {
			error: { code: "not_found", message: "Not Found", details: null },
		});
		assert.equal(headers.get("cache-control"), "no-store");
		assert.deepEqual(t.logs, []);
	});

	test("a known path with another method is a 405 that names the right ones", async () => {
		const { status, headers, json } = await t.call("DELETE", "/health");
		assert.equal(status, 405);
		assert.equal(json.error.code, "method_not_allowed");
		assert.equal(headers.get("allow"), "GET, HEAD");
	});

	test("a thrown ApiError keeps its status, code, message and details", async () => {
		throwing(conflict("url_in_use", "Another endpoint has it", { id: "shop-api" }));
		const { status, json } = await t.call("GET", "/api/throws");
		assert.equal(status, 409);
		assert.deepEqual(json, {
			error: {
				code: "url_in_use",
				message: "Another endpoint has it",
				details: { id: "shop-api" },
			},
		});
	});

	test("an ApiError that is returned is answered like a thrown one", async () => {
		register(
			t.rollcall.app,
			t.ctx,
			{ method: "GET", path: "/api/returns", needs: "none", summary: "Returns" },
			() => conflict("url_in_use", "Another endpoint has it"),
		);
		const { status, json } = await t.call("GET", "/api/returns");
		assert.equal(status, 409);
		assert.equal(json.error.code, "url_in_use");
		assert.equal(json.error.message, "Another endpoint has it");
	});

	// what is thrown need not be an error, nor say anything about HTTP
	for (const thrown of [new Error("the secret is 42"), "the secret is 42", null]) {
		test(`thrown ${thrown === null ? "null" : typeof thrown}: 500, without its message`, async () => {
			throwing(thrown);
			const { status, headers, json } = await t.call("GET", "/api/throws");
			assert.equal(status, 500);
			assert.deepEqual(Object.keys(json), ["error"]);
			assert.equal(json.error.code, "internal");
			assert.equal(json.error.details, null);
			const seen = JSON.stringify([json, [...headers]]);
			assert.doesNotMatch(seen, /secret|42/);

			assert.equal(t.logs.length, 1);
			assert.equal(t.logs[0]?.level, "error");
			if (thrown) assert.match(JSON.stringify(t.logs), /the secret is 42/);
		});
	}

	test("an ApiError of 500 or more keeps only its code", async () => {
		throwing(new ApiError(503, "busy", "the secret is 42", { secret: 42 }));
		const { status, json } = await t.call("GET", "/api/throws");
		assert.equal(status, 503);
		assert.equal(json.error.code, "busy");
		assert.doesNotMatch(JSON.stringify(json), /secret|42/);
		assert.match(JSON.stringify(t.logs), /the secret is 42/);
	});

	const codes = {
		400: "bad_request",
		401: "unauthorized",
		403: "forbidden",
		404: "not_found",
		405: "method_not_allowed",
		409: "conflict",
		411: "length_required",
		413: "payload_too_large",
		415: "unsupported_media_type",
		418: "bad_request",
		429: "rate_limited",
		500: "internal",
		502: "internal",
	};
	for (const [status, code] of Object.entries(codes)) {
		test(`an HTTP error of ${status} has the code ${code}`, async () => {
			throwing(createHttpError(status, "Said by the thrower"));
			const res = await t.call("GET", "/api/throws");
			assert.equal(res.status, Number(status));
			assert.equal(res.json.error.code, code);
			assert.equal(
				res.json.error.message === "Said by the thrower",
				Number(status) < 500,
			);
		});
	}
});

describe("a JSON body", () => {
	const LIMIT = 100;

	beforeEach(() => {
		register(
			t.rollcall.app,
			t.ctx,
			{
				method: "POST",
				path: "/api/echo",
				needs: "none",
				summary: "Answers with the body",
				body: LIMIT,
			},
			(_req, _info, ctx) => ({ got: ctx.locals.body }),
		);
	});

	/** `{"a":"xx…"}` of exactly this many bytes. */
	const ofLength = (bytes: number) => ({ a: "x".repeat(bytes - 8) });

	async function refuses(
		request: Promise<Pick<CallResult, "status" | "json">>,
		status: number,
		code: string,
	): Promise<void> {
		const res = await request;
		assert.equal(res.status, status);
		assert.equal(res.json.error.code, code);
	}

	/** Sends the body as it is. The length it declares need not be true. */
	async function raw(body: string | Buffer, declared: string | null = "2") {
		const headers = new Headers({ "content-type": "application/json" });
		if (declared !== null) headers.set("content-length", declared);
		const request = new Request(`${ORIGIN}/api/echo`, {
			method: "POST",
			headers,
			body,
		});
		const response = await t.rollcall.app(request);
		return { status: response.status, json: await response.json() };
	}

	test("reaches the handler as an object", async () => {
		const { status, json } = await t.call("POST", "/api/echo", { body: { a: [1] } });
		assert.equal(status, 200);
		assert.deepEqual(json, { got: { a: [1] } });
	});

	test("may be as long as the limit and no longer", async () => {
		const longest = await t.call("POST", "/api/echo", { body: ofLength(LIMIT) });
		assert.equal(longest.status, 200);
		const body = ofLength(LIMIT + 1);
		await refuses(t.call("POST", "/api/echo", { body }), 413, "payload_too_large");
	});

	test("is counted while it is read, whatever length it declares", async () => {
		const text = JSON.stringify(ofLength(LIMIT + 1));
		await refuses(raw(text), 413, "payload_too_large");
	});

	test("must declare its length", async () => {
		await refuses(raw("{}", null), 411, "length_required");
	});

	for (const type of ["text/plain", "application/jsonp", ""]) {
		test(`is refused with the content type "${type}"`, async () => {
			const init = { body: { a: 1 }, headers: { "content-type": type } };
			await refuses(
				t.call("POST", "/api/echo", init),
				415,
				"unsupported_media_type",
			);
		});
	}

	test("the content type may have parameters and any case", async () => {
		const headers = { "content-type": "Application/JSON; charset=utf-8" };
		const { status } = await t.call("POST", "/api/echo", { body: {}, headers });
		assert.equal(status, 200);
	});

	test("is required", async () => {
		await refuses(t.call("POST", "/api/echo"), 415, "unsupported_media_type");
		await refuses(raw(""), 400, "bad_body");
	});

	for (const body of [[1, 2], "text", 7, null, true]) {
		test(`must be an object, not ${JSON.stringify(body)}`, async () => {
			await refuses(t.call("POST", "/api/echo", { body }), 400, "bad_body");
		});
	}

	test("must be JSON in UTF-8", async () => {
		await refuses(raw("{a:1}"), 400, "bad_body");
		await refuses(raw(Buffer.from('{"a":"\xff"}', "latin1")), 400, "bad_body");
	});

	test("the default limit is 64 KiB", () => {
		assert.equal(DEFAULT_BODY_LIMIT, 65_536);
	});
});

describe("the mount path", () => {
	test("comes before every route", async () => {
		const mounted = await makeApp({ mountPath: "/tools/rollcall" });
		throwing(conflict("some_code", "Mounted"), mounted);
		assert.equal((await mounted.call("GET", "/health")).status, 200);
		const { json } = await mounted.call("GET", "/api/throws");
		assert.equal(json.error.code, "some_code");

		const outside = await mounted.rollcall.app(new Request(`${ORIGIN}/health`));
		assert.equal(outside.status, 404);
		await mounted.rollcall.close();
	});
});

describe("the route manifest", () => {
	/** The client's files, which anyone may have. No other route may be outside. */
	const outside = ["GET /", "GET /assets/*", "GET /[file(.+\\..+)]"];

	test("holds every route of the app but the client's files", () => {
		const inApp = t.rollcall.app
			.routes()
			.filter((r) => r.method !== "HEAD")
			.map((r) => `${r.method} ${r.route}`);
		assert.deepEqual(
			[...t.ctx.routes.map((r) => `${r.method} ${r.path}`), ...outside].sort(),
			inApp.sort(),
		);
	});

	test("each method is registered as itself, and the definition is kept", async () => {
		for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
			const def: RouteDef = {
				method,
				path: "/api/things/[id]",
				needs: "none",
				summary: "Says which method it is",
				sample: { params: { id: "one" } },
			};
			register(t.rollcall.app, t.ctx, def, (_req, _info, ctx) => ({
				method,
				id: ctx.params.id,
			}));
			assert.equal(t.ctx.routes.at(-1), def);
			const { json } = await t.call(method, "/api/things/one");
			assert.deepEqual(json, { method, id: "one" });
		}
	});
});

describe("createRollcall", () => {
	test("refuses an option that cannot be used", async () => {
		await assert.rejects(createRollcall({ mountPath: "no-slash" }), ConfigError);
	});

	test("background work begins at start, once", async () => {
		const ran: string[] = [];
		t.ctx.onStart(() => void ran.push("a"));
		t.ctx.onStart(() => void ran.push("b"));
		await t.call("GET", "/health");
		assert.deepEqual(ran, []);
		t.rollcall.start();
		t.rollcall.start();
		assert.deepEqual(ran, ["a", "b"]);
	});

	test("nothing starts after it is closed", async () => {
		t.ctx.onStart(() => assert.fail("it started"));
		await t.rollcall.close();
		t.rollcall.start();
	});

	test("close stops the last part first, waits, and closes the database at the end", async () => {
		const ran: string[] = [];
		t.ctx.onClose(async () => {
			await t.rollcall.db.query("select 1");
			ran.push("first added");
		});
		t.ctx.onClose(() => {
			throw new Error("cannot stop");
		});
		t.ctx.onClose(() => void ran.push("last added"));

		await Promise.all([t.rollcall.close(), t.rollcall.close()]);
		assert.deepEqual(ran, ["last added", "first added"]);
		assert.match(String(t.logs[0]?.args[1]), /cannot stop/);
		await assert.rejects(t.rollcall.db.query("select 1"));
	});

	test("a database the host supplied stays open", async () => {
		const db = openSqlite();
		const { rollcall } = await makeApp({ db });
		assert.equal(rollcall.db, db);
		await rollcall.close();
		await db.query("select 1");
		await db.close();
	});
});
