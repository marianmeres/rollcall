import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseUrl, urlKey } from "../src/url.ts";

describe("urlKey", () => {
	const same = (a: string, b: string) => assert.equal(urlKey(a), urlKey(b));
	const differ = (a: string, b: string) => assert.notEqual(urlKey(a), urlKey(b));

	test("is the origin and the path", () => {
		assert.equal(
			urlKey("https://api.example.com:8443/v1"),
			"https://api.example.com:8443/v1",
		);
		assert.equal(urlKey("https://api.example.com"), "https://api.example.com");
	});

	test("ignores the case of the origin and keeps that of the path", () => {
		same("HTTPS://API.Example.com/v1", "https://api.example.com/v1");
		differ("https://api.example.com/V1", "https://api.example.com/v1");
	});

	test("ignores a trailing slash, the default port, the query and the fragment", () => {
		same("https://example.com/", "https://example.com");
		same("https://example.com/app/", "https://example.com/app");
		same("https://example.com:443/app", "https://example.com/app");
		same("http://example.com:80", "http://example.com");
		same("https://example.com/app/?a=1#top", "https://example.com/app");
	});

	test("tells apart another scheme, host, port and path", () => {
		differ("http://example.com", "https://example.com");
		differ("https://a.example.com", "https://b.example.com");
		differ("https://example.com:8443", "https://example.com");
		differ("https://example.com/a", "https://example.com/b");
	});

	test("a text that is no http or https URL is its own key", () => {
		for (const text of ["shop-api", "", "db://Host:5432/shop/", "//example.com"]) {
			assert.equal(urlKey(text), text);
		}
	});
});

test("parseUrl gives the URL only for a listed scheme", () => {
	assert.equal(parseUrl("https://example.com/a", ["https:"])?.pathname, "/a");
	assert.equal(parseUrl("http://example.com", ["https:"]), null);
	assert.equal(parseUrl("javascript:alert(1)", ["http:", "https:"]), null);
	assert.equal(parseUrl("example.com", ["http:", "https:"]), null);
});
