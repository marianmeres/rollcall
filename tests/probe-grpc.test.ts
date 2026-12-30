import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import {
	createServer as createHttp2Server,
	type IncomingHttpHeaders,
	type OutgoingHttpHeaders,
	type ServerHttp2Stream,
} from "node:http2";
import {
	type AddressInfo,
	createServer as createSocketServer,
	type Server,
	type Socket,
} from "node:net";
import { afterEach, describe, test } from "node:test";
import { type RollcallOptions, resolveOptions } from "../src/options.ts";
import { createProbe } from "../src/probe/fetch.ts";
import { parseTarget, targetOf } from "../src/probe/grpc.ts";
import { VERSION } from "../src/version.ts";
import { handTimers } from "./helpers.ts";

const HOST = "127.0.0.1";

/** What each test started, to be stopped after it. */
const cleanups: (() => unknown)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Listens on a free port. A connection that is still open does not hold up the end. */
async function listen(server: Server): Promise<string> {
	const sockets = new Set<Socket>();
	server.on("connection", (socket: Socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
	cleanups.push(async () => {
		for (const socket of sockets) socket.destroy();
		await new Promise((resolve) => server.close(resolve));
	});
	return `${HOST}:${(server.address() as AddressInfo).port}`;
}

function setup(overrides: RollcallOptions = {}) {
	const looked: string[] = [];
	const options = resolveOptions({
		lookup: async (host) => {
			looked.push(host);
			return [HOST];
		},
		...overrides,
	});
	const made = createProbe(options);
	cleanups.push(made.dispose);
	return { ...made, looked };
}

/** A message with the prefix that gRPC puts before it. */
function framed(message: number[], length = message.length, compressed = 0): Buffer {
	const prefix = Buffer.alloc(5);
	prefix.writeUInt8(compressed);
	prefix.writeUInt32BE(length, 1);
	return Buffer.concat([prefix, Buffer.from(message)]);
}

type Reply = (stream: ServerHttp2Stream) => void;

/** Answers with a body, and then with how the call ended. */
const replyWith =
	(body: Buffer, trailers: OutgoingHttpHeaders = { "grpc-status": "0" }): Reply =>
	(stream) => {
		stream.respond(
			{ ":status": 200, "content-type": "application/grpc" },
			{ waitForTrailers: true },
		);
		stream.on("wantTrailers", () => stream.sendTrailers(trailers));
		stream.end(body);
	};

/** Answers with nothing but headers, as a server does for a call that failed at once. */
const replyHeaders =
	(headers: OutgoingHttpHeaders): Reply =>
	(stream) =>
		stream.respond({ ":status": 200, ...headers }, { endStream: true });

const SERVING = replyWith(framed([0x08, 1]));

/** Starts a gRPC server that answers every call the same, and keeps what it was asked. */
async function serve(reply: Reply) {
	const calls: { headers: IncomingHttpHeaders; body: Buffer }[] = [];
	const server = createHttp2Server();
	server.on("stream", async (stream: ServerHttp2Stream, headers) => {
		stream.on("error", () => {});
		const chunks: Buffer[] = [];
		for await (const chunk of stream) chunks.push(chunk);
		calls.push({ headers, body: Buffer.concat(chunks) });
		reply(stream);
	});
	return { target: await listen(server), calls, server };
}

/** What a call finds at a server that answers like this. */
async function ask(reply: Reply, overrides?: RollcallOptions) {
	const { target } = await serve(reply);
	return await setup(overrides).grpcHealth(target);
}

const failure = (kind: string, message: string) => ({ kind, message });

describe("a call", () => {
	test("is one of Health/Check that names rollcall and its version", async () => {
		const { target, calls } = await serve(SERVING);
		await setup().grpcHealth(target);
		assert.equal(calls.length, 1);
		const { headers } = calls[0] ?? {};
		assert.equal(headers?.[":method"], "POST");
		assert.equal(headers?.[":scheme"], "http");
		assert.equal(headers?.[":authority"], target);
		assert.equal(headers?.[":path"], "/grpc.health.v1.Health/Check");
		assert.equal(headers?.["content-type"], "application/grpc");
		assert.equal(headers?.te, "trailers");
		assert.equal(headers?.["user-agent"], `rollcall/${VERSION}`);
	});

	test("carries probe.userAgent when it is set", async () => {
		const { target, calls } = await serve(SERVING);
		await setup({ probe: { userAgent: "checker" } }).grpcHealth(target);
		assert.equal(calls[0]?.headers["user-agent"], "checker");
	});

	test("is about the whole server, or about the service it names", async () => {
		const { target, calls } = await serve(SERVING);
		const { grpcHealth } = setup();
		await grpcHealth(target);
		await grpcHealth(target, { service: "" });
		await grpcHealth(target, { service: "acme.Shop" });
		// from 128 bytes on the length takes two, and it counts bytes and not characters
		const long = `${"x".repeat(298)}é`;
		await grpcHealth(target, { service: long });
		assert.deepEqual(
			calls.map(({ body }) => body),
			[
				framed([]),
				framed([]),
				framed([0x0a, 9, ...Buffer.from("acme.Shop")]),
				framed([0x0a, 0xac, 0x02, ...Buffer.from(long)]),
			],
		);
	});

	test("tells how long it took by the injected clock", async () => {
		let time = 1_000;
		const { target } = await serve((stream) => {
			time += 340;
			SERVING(stream);
		});
		const { elapsedMs } = await setup({ now: () => time }).grpcHealth(target);
		assert.equal(elapsedMs, 340);
	});

	test("closes its connection when it has the answer", async () => {
		const { target, server } = await serve(SERVING);
		const closed = new Promise((resolve) =>
			server.once("session", (session) => session.once("close", resolve)),
		);
		await setup().grpcHealth(target);
		await closed;
	});
});

describe("an answer", () => {
	test("is one with any status", async () => {
		for (const [message, status] of [
			[[0x08, 1], "SERVING"],
			[[0x08, 2], "NOT_SERVING"],
			[[0x08, 3], "SERVICE_UNKNOWN"],
			[[0x08, 9], "status 9"],
			// a number that is 0 is left out
			[[], "UNKNOWN"],
			// a field that this version of the protocol does not have
			[[0x08, 1, 0x12, 1, 0x61], "SERVING"],
		] as const) {
			const answer = await ask(replyWith(framed([...message])));
			assert.equal(answer.ok, true);
			assert.equal(answer.status, status);
			assert.equal(answer.error, undefined);
		}
	});

	test("that is an error of gRPC has its code, and the reason", async () => {
		for (const [headers, message] of [
			[{ "grpc-status": "12" }, "UNIMPLEMENTED"],
			[
				{ "grpc-status": "5", "grpc-message": "no service %22acme%22" },
				'NOT_FOUND: no service "acme"',
			],
			[
				{ "grpc-status": "14", "grpc-message": "100% busy" },
				"UNAVAILABLE: 100% busy",
			],
			[{ "grpc-status": "99" }, "grpc-status 99"],
		] as const) {
			// in the first headers, and after a body
			for (const reply of [
				replyHeaders(headers),
				replyWith(framed([0x08, 1]), headers),
			]) {
				const answer = await ask(reply);
				assert.equal(answer.ok, false);
				assert.equal(answer.status, null);
				assert.deepEqual(answer.error, failure("other", message));
			}
		}
	});

	test("without a status of gRPC is none", async () => {
		for (const [reply, message] of [
			[replyHeaders({ ":status": 502 }), "no gRPC answer (HTTP 502)"],
			[replyHeaders({}), "no gRPC answer"],
			[replyWith(framed([0x08, 1]), {}), "no gRPC answer"],
			[(stream) => stream.close(2), "no gRPC answer"],
		] as [Reply, string][]) {
			assert.deepEqual((await ask(reply)).error, failure("other", message));
		}
	});

	test("of a server that speaks only HTTP/1 is none", async () => {
		const target = await listen(createHttpServer((_req, res) => res.end("ok")));
		const { error } = await setup().grpcHealth(target);
		assert.deepEqual(error, failure("other", "no gRPC answer"));
	});

	test("that is cut, compressed or missing is not taken for a status", async () => {
		for (const body of [
			Buffer.alloc(0),
			Buffer.from([0, 0, 0]),
			framed([0x08], 2),
			framed([0x08, 1], 2, 1),
		]) {
			assert.deepEqual(
				(await ask(replyWith(body))).error,
				failure("other", "the gRPC answer cannot be read"),
			);
		}
	});

	test("may be as long as probe.maxBodyBytes, and no longer", async () => {
		const reply = replyWith(framed([0x08, 1, 0x12, 1, 0x61]));
		const upTo = (maxBodyBytes: number) => ask(reply, { probe: { maxBodyBytes } });
		assert.equal((await upTo(10)).status, "SERVING");
		assert.deepEqual(
			(await upTo(9)).error,
			failure("too_large", "response larger than 9 bytes"),
		);
	});
});

describe("the address rule", () => {
	test("is asked before the connection", async () => {
		const { grpcHealth } = setup({
			lookup: async () => [HOST, "169.254.169.254"],
		});
		const { target, calls } = await serve(SERVING);
		const port = target.split(":")[1];
		for (const refused of ["169.254.169.254:80", `metadata.example:${port}`]) {
			const answer = await grpcHealth(refused);
			assert.equal(answer.ok, false);
			assert.deepEqual(
				answer.error,
				failure("refused_target", "address not allowed (link-local)"),
			);
		}
		assert.equal(calls.length, 0);
	});

	test("follows probe.targets", async () => {
		const { target, calls } = await serve(SERVING);
		const closed = setup({ probe: { targets: "public" } });
		assert.deepEqual(
			(await closed.grpcHealth(target)).error,
			failure("refused_target", "address not allowed (loopback)"),
		);
		assert.equal(calls.length, 0);
	});

	test("sees every address there is: the name is looked up once", async () => {
		const { target, calls } = await serve(SERVING);
		const port = target.split(":")[1];
		const { grpcHealth, looked } = setup();
		// a name that only this lookup knows, so nothing else can have found the server
		const answer = await grpcHealth(`Grpc.Shop.invalid:${port}`);
		assert.equal(answer.status, "SERVING");
		assert.deepEqual(looked, ["grpc.shop.invalid"]);
		assert.equal(calls[0]?.headers[":authority"], `grpc.shop.invalid:${port}`);
	});
});

describe("a connection that fails", () => {
	test("is a network error with its code", async () => {
		const server = createSocketServer();
		await new Promise<void>((resolve) => server.listen(0, HOST, resolve));
		const { port } = server.address() as AddressInfo;
		await new Promise((resolve) => server.close(resolve));
		const answer = await setup().grpcHealth(`${HOST}:${port}`);
		assert.equal(answer.ok, false);
		assert.deepEqual(
			answer.error,
			failure("network", "network error (ECONNREFUSED)"),
		);
	});

	test("is what a name without an address ends as", async () => {
		const { grpcHealth } = setup({ lookup: async () => [] });
		assert.deepEqual(
			(await grpcHealth("nowhere.example:50051")).error,
			failure("network", "network error (ENOTFOUND)"),
		);
	});

	test("is not even tried for a text that is no target", async () => {
		const { grpcHealth, looked } = setup();
		for (const text of ["", "shop.example", "http://shop.example:50051"]) {
			assert.deepEqual(
				(await grpcHealth(text)).error,
				failure("other", "the target is not a host and a port"),
			);
		}
		assert.deepEqual(looked, []);
	});
});

describe("the end of a call that hangs", () => {
	/** A server that takes a connection and says nothing, and what becomes of that one. */
	async function silent() {
		const connected = Promise.withResolvers<void>();
		const closed = Promise.withResolvers<void>();
		const server = createSocketServer((socket) => {
			socket.resume();
			socket.once("close", () => closed.resolve());
			connected.resolve();
		});
		const target = await listen(server);
		return { target, connected: connected.promise, closed: closed.promise };
	}

	test("is probe.timeoutSec, or what the call gives, and closes the connection", async () => {
		for (const [init, limitMs] of [
			[undefined, 4_000],
			[{ timeoutMs: 2_500 }, 2_500],
		] as const) {
			const { target, connected, closed } = await silent();
			const { timers, waiting } = handTimers();
			const { grpcHealth } = setup({ timers, probe: { timeoutSec: 4 } });
			const running = grpcHealth(target, init);
			await connected;
			const [limit] = waiting.values();
			assert.equal(limit?.ms, limitMs);
			limit?.fn();
			assert.deepEqual(
				(await running).error,
				failure("timeout", `timeout after ${limitMs / 1000} s`),
			);
			await closed;
			assert.equal(waiting.size, 0);
		}
	});

	test("comes for a lookup too, and nothing is connected to after it", async () => {
		const { target, calls } = await serve(SERVING);
		const { promise, resolve } = Promise.withResolvers<string[]>();
		const { timers, waiting } = handTimers();
		const { grpcHealth } = setup({ timers, lookup: () => promise });
		const running = grpcHealth(`shop.example:${target.split(":")[1]}`);
		for (const { fn } of waiting.values()) fn();
		assert.equal((await running).error?.kind, "timeout");
		resolve([HOST]);
		await new Promise(setImmediate);
		assert.equal(calls.length, 0);
	});

	test("comes with dispose, after which no call goes out", async () => {
		const { target, connected, closed } = await silent();
		const { grpcHealth, dispose, looked } = setup();
		const running = grpcHealth(target);
		await connected;
		await dispose();
		assert.deepEqual((await running).error, failure("other", "request failed"));
		await closed;

		const other = await serve(SERVING);
		const answer = await grpcHealth(other.target);
		assert.deepEqual(answer.error, failure("other", "request failed"));
		await new Promise(setImmediate);
		assert.equal(other.calls.length, 0);
		assert.deepEqual(looked, []);
	});
});

describe("parseTarget", () => {
	test("reads a host and a port", () => {
		for (const [text, host, port] of [
			["grpc.acme.example:50051", "grpc.acme.example", 50051],
			[" Grpc.Acme.example:443 ", "grpc.acme.example", 443],
			// the port that a URL would leave out
			["localhost:80", "localhost", 80],
			["10.0.0.5:1", "10.0.0.5", 1],
			["[::1]:65535", "::1", 65535],
			// as every notation of an address, so that the address rule sees through it
			["0xa9fea9fe:50051", "169.254.169.254", 50051],
		] as const) {
			const found = parseTarget(text);
			assert.deepEqual([found?.host, found?.port], [host, port], text);
		}
	});

	test("takes nothing else", () => {
		for (const text of [
			"",
			"grpc.acme.example",
			"grpc.acme.example:",
			":50051",
			"grpc.acme.example:0",
			"grpc.acme.example:65536",
			"grpc.acme.example:5005l",
			"grpc.acme.example:-1",
			"http://grpc.acme.example:50051",
			"grpc.acme.example/health:50051",
			"grpc.acme.example\\x:50051",
			"grpc.acme.example?x:50051",
			"bot:hunter2@grpc.acme.example:50051",
			"grpc acme:50051",
			"::1:50051",
		]) {
			assert.equal(parseTarget(text), null, text);
		}
	});
});

describe("targetOf", () => {
	test("is the host and the port that a URL names", () => {
		for (const [url, target] of [
			["https://grpc.acme.example:50051", "grpc.acme.example:50051"],
			["HTTP://grpc.acme.example:50051/up?x=a:1#b", "grpc.acme.example:50051"],
			// which the URL parser leaves out
			["https://grpc.acme.example:443/", "grpc.acme.example:443"],
			["http://[::1]:50051/", "[::1]:50051"],
			["https://bot:hunter2@grpc.acme.example:50051/", "grpc.acme.example:50051"],
		] as const) {
			assert.equal(targetOf(url), target, url);
		}
	});

	test("is nothing without a port, or without a URL", () => {
		for (const url of [
			null,
			"",
			"https://grpc.acme.example",
			"https://grpc.acme.example/a:50051",
			"https://bot:50051@grpc.acme.example/",
			"grpc.acme.example:50051",
		]) {
			assert.equal(targetOf(url), null, String(url));
		}
	});
});
