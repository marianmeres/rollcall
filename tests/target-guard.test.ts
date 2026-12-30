import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type AddressClass,
	assertTargetAllowed,
	classifyAddress,
	resolveAllowed,
	TargetRefusedError,
	type TargetRule,
} from "../src/probe/target-guard.ts";

/** Addresses of every class. The first and the last of a range stand for the range. */
const ADDRESSES: Record<AddressClass, string[]> = {
	public: [
		"93.184.216.34",
		"2606:2800:220:1::1",
		// next to a range, and outside it
		"9.255.255.255",
		"11.0.0.0",
		"100.63.255.255",
		"100.128.0.0",
		"126.255.255.255",
		"128.0.0.0",
		"169.253.255.255",
		"169.255.0.0",
		"172.15.255.255",
		"172.32.0.0",
		"192.167.255.255",
		"192.169.0.0",
		"223.255.255.255",
		"fec0::1",
	],
	loopback: ["127.0.0.1", "127.0.0.0", "127.255.255.255", "::1", "0:0:0:0:0:0:0:1"],
	private: [
		"10.0.0.0",
		"10.255.255.255",
		"172.16.0.0",
		"172.31.255.255",
		"192.168.0.0",
		"192.168.255.255",
		"100.64.0.0",
		"100.127.255.255",
		"fc00::1",
		"fdff:ffff::1",
	],
	"link-local": [
		"169.254.0.0",
		"169.254.169.254",
		"169.254.255.255",
		"fe80::1",
		"febf::1",
		"fe80::1%eth0",
	],
	"other-internal": [
		"0.0.0.0",
		"::",
		"224.0.0.1",
		"239.255.255.255",
		"255.255.255.255",
		"ff02::1",
	],
};

const CLASSES = Object.keys(ADDRESSES) as AddressClass[];

/** Which classes pass in each mode. */
const ALLOWED: Record<TargetRule["targets"], AddressClass[]> = {
	any: ["public", "loopback", "private"],
	public: ["public"],
};

const MODES = Object.keys(ALLOWED) as TargetRule["targets"][];

const noLookup: TargetRule["lookup"] = async (host) => {
	throw new Error(`looked up ${host}`);
};

const urlOf = (ip: string) => (ip.includes(":") ? `http://[${ip}]/` : `http://${ip}/`);

const refusedAs = (found: AddressClass) => (error: unknown) => {
	assert.ok(error instanceof TargetRefusedError);
	assert.equal(error.message, `address not allowed (${found})`);
	return true;
};

describe("classifyAddress", () => {
	for (const expected of CLASSES) {
		test(expected, () => {
			for (const ip of ADDRESSES[expected]) {
				assert.equal(classifyAddress(ip), expected, ip);
			}
		});
	}

	test("an IPv4 address inside an IPv6 one counts as the IPv4 address", () => {
		for (const expected of CLASSES) {
			for (const ip of ADDRESSES[expected].filter((ip) => !ip.includes(":"))) {
				for (const prefix of ["::ffff:", "64:ff9b::"]) {
					assert.equal(classifyAddress(prefix + ip), expected, prefix + ip);
				}
			}
		}
		assert.equal(classifyAddress("::169.254.169.254"), "link-local");
		// the same address in the other notation
		assert.equal(classifyAddress("::ffff:a9fe:a9fe"), "link-local");
		assert.equal(classifyAddress("0:0:0:0:0:FFFF:7F00:1"), "loopback");
	});

	test("a text that is no address is not public", () => {
		for (const text of ["", "example.com", "1.2.3", "[::1]"]) {
			assert.equal(classifyAddress(text), "other-internal", text);
		}
	});
});

