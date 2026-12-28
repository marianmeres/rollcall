import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseHash } from "../client/src/lib/routes.ts";
import { optionsOf } from "../client/src/lib/search-options.ts";
import type {
	Agent,
	EndpointHit,
	Freeze,
	LogEntry,
	SearchResult,
} from "../client/src/lib/types.ts";

const NOTHING = { endpoints: [], freezes: [], agents: [], log: [] };

const endpoint = (id: string, name: string | null): EndpointHit => ({
	id,
	name,
	url: null,
	health: {
		state: "up",
		own: "up",
		since: null,
		rootCauses: [],
		last: null,
		flags: [],
	},
	frozen: null,
});

const freeze = (id: string, fields: Partial<Freeze>): Freeze => ({
	id,
	endpoints: [],
	from: "2026-12-24T08:00:00.000Z",
	to: "2026-12-24T17:00:00.000Z",
	forWhom: null,
	reason: null,
	createdAt: "2026-12-23T08:00:00.000Z",
	createdBy: "anna",
	createdByKind: "user",
	endedAt: null,
	endedBy: null,
	...fields,
});

const agent = (id: string, name: string) => ({ id, name }) as Agent;

const entry = (id: string, summary: string): LogEntry => ({
	id,
	at: "2026-12-23T08:00:00.000Z",
	actorKind: "agent",
	actor: "deploy-bot",
	actorName: "deploy-bot",
	source: "api",
	action: "script.deploy",
	endpointId: "acme-demo-api",
	summary,
	data: null,
});

const labels = (result: Partial<SearchResult>) =>
	optionsOf({ ...NOTHING, ...result }).map(({ label }) => label);

describe("optionsOf", () => {
	test("has a line for each hit, group by group, in the order of the answer", () => {
		const options = optionsOf({
			endpoints: [endpoint("b", "B"), endpoint("a", "A")],
			freezes: [freeze("1", { endpoints: ["a"] })],
			// an endpoint can have the id of anything else
			agents: [agent("a", "deploy-bot")],
			log: [entry("2", "deploy 2.4.1")],
		});
		assert.deepEqual(
			options.map(({ optgroup, href }) => [optgroup, href]),
			[
				["Endpoints", "#/endpoints/b"],
				["Endpoints", "#/endpoints/a"],
				["Freezes", "#/freezes"],
				["Agents", "#/agents"],
				["Log", "#/log?q=deploy+2.4.1"],
			],
		);
		assert.equal(new Set(options.map(({ id }) => id)).size, options.length);
		assert.deepEqual(optionsOf(NOTHING), []);
	});

	test("an endpoint is its name, or its id without one", () => {
		const endpoints = [endpoint("acme-api", "Acme API"), endpoint("acme-db", null)];
		assert.deepEqual(labels({ endpoints }), ["Acme API", "acme-db"]);
	});

	test("two of one name have their ids too", () => {
		const endpoints = [
			endpoint("web-1", "Web"),
			endpoint("web-2", "Web"),
			endpoint("shop", "Shop"),
		];
		assert.deepEqual(labels({ endpoints }), ["Web (web-1)", "Web (web-2)", "Shop"]);
	});

	test("a freeze is its endpoints, and for whom it is", () => {
		const freezes = [
			freeze("1", { endpoints: ["acme-deck"], forWhom: "Jana" }),
			freeze("2", { endpoints: ["acme-deck", "acme-db"] }),
			// all of its endpoints were deleted
			freeze("3", { forWhom: "Petr" }),
		];
		assert.deepEqual(labels({ freezes }), [
			"acme-deck, for Jana",
			"acme-deck, acme-db",
			"no endpoint, for Petr",
		]);
	});

	test("an entry of the log leads to the log with its text, whatever is in it", () => {
		const summary = "set a&b=c? #1 100 %";
		const [option] = optionsOf({ ...NOTHING, log: [entry("1", summary)] });
		assert.equal(option?.label, `deploy-bot script.deploy: ${summary}`);
		assert.deepEqual(parseHash(option?.href ?? ""), {
			screen: "log",
			id: null,
			query: { q: summary },
		});
	});
});
