import assert from "node:assert/strict";
import { test } from "node:test";
import { graphOf } from "../client/src/lib/graph.ts";

test("graphOf has the edges as the catalog has them, and resolves them itself", () => {
	const url = "https://db.acme.example";
	const graph = graphOf([
		{
			id: "api",
			url: null,
			// the first is by the URL of another, and what the API resolved it to does not count
			dependsOn: [
				{ from: "api", ref: `${url}/`, to: null, required: true },
				{ from: "api", ref: "cache", to: "cache", required: false },
				{ from: "api", ref: "gone", to: null, required: true },
			],
		},
		{ id: "cache", url: null, dependsOn: [] },
		{ id: "db", url, dependsOn: [] },
	]);
	assert.deepEqual(
		graph.dependsOn("api").map(({ to, required }) => [to, required]),
		[
			["db", true],
			["cache", false],
			[null, true],
		],
	);
	assert.deepEqual([...graph.requires("api")], ["db"]);
});
