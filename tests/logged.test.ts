// "Everything that changes is logged", checked over the route manifest. A route added later
// is covered here without a change to this file; what its sample acts on goes into the
// fixture.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { type LogEntry, queryLog } from "../src/db/log.ts";
import type { RouteDef } from "../src/routes/registry.ts";
import { seed } from "./fixture.ts";
import {
	JANA,
	makeApp,
	ORIGIN,
	PEOPLE,
	sampleOf,
	signIn,
	type TestApp,
} from "./helpers.ts";

async function readManifest(): Promise<RouteDef[]> {
	const t = await makeApp(PEOPLE);
	await t.rollcall.close();
	return t.ctx.routes;
}

const routes = (await readManifest()).filter(
	({ method, logs }) => method !== "GET" && logs !== false,
);

/** The newest rows, newest first. A seeded app has far fewer than fit. */
const newest = async (t: TestApp): Promise<LogEntry[]> =>
	(await queryLog(t.ctx.db, { limit: 200 })).items;

describe("every route that changes something logs who did it", () => {
	test("there are routes to check", () => {
		assert.ok(routes.length > 0);
	});

	for (const def of routes) {
		test(`${def.method} ${def.path}`, async () => {
			// an app of its own, because the samples change things
			const t = await makeApp(PEOPLE);
			try {
				await seed(t);
				const jana = { cookie: await signIn(t), origin: ORIGIN };
				const before = new Set((await newest(t)).map(({ id }) => id));

				const { path, body } = sampleOf(def);
				const { status, json } = await t.call(def.method, path, {
					...jana,
					body,
				});

				const added = (await newest(t)).filter(({ id }) => !before.has(id));
				const byJana = added.filter(
					({ actorKind, actor }) =>
						actorKind === "user" && actor === JANA.login,
				);
				assert.ok(
					byJana.length > 0,
					`its sample was answered ${status} ${json?.error?.code ?? ""} and ` +
						`logged nothing in the name of ${JANA.login}`,
				);
			} finally {
				await t.rollcall.close();
			}
		});
	}
});
