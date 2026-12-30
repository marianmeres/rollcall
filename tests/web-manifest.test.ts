// What makes the web UI an app that can be installed: the manifest, and the icons in it, which
// are files of the client.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import type { RollcallOptions } from "../src/options.ts";
import { webManifest } from "../src/web-manifest.ts";
import { type CallInit, type CallResult, makeApp, ORIGIN, PEOPLE } from "./helpers.ts";

const CLIENT = join(import.meta.dirname, "../client");

async function manifestOf(
	options: RollcallOptions = {},
	init: CallInit = {},
): Promise<CallResult> {
	const t = await makeApp({ ...PEOPLE, ...options });
	try {
		return await t.call("GET", "/manifest.json", init);
	} finally {
		await t.rollcall.close();
	}
}

/** What a PNG says of itself: its first chunk has the size, and whether it has an alpha. */
function pngOf(file: string) {
	const bytes = readFileSync(join(CLIENT, "public", file));
	assert.equal(bytes.toString("latin1", 1, 4), "PNG", file);
	const size = `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`;
	return { size, isOpaque: bytes.readUInt8(25) === 2 };
}

describe("GET /manifest.json", () => {
	test("has the instance's name, for anyone", async () => {
		const { status, headers, text } = await manifestOf({ instanceName: 'Ž "ops"' });
		assert.equal(status, 200);
		assert.equal(headers.get("content-type"), "application/manifest+json");
		const manifest = JSON.parse(text);
		assert.equal(manifest.name, 'Ž "ops"');
		assert.equal(manifest.display, "standalone");
	});

	test("is asked for again, and sent when the name has changed", async () => {
		const etag = (await manifestOf()).headers.get("etag") ?? "";
		const held = { headers: { "if-none-match": etag } };
		const same = await manifestOf({}, held);
		assert.deepEqual([same.status, same.text], [304, ""]);
		assert.equal(same.headers.get("cache-control"), "no-cache");
		assert.equal((await manifestOf({ instanceName: "other" }, held)).status, 200);
	});

	test("keeps the app below the mount path, and apart from another on the host", async () => {
		const { status, text } = await manifestOf({ mountPath: "/tools" });
		assert.equal(status, 200);
		const { id, start_url, scope, icons } = JSON.parse(text);
		const addressOf = (link: string) =>
			new URL(link, `${ORIGIN}/tools/manifest.json`).href;
		assert.equal(addressOf(start_url), `${ORIGIN}/tools/`);
		assert.equal(addressOf(scope), `${ORIGIN}/tools/`);
		assert.equal(addressOf(icons[0].src), `${ORIGIN}/tools/icon-192.png`);
		// it would be read as from the root of the host
		assert.equal(id, undefined);
	});
});

describe("the icons", () => {
	const { icons } = webManifest("rollcall");

	for (const { src, sizes, type, purpose } of icons) {
		test(`${src} is there, and is what the manifest says`, () => {
			const { size, isOpaque } = pngOf(src);
			assert.deepEqual([size, type], [sizes, "image/png"]);
			// what is cut into a shape has no corners of its own
			assert.equal(isOpaque, purpose === "maskable");
		});
	}

	test("the one for an iPhone, which makes what is transparent black", () => {
		assert.deepEqual(pngOf("apple-touch-icon.png"), {
			size: "180x180",
			isOpaque: true,
		});
	});
});
