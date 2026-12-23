import assert from "node:assert/strict";
import { describe, type TestContext, test } from "node:test";
import { type RollcallOptions, resolveOptions } from "../src/options.ts";
import { createProbe } from "../src/probe/fetch.ts";
import { VERSION } from "../src/version.ts";

const URL_A = "https://shop.example/health";

/** What each name resolves to. Any other name has no address. */
const HOSTS: Record<string, string[]> = {
	"shop.example": ["93.184.216.34"],
	"www.shop.example": ["93.184.216.35"],
	"metadata.example": ["169.254.169.254"],
	"intranet.example": ["10.0.0.5"],
};

type Answer = (url: string, init: RequestInit) => Response | Promise<Response>;

function setup(answer: Answer, overrides: RollcallOptions = {}) {
	const calls: { url: string; init: RequestInit }[] = [];
	const options = resolveOptions({
		now: () => 0,
		lookup: async (host) => {
			const found = HOSTS[host];
			if (found) return found;
			throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
				code: "ENOTFOUND",
			});
		},
		fetch: async (input, init = {}) => {
			calls.push({ url: String(input), init });
			return await answer(String(input), init);
		},
		...overrides,
	});
	return { ...createProbe(options), calls, urls: () => calls.map((c) => c.url) };
}

const redirect = (location: string, status = 302) =>
	new Response(null, { status, headers: { location } });

/** What the platform's `fetch` throws when a connection fails. */
const fetchFailed = (reason: Error) => new TypeError("fetch failed", { cause: reason });

describe("a response", () => {
	for (const status of [200, 503]) {
		test(`with status ${status} is one, and carries its body`, async () => {
			const { probe, urls } = setup(
				() => new Response("the body", { status, headers: { "x-a": "b" } }),
			);
			const res = await probe(URL_A);
			assert.equal(res.ok, true);
			assert.equal(res.status, status);
			assert.equal(res.error, undefined);
			assert.equal(res.headers?.get("x-a"), "b");
			assert.equal(res.finalUrl, URL_A);
			assert.deepEqual(res.redirects, []);
			assert.equal(await res.text(), "the body");
			// a 503 is not asked again either
			assert.deepEqual(urls(), [URL_A]);
		});
	}

	test("without a body has an empty text", async () => {
		for (const status of [204, 304]) {
			const { probe } = setup(() => new Response(null, { status }));
			const res = await probe(URL_A);
			assert.equal(res.status, status);
			assert.equal(await res.text(), "");
		}
	});

	test("may have any content type", async () => {
		const { probe } = setup(
			() => new Response("PNG", { headers: { "content-type": "image/png" } }),
		);
		const res = await probe(URL_A);
		assert.equal(res.error, undefined);
		assert.equal(res.status, 200);
		assert.equal(await res.text(), "PNG");
	});

	test("tells how long it took by the injected clock", async () => {
		let time = 1_000;
		const answers: Answer[] = [
			() => new Response("ok"),
			() => {
				throw fetchFailed(new Error("bad port"));
			},
		];
		for (const answer of answers) {
			const { probe } = setup(
				(url, init) => {
					time += 340;
					return answer(url, init);
				},
				{ now: () => time },
			);
			assert.equal((await probe(URL_A)).elapsedMs, 340);
		}
	});
});

describe("a request", () => {
	test("is a GET that names rollcall and its version", async () => {
		const { probe, calls } = setup(() => new Response("ok"));
		await probe(URL_A);
		const init = calls[0]?.init;
		assert.equal(init?.method, "GET");
		assert.equal(new Headers(init?.headers).get("user-agent"), `rollcall/${VERSION}`);
	});

	test("carries probe.userAgent when it is set", async () => {
		const { probe, calls } = setup(() => new Response("ok"), {
			probe: { userAgent: "checker" },
		});
		await probe(URL_A);
		assert.equal(new Headers(calls[0]?.init.headers).get("user-agent"), "checker");
	});

	test("is not sent after dispose", async () => {
		const { probe, dispose, calls } = setup(() => new Response("ok"));
		await dispose();
		const res = await probe(URL_A);
		assert.equal(res.ok, false);
		assert.equal(res.error?.kind, "other");
		assert.equal(calls.length, 0);
	});
});

describe("the address rule", () => {
	test("is asked before the first request", async () => {
		const { probe, calls } = setup(() => new Response("ok"));
		for (const url of ["http://169.254.169.254/", "http://metadata.example/"]) {
			const res = await probe(url);
			assert.equal(res.ok, false);
			assert.equal(res.status, null);
			assert.deepEqual(res.error, {
				kind: "refused_target",
				message: "address not allowed (link-local)",
			});
		}
		assert.equal((await probe("ftp://shop.example/")).error?.kind, "refused_target");
		assert.equal(calls.length, 0);
	});

	test("is asked again at every redirect", async () => {
		for (const bad of [
			"http://169.254.169.254/latest/meta-data/",
			"http://metadata.example/",
		]) {
			const { probe, urls } = setup((url) =>
				redirect(url === URL_A ? "https://www.shop.example/" : bad),
			);
			const res = await probe(URL_A);
			assert.deepEqual(res.error, {
				kind: "refused_target",
				message: "address not allowed (link-local)",
			});
			// both hops before it went out, and the refused one did not
			assert.deepEqual(urls(), [URL_A, "https://www.shop.example/"]);
		}
	});

	test("follows probe.targets", async () => {
		const answer = () => new Response("ok");
		const open = setup(answer);
		const closed = setup(answer, { probe: { targets: "public" } });
		for (const [url, found] of [
			["http://127.0.0.1:3000/", "loopback"],
			["http://intranet.example/", "private"],
		] as const) {
			assert.equal((await open.probe(url)).status, 200);
			assert.deepEqual((await closed.probe(url)).error, {
				kind: "refused_target",
				message: `address not allowed (${found})`,
			});
		}
		assert.equal((await closed.probe(URL_A)).status, 200);
	});
});

