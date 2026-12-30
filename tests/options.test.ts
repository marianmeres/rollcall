import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createNoopClog } from "@marianmeres/clog";
import type { Driver } from "@marianmeres/sqlkit";
import {
	assertMayServe,
	ConfigError,
	DEFAULT_KINDS,
	DEFAULT_LIFECYCLE_STATES,
	DEFAULT_NOTES_TEMPLATE,
	isLoopbackHost,
	type ResolvedOptions,
	type RollcallOptions,
	resolveOptions,
} from "../src/options.ts";
import { isEmail } from "../src/text.ts";
import { realTimers } from "../src/time.ts";

const SECRET = "s".repeat(32);
const logger = createNoopClog();

/** What it takes at least for people to sign in at an idgate of rollcall's own. */
const signIn = {
	publicUrl: "https://ops.example.com",
	idgate: { configDir: "/config", sessionSecret: SECRET },
};

function resolve(options: Record<string, unknown> = {}): ResolvedOptions {
	return resolveOptions({ logger, ...options } as RollcallOptions);
}

/** Asserts a ConfigError naming `option`, both in its field and at the start of its message. */
function refuses(options: Record<string, unknown>, option: string): void {
	assert.throws(
		() => resolve(options),
		(e: unknown) => {
			assert.ok(
				e instanceof ConfigError,
				`expected a ConfigError, got ${String(e)}`,
			);
			assert.equal(e.option, option);
			assert.ok(e.message.startsWith(`${option}: `), e.message);
			return true;
		},
	);
}

