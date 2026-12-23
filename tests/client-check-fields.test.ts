import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	type CheckForm,
	draftOf,
	findingsOf,
	formOf,
	isTypedAsJson,
	type SettingValue,
} from "../client/src/lib/check-fields.ts";
import type { AdaptersAnswer, AppliedCheck } from "../client/src/lib/types.ts";
import { type NewCheck, validateCheck } from "../src/db/checks.ts";
import { type CheckAdapter, resolveOptions } from "../src/options.ts";
import { describeAdapters, resolveAdapters } from "../src/probe/adapters.ts";

const run = async () => ({ ok: true });

const CUSTOM: Record<string, CheckAdapter> = {
	port: {
		fields: [
			{ key: "port", label: "Port", type: "number" },
			{ key: "tls", label: "With TLS", type: "boolean" },
			{ key: "strict", label: "Strict", type: "boolean", required: true },
			{ key: "url", label: "Proxy", type: "text" },
			// not the one of `http`, which is a list
			{ key: "expectStatus", label: "Status", type: "text" },
		],
		run,
	},
	plain: { run },
};

const options = resolveOptions({ adapters: CUSTOM });

const DEFAULTS = { intervalSec: 90, timeoutSec: 12, downAfter: 4 };

const KNOWN: AdaptersAnswer = {
	items: describeAdapters(resolveAdapters(options)),
	defaults: DEFAULTS,
	targets: "any",
};

/** A check as the API shows it. */
const check = (
	adapter: string,
	settings: AppliedCheck["settings"] = {},
	timings: Partial<AppliedCheck> = {},
): AppliedCheck => ({ adapter, settings, ...DEFAULTS, ...timings });

const NO_TIMINGS = { intervalSec: null, timeoutSec: null, downAfter: null };

/** What is sent when the form of `stored` was changed by `change`. The API has to take it. */
function sent(
	stored: AppliedCheck | null,
	change: (form: CheckForm) => void = () => {},
): NewCheck {
	const form = formOf(KNOWN, stored);
	change(form);
	const { check, problem } = draftOf(KNOWN, form, stored);
	assert.equal(problem, null);
	validateCheck(options, check);
	return check;
}

/** Why nothing can be sent. */
function problemWith(
	stored: AppliedCheck | null,
	change: (form: CheckForm) => void = () => {},
): string | null {
	const form = formOf(KNOWN, stored);
	change(form);
	return draftOf(KNOWN, form, stored).problem;
}

/** The settings of a new check with these values typed. */
const typed = (adapter: string, values: Record<string, SettingValue>) =>
	sent(null, (form) => {
		form.adapter = adapter;
		Object.assign(form.values, values);
	}).settings;

describe("a new check", () => {
	test("starts as a plain one of the first adapter", () => {
		assert.deepEqual(sent(null), { adapter: "http", settings: {}, ...NO_TIMINGS });
	});

	test("has what was typed, by the type of the field", () => {
		assert.deepEqual(
			typed("json", {
				"text url": "https://acme.example/health",
				"boolean contract": true,
				"map read": [
					{ key: "region", value: "meta.region" },
					{ key: "", value: "" },
				],
			}),
			{
				url: "https://acme.example/health",
				contract: true,
				read: { region: "meta.region" },
			},
		);
		assert.deepEqual(typed("http", { "list expectStatus": ["401", "403", "401"] }), {
			expectStatus: ["401", "403"],
		});
		assert.deepEqual(typed("port", { "number port": "5432" }), {
			port: 5432,
			strict: false,
		});
	});

	test("says nothing of what is empty", () => {
		assert.deepEqual(
			typed("json", { "text url": "  ", "text path": "", "map read": [] }),
			{},
		);
	});

	test("keeps a URL when another adapter is chosen, but nothing of another type", () => {
		const values = { "text url": "https://a.example", "list expectStatus": ["401"] };
		assert.deepEqual(typed("html", { ...values, "text contains": "ok" }), {
			url: "https://a.example",
			contains: "ok",
		});
		assert.deepEqual(typed("port", values), {
			url: "https://a.example",
			strict: false,
		});
	});
});

