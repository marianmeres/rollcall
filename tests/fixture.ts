// What an app holds when the sample request of every route has something to act on. A route
// whose sample needs more adds it here.
import { update } from "@marianmeres/sqlkit";
import type { Actor } from "../src/actor.ts";
import { person } from "../src/auth/guard.ts";
import { putDependency } from "../src/db/dependencies.ts";
import { upsertEndpoint } from "../src/db/endpoints.ts";
import { setMetadata } from "../src/db/metadata.ts";
import { addAgent, JANA, type TestApp } from "./helpers.ts";

/** The agent that the samples name by its id. */
const AGENT_ID = "019b5a3c-7d10-7c4e-9a51-3f2b8c6d7e80";

/**
 * Fills the catalog with two endpoints, a dependency between them, metadata at both levels
 * and an agent. The ids are those of the samples and the values are not, so that a sample
 * which sets a value changes it.
 */
export async function seed(t: TestApp): Promise<void> {
	const { db, options } = t.ctx;
	const jana = person(JANA.login, "ui");

	const { agent } = await addAgent(t, "write", "ci-bot");
	await db.query(update("agent", { id: AGENT_ID }, { id: agent.id }));
	const bot: Actor = {
		kind: "agent",
		name: agent.name,
		source: "api",
		access: agent.access,
	};

	const api = "acme-demo-api";
	await upsertEndpoint(db, options, jana, api, {
		name: "Demo",
		url: "https://api.acme.example",
		lifecycle: "retiring",
	});
	await upsertEndpoint(db, options, jana, "acme-db", { kind: "database" });
	await putDependency(db, t.ctx, jana, api, "acme-db");
	await setMetadata(db, t.ctx, jana, api, "people", { region: "us-1" });
	await setMetadata(db, t.ctx, bot, api, "agents", { runtime: "node 24" });
}
