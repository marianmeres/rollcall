import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseHash, withQuery } from "../client/src/lib/routes.ts";

describe("parseHash", () => {
	const at = (hash: string) => {
		const { screen, id } = parseHash(hash);
		return id === null ? screen : [screen, id];
	};

	test("knows the address of every screen", () => {
		assert.equal(at("#/"), "overview");
		assert.equal(at("#/add"), "add");
		assert.deepEqual(at("#/endpoints/acme-web"), ["endpoint", "acme-web"]);
		assert.deepEqual(at("#/dependencies/acme-web"), ["dependencies", "acme-web"]);
		assert.equal(at("#/dependencies"), "dependencies");
		assert.equal(at("#/freezes"), "freezes");
		assert.equal(at("#/log"), "log");
		assert.equal(at("#/agents"), "agents");
		assert.equal(at("#/transfer"), "transfer");
		assert.equal(at("#/settings"), "settings");
	});

	test("without a hash it is the overview", () => {
		assert.equal(at(""), "overview");
		assert.equal(at("#"), "overview");
		assert.equal(at("#?tag=demo"), "overview");
	});

	test("any other address is unknown", () => {
		assert.equal(at("#/nowhere"), "unknown");
		assert.equal(at("#/endpoints"), "unknown");
		assert.equal(at("#/endpoints/a/b"), "unknown");
	});

	test("reads the query, decoded, and leaves it out of the id", () => {
		assert.deepEqual(parseHash("#/log?actor=jana&q=a%20b%3Fc"), {
			screen: "log",
			id: null,
			query: { actor: "jana", q: "a b?c" },
		});
		assert.deepEqual(parseHash("#/endpoints/acme-web?tab=log"), {
			screen: "endpoint",
			id: "acme-web",
			query: { tab: "log" },
		});
		assert.deepEqual(parseHash("#/log").query, {});
	});
});

describe("withQuery", () => {
	test("replaces the query and keeps the screen", () => {
		assert.equal(withQuery("#/log", { actor: "jana" }), "#/log?actor=jana");
		assert.equal(withQuery("#/log?actor=jana&q=x", { q: "y" }), "#/log?q=y");
		assert.equal(withQuery("", { q: "y" }), "#/?q=y");
	});

	test("leaves out what is empty", () => {
		assert.equal(withQuery("#/?q=x", { q: "", sort: "" }), "#/");
		assert.equal(withQuery("#/?q=x", {}), "#/");
	});

	test("parseHash reads back any text, with its spaces", () => {
		const q = ' tag:"a & b" 100%? #1+2 ';
		assert.deepEqual(parseHash(withQuery("#/", { q })).query, { q });
	});
});