describe("resolveOptions defaults", () => {
	test("an empty object gets every default of the specification", () => {
		const o = resolve();
		assert.equal(o.dataDir, null);
		assert.equal(o.db, null);
		assert.equal(o.instanceName, "rollcall");
		assert.equal(o.publicUrl, null);
		assert.equal(o.mountPath, "");
		assert.equal(o.trustProxy, false);
		assert.equal(o.identityUrl, null);
		assert.equal(o.idgate, null);
		assert.equal(o.auth, "users");
		assert.deepEqual(o.accessGroups, []);
		assert.deepEqual(o.agentWriteGroups, []);
		assert.deepEqual(o.kinds, ["api", "ui", "app", "host"]);
		assert.deepEqual(
			o.lifecycleStates.map((s) => [s.name, s.alertWhenDown, s.zombieWhenUp]),
			[
				["live", true, false],
				["retiring", false, false],
				["retired", false, true],
			],
		);
		assert.deepEqual(o.notesTemplate, [
			"Deploy",
			"Rollback",
			"Configuration and where secrets live",
			"Shutdown checklist",
			"Gotchas",
		]);
		assert.deepEqual(o.adapters, {});
		assert.deepEqual(o.probe, {
			intervalSec: 60,
			timeoutSec: 10,
			downAfter: 3,
			concurrency: 8,
			targets: "any",
			maxBodyBytes: 1048576,
			userAgent: null,
		});
		assert.deepEqual(o.alerts, { settleSec: 60, ntfy: null, email: null });
		assert.deepEqual(o.freeze, { graceSec: 900 });
		assert.deepEqual(o.retention, { sampleDays: 30 });
		assert.deepEqual(o.backup, { everyHours: 24, keep: 7 });
		assert.deepEqual(o.ui, {
			refreshSec: 15,
			theme: "zinc",
			themes: ["zinc"],
			themeCss: null,
		});
		assert.equal(o.timers, realTimers);
		assert.equal(o.now, Date.now);
		assert.equal(typeof o.fetch, "function");
		assert.equal(typeof o.lookup, "function");
		assert.match(o.clientDir.replaceAll("\\", "/"), /\/dist\/client\/?$/);
	});

	test("no argument at all works and builds a default logger", () => {
		const o = resolveOptions();
		assert.equal(typeof o.logger.warn, "function");
	});

	test("the defaults are copies, so changing one instance leaves the next alone", () => {
		const a = resolve();
		a.kinds.push("db");
		const first = a.lifecycleStates[0];
		if (first) first.alertWhenDown = false;
		const b = resolve();
		assert.deepEqual(b.kinds, [...DEFAULT_KINDS]);
		assert.deepEqual(
			b.lifecycleStates,
			DEFAULT_LIFECYCLE_STATES.map((s) => ({ ...s })),
		);
		assert.deepEqual(b.notesTemplate, [...DEFAULT_NOTES_TEMPLATE]);
	});

	test("given values are kept, and nested sections fill in what they omit", () => {
		const timers = { setTimeout: () => 1, clearTimeout: () => {} };
		const now = () => 42;
		const o = resolve({
			dataDir: "/data",
			instanceName: "ops",
			mountPath: "/tools/rollcall",
			trustProxy: { allowedHosts: ["10.0.0.1"] },
			probe: { intervalSec: 30, targets: "public" },
			alerts: { ntfy: { topic: "ops_alerts-1", token: "tk" } },
			backup: false,
			ui: { themeCss: ":root{}" },
			clientDir: "/srv/client",
			now,
			timers,
		});
		assert.equal(o.dataDir, "/data");
		assert.equal(o.instanceName, "ops");
		assert.equal(o.mountPath, "/tools/rollcall");
		assert.deepEqual(o.trustProxy, { allowedHosts: ["10.0.0.1"] });
		assert.equal(o.probe.intervalSec, 30);
		assert.equal(o.probe.timeoutSec, 10);
		assert.equal(o.probe.targets, "public");
		assert.deepEqual(o.alerts.ntfy, {
			server: "https://ntfy.sh",
			topic: "ops_alerts-1",
			token: "tk",
		});
		assert.equal(o.backup, false);
		assert.deepEqual(o.ui, {
			refreshSec: 15,
			theme: "zinc",
			themes: ["zinc"],
			themeCss: ":root{}",
		});
		assert.equal(o.clientDir, "/srv/client");
		assert.equal(o.now, now);
		assert.equal(o.timers, timers);
	});

	test("a public URL loses its trailing slash", () => {
		assert.equal(
			resolve({ publicUrl: "https://ops.example.com/" }).publicUrl,
			"https://ops.example.com",
		);
		assert.equal(
			resolve({ publicUrl: "http://localhost:21480/rollcall" }).publicUrl,
			"http://localhost:21480/rollcall",
		);
	});

	test("an empty string counts as not set", () => {
		const o = resolve({
			publicUrl: "",
			mountPath: "",
			dataDir: "",
			ui: { theme: "" },
		});
		assert.equal(o.publicUrl, null);
		assert.equal(o.mountPath, "");
		assert.equal(o.dataDir, null);
		assert.equal(o.ui.theme, "zinc");
	});

	test("the themes to choose from begin with the instance's own, and have each once", () => {
		const themesOf = (ui: RollcallOptions["ui"]) => resolve({ ui }).ui.themes;
		assert.deepEqual(themesOf({ theme: "stone" }), ["stone"]);
		assert.deepEqual(themesOf({ theme: "stone", themes: [] }), ["stone"]);
		assert.deepEqual(
			themesOf({ theme: "stone", themes: ["slate", "stone", "olive", "slate"] }),
			["stone", "slate", "olive"],
		);
	});

	test("groups are kept in lower case, as idgate gives them", () => {
		const o = resolve({ accessGroups: ["Ops", " board "], agentWriteGroups: ["CI"] });
		assert.deepEqual(o.accessGroups, ["ops", "board"]);
		assert.deepEqual(o.agentWriteGroups, ["ci"]);
	});

	test("the identity URL loses its trailing slash", () => {
		const { identityUrl } = resolve({ identityUrl: "http://idgate:21499/id/" });
		assert.equal(identityUrl, "http://idgate:21499/id");
	});

	test("a lifecycle state without a label is labelled by its name", () => {
		const o = resolve({
			lifecycleStates: [
				{ name: "evaluating", alertWhenDown: false, zombieWhenUp: false },
			],
		});
		assert.deepEqual(o.lifecycleStates, [
			{
				name: "evaluating",
				label: "evaluating",
				alertWhenDown: false,
				zombieWhenUp: false,
			},
		]);
	});

	test("a custom adapter with another name is kept", () => {
		const adapter = { run: async () => ({ ok: true }) };
		assert.equal(resolve({ adapters: { tcp: adapter } }).adapters.tcp, adapter);
	});

	test("alert mail keeps its transport, sender and recipients", () => {
		const transport = { name: "mock", send: async () => ({ externalId: "1" }) };
		const o = resolve({
			alerts: {
				email: {
					transport,
					from: "rollcall@example.com",
					to: ["ops@example.com"],
				},
			},
		});
		assert.deepEqual(o.alerts.email, {
			transport,
			from: "rollcall@example.com",
			to: ["ops@example.com"],
		});
	});
});

