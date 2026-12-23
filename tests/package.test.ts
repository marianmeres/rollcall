// What the manifests promise to whoever installs the package. That the packed one works is
// shown by `pnpm run smoke:npm`, which needs the registry and so is not among the tests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import * as index from "../src/index.ts";
import * as kit from "../src/kit.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const pkg = JSON.parse(read("package.json"));
const client = JSON.parse(read("client/package.json"));

describe("the package", () => {
	test("is public, under the MIT licence, which is in the repository", () => {
		assert.equal(pkg.publishConfig.access, "public");
		assert.notEqual(pkg.private, true);
		assert.equal(pkg.license, "MIT");
		assert.match(read("LICENSE"), /^MIT License\n/);
	});

	test("ships the build and the documents, and nothing else", () => {
		assert.deepEqual(pkg.files, ["dist", "docs"]);
	});

	test("has two entries, and no command", () => {
		assert.deepEqual(pkg.exports, {
			".": { types: "./dist/index.d.ts", default: "./dist/index.js" },
			"./kit": { types: "./dist/kit.d.ts", default: "./dist/kit.js" },
		});
		assert.equal(pkg.bin, undefined);
	});

	// Types leave nothing at runtime, so they are not in these lists. A new name is a promise
	// to keep, so it is added here on purpose.
	test("the entries export exactly these names", () => {
		assert.deepEqual(Object.keys(index), [
			"ConfigError",
			"createRollcall",
			"startServer",
		]);
		assert.deepEqual(Object.keys(kit), [
			"createReporter",
			"healthBody",
			"healthResponse",
		]);
	});

	test("needs the Node that the SQL toolkit needs", () => {
		const toolkit = JSON.parse(read("node_modules/@marianmeres/sqlkit/package.json"));
		assert.equal(pkg.engines.node, "^24.20.0 || >=26.6.0");
		assert.equal(pkg.engines.node, toolkit.engines.node);
	});
});

describe("the client", () => {
	test("is private: it is published only as a part of the build", () => {
		assert.equal(client.private, true);
	});

	test("has the version of the package, which `pnpm run version:sync` gives it", () => {
		assert.equal(client.version, pkg.version);
	});

	test("has no runtime dependencies, because the build bundles them", () => {
		assert.equal(client.dependencies, undefined);
	});
});
