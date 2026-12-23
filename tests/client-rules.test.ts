// What the client's source may not hold: text below 14 px, and colours of its own. The
// colours come from the theme, which an instance chooses, so one that is written into a
// component is right under one theme only.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

const SRC = join(import.meta.dirname, "../client/src");

const MIN_PX = 14;

/** What one of each is in pixels. An `em` counts as if it were in text of the usual size. */
const PX: Record<string, number> = { px: 1, rem: 16, em: 16, pt: 4 / 3 };

const smallSizes = (text: string, pattern: RegExp): string[] =>
	[...text.matchAll(pattern)]
		.filter(([, size, unit = "px"]) => {
			const px = Number(size) * (PX[unit] ?? Number.NaN);
			return px < MIN_PX;
		})
		.map(([found]) => found);

const matches = (text: string, pattern: RegExp): string[] =>
	[...text.matchAll(pattern)].map(([found]) => found);

// a private member, as in `this.#add`, and a character reference are no colours
const HEX = /(?<![\w.&])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])/gi;

const COLOR_FUNCTION =
	/\b(?:(?:rgb|hsl)a?|hwb|(?:ok)?(?:lab|lch))\(|\bcolor\(\s*(?:from|srgb|display|a98|prophoto|rec2020|xyz)\b/gi;

const HUES =
	"slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";

// the second half is needed because "black" and "white" are also words
const PALETTE = new RegExp(
	`-(?:${HUES})-(?:50|[1-9]00|950)\\b` +
		"|\\b(?:color|bg|text|border(?:-[xytrblse])?|divide|outline|ring|shadow|fill|stroke|from|via|to|accent|caret|decoration|placeholder)-(?:black|white)\\b",
	"g",
);

/** Each finds what breaks it. */
const RULES: Record<string, (text: string) => string[]> = {
	"no `text-xs`": (text) => matches(text, /\btext-xs\b/g),
	"no text size under 14 px": (text) => [
		...smallSizes(text, /\btext-\[(?:length:)?(\d*\.?\d+)(px|rem|em|pt)\]/g),
		// a style, or an attribute inside a drawing
		...smallSizes(
			text,
			/\bfont-size\s*[:=]\s*["'{]*(\d*\.?\d+)(px|rem|em|pt)?(?![\w%.])/g,
		),
	],
	"no colour literal": (text) => [
		...matches(text, HEX),
		...matches(text, COLOR_FUNCTION),
	],
	"no palette colour": (text) => matches(text, PALETTE),
};

/** `[rule, texts that break it, texts that do not]` */
const SAMPLES: [rule: string, bad: string[], good: string[]][] = [
	[
		"no `text-xs`",
		['class="text-xs"', "sm:text-xs/5", "font-size: var(--text-xs)"],
		['class="text-sm"', "gap-x-2", "text-xsmall"],
	],
	[
		"no text size under 14 px",
		[
			"text-[13px]",
			"md:text-[0.8rem]",
			"text-[.7em]",
			"text-[length:10px]",
			"text-[10pt]",
			"font-size: 13.5px;",
			'<text font-size="12">',
			"<text font-size={12}>",
			'style:font-size="12px"',
		],
		[
			"text-[14px]",
			"text-[1rem]",
			"text-[var(--size)]",
			"font-size: 0.875rem;",
			"font-size: var(--text-sm);",
			"font-size: 100%;",
			'<text font-size="14">',
			"w-[10px]",
		],
	],
	[
		"no colour literal",
		[
			"#fff",
			"color: #A1B2C3;",
			'fill="#ff000080"',
			"bg-[#123]",
			"rgb(0 0 0)",
			"rgba(0,0,0,.5)",
			"hsl(1 2% 3%)",
			"oklch(0.5 0.1 20)",
			"color(display-p3 1 0 0)",
			"color-mix(in srgb, #fff, transparent)",
		],
		[
			"{#each items as item}",
			"{#if ready}",
			'href="#/log"',
			"this.#add(item)",
			"&#039;",
			"color-mix(in srgb, var(--stuic-color-info), transparent)",
			"healthColor(state)",
		],
	],
	[
		"no palette colour",
		[
			"bg-red-500",
			"dark:hover:border-t-zinc-950/50",
			"var(--color-emerald-50)",
			"text-white",
			"bg-black/40",
		],
		[
			"bg-surface-1",
			"text-destructive",
			"whitespace-nowrap",
			"black-and-white",
			"border-border",
		],
	],
];

describe("the rules themselves", () => {
	for (const [rule, bad, good] of SAMPLES) {
		test(rule, () => {
			for (const text of bad) assert.notDeepEqual(RULES[rule]?.(text), [], text);
			for (const text of good) assert.deepEqual(RULES[rule]?.(text), [], text);
		});
	}

	test("each has its samples", () => {
		assert.deepEqual(
			SAMPLES.map(([rule]) => rule),
			Object.keys(RULES),
		);
	});
});

describe("the client's source", () => {
	const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => join(entry.parentPath, entry.name));

	test("is where this test looks for it", () => {
		for (const name of ["App.svelte", "app.css", join("lib", "api.ts")]) {
			assert.ok(files.includes(join(SRC, name)), name);
		}
	});

	for (const [rule, find] of Object.entries(RULES)) {
		test(rule, () => {
			const found = files.flatMap((file) =>
				readFileSync(file, "utf8")
					.split("\n")
					.flatMap((line, n) =>
						find(line).map(
							(text) => `${file.slice(SRC.length + 1)}:${n + 1}: ${text}`,
						),
					),
			);
			assert.deepEqual(found, []);
		});
	}
});
