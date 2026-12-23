// The rights table, checked over the route manifest. A route added later is covered here
// without a change to this file.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Needs, RouteDef } from "../src/routes/registry.ts";
import {
	addAgent,
	type CallInit,
	makeApp,
	ORIGIN,
	PEOPLE,
	sampleOf,
	signIn,
} from "./helpers.ts";

const CALLERS = ["nobody", "a reading agent", "a writing agent", "a person"] as const;

/** How the guard refuses each of the callers. `null` is one it lets past. */
const TABLE: Record<Needs, ([status: number, code: string] | null)[]> = {
	none: [null, null, null, null],
	read: [[401, "unauthorized"], null, null, null],
	write: [[401, "unauthorized"], [403, "read_only"], null, null],
	person: [[401, "unauthorized"], [403, "person_only"], [403, "person_only"], null],
};

async function readManifest(): Promise<RouteDef[]> {
	const t = await makeApp(PEOPLE);
	await t.rollcall.close();
	return t.ctx.routes;
}

const routes = await readManifest();

describe("the rights table", () => {
	test("has routes to check", () => {
		assert.ok(routes.length > 0);
	});

	for (const def of routes) {
		const { method, needs } = def;
		test(`${method} ${def.path} needs ${needs}`, async () => {
			const { path, body } = sampleOf(def);
			// an app of its own, because the samples change things
			const t = await makeApp(PEOPLE);
			try {
				const callers: CallInit[] = [
					{},
					{ token: (await addAgent(t, "read")).token },
					{ token: (await addAgent(t, "write")).token },
					{ cookie: await signIn(t), origin: ORIGIN },
				];
				for (const [i, caller] of callers.entries()) {
					const who = CALLERS[i];
					const { status, json } = await t.call(method, path, {
						...caller,
						body,
					});
					const refusal = TABLE[needs][i];
					if (refusal) {
						assert.deepEqual([status, json?.error?.code], refusal, who);
					} else {
						const seen = `${who} got ${status} ${json?.error?.code}`;
						assert.ok(status !== 401 && status !== 403, seen);
					}
				}
			} finally {
				await t.rollcall.close();
			}
		});
	}
});

describe("the sample of a route", () => {
	const def: RouteDef = {
		method: "GET",
		path: "/api/things/[id]/[to]",
		needs: "read",
		summary: "One thing",
	};

	test("fills the path and adds the query and the body", () => {
		const params = { id: "shop", to: "https://example.com/?a" };
		const body = { a: 1 };
		assert.deepEqual(sampleOf({ ...def, sample: { params, query: "b=2", body } }), {
			path: "/api/things/shop/https%3A%2F%2Fexample.com%2F%3Fa?b=2",
			body,
		});
	});

	test("must give every parameter of the path a value", () => {
		assert.throws(() => sampleOf(def), /GET \/api\/things.* no sample value for id/);
		const sample = { params: { id: "shop" } };
		assert.throws(() => sampleOf({ ...def, sample }), /no sample value for to/);
	});
});
