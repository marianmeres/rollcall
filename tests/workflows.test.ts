// What can be said of the GitHub workflows without GitHub. They first run when somebody pushes,
// and the one that builds the image only for a release, which is late to find a mistake.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const WORKFLOWS = ".github/workflows";
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

/** Every workflow by its file name, without the lines that are comments. */
const workflows = new Map(
	readdirSync(join(ROOT, WORKFLOWS)).map((name) => [
		name,
		read(`${WORKFLOWS}/${name}`).replace(/^\s*#.*\n/gm, ""),
	]),
);
const workflow = (name: string): string => {
	const text = workflows.get(name);
	assert.ok(text, `there is no ${name}`);
	return text;
};

/** The steps of a workflow, which has one job. */
function stepsOf(text: string): string[] {
	const [, steps, ...others] = text.split(/^ {4}steps:\n/m);
	assert.ok(steps && others.length === 0, "it has one job");
	return steps.split(/^ {6}- /m).slice(1);
}

/** What a step does: its action without the version, its command, or its name for a script. */
function label(step: string): string {
	const does = /^ *(?:uses|run): (.+)$/m.exec(step)?.[1] ?? "";
	if (does !== "|") return does.replace(/@[^@/]+$/, "");
	return /^ *name: (.+)$/m.exec(step)?.[1] ?? "";
}

/** The step whose label is this one. */
function stepOf(text: string, name: string): string {
	const found = stepsOf(text).filter((step) => label(step) === name);
	assert.equal(found.length, 1, `one step is "${name}"`);
	return found[0] ?? "";
}

/** The lines below a key, up to the next one that is as far to the left. */
function below(text: string, key: string): string[] {
	const [, indent = "", first = ""] =
		new RegExp(`^( *)${key}:\\n((?:\\1 +.+\\n)+)`, "m").exec(text) ?? [];
	return first
		.split("\n")
		.filter(Boolean)
		.map((line) => line.slice(indent.length + 2));
}

const CHECK = "Check that the tag is the version of the package";

describe("every workflow", () => {
	test("is one of these", () => {
		assert.deepEqual([...workflows.keys()].sort(), ["build-image.yml", "ci.yml"]);
	});

	test("pins each action to a major version", () => {
		for (const [name, text] of workflows) {
			const actions = [...text.matchAll(/\buses: *(.*)$/gm)].map(([, a = ""]) => a);
			assert.ok(actions.length > 0, name);
			for (const a of actions) assert.match(a, /^[\w-]+\/[\w-]+@v\d+$/, name);
		}
	});

	test("has no secret, except the workflow's own token to push the image", () => {
		const mentions = (name: string) =>
			[...workflow(name).matchAll(/^ *(.*(?:secret|token).*)$/gim)].map(
				([, l]) => l,
			);
		assert.deepEqual(mentions("ci.yml"), []);
		assert.deepEqual(mentions("build-image.yml"), [
			`password: \${{ secrets.GITHUB_TOKEN }}`,
		]);
	});
});

describe("ci.yml", () => {
	const ci = workflow("ci.yml");

	test("runs `pnpm run ci`, after it has installed the browser", () => {
		assert.deepEqual(stepsOf(ci).map(label), [
			"actions/checkout",
			"pnpm/action-setup",
			"actions/setup-node",
			"pnpm install --frozen-lockfile",
			"pnpm --filter ./client exec playwright install --with-deps chromium",
			"pnpm run ci",
		]);
	});
});

describe("build-image.yml", () => {
	const image = workflow("build-image.yml");

	test("runs for the tag of a version, and for nothing else", () => {
		assert.deepEqual(below(image, "on"), [
			"push:",
			'  tags: ["v[0-9]+.[0-9]+.[0-9]+"]',
		]);
	});

	test("may write packages, and otherwise only read", () => {
		assert.equal(image.match(/permissions:/g)?.length, 1);
		assert.deepEqual(below(image, "permissions"), [
			"contents: read",
			"packages: write",
		]);
	});

	test("checks the tag, builds `dist/`, and only then the image", () => {
		assert.deepEqual(stepsOf(image).map(label), [
			"actions/checkout",
			"pnpm/action-setup",
			"actions/setup-node",
			CHECK,
			"pnpm install --frozen-lockfile",
			"pnpm run build",
			"docker/setup-buildx-action",
			"docker/login-action",
			"docker/build-push-action",
		]);
	});

	test("signs in to the registry that it pushes to", () => {
		assert.deepEqual(below(stepOf(image, "docker/login-action"), "with"), [
			"registry: ghcr.io",
			`username: \${{ github.actor }}`,
			`password: \${{ secrets.GITHUB_TOKEN }}`,
		]);
	});

	test("pushes the image that `.env.example` names, from the `dist/` it has built", () => {
		const name = /^APP_IMAGE=(ghcr\.io\/.+)$/m.exec(read(".env.example"))?.[1];
		assert.ok(name);
		assert.match(stepOf(image, CHECK), /^ *id: version$/m);
		assert.deepEqual(below(stepOf(image, "docker/build-push-action"), "with"), [
			"context: .",
			"platforms: linux/amd64",
			"push: true",
			`tags: ${name}:\${{ steps.version.outputs.version }}`,
		]);
	});

	describe("the check of the tag", () => {
		const { version } = JSON.parse(read("package.json")) as { version: string };
		const script = below(stepOf(image, CHECK).replace("run: |", "run:"), "run");

		/** Runs it as GitHub does, which stops a script at the first command that fails. */
		function check(tag: string) {
			const dir = mkdtempSync(join(tmpdir(), "rollcall-workflows-"));
			try {
				const output = join(dir, "output");
				writeFileSync(output, "");
				const { status, stdout } = spawnSync("sh", ["-ec", script.join("\n")], {
					cwd: ROOT,
					encoding: "utf8",
					env: { ...process.env, GITHUB_REF_NAME: tag, GITHUB_OUTPUT: output },
				});
				return { status, stdout, output: readFileSync(output, "utf8") };
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		}

		test("gives the version on to the image", () => {
			assert.deepEqual(check(`v${version}`), {
				status: 0,
				stdout: "",
				output: `version=${version}\n`,
			});
		});

		test("stops for any other tag, and says why", () => {
			for (const tag of ["v999.0.0", version, `v${version}0`]) {
				assert.deepEqual(check(tag), {
					status: 1,
					stdout: `::error::the tag is ${tag}, but package.json has version ${version}\n`,
					output: "",
				});
			}
		});
	});
});
