import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Freeze } from "../src/db/freezes.ts";
import { frozenNow, frozenState, phase } from "../src/freeze-state.ts";
import { buildGraph, type Graph } from "../src/graph.ts";

const NOW = "2026-05-14T12:00:00.000Z";
const EARLIER = "2026-05-14T11:59:59.999Z";
const LATER = "2026-05-14T12:00:00.001Z";
const MORNING = "2026-05-14T08:00:00.000Z";
const EVENING = "2026-05-14T18:00:00.000Z";

/** A freeze that is running, unless the fields say otherwise. */
const freeze = (id: string, endpoints: string, fields: Partial<Freeze> = {}): Freeze => ({
	id,
	endpoints: endpoints.split(" "),
	from: MORNING,
	to: EVENING,
	forWhom: "Jana",
	reason: "demo",
	createdAt: MORNING,
	createdBy: "anna",
	createdByKind: "user",
	endedAt: null,
	endedBy: null,
	...fields,
});

/** `"a > b"` is a required edge, `"a ? b"` an optional one. */
const graph = (ids: string, ...edges: string[]): Graph =>
	buildGraph({
		endpoints: ids.split(" ").map((id) => ({ id, url: null })),
		edges: edges.map((text) => {
			const [from = "", kind, to = ""] = text.split(" ");
			return { from, to, required: kind === ">" };
		}),
	});

/** For each frozen id, the freezes with what they go through: `f1`, or `f1 via deck`. */
const frozen = (freezes: Freeze[], on: Graph): Record<string, string[]> =>
	Object.fromEntries(
		[...frozenNow(freezes, on, NOW)].map(([id, by]) => [
			id,
			by.map(({ freezeId, via }) => (via ? `${freezeId} via ${via}` : freezeId)),
		]),
	);

describe("phase", () => {
	const at = (fields: Partial<Freeze>) => phase(freeze("f1", "deck", fields), NOW);

	test("runs from its start up to its end, which is not in it", () => {
		assert.equal(at({}), "running");
		assert.equal(at({ from: NOW }), "running");
		assert.equal(at({ from: LATER }), "upcoming");
		assert.equal(at({ to: LATER }), "running");
		assert.equal(at({ to: NOW }), "past");
		assert.equal(at({ to: EARLIER }), "past");
	});

	test("one that was ended or cancelled is past", () => {
		assert.equal(at({ endedAt: EARLIER }), "past");
		assert.equal(at({ endedAt: NOW }), "past");
		assert.equal(at({ from: LATER, endedAt: EARLIER }), "past");
	});
});

describe("frozenNow", () => {
	const lone = graph("deck other");

	test("has the endpoint of a running freeze, with the freeze's details", () => {
		assert.deepEqual(
			[...frozenNow([freeze("f1", "deck")], lone, NOW)],
			[
				[
					"deck",
					[
						{
							freezeId: "f1",
							until: EVENING,
							forWhom: "Jana",
							reason: "demo",
							via: null,
						},
					],
				],
			],
		);
	});

	test("has nothing for an upcoming, a past, an ended and a cancelled freeze", () => {
		const freezes = [
			freeze("upcoming", "deck", { from: LATER }),
			freeze("past", "deck", { to: NOW }),
			freeze("ended", "deck", { endedAt: EARLIER }),
			freeze("cancelled", "deck", { from: LATER, endedAt: EARLIER }),
		];
		assert.deepEqual(frozen(freezes, lone), {});
	});

	test("protects through a chain of required dependencies", () => {
		const chain = graph("deck api db other", "deck > api", "api > db", "other > db");
		assert.deepEqual(frozen([freeze("f1", "deck")], chain), {
			deck: ["f1"],
			api: ["f1 via deck"],
			db: ["f1 via deck"],
		});
	});

	test("does not protect through an optional dependency, nor beyond it", () => {
		const on = graph("deck api db", "deck ? api", "api > db");
		assert.deepEqual(frozen([freeze("f1", "deck")], on), { deck: ["f1"] });
	});

	test("ends on a cycle", () => {
		const on = graph("deck api", "deck > api", "api > deck");
		assert.deepEqual(frozen([freeze("f1", "deck")], on), {
			deck: ["f1"],
			api: ["f1 via deck"],
		});
	});

	test("two freezes on one endpoint are both there", () => {
		const freezes = [freeze("f1", "deck"), freeze("f2", "deck", { to: LATER })];
		assert.deepEqual(frozen(freezes, lone), { deck: ["f1", "f2"] });
	});

	test("an endpoint that is listed and protected has the direct entry first", () => {
		const on = graph("api deck", "deck > api");
		assert.deepEqual(frozen([freeze("f1", "deck api")], on), {
			deck: ["f1"],
			api: ["f1", "f1 via deck"],
		});
		// also when it is listed by another, later freeze
		assert.deepEqual(frozen([freeze("f1", "deck"), freeze("f2", "api")], on), {
			deck: ["f1"],
			api: ["f2", "f1 via deck"],
		});
	});

	test("a freeze with no endpoint left covers nothing", () => {
		assert.deepEqual(frozen([freeze("f1", "deck", { endpoints: [] })], lone), {});
	});
});

describe("frozenState", () => {
	test("lasts until the latest end", () => {
		const freezes = [
			freeze("f1", "deck", { to: LATER }),
			freeze("f2", "deck"),
			freeze("f3", "deck", { to: LATER }),
		];
		const by = frozenNow(freezes, graph("deck"), NOW).get("deck");
		assert.deepEqual(frozenState(by), { until: EVENING, by });
	});

	test("is null for an endpoint that is not frozen", () => {
		assert.equal(frozenState(undefined), null);
	});
});
