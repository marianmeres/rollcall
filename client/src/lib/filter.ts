/**
 * What the overview shows of the catalog, and in which order: the filter that is typed as one
 * line, `tag:demo health:down acme`, what asks for attention, and the sorting.
 *
 * @module
 */

import { ConditionParser } from "@marianmeres/condition-parser";
import type { CatalogCounts, CatalogItem } from "./types.ts";

/** What a filter and a sort look at. */
export type Listed = Pick<
	CatalogItem,
	| "id"
	| "name"
	| "url"
	| "kind"
	| "lifecycle"
	| "folder"
	| "tags"
	| "appOwners"
	| "deployOwners"
	| "ownerLinks"
	| "check"
	| "frozen"
	| "flags"
> & { health: Pick<CatalogItem["health"], "state"> };

/** The keys, each with what an endpoint has for it. */
const KEYS = {
	health: ({ health }) => [health.state],
	lifecycle: ({ lifecycle }) => [lifecycle ?? "none"],
	kind: ({ kind }) => (kind === null ? [] : [kind]),
	owner: ownerTexts,
	folder: ({ folder }) => (folder === null ? [] : withParents(folder)),
	tag: ({ tags }) => tags,
	frozen: ({ frozen }) => [frozen ? "yes" : "no"],
	check: ({ check }) => [check?.adapter ?? "none"],
	is: ({ flags }) => [
		...(flags.zombie ? ["zombie"] : []),
		...(flags.notTriaged ? ["untriaged"] : []),
		...(flags.noOwner ? ["unowned"] : []),
	],
} satisfies Record<string, (item: Listed) => string[]>;

export type FilterKey = keyof typeof KEYS;

export const FILTER_KEYS = Object.keys(KEYS) as FilterKey[];

export interface Filter {
	/** Values by key, in lower case. An endpoint has to have one of them for every key. */
	values: Map<FilterKey, string[]>;
	/** Texts, in lower case, that all have to be somewhere in the endpoint. */
	words: string[];
}

/** What stands between two spaces. Quotes keep spaces together, also after a key. */
const PIECES = /(?:"(?:\\.|[^"\\])*"?|[^\s"])+/g;

/** Every text is a filter. A key that there is not makes its piece a word, as in a URL. */
export function parseFilter(text: string): Filter {
	const filter: Filter = { values: new Map(), words: [] };
	// Piece by piece, because in a whole line the parser stops at a word between two keys. It
	// would also take "or" and "not" for operators, and there are none here.
	for (const piece of text.match(PIECES) ?? []) {
		const [found] = ConditionParser.parse(piece).meta.expressions;
		const key = found?.key.toLowerCase();
		if (found && key !== undefined && isKey(key)) {
			// the parser reads `a:b:c` as a key, an operator and a value
			const isPlain = found.operator === ConditionParser.DEFAULT_OPERATOR;
			const text = isPlain ? found.value : `${found.operator}:${found.value}`;
			// `acme/` is `acme`, also on the way to `acme/shop`
			const value = key === "folder" ? text.replace(/^\/+|\/+$/g, "") : text;
			// without a value it is still being typed
			if (value === "") continue;
			const values = filter.values.get(key) ?? [];
			filter.values.set(key, [...values, value.toLowerCase()]);
		} else {
			const word = piece.replaceAll('"', "").toLowerCase();
			if (word) filter.words.push(word);
		}
	}
	return filter;
}

/** The folder and those it is in: `acme/shop` is in `acme`, and `acme-old` is not. */
function withParents(folder: string): string[] {
	const names = folder.split("/");
	return names.map((_, index) => names.slice(0, index + 1).join("/"));
}

export function matches(item: Listed, { values, words }: Filter): boolean {
	for (const [key, wanted] of values) {
		const has = KEYS[key](item).map((value) => value.toLowerCase());
		if (!wanted.some((value) => has.includes(value))) return false;
	}
	if (words.length === 0) return true;
	const texts = [
		item.name ?? "",
		item.id,
		item.url ?? "",
		...item.tags,
		...ownerTexts(item),
	].map((text) => text.toLowerCase());
	return words.every((word) => texts.some((text) => text.includes(word)));
}

/** The line with one more value in it, or as it is when it has that one. */
export function addToFilter(text: string, key: FilterKey, value: string): string {
	if (parseFilter(text).values.get(key)?.includes(value.toLowerCase())) return text;
	const isPlain = /^[\p{L}\p{N}._@-]+$/u.test(value);
	const written = isPlain ? value : `"${value.replace(/["\\]/g, "\\$&")}"`;
	return `${text} ${key}:${written}`.trim();
}

/** What asks for attention, the most urgent first, and the filter that shows just that. */
export const ATTENTION = [
	{ count: "down", label: "down", filter: "health:down" },
	{ count: "impaired", label: "impaired", filter: "health:impaired" },
	{ count: "zombie", label: "zombie", filter: "is:zombie" },
	{ count: "notTriaged", label: "not triaged", filter: "is:untriaged" },
	{ count: "noOwner", label: "no owner", filter: "is:unowned" },
	{ count: "frozen", label: "frozen now", filter: "frozen:yes" },
] as const satisfies { count: keyof CatalogCounts; label: string; filter: string }[];

const ATTENTION_FILTERS = ATTENTION.map(({ filter }) => parseFilter(filter));

export const SORTS = ["attention", "name", "kind", "lifecycle"] as const;

export type Sort = (typeof SORTS)[number];

/**
 * A sorted copy. Endpoints that are equal in what it is sorted by are in the order of their
 * names, and those that have nothing there come last.
 *
 * @param lifecycles the names of the configured states, whose order is the order.
 */
export function sortItems<T extends Listed>(
	items: readonly T[],
	sort: Sort,
	lifecycles: readonly string[],
): T[] {
	const orders: Record<Sort, (a: T, b: T) => number> = {
		attention: (a, b) => urgency(a) - urgency(b),
		name: () => 0,
		kind: (a, b) =>
			Number(a.kind === null) - Number(b.kind === null) ||
			compareTexts(a.kind ?? "", b.kind ?? ""),
		lifecycle: (a, b) => stage(a, lifecycles) - stage(b, lifecycles),
	};
	const byName = (a: T, b: T) => compareTexts(a.name ?? a.id, b.name ?? b.id);
	return items.toSorted((a, b) => orders[sort](a, b) || byName(a, b));
}

/** The place of the first thing it asks attention for. */
function urgency(item: Listed): number {
	const at = ATTENTION_FILTERS.findIndex((filter) => matches(item, filter));
	return at < 0 ? ATTENTION_FILTERS.length : at;
}

/** A state that is no longer configured comes after those that are. */
function stage({ lifecycle }: Listed, lifecycles: readonly string[]): number {
	if (lifecycle === null) return lifecycles.length + 1;
	const at = lifecycles.indexOf(lifecycle);
	return at < 0 ? lifecycles.length : at;
}

/** The owners as they are written, and the names that are shown for them. */
function ownerTexts({ appOwners, deployOwners, ownerLinks }: Listed): string[] {
	return [...appOwners, ...deployOwners, ...Object.values(ownerLinks)];
}

function isKey(text: string): text is FilterKey {
	return Object.hasOwn(KEYS, text);
}

const { compare: compareTexts } = new Intl.Collator("en", { numeric: true });
