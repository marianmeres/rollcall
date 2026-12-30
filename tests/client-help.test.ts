import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { ATTENTION, FILTER_KEYS, SORTS } from "../client/src/lib/filter.ts";
import {
	GUIDES,
	type HelpOptions,
	meaningOf,
	TOPIC_NAMES,
	type TopicName,
	topicOf,
} from "../client/src/lib/help.ts";
import { DEFAULT_KINDS, DEFAULT_LIFECYCLE_STATES } from "../src/options.ts";

const DEFAULTS: HelpOptions = {
	kinds: [...DEFAULT_KINDS],
	lifecycleStates: [...DEFAULT_LIFECYCLE_STATES],
};

/** An instance with states of its own, and none that alerts or should be gone. */
const QUIET: HelpOptions = {
	kinds: [],
	lifecycleStates: [
		{ name: "on", label: "Running", alertWhenDown: false, zombieWhenUp: false },
	],
};

const HEALTH_STATES = ["up", "impaired", "down", "unknown", "none"] as const;

const termsOf = (name: TopicName, options = DEFAULTS) =>
	new Map(topicOf(name, options).terms);

const textOf = (name: TopicName, options = DEFAULTS) =>
	topicOf(name, options).text.join("\n");

describe("the explanations", () => {
	test("have a title and a text, whatever the instance configures", () => {
		for (const options of [DEFAULTS, QUIET, null]) {
			for (const name of TOPIC_NAMES) {
				const { title, text, terms = [] } = topicOf(name, options);
				const all = [title, ...text, ...terms.flat()];
				assert.ok(text.length > 0, name);
				for (const one of all) {
					assert.notEqual(one.trim(), "", name);
					assert.doesNotMatch(one, /undefined|null|\[object/, name);
				}
				for (const one of text) assert.match(one, /[.]$/, `${name}: ${one}`);
			}
		}
	});

	test("are all shown somewhere", () => {
		const src = join(import.meta.dirname, "../client/src");
		const source = readdirSync(src, { recursive: true, encoding: "utf8" })
			.filter((file) => file.endsWith(".svelte"))
			.map((file) => readFileSync(join(src, file), "utf8"))
			.join("\n");
		const shown = new Set<string>([
			...Object.values(GUIDES).flat(),
			// the tooltips of the tiles and of the health
			...ATTENTION.map(({ count }) => count),
			...HEALTH_STATES,
		]);
		const unused = TOPIC_NAMES.filter(
			(name) => !shown.has(name) && !source.includes(`"${name}"`),
		);
		assert.deepEqual(unused, []);
	});

	test("of the overview's tooltips are in its guide too, for a touch screen", () => {
		const guide = GUIDES.overview.map((name) => topicOf(name, DEFAULTS));
		const said = guide
			.flatMap(({ text, terms = [] }) => [...text, ...terms.flat()])
			.join("\n");
		const tooltips: TopicName[] = [
			...ATTENTION.map(({ count }) => count),
			...HEALTH_STATES,
			...(["health", "kind", "lifecycle", "owners", "tags", "version"] as const),
		];
		for (const name of tooltips) {
			for (const one of topicOf(name, DEFAULTS).text) {
				assert.ok(said.includes(one), `${name}: ${one}`);
			}
		}
	});

	test("name every box, every key of the filter and every order", () => {
		assert.deepEqual(
			[...termsOf("boxes").keys()],
			ATTENTION.map(({ label }) => label),
		);
		assert.deepEqual(
			[...termsOf("filter").keys()],
			FILTER_KEYS.map((key) => `${key}:`),
		);
		assert.deepEqual([...termsOf("sort").keys()], [...SORTS]);
	});
});

describe("what a lifecycle means", () => {
	test("follows from its flags, and not from its name", () => {
		assert.equal(
			meaningOf({ alertWhenDown: true, zombieWhenUp: false }),
			"People are told when it is down.",
		);
		assert.equal(
			meaningOf({ alertWhenDown: false, zombieWhenUp: true }),
			"By itself it alerts nobody. While it is up, it is a zombie.",
		);
	});

	test("is said of the states that the instance has", () => {
		assert.deepEqual(
			[...termsOf("lifecycle").keys()],
			["Live", "Retiring", "Retired", "not triaged"],
		);
		assert.deepEqual(
			[...termsOf("lifecycle", QUIET).keys()],
			["Running", "not triaged"],
		);
	});

	test("names the states that alert, and those of a zombie", () => {
		assert.match(textOf("alerts"), /has the lifecycle Live\./);
		assert.match(textOf("zombie"), /the lifecycle Retired\./);
		assert.match(textOf("alerts", QUIET), /nobody is told/);
		assert.match(textOf("zombie", QUIET), /no such lifecycle/);
	});
});

test("the kinds are those of the instance", () => {
	assert.match(textOf("kind"), /such as api, ui, app or host\./);
	assert.match(textOf("kind", QUIET), /^What sort of thing it is\. /);
});
