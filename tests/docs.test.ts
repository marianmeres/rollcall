// The documents against the code: what they list is what there is, their examples work, and
// their links lead somewhere. Whether they are clear is for a reader to say.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, test } from "node:test";
import { ENV_VARS } from "../src/env.ts";
import { LOG_ACTIONS } from "../src/log-actions.ts";
import { resolveOptions } from "../src/options.ts";
import type { Needs, RouteDef } from "../src/routes/registry.ts";
import { seed } from "./fixture.ts";
import {
	addAgent,
	type CallInit,
	type CallResult,
	makeApp,
	ORIGIN,
	PEOPLE,
	signIn,
} from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

const PUBLISHED = readdirSync(join(ROOT, "docs"), { recursive: true, encoding: "utf8" })
	.filter((file) => file.endsWith(".md"))
	.map((file) => `docs/${file}`);
const DOCUMENTS = ["README.md", "AGENTS.md", "CLAUDE.md", ...PUBLISHED];

const API = read("docs/api.md");
const CONFIGURATION = read("docs/configuration.md");

/** The part under a heading, down to the next one of any level. */
function under(markdown: string, heading: string): string {
	const [, after] = markdown.split(`\n${heading}\n`);
	assert.ok(after !== undefined, `there is no heading "${heading}"`);
	return withoutBlocks(after).split(/^#{1,6} /m)[0] ?? "";
}

/** The names in code of one column of the tables in a text, in their order. */
function column(markdown: string, index: number): string[] {
	const rows = markdown.split("\n").filter((line) => line.startsWith("| "));
	return rows.flatMap((row) => {
		const cell = row.split("|")[index + 1] ?? "";
		return [...cell.matchAll(/`([^`]+)`/g)].map((found) => found[1] ?? "");
	});
}

/** Without the fenced blocks, where a `#` is a comment and a bracket is no link. */
const withoutBlocks = (markdown: string): string =>
	markdown.replace(/^([ \t]*)```.*?^\1```$/gms, "");

// --- the links --------------------------------------------------------------------------

/** The names that GitHub gives the headings of a document. */
function anchorsOf(markdown: string): Set<string> {
	const anchors = new Set<string>();
	for (const [, title = ""] of withoutBlocks(markdown).matchAll(/^#{1,6} (.+)$/gm)) {
		const slug = title
			.trim()
			.toLowerCase()
			.replace(/[^\p{L}\p{N}\s_-]/gu, "")
			.replace(/\s/g, "-");
		let anchor = slug;
		for (let n = 1; anchors.has(anchor); n++) anchor = `${slug}-${n}`;
		anchors.add(anchor);
	}
	return anchors;
}

/** The targets of the links in a document. */
const linksOf = (markdown: string): string[] =>
	[...withoutBlocks(markdown).matchAll(/\]\(([^)\s]+)\)/g)].map((f) => f[1] ?? "");

const REPOSITORY = "https://github.com/marianmeres/rollcall/blob/master/";

/** What is wrong with a link in a document, or `null`. Other sites are not asked. */
function problemOf(from: string, link: string): string | null {
	const inRepository = link.startsWith(REPOSITORY);
	if (!inRepository && /^[a-z]+:/i.test(link)) return null;
	const [path = "", anchor] = link.replace(REPOSITORY, "").split("#");
	const base = inRepository ? "." : posix.dirname(from);
	const target = path === "" ? from : posix.join(base, path);

	if (!existsSync(join(ROOT, target))) return "there is no such file";
	if (/^(?:\.\.|dist|node_modules|tmp)(?:\/|$)/.test(target)) {
		return "it is not in the repository";
	}
	if (!inRepository && from.startsWith("docs/") && !target.startsWith("docs/")) {
		return "the package does not have it";
	}
	if (anchor !== undefined && !anchorsOf(read(target)).has(anchor)) {
		return "there is no such heading";
	}
	return null;
}

describe("the links", () => {
	for (const file of DOCUMENTS) {
		test(`of ${file} lead somewhere`, () => {
			const problems = linksOf(read(file))
				.map((link) => [link, problemOf(file, link)])
				.filter(([, problem]) => problem !== null);
			assert.deepEqual(problems, []);
		});
	}

	test("a link that leads nowhere is found", () => {
		const text = "[a](./b.md) `[c](d)`\n\n```sh\n[ -f x ](y)\n```\n[`e`](#f)";
		assert.deepEqual(linksOf(text), ["./b.md", "d", "#f"]);
		assert.deepEqual(
			[...anchorsOf("# A `GET /b/[id]`, c_d\n\n```sh\n# no\n```\n## X\n## X\n")],
			["a-get-bid-c_d", "x", "x-1"],
		);

		const from = "docs/api.md";
		assert.equal(problemOf(from, "./deploy.md#backups"), null);
		assert.equal(problemOf(from, "#errors"), null);
		assert.equal(problemOf(from, "https://example.com/x"), null);
		assert.equal(problemOf(from, `${REPOSITORY}.env.example`), null);
		for (const link of [
			"./none.md",
			"#none",
			"./deploy.md#none",
			"../AGENTS.md",
			`${REPOSITORY}none.js`,
		]) {
			assert.notEqual(problemOf(from, link), null, link);
		}
		assert.notEqual(problemOf("README.md", "./node_modules"), null);
	});

	test("the readme and the page for agents who work here name every document", () => {
		for (const file of ["README.md", "AGENTS.md"]) {
			const links = linksOf(read(file)).map((link) => posix.join(".", link));
			for (const document of PUBLISHED) assert.ok(links.includes(document));
		}
	});
});

// --- the settings -----------------------------------------------------------------------

describe("docs/configuration.md", () => {
	test("has every environment variable, and so does .env.example", () => {
		const example = read(".env.example");
		for (const name of ENV_VARS) {
			assert.ok(CONFIGURATION.includes(`\`${name}\``), name);
			assert.match(example, new RegExp(`^(?:# )?${name}=`, "m"));
		}
	});

	test("lists the options that there are, and no other", () => {
		// the ones with options inside, which are set one by one
		const groups = ["probe", "alerts", "freeze", "retention", "ui"];
		// in place of the clock and the network, for the tests
		const seams = ["now", "timers", "fetch", "lookup"];

		const options = Object.entries(resolveOptions()).flatMap(([name, value]) => {
			if (seams.includes(name)) return [];
			if (!groups.includes(name)) return [name];
			return Object.keys(value as object).map((key) => `${name}.${key}`);
		});
		const listed = column(under(CONFIGURATION, "## Options"), 0);
		assert.deepEqual(listed.toSorted(), options.toSorted());
	});

	test("lists the themes that come with the package", () => {
		const themes = readdirSync(
			join(ROOT, "node_modules/@marianmeres/design-tokens/dist/css"),
		).map((file) => file.replace(/\.css$/, ""));
		const [, list = ""] = CONFIGURATION.split("This release comes with:");
		const names = [...(list.split(".\n")[0] ?? "").matchAll(/`([^`]+)`/g)];
		assert.deepEqual(
			names.map((found) => found[1]),
			themes.toSorted(),
		);
	});
});

// --- the API ----------------------------------------------------------------------------

/** How a section says who may call the route. */
const NEEDS: Record<Needs, string> = {
	none: "Needs nothing.",
	read: "Needs `read`.",
	write: "Needs `write`.",
	person: "Needs a person.",
};

interface Section {
	/** `GET /api/endpoints/[id]` */
	route: string;
	text: string;
}

const sections: Section[] = API.split(/^(?=#{1,4} )/m).flatMap((text) => {
	const [, route] = /^#### `([A-Z]+ [^`]+)`$/m.exec(text) ?? [];
	return route === undefined ? [] : [{ route, text }];
});

const blocksOf = ({ text }: Section, language: string): string[] =>
	[...text.matchAll(new RegExp(`^\`\`\`${language}\n(.*?)\n\`\`\`$`, "gms"))].map(
		(found) => found[1] ?? "",
	);

async function readManifest(): Promise<RouteDef[]> {
	const t = await makeApp(PEOPLE);
	await t.rollcall.close();
	return t.ctx.routes;
}

const routes = await readManifest();

/** Sends the request of a section to an app of its own, as one who may. */
async function send(section: Section, needs: Needs): Promise<CallResult> {
	const [request = ""] = blocksOf(section, "http");
	const [, method = "", path = "", body] =
		/^([A-Z]+) (\/\S*)(?:\n\n(.+))?$/s.exec(request) ?? [];
	assert.equal(method, section.route.split(" ")[0], "the request has the method");

	const t = await makeApp(PEOPLE);
	try {
		await seed(t);
		const caller: CallInit =
			needs === "person"
				? { cookie: await signIn(t), origin: ORIGIN }
				: { token: (await addAgent(t, "write", "tester")).token };
		return await t.call(method, path, {
			...caller,
			body: body === undefined ? undefined : JSON.parse(body),
		});
	} finally {
		await t.rollcall.close();
	}
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Where an answer in the document is not like the real one: a field that is not there, or
 * one of another type. What is empty or `null` on either side says nothing about its type.
 */
function differences(shown: unknown, real: unknown, at = "answer"): string[] {
	if (shown === null || real === null) return [];
	if (Array.isArray(shown) && Array.isArray(real)) {
		const [first] = shown;
		const [realFirst] = real;
		if (first === undefined || realFirst === undefined) return [];
		return differences(first, realFirst, `${at}[0]`);
	}
	if (isObject(shown) && isObject(real)) {
		if (Object.keys(real).length === 0) return [];
		return Object.entries(shown).flatMap(([key, value]) =>
			key in real
				? differences(value, real[key], `${at}.${key}`)
				: [`${at}.${key} is not in the real one`],
		);
	}
	const [a, b] = [shown, real].map((v) => (Array.isArray(v) ? "list" : typeof v));
	return a === b ? [] : [`${at} is ${a}, and really ${b}`];
}

describe("docs/api.md", () => {
	test("has one section for each route, and no other", () => {
		const there = routes.map(({ method, path }) => `${method} ${path}`);
		assert.deepEqual(sections.map(({ route }) => route).toSorted(), there.toSorted());
	});

	for (const { method, path, needs } of routes) {
		const route = `${method} ${path}`;
		test(`${route}: who may call it, and an example that works`, async () => {
			const section = sections.find((section) => section.route === route);
			assert.ok(section, "it has a section");
			assert.ok(
				section.text.includes(`\n\n${NEEDS[needs]}`),
				`it begins with "${NEEDS[needs]}"`,
			);

			const { status, text, json } = await send(section, needs);
			assert.ok(status >= 200 && status < 300, `answered ${status}: ${text}`);

			const [answer] = blocksOf(section, "json");
			assert.equal(answer === undefined, json === null, "it shows a JSON answer");
			if (answer === undefined) return;
			const shown = JSON.parse(answer);
			assert.deepEqual(Object.keys(shown), Object.keys(json));
			assert.deepEqual(differences(shown, json), []);
		});
	}

	test("a wrong example is found", () => {
		const real = { id: "a", tags: ["b"], by: null, last: { ms: 1 }, more: true };
		assert.deepEqual(differences({ id: "x", tags: [], by: [1] }, real), []);
		assert.equal(differences({ nme: "x" }, real).length, 1);
		assert.equal(differences({ id: 1 }, real).length, 1);
		assert.equal(differences({ tags: [{ tag: "b" }] }, real).length, 1);
		assert.equal(differences({ last: { ms: 1, took: 1 } }, real).length, 1);
	});

	test("has every action of the log, with its group", () => {
		const [, table = ""] = API.split(/^\| Action +\| Group .*$/m);
		const listed = [...table.matchAll(/^\| `([^`]+)` +\| (\w+) +\|/gm)];
		assert.deepEqual(
			listed.map(([, action, group]) => ({ action, group })),
			LOG_ACTIONS.map(({ action, group }) => ({ action, group })),
		);
	});

	test("has every code of an error under its status, and no other", () => {
		const listed: string[] = [];
		let status = "";
		for (const row of under(API, "## Errors").split("\n")) {
			const [, first = "", second = ""] = row.split("|");
			status = /`(\d{3})`/.exec(first)?.[1] ?? status;
			for (const [, code] of second.matchAll(/`(\w+)`/g)) {
				listed.push(`${status} ${code}`);
			}
		}
		// one that is only in a report is never answered, so it has no status to compare
		const [, report = ""] = under(API, "## Errors").split("only in the report");
		const reported = [...report.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((f) => f[1]);
		const made = codesIn("src").map((entry) => entry.split(" "));
		for (const code of reported) {
			assert.ok(
				made.some((entry) => entry[1] === code),
				code,
			);
		}
		const answered = made
			.filter(([, code]) => !reported.includes(code))
			.map((entry) => entry.join(" "));
		assert.deepEqual(listed.toSorted(), answered.toSorted());
	});
});

/** The status and the code of every error that the source makes: `409 url_in_use`. */
function codesIn(dir: string): string[] {
	const statuses: Record<string, string> = {
		invalid: "400",
		unauthorized: "401",
		forbidden: "403",
		notFound: "404",
		conflict: "409",
		locked: "423",
		unavailable: "503",
	};
	const names = Object.keys(statuses).join("|");
	const found = new Set<string>();
	for (const file of readdirSync(join(ROOT, dir), {
		recursive: true,
		encoding: "utf8",
	})) {
		if (!file.endsWith(".ts")) continue;
		const text = read(join(dir, file));
		for (const [, name = "", code] of text.matchAll(
			new RegExp(`\\b(${names})\\(\\s*"(\\w+)"`, "g"),
		)) {
			found.add(`${statuses[name]} ${code}`);
		}
		for (const [, status, code] of text.matchAll(
			/new ApiError\(\s*(\d+),\s*"(\w+)"/g,
		)) {
			found.add(`${status} ${code}`);
		}
	}
	// the names that `routes/errors.ts` gives to an error of the framework, by its status
	const [, table = ""] = read(join(dir, "routes/errors.ts")).split("const CODES");
	for (const [, status, code] of table.matchAll(/^\t(\d{3}): "(\w+)",$/gm)) {
		found.add(`${status} ${code}`);
	}
	found.add("500 internal");

	// no caller of the API is rollcall itself, and the framework makes neither of the others
	for (const code of ["403 system_actor", "403 forbidden", "409 conflict"]) {
		assert.ok(found.delete(code), code);
	}
	return [...found];
}

// --- the package ------------------------------------------------------------------------

test("the package has the documents, and nothing from tmp/", () => {
	const { files } = JSON.parse(read("package.json"));
	assert.ok(PUBLISHED.length > 0);
	assert.ok(files.includes("docs"));
	// a directory by its name, so that no pattern takes in more than it says
	for (const entry of files) {
		assert.match(entry, /^[a-z]+$/);
		assert.notEqual(entry, "tmp");
	}
});