describe("assertTargetAllowed", () => {
	for (const targets of MODES) {
		for (const found of CLASSES) {
			const allowed = ALLOWED[targets].includes(found);
			const verb = allowed ? "passes" : "is refused";

			test(`targets "${targets}": ${found}, as an address, ${verb}`, async () => {
				// a URL cannot hold a zone
				for (const ip of ADDRESSES[found].filter((ip) => !ip.includes("%"))) {
					const check = assertTargetAllowed(urlOf(ip), {
						targets,
						lookup: noLookup,
					});
					if (allowed) await check;
					else await assert.rejects(check, refusedAs(found), ip);
				}
			});

			test(`targets "${targets}": ${found}, behind a name, ${verb}`, async () => {
				for (const ip of ADDRESSES[found]) {
					const asked: string[] = [];
					const check = assertTargetAllowed("https://Shop.example:8443/x?y=1", {
						targets,
						lookup: async (host) => {
							asked.push(host);
							return [ip];
						},
					});
					if (allowed) await check;
					else await assert.rejects(check, refusedAs(found), ip);
					assert.deepEqual(asked, ["shop.example"]);
				}
			});

			if (allowed) continue;
			test(`targets "${targets}": ${found}, among public addresses, is refused`, async () => {
				for (const ip of ADDRESSES[found]) {
					const check = assertTargetAllowed("https://shop.example/", {
						targets,
						lookup: async () => ["93.184.216.34", ip, "2606:2800:220:1::1"],
					});
					await assert.rejects(check, refusedAs(found), ip);
				}
			});
		}

		test(`targets "${targets}": the IPv4-in-IPv6 form does not get around the rule`, async () => {
			for (const ip of ["::ffff:169.254.169.254", "::ffff:a9fe:a9fe"]) {
				await assert.rejects(
					assertTargetAllowed(urlOf(ip), { targets, lookup: noLookup }),
					refusedAs("link-local"),
				);
				await assert.rejects(
					assertTargetAllowed("http://shop.example/", {
						targets,
						lookup: async () => [ip],
					}),
					refusedAs("link-local"),
				);
			}
		});

		test(`targets "${targets}": other notations of an IPv4 address are seen through`, async () => {
			for (const host of [
				"2852039166",
				"0xa9fea9fe",
				"0251.0376.0251.0376",
				"169.254.43518",
				"169.254.169.254.",
			]) {
				await assert.rejects(
					assertTargetAllowed(`http://${host}/`, { targets, lookup: noLookup }),
					refusedAs("link-local"),
					host,
				);
			}
		});

		test(`targets "${targets}": only http and https pass`, async () => {
			for (const url of [
				"ftp://93.184.216.34/",
				"file:///etc/passwd",
				"data:text/plain,ok",
				"ws://93.184.216.34/",
				"93.184.216.34",
				"",
			]) {
				await assert.rejects(
					assertTargetAllowed(url, { targets, lookup: noLookup }),
					(error: unknown) => {
						assert.ok(error instanceof TargetRefusedError, url);
						assert.equal(error.message, "only http and https can be checked");
						return true;
					},
				);
			}
		});
	}

	test("a name that has no address does not pass, and that is no refusal", async () => {
		const failed = Object.assign(new Error("not found"), { code: "ENOTFOUND" });
		const lookups: TargetRule["lookup"][] = [
			async () => [],
			async () => {
				throw failed;
			},
		];
		for (const lookup of lookups) {
			await assert.rejects(
				assertTargetAllowed("http://nowhere.example/", {
					targets: "any",
					lookup,
				}),
				(error: unknown) => {
					assert.ok(!(error instanceof TargetRefusedError));
					assert.equal((error as { code?: string }).code, "ENOTFOUND");
					return true;
				},
			);
		}
	});
});

describe("resolveAllowed", () => {
	test("gives every address of a name, or the address itself", async () => {
		const both = ["93.184.216.34", "2606:2800:220:1::1"];
		const lookup = async () => both;
		assert.deepEqual(
			await resolveAllowed("shop.example", { targets: "public", lookup }),
			both,
		);
		for (const ip of both) {
			const rule = { targets: "public", lookup: noLookup } as const;
			assert.deepEqual(await resolveAllowed(ip, rule), [ip]);
		}
	});
});