describe("redirects", () => {
	test("are followed and listed", async () => {
		const { probe } = setup((url) =>
			url === URL_A ? redirect("https://www.shop.example/") : new Response("ok"),
		);
		const res = await probe(URL_A);
		assert.equal(res.status, 200);
		assert.equal(res.finalUrl, "https://www.shop.example/");
		assert.deepEqual(res.redirects, [URL_A]);
	});

	test("end as too_many_redirects, in a loop and in a long chain", async () => {
		let n = 0;
		const answers: Answer[] = [
			() => redirect(URL_A),
			() => redirect(`https://shop.example/${n++}`),
		];
		for (const answer of answers) {
			const { probe } = setup(answer);
			assert.deepEqual((await probe(URL_A)).error, {
				kind: "too_many_redirects",
				message: "too many redirects",
			});
		}
	});
});

describe("the time limit", () => {
	// The library's timer is the global one, so the test moves that.
	async function endsAt(
		t: TestContext,
		limitMs: number,
		start: (hang: () => Promise<never>) => ReturnType<typeof setup>,
		init?: { timeoutMs: number },
	): Promise<void> {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const { promise: hanging, resolve: hangs } = Promise.withResolvers<void>();
		const { probe } = start(() => {
			hangs();
			return new Promise<never>(() => {});
		});

		let ended = false;
		const result = probe(URL_A, init).finally(() => {
			ended = true;
		});
		await hanging;
		t.mock.timers.tick(limitMs - 1);
		await new Promise(setImmediate);
		assert.equal(ended, false);
		t.mock.timers.tick(1);

		const res = await result;
		assert.equal(res.ok, false);
		assert.equal(res.status, null);
		assert.deepEqual(res.error, {
			kind: "timeout",
			message: `timeout after ${limitMs / 1000} s`,
		});
	}

	test("ends a request that hangs", async (t) => {
		await endsAt(t, 10_000, (hang) => setup(hang));
	});

	test("is probe.timeoutSec, or what the call gives", async (t) => {
		const probe = { timeoutSec: 4 };
		await endsAt(t, 4_000, (hang) => setup(hang, { probe }));
		t.mock.timers.reset();
		await endsAt(t, 2_500, (hang) => setup(hang, { probe }), { timeoutMs: 2_500 });
	});

	test("ends a lookup that hangs", async (t) => {
		await endsAt(t, 10_000, (hang) =>
			setup(() => assert.fail("no request goes out"), { lookup: hang }),
		);
	});

	test("ends a body that stops arriving", async (t) => {
		await endsAt(t, 10_000, (hang) =>
			setup((_url, init) => {
				// like the platform's, the body fails when the request is aborted
				const body = new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode("half"));
						init.signal?.addEventListener("abort", () =>
							controller.error(init.signal?.reason),
						);
					},
					pull: () => hang(),
				});
				return new Response(body);
			}),
		);
	});
});

describe("the size limit", () => {
	const body = "x".repeat(11);
	const probeOptions = { probe: { maxBodyBytes: 10 } };

	test("ends a longer body as too_large, announced or not", async () => {
		const headers: Record<string, string>[] = [{}, { "content-length": "11" }];
		for (const init of headers) {
			const { probe, calls } = setup(
				() => new Response(body, { headers: init }),
				probeOptions,
			);
			const res = await probe(URL_A);
			assert.equal(res.ok, false);
			assert.deepEqual(res.error, {
				kind: "too_large",
				message: "response larger than 10 bytes",
			});
			assert.equal(await res.text(), "");
			assert.equal(calls.length, 1);
		}
	});

	test("lets a body of exactly that size through", async () => {
		const { probe } = setup(() => new Response(body.slice(1)), probeOptions);
		assert.equal(await (await probe(URL_A)).text(), body.slice(1));
	});
});

describe("a failed connection", () => {
	const failing = (error: Error) =>
		setup(() => {
			throw error;
		});

	test("is a network error with its code, and is not tried again", async () => {
		const refused = Object.assign(
			new Error("connect ECONNREFUSED 93.184.216.34:443"),
			{
				code: "ECONNREFUSED",
			},
		);
		const { probe, calls } = failing(fetchFailed(refused));
		assert.deepEqual((await probe(URL_A)).error, {
			kind: "network",
			message: "network error (ECONNREFUSED)",
		});
		assert.equal(calls.length, 1);
	});

	test("names the reason when that has no code", async () => {
		const { probe } = failing(fetchFailed(new Error("bad port")));
		assert.equal((await probe(URL_A)).error?.message, "network error (bad port)");
	});

	test("is what a name without an address ends as", async () => {
		const { probe, calls } = setup(() => new Response("ok"));
		assert.deepEqual((await probe("https://nowhere.example/")).error, {
			kind: "network",
			message: "network error (ENOTFOUND)",
		});
		assert.equal(calls.length, 0);
	});

	test("never shows a password from the URL", async () => {
		// the real fetch refuses this before it connects, and quotes the URL
		const { probe } = setup((url) => fetch(url));
		const res = await probe("https://bot:hunter2@shop.example/");
		assert.deepEqual(res.error, { kind: "network", message: "network error" });
	});

	test("also covers a text that is no URL", async () => {
		const { probe, calls } = setup(() => new Response("ok"));
		for (const text of ["", "shop", "http://"]) {
			assert.equal((await probe(text)).ok, false, text);
		}
		assert.equal(calls.length, 0);
	});
});