describe("resolveOptions and rollcall's own idgate", () => {
	const mail = { transport: { name: "mock", send: async () => ({ externalId: "1" }) } };
	const email = { ...mail, from: "rollcall@example.com", to: ["ops@example.com"] };

	test("is made only with a config directory", () => {
		const { sessionSecret } = signIn.idgate;
		assert.equal(resolve({ idgate: { sessionSecret } }).idgate, null);
		assert.equal(resolve({ ...signIn, idgate: { configDir: "" } }).idgate, null);
	});

	test("gets what follows from rollcall's own options", () => {
		const now = () => 1;
		const o = resolve({
			publicUrl: "https://ops.example.com",
			mountPath: "/tools",
			idgate: signIn.idgate,
			ui: { theme: "slate" },
			now,
		});
		assert.deepEqual(o.idgate, {
			...signIn.idgate,
			publicUrl: "https://ops.example.com/tools/id",
			cookiePath: "/tools",
			mainSiteUrl: "https://ops.example.com/tools/",
			languages: ["en"],
			theme: "slate",
			clientIpHeader: null,
			passwords: true,
			mail: null,
			logger,
			now,
		});
	});

	test("believes the proxy's header when rollcall does", () => {
		const { idgate } = resolve({ ...signIn, trustProxy: true });
		assert.equal(idgate?.clientIpHeader, "x-client-ip");
	});

	test("sends codes with the mail of the alerts, and then asks for no password", () => {
		const { idgate } = resolve({ ...signIn, alerts: { email } });
		assert.deepEqual(idgate?.mail, { ...mail, from: email.from });
		assert.equal(idgate?.passwords, false);
	});

	test("what is given goes before all of these, unless it is undefined", () => {
		const own = { ...mail, from: "sign-in@example.com" };
		const { idgate } = resolve({
			...signIn,
			alerts: { email },
			idgate: {
				...signIn.idgate,
				mail: own,
				passwords: true,
				theme: undefined,
				languages: ["en", "sk"],
			},
		});
		assert.deepEqual(idgate?.mail, own);
		assert.equal(idgate?.passwords, true);
		assert.equal(idgate?.theme, "zinc");
		assert.deepEqual(idgate?.languages, ["en", "sk"]);
	});

	test("counts for nothing when the site has one", () => {
		const o = resolve({ ...signIn, identityUrl: "http://idgate:21499/id" });
		assert.equal(o.idgate, null);
		// so nothing of it is refused either
		resolve({ identityUrl: "http://idgate:21499/id", idgate: { configDir: "/x" } });
	});
});