describe("a check that is there", () => {
	const STORED: AppliedCheck[] = [
		check("http", { expectStatus: [401, "403"], url: "https://acme.example" }),
		check("json", { path: "db status", equals: " ok ", contract: false }),
		check("json", { read: { "2": "a", region: " b " } }),
		check("html", { contains: "All  systems" }),
		check("port", { strict: true, tls: false, port: 0 }),
		check("plain", { any: { thing: [1, null] } }),
	];

	for (const stored of STORED) {
		const { adapter, settings } = stored;
		test(`stays as it is: ${adapter} ${JSON.stringify(settings)}`, () => {
			const again = sent(stored);
			assert.deepEqual(again, { adapter, settings, ...NO_TIMINGS });
			// the log compares the text
			assert.equal(JSON.stringify(again.settings), JSON.stringify(settings));
		});
	}

	test("keeps a number of a list when an entry is added", () => {
		const { settings } = sent(check("http", { expectStatus: [401] }), (form) => {
			(form.values["list expectStatus"] as string[]).push("403");
		});
		assert.deepEqual(settings, { expectStatus: [401, "403"] });
	});

	test("says no where it said yes", () => {
		const { settings } = sent(check("json", { contract: true }), (form) => {
			form.values["boolean contract"] = false;
		});
		assert.deepEqual(settings, { contract: false });
	});

	test("loses its settings with its adapter", () => {
		const stored = check("json", { contract: true, url: "https://acme.example" });
		const { settings } = sent(stored, (form) => {
			form.adapter = "http";
		});
		assert.deepEqual(settings, { url: "https://acme.example" });
	});

	test("with an adapter that is gone needs another one", () => {
		const stored = check("gone", { a: 1 });
		assert.equal(formOf(KNOWN, stored).adapter, undefined);
		assert.equal(problemWith(stored), "Choose an adapter. There is no gone any more");
		const { adapter } = sent(stored, (form) => {
			form.adapter = "http";
		});
		assert.equal(adapter, "http");
	});
});

describe("timings", () => {
	test("that are the default follow it", () => {
		const stored = check("http", {}, { intervalSec: 30 });
		assert.deepEqual(formOf(KNOWN, stored).timings, {
			intervalSec: "30",
			timeoutSec: "",
			downAfter: "",
		});
		assert.deepEqual(sent(stored), {
			adapter: "http",
			settings: {},
			...NO_TIMINGS,
			intervalSec: 30,
		});
	});

	test("are numbers, and what is none is left to the API to refuse", () => {
		const form = formOf(KNOWN, null);
		form.timings = { intervalSec: " 30 ", timeoutSec: "2.5", downAfter: "often" };
		assert.deepEqual(draftOf(KNOWN, form, null).check, {
			adapter: "http",
			settings: {},
			intervalSec: 30,
			timeoutSec: 2.5,
			downAfter: "often",
		});
	});
});

describe("settings as JSON", () => {
	const adapter = (name: string) => {
		const found = KNOWN.items.find((item) => item.name === name);
		assert.ok(found);
		return found;
	};

	test("are for an adapter that describes no fields", () => {
		assert.equal(isTypedAsJson(adapter("plain"), null), true);
		assert.equal(isTypedAsJson(adapter("port"), null), false);
	});

	test("are for a check with more than the fields show", () => {
		for (const [settings, expected] of [
			[{ port: 1, tls: true }, false],
			[{ port: "1" }, true],
			[{ other: 1 }, true],
			[{ url: null }, true],
		] as const) {
			const stored = check("port", settings);
			assert.equal(isTypedAsJson(adapter("port"), stored), expected);
			// another adapter begins anew
			assert.equal(isTypedAsJson(adapter("json"), stored), false);
		}
		const stored = check("port", { other: 1 });
		assert.deepEqual(sent(stored).settings, { other: 1 });
	});

	test("must be an object", () => {
		const settingsOf = (text: string) => (form: CheckForm) => {
			form.adapter = "plain";
			form.json.plain = text;
		};
		assert.deepEqual(sent(null, settingsOf('{"a": [1]}')).settings, { a: [1] });
		assert.deepEqual(sent(null, settingsOf(" ")).settings, {});
		for (const text of ["{", "[]", "null", "1", '"a"']) {
			assert.match(
				problemWith(null, settingsOf(text)) ?? "",
				/must be a JSON object/,
			);
		}
	});
});

test("what could not be sent as it was typed is told", () => {
	const type = (adapter: string, values: CheckForm["values"]) => (form: CheckForm) => {
		form.adapter = adapter;
		Object.assign(form.values, values);
	};
	assert.equal(
		problemWith(null, type("port", { "number port": "5432x" })),
		"Port: this must be a number",
	);
	const row = { key: "a", value: "b" };
	assert.equal(
		problemWith(null, type("json", { "map read": [row, row] })),
		'Values to read: two rows have the key "a"',
	);
});

test("findingsOf says each thing once", () => {
	const elapsedMs = 181.7;
	assert.deepEqual(findingsOf({ status: 200, elapsedMs, message: "HTTP 200" }), [
		"HTTP 200",
		"182 ms",
	]);
	assert.deepEqual(
		findingsOf({ status: 200, elapsedMs, message: "the body is not JSON" }),
		["HTTP 200", "182 ms", "the body is not JSON"],
	);
	assert.deepEqual(findingsOf({ status: null, elapsedMs: 0, message: "timeout" }), [
		"0 ms",
		"timeout",
	]);
	assert.deepEqual(findingsOf({ status: null, elapsedMs: 5, message: null }), ["5 ms"]);
});
