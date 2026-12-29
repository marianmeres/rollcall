/**
 * One search over everything, for people and agents alike: the endpoints, the freezes that
 * are not over, the agents and the log.
 *
 * All but the log is found through an index in memory. The newest row of the log tells
 * whether the index is still true, because every change writes one in its own transaction.
 * So nothing that writes has to know about the search.
 *
 * @module
 */

import { levenshteinDistance, Searchable } from "@marianmeres/searchable";
import type { AppContext } from "./context.ts";
import { type Agent, listAgents } from "./db/agents.ts";
import { type Freeze, listFreezes } from "./db/freezes.ts";
import { type LogEntry, newestLogId, queryLog } from "./db/log.ts";
import type { MetaValue } from "./db/metadata.ts";
import { phase } from "./freeze-state.ts";
import { buildView, type CatalogItem } from "./view.ts";

export type EndpointHit = Pick<CatalogItem, "id" | "name" | "url" | "health" | "frozen">;

/** In every group but the log the best match comes first. */
export interface SearchResult {
	/** The query as it was sent. */
	q: string;
	endpoints: EndpointHit[];
	/** Running and upcoming ones. */
	freezes: Freeze[];
	/** Also revoked ones, because the log still names them. */
	agents: Agent[];
	/** Newest first. */
	log: LogEntry[];
}

export interface Search {
	/**
	 * Finds what has every word of the query. The beginning of a word is enough, and when
	 * nothing is found that way, a word may have a typo. The log is searched for the query as
	 * it is written.
	 *
	 * @param limit the most hits in a group: 1 to 50, default 20. A number outside is moved to
	 *   the nearer end. The log has 10 at most.
	 */
	search(q: string, limit?: number): Promise<SearchResult>;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_LOG_ROWS = 10;

/**
 * Each word that may have a typo is compared with every word there is, and nothing else runs
 * meanwhile. For a whole text that somebody pasted, this would take seconds.
 */
const MAX_WORDS_WITH_TYPO = 20;

/** What the index is built from. */
interface Source {
	endpoints: CatalogItem[];
	freezes: Freeze[];
	agents: Agent[];
}

export function createSearch({
	db,
	options,
	now,
}: Pick<AppContext, "db" | "options" | "now">): Search {
	let index = new Searchable();
	/** Tells one state of the source from another. `null` before the first search. */
	let indexed: string | null = null;

	/** Everything a search needs, from one moment. */
	const read = async (text: string, logRows: number) => {
		const time = now();
		const at = new Date(time).toISOString();
		return await db.transaction(
			async (tx) => {
				const view = await buildView({ db: tx, options, now: () => time });
				const freezes = await listFreezes(tx);
				const source: Source = {
					endpoints: view.items,
					freezes: freezes.filter((freeze) => phase(freeze, at) !== "past"),
					agents: await listAgents(tx),
				};
				const log = await queryLog(tx, { q: text, limit: logRows });
				return { source, log: log.items, newest: await newestLogId(tx) };
			},
			{ readOnly: true },
		);
	};

	return {
		async search(q, limit) {
			const text = q.trim();
			if (text === "") {
				return { q, endpoints: [], freezes: [], agents: [], log: [] };
			}
			const max = clampLimit(limit);
			const { source, log, newest } = await read(text, Math.min(max, MAX_LOG_ROWS));

			// a freeze that runs to its end is over without a row in the log
			const state = [newest, ...source.freezes.map(({ id }) => id)].join(" ");
			if (state !== indexed) {
				index = buildIndex(source);
				indexed = state;
			}

			const keys = find(index, text);
			const hits = <K extends keyof Source>(kind: K): Source[K][number][] => {
				const byKey = new Map(source[kind].map((one) => [keyOf(kind, one), one]));
				return keys.flatMap((key) => byKey.get(key) ?? []).slice(0, max);
			};
			return {
				q,
				endpoints: hits("endpoints").map(({ id, name, url, health, frozen }) => ({
					id,
					name,
					url,
					health,
					frozen,
				})),
				freezes: hits("freezes"),
				agents: hits("agents"),
				log,
			};
		},
	};
}

function clampLimit(limit: number | undefined): number {
	if (limit === undefined || Number.isNaN(limit)) return DEFAULT_LIMIT;
	return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

/** What the index calls it. The id alone will not do: an endpoint can have any. */
const keyOf = (kind: keyof Source, { id }: { id: string }): string => `${kind}:${id}`;

function buildIndex({ endpoints, freezes, agents }: Source): Searchable {
	// by default `api-prod` is one word, and `prod` would not find it
	const index = new Searchable({ index: "trie", nonWordCharWhitelist: "" });
	const add = (key: string, texts: (string | null)[]) => {
		const text = texts.filter((text) => text !== null).join("\n");
		// not strict: a freeze whose endpoints were all deleted can be without a text
		index.add(splitWords(text), key, false);
	};
	for (const one of endpoints) add(keyOf("endpoints", one), endpointTexts(one));
	for (const one of freezes) {
		add(keyOf("freezes", one), [...one.endpoints, one.forWhom, one.reason]);
	}
	for (const one of agents) add(keyOf("agents", one), [one.name]);
	return index;
}

function endpointTexts(item: CatalogItem): (string | null)[] {
	const metaTexts = (values: Record<string, MetaValue>) =>
		Object.entries(values).flatMap(([key, { value }]) => [key, value]);
	return [
		item.name,
		item.id,
		item.url,
		item.kind,
		item.folder,
		...item.tags,
		...item.appOwners,
		...item.deployOwners,
		item.hosting,
		...item.links.flatMap(({ label, url }) => [label, url]),
		item.notes,
		...metaTexts(item.meta),
		...metaTexts(item.agentMeta),
	];
}

/** The index takes an underscore for a letter, and ids and metadata keys can have some. */
const splitWords = (text: string): string => text.replaceAll("_", " ");

/** The keys of all that matches, the best match first. */
function find(index: Searchable, text: string): string[] {
	const words = index.toWords(splitWords(text), true);
	const query = words.join(" ");
	const keys = index.search(query, "prefix");
	if (keys.length > 0 || words.length > MAX_WORDS_WITH_TYPO) return keys;
	return index.search(query, "fuzzy", { maxDistance: 1, distanceFn: typos });
}

/**
 * How many typos are between a word of the query and one of the index. A typo is a letter
 * that is wrong, missing or too much, or two that are swapped. The beginning of a word has
 * none, so that a typo in one word does not ask for the other words in full.
 */
function typos(word: string, indexed: string): number {
	if (indexed.startsWith(word)) return 0;
	const canHaveOne =
		// in a short word another letter makes another word, and a long one is a key or a hash
		word.length >= 3 &&
		word.length <= 64 &&
		Math.abs(word.length - indexed.length) <= 1;
	return canHaveOne
		? levenshteinDistance(word, indexed, { damerau: true })
		: Number.POSITIVE_INFINITY;
}