describe("resolveOptions refusals", () => {
	for (const mountPath of ["rollcall", "/rollcall/", "/", "/a//b", "/a b"]) {
		test(`a mount path of "${mountPath}"`, () => refuses({ mountPath }, "mountPath"));
	}

	for (const publicUrl of ["ftp://ops.example.com", "not a url", "ops.example.com"]) {
		test(`a public URL of "${publicUrl}"`, () => refuses({ publicUrl }, "publicUrl"));
	}

	for (const identityUrl of ["ftp://idgate", "idgate:21499/id"]) {
		test(`an identity URL of "${identityUrl}"`, () => {
			refuses({ identityUrl }, "identityUrl");
		});
	}

	for (const group of ["", "two words", "-ops", "a;b", "x".repeat(65)]) {
		test(`a group called "${group}", which idgate never gives`, () => {
			refuses({ accessGroups: ["ops", group] }, "accessGroups");
			refuses({ agentWriteGroups: [group] }, "agentWriteGroups");
		});
	}

	test('auth "none" with a place to sign in', () => {
		refuses({ auth: "none", identityUrl: "http://idgate:21499/id" }, "auth");
		refuses({ auth: "none", ...signIn }, "auth");
	});

	test("an idgate of its own without a public URL, which its cookies need", () => {
		refuses({ idgate: signIn.idgate }, "publicUrl");
	});

	test("an idgate of its own whose address is not where rollcall is mounted", () => {
		refuses({ ...signIn, publicUrl: "https://a.example/other" }, "publicUrl");
		refuses(
			{ ...signIn, publicUrl: "https://a.example/b", mountPath: "/c" },
			"publicUrl",
		);
	});

	test("whatever idgate refuses, with what it says", () => {
		const { idgate } = signIn;
		refuses({ ...signIn, idgate: { ...idgate, sessionSecret: undefined } }, "idgate");
		const short = { ...idgate, sessionSecret: "s".repeat(31) };
		assert.throws(() => resolve({ ...signIn, idgate: short }), /sessionSecret/);
		refuses({ ...signIn, idgate: { ...idgate, languages: [] } }, "idgate");
	});

	test("duplicate lifecycle state names", () => {
		const state = { name: "live", alertWhenDown: true, zombieWhenUp: false };
		refuses({ lifecycleStates: [state, { ...state }] }, "lifecycleStates[1].name");
	});

	for (const name of ["http", "json", "html", "grpc", "none"]) {
		test(`an adapter named "${name}"`, () => {
			refuses(
				{ adapters: { [name]: { run: async () => ({ ok: true }) } } },
				`adapters.${name}`,
			);
		});
	}

	const positives: [string, (n: unknown) => Record<string, unknown>][] = [
		["probe.intervalSec", (n) => ({ probe: { intervalSec: n } })],
		["probe.timeoutSec", (n) => ({ probe: { timeoutSec: n } })],
		["probe.downAfter", (n) => ({ probe: { downAfter: n } })],
		["probe.concurrency", (n) => ({ probe: { concurrency: n } })],
		["probe.maxBodyBytes", (n) => ({ probe: { maxBodyBytes: n } })],
		["alerts.settleSec", (n) => ({ alerts: { settleSec: n } })],
		["freeze.graceSec", (n) => ({ freeze: { graceSec: n } })],
		["retention.sampleDays", (n) => ({ retention: { sampleDays: n } })],
		["backup.everyHours", (n) => ({ backup: { everyHours: n } })],
		["backup.keep", (n) => ({ backup: { keep: n } })],
		["ui.refreshSec", (n) => ({ ui: { refreshSec: n } })],
	];
	for (const [option, build] of positives) {
		test(`${option} that is not positive`, () => {
			for (const n of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "10"]) {
				refuses(build(n), option);
			}
		});
	}

	for (const option of [
		"probe.downAfter",
		"probe.concurrency",
		"probe.maxBodyBytes",
		"backup.keep",
	]) {
		test(`${option} that is not a whole number`, () => {
			const build = positives.find(([name]) => name === option)?.[1];
			assert.ok(build);
			refuses(build(1.5), option);
		});
	}

	for (const topic of ["", "ops alerts", "ops/alerts", "x".repeat(65)]) {
		test(`an ntfy topic of "${topic.slice(0, 20)}"`, () => {
			refuses({ alerts: { ntfy: { topic } } }, "alerts.ntfy.topic");
		});
	}

	test("alert mail without a transport", () => {
		refuses(
			{ alerts: { email: { from: "rollcall@example.com" } } },
			"alerts.email.transport",
		);
	});

	test("alert mail without a sender", () => {
		const transport = { name: "mock", send: async () => ({ externalId: "1" }) };
		refuses({ alerts: { email: { transport } } }, "alerts.email.from");
	});

	test("both db and dataDir", () => {
		const db = { dialect: "sqlite" } as unknown as Driver;
		refuses({ db, dataDir: "/data" }, "db");
	});

	for (const theme of ["Zinc", "../zinc", "zinc.css", "zinc theme"]) {
		test(`a theme of "${theme}"`, () => refuses({ ui: { theme } }, "ui.theme"));
		test(`a theme of "${theme}" to choose`, () =>
			refuses({ ui: { themes: ["slate", theme] } }, "ui.themes[1]"));
	}

	test("one theme to choose, and not a list", () => {
		refuses({ ui: { themes: "slate" } }, "ui.themes");
	});

	// values a config module can get wrong, beyond the list above
	test("an auth mode other than users or none", () => {
		refuses({ auth: "open" }, "auth");
	});

	test("probe targets other than any or public", () => {
		refuses({ probe: { targets: "private" } }, "probe.targets");
	});

	test("a custom adapter without a run function", () => {
		refuses({ adapters: { tcp: { label: "TCP" } } }, "adapters.tcp");
	});

	test("an alert mail recipient that is not an email address", () => {
		const transport = { name: "mock", send: async () => ({ externalId: "1" }) };
		refuses(
			{ alerts: { email: { transport, from: "a@example.com", to: ["ops"] } } },
			"alerts.email.to[0]",
		);
	});

	test("an ntfy server that is not an http URL", () => {
		refuses(
			{ alerts: { ntfy: { topic: "ops", server: "ntfy.sh" } } },
			"alerts.ntfy.server",
		);
	});

	test("a backup setting that is neither false nor an object", () => {
		refuses({ backup: true }, "backup");
	});
});

