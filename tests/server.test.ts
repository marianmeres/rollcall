import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findProblem } from "../src/healthcheck.ts";
import { ConfigError } from "../src/options.ts";
import { startServer } from "../src/server.ts";
import { makeApp } from "./helpers.ts";

const LOOPBACK = { host: "127.0.0.1", port: 0 };

/** What `/health` says, over HTTP. */
async function healthAt(url: string): Promise<unknown> {
	const response = await fetch(`${url}/health`);
	const { status } = (await response.json()) as { status: string };
	return [response.status, status];
}

const refusedFor = (option: string) => (e: unknown) =>
	e instanceof ConfigError && e.option === option;

describe("startServer", () => {
	test("answers over HTTP on a free port, and close ends it", async () => {
		const { rollcall, ctx } = await makeApp();
		const ran: string[] = [];
		ctx.onStart(() => void ran.push("start"));
		ctx.onClose(() => void ran.push("close"));

		const server = await startServer(rollcall, LOOPBACK);
		assert.ok(server.port > 0);
		assert.equal(server.url, `http://127.0.0.1:${server.port}`);
		assert.deepEqual(ran, ["start"]);

		assert.deepEqual(await healthAt(server.url), [200, "ok"]);

		await server.close();
		assert.deepEqual(ran, ["start", "close"]);
		await assert.rejects(healthAt(server.url));
		await assert.rejects(rollcall.db.query("select 1"));
	});

	test("the address has the mount path", async () => {
		const { rollcall } = await makeApp({ mountPath: "/rollcall" });
		const server = await startServer(rollcall, LOOPBACK);
		assert.equal(server.url, `http://127.0.0.1:${server.port}/rollcall`);
		assert.deepEqual(await healthAt(server.url), [200, "ok"]);
		await server.close();
	});

	test("without a sign-in it refuses a host that is not loopback", async () => {
		const { rollcall, ctx } = await makeApp();
		ctx.onStart(() => assert.fail("it started"));
		await assert.rejects(
			startServer(rollcall, { host: "0.0.0.0", port: 0 }),
			refusedFor("auth"),
		);
		await rollcall.close();
	});

	test("without a sign-in it refuses a public URL that is not loopback", async () => {
		const { rollcall } = await makeApp({ publicUrl: "https://ops.example.com" });
		await assert.rejects(startServer(rollcall, LOOPBACK), refusedFor("publicUrl"));
		await rollcall.close();
	});

	test("open on purpose, it starts with a warning", async () => {
		const { rollcall, logs } = await makeApp({
			publicUrl: "https://ops.example.com",
			auth: "none",
		});
		const server = await startServer(rollcall, LOOPBACK);
		assert.deepEqual(
			logs.map((l) => l.level),
			["warn"],
		);
		await server.close();
	});

	test("a port in use is an error, and nothing starts", async () => {
		const first = await makeApp();
		const { port, close } = await startServer(first.rollcall, LOOPBACK);
		const second = await makeApp();
		second.ctx.onStart(() => assert.fail("it started"));
		await assert.rejects(startServer(second.rollcall, { ...LOOPBACK, port }), {
			code: "EADDRINUSE",
		});
		await second.rollcall.close();
		await close();
	});

	test("background work that cannot start takes the listener down with it", async () => {
		const { rollcall, ctx } = await makeApp();
		ctx.onStart(() => {
			throw new Error("cannot start");
		});
		await assert.rejects(startServer(rollcall, LOOPBACK), /cannot start/);
		await rollcall.close();
	});
});

describe("the container's health check", () => {
	test("tells a server that is well from one that is not", async () => {
		const { rollcall } = await makeApp({ mountPath: "/rollcall" });
		const server = await startServer(rollcall, LOOPBACK);
		const env: Record<string, string> = {
			PORT: String(server.port),
			MOUNT_PATH: "/rollcall",
		};
		const problem = () => findProblem((key) => env[key]);

		assert.equal(await problem(), null);
		env.MOUNT_PATH = "/elsewhere";
		assert.match(String(await problem()), /\/elsewhere\/health answered 404/);
		env.MOUNT_PATH = "/rollcall";
		await rollcall.db.close();
		assert.match(String(await problem()), /answered 503/);
		await server.close();
		// `fetch` still has the connection from before, and Linux names its end a `SocketError`
		assert.match(String(await problem()), /^fetch failed \w*Error: /);
		env.PORT = "none";
		assert.match(String(await problem()), /^PORT: /);
	});
});
