/**
 * The container's health check: asks the server in the same container for `/health` and
 * exits with 0 when it is well, else with 1. `node dist/healthcheck.js` runs it.
 *
 * It reads `PORT` and `MOUNT_PATH`, so set the mount path there and not in the config module.
 *
 * @module
 */

import { type EnvGetter, resolveEnvOptions } from "./env.ts";

const TIMEOUT_MS = 10_000;

/** What is wrong with the server the environment describes, or `null` when it is well. */
export async function findProblem(env: EnvGetter): Promise<string | null> {
	try {
		const { options, port } = resolveEnvOptions(env);
		const url = `http://127.0.0.1:${port}${options.mountPath ?? ""}/health`;
		const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
		const text = await response.text();
		return response.ok ? null : `${url} answered ${response.status}: ${text}`;
	} catch (e) {
		return e instanceof Error ? `${e.message} ${e.cause ?? ""}`.trim() : String(e);
	}
}

if (import.meta.main) {
	const problem = await findProblem((key) => process.env[key]);
	if (problem) console.error(problem);
	process.exit(problem ? 1 : 0);
}