describe("assertMayServe", () => {
	const may = (options: Record<string, unknown>, host: string) =>
		assertMayServe(resolve(options), host);
	const mayNot = (options: Record<string, unknown>, host: string, option: string) =>
		assert.throws(
			() => may(options, host),
			(e: unknown) => e instanceof ConfigError && e.option === option,
		);

	test("where people sign in it serves on any address", () => {
		may(signIn, "0.0.0.0");
		may({ identityUrl: "http://idgate:21499/id" }, "0.0.0.0");
	});

	test('without a sign-in and with auth "none" it serves on any address and any public URL', () => {
		may({ auth: "none", publicUrl: "https://ops.example.com" }, "0.0.0.0");
	});

	test("without a sign-in it serves on a loopback address without a public URL", () => {
		for (const host of ["127.0.0.1", "127.1.2.3", "::1", "[::1]", "localhost"]) {
			may({}, host);
		}
	});

	test("without a sign-in it serves on a loopback address with a loopback public URL", () => {
		for (const url of [
			"http://localhost:21480",
			"http://127.0.0.1/r",
			"http://[::1]:1",
		]) {
			may({ publicUrl: url }, "127.0.0.1");
		}
	});

	test("without a sign-in it refuses an address that is not loopback", () => {
		for (const host of ["0.0.0.0", "::", "192.168.1.10", "ops.example.com"]) {
			mayNot({}, host, "auth");
		}
	});

	test("without a sign-in it refuses a public URL whose host is not loopback", () => {
		mayNot({ publicUrl: "https://ops.example.com" }, "127.0.0.1", "publicUrl");
	});
});

describe("isLoopbackHost", () => {
	test("tells loopback from the rest", () => {
		for (const h of [
			"127.0.0.1",
			"127.255.255.254",
			"::1",
			"[::1]",
			"LOCALHOST",
			"a.localhost",
		]) {
			assert.equal(isLoopbackHost(h), true, h);
		}
		for (const h of ["::ffff:127.0.0.1", "[::ffff:7f00:1]"]) {
			assert.equal(isLoopbackHost(h), true, h);
		}
		for (const h of [
			"0.0.0.0",
			"::",
			"128.0.0.1",
			"10.0.0.1",
			"127.0.0.256",
			"localhost.example",
		]) {
			assert.equal(isLoopbackHost(h), false, h);
		}
	});
});

describe("isEmail", () => {
	test("accepts an address and refuses the rest", () => {
		assert.equal(isEmail("jane@example.com"), true);
		for (const text of [
			"jane",
			"jane@example",
			"@example.com",
			"jane doe@example.com",
			"",
		]) {
			assert.equal(isEmail(text), false, text);
		}
	});
});
