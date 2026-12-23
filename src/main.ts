/**
 * The program: options from the environment and the config module, then a server that
 * runs until it is told to stop. `node dist/main.js` starts it.
 *
 * @module
 */

import {
	createNodemailerTransport,
	type EmailTransport,
	resolveSmtpOptions,
	SmtpEnvError,
} from "@marianmeres/send-email";
import { loadConfigModule } from "./config-module.ts";
import { type EnvGetter, resolveEnvOptions } from "./env.ts";
import { ConfigError, type RollcallOptions } from "./options.ts";
import { createRollcall } from "./rollcall.ts";
import { type RollcallServer, startServer } from "./server.ts";

/** Everything the program needs to know before it starts. */
export interface BootSettings {
	options: RollcallOptions;
	host: string;
	port: number;
}

/**
 * Reads the environment, adds a mail transport when `SMTP_HOST` is set, and merges the
 * config module over the result.
 *
 * @throws {ConfigError} naming the variable or the option that cannot be used.
 */
export async function resolveBootSettings(env: EnvGetter): Promise<BootSettings> {
	const { options, host, port, configPath, smtp, mailFrom, mailTo } =
		resolveEnvOptions(env);
	if (smtp && mailFrom) {
		options.alerts = {
			...options.alerts,
			email: { transport: smtpTransport(env), from: mailFrom, to: mailTo },
		};
	}
	return { options: await loadConfigModule(configPath, options), host, port };
}

/** Connects to nothing until the first mail is sent. */
function smtpTransport(env: EnvGetter): EmailTransport {
	try {
		return createNodemailerTransport(resolveSmtpOptions(env));
	} catch (e) {
		if (e instanceof SmtpEnvError) throw new ConfigError(e.message);
		throw e;
	}
}

async function main(): Promise<void> {
	const { options, host, port } = await resolveBootSettings((key) => process.env[key]);
	const rollcall = await createRollcall(options);
	let server: RollcallServer;
	try {
		server = await startServer(rollcall, { host, port });
	} catch (e) {
		await rollcall.close();
		throw e;
	}
	rollcall.options.logger.log(`listening on ${server.url}`);

	const stop = () => void server.close().then(() => process.exit(0), fail);
	// once: a second signal of the same kind ends the process without waiting
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
}

/** A setting that cannot be used is the reader's to correct, so it needs no stack. */
function fail(e: unknown): never {
	console.error(e instanceof ConfigError ? e.message : e);
	process.exit(1);
}

if (import.meta.main) await main().catch(fail);
