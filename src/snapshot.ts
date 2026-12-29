/**
 * The whole catalog in one read, for a program that is about to work on a deployment: what
 * must not be touched now, what needs attention, and everything known about each endpoint.
 * Pure functions over the catalog view and the stored freezes.
 *
 * @module
 */

import type { Freeze } from "./db/freezes.ts";
import type { MetaValue } from "./db/metadata.ts";
import {
	type CoveringFreeze,
	type Frozen,
	type FrozenBy,
	frozenNow,
	phase,
	withProtects,
} from "./freeze-state.ts";
import type { Health } from "./graph.ts";
import { namer } from "./people.ts";
import { oneLine } from "./text.ts";
import type { CatalogCounts, CatalogItem, CatalogView } from "./view.ts";

export interface SnapshotMeta {
	/** The instance's name. */
	instance: string;
	/** The moment the view and the freezes were read at, as an ISO string in UTC. */
	generatedAt: string;
	/** Of rollcall itself. */
	version: string;
}

export interface Snapshot {
	rollcall: SnapshotMeta;
	/** What must not be touched now, also when it is only required by a listed endpoint. */
	frozenNow: ({ id: string; name: string | null } & Frozen)[];
	counts: CatalogCounts;
	/** Every endpoint, by id. */
	endpoints: CatalogItem[];
	/** By their start. */
	freezes: { running: CoveringFreeze[]; upcoming: CoveringFreeze[] };
}

/** The snapshot as data. Past freezes are left out. */
export function snapshotJson(
	{ items, counts, graph }: CatalogView,
	freezes: Freeze[],
	meta: SnapshotMeta,
): Snapshot {
	const inPhase = (which: "running" | "upcoming") =>
		freezes
			.filter((freeze) => phase(freeze, meta.generatedAt) === which)
			.map((freeze) => withProtects(freeze, graph));
	return {
		rollcall: meta,
		frozenNow: items.flatMap(({ id, name, frozen }) =>
			frozen ? [{ id, name, ...frozen }] : [],
		),
		counts,
		endpoints: items,
		freezes: { running: inPhase("running"), upcoming: inPhase("upcoming") },
	};
}

/**
 * The snapshot as one markdown document.
 *
 * Nothing that somebody wrote into the catalog can change its structure: a value is on one
 * line behind its name, and the notes are the content of a list item, which ends whatever
 * they left open. So a line that starts with `#` is always one of the document's own.
 */
export function snapshotMarkdown(
	view: CatalogView,
	freezes: Freeze[],
	meta: SnapshotMeta,
): string {
	const { items, graph, people } = view;
	const nameOf = namer(people);
	const upcoming = freezes
		.filter((freeze) => phase(freeze, meta.generatedAt) === "upcoming")
		// what each of them covers once it has started
		.map((freeze) => ({ freeze, covers: frozenNow([freeze], graph, freeze.from) }));

	const lines = [
		`# ${oneLine(meta.instance)}: snapshot of ${meta.generatedAt}`,
		"",
		"## Frozen now: do not deploy or restart",
		"",
		...frozenLines(items),
		"",
		"## Needs attention",
		"",
		...attentionLines(items),
		"",
		`Endpoints in the catalog: ${items.length}. Each has a section below. What is not ` +
			"set is left out, and a value is on one line. `GET /api/snapshot` has all of it " +
			"as JSON, every value as it was written. `GET /api/guide.md` has the rules and " +
			"the routes.",
	];
	for (const item of items) {
		const ahead = upcoming.flatMap(({ freeze, covers }) =>
			(covers.get(item.id) ?? []).map((by) => `from ${freeze.from} ${span(by)}`),
		);
		lines.push("", `## ${item.id}`, "", ...endpointLines(item, ahead, nameOf));
	}
	return `${lines.join("\n")}\n`;
}

/** The words of PRODUCT 5.2. */
const HEALTH_WORDS: Record<Health, string> = {
	up: "up",
	impaired: "impaired",
	down: "down",
	unknown: "no result yet",
	none: "not monitored",
};

/** One line of a list. Whatever the text holds, it stays one line. */
const bullet = (text: string, depth = 0): string =>
	`${"  ".repeat(depth)}- ${oneLine(text)}`;

/** A line with others below it, and nothing at all when there are none. */
const nested = (title: string, texts: string[]): string[] =>
	texts.length === 0 ? [] : [bullet(title), ...texts.map((text) => bullet(text, 1))];

function frozenLines(items: CatalogItem[]): string[] {
	const lines = items.flatMap(({ id, name, frozen }) => {
		if (!frozen) return [];
		const who = name ? `${id} (${name})` : id;
		return nested(`${who}: until ${frozen.until}`, frozen.by.map(span));
	});
	return lines.length > 0 ? lines : ["Nothing is frozen."];
}

/** `until 2026-12-24T17:00:00.000Z, through acme-api, for Jana (sales): client demo` */
function span({ until, via, forWhom, reason }: FrozenBy): string {
	const through = via === null ? "" : `, through ${via}`;
	const whom = forWhom === null ? "" : `, for ${forWhom}`;
	return `until ${until}${through}${whom}${reason === null ? "" : `: ${reason}`}`;
}

function attentionLines(items: CatalogItem[]): string[] {
	const line = (
		title: string,
		has: (item: CatalogItem) => boolean,
		name: (item: CatalogItem) => string = ({ id }) => id,
	): string[] => {
		const found = items.filter(has);
		return found.length === 0
			? []
			: [bullet(`${title}: ${found.map(name).join(", ")}`)];
	};
	const withCauses = ({ id, health }: CatalogItem) =>
		`${id} (${rootCauses(health.rootCauses)})`;
	const lines = [
		...line("Down", ({ health }) => health.state === "down", withCauses),
		...line("Impaired", ({ health }) => health.state === "impaired", withCauses),
		...line(
			"Zombie, up although its lifecycle says that it should not be",
			({ flags }) => flags.zombie,
		),
		...line("Not triaged, no lifecycle is set", ({ flags }) => flags.notTriaged),
		...line("No owner", ({ flags }) => flags.noOwner),
	];
	return lines.length > 0 ? lines : ["Nothing needs attention."];
}

const rootCauses = (ids: string[]): string =>
	`root ${ids.length === 1 ? "cause" : "causes"}: ${ids.join(", ")}`;

/** All that is known about one endpoint. Its fields have the names they have in the API. */
function endpointLines(
	item: CatalogItem,
	upcomingFreezes: string[],
	nameOf: (who: string) => string,
): string[] {
	const field = (name: string, value: string | null) =>
		value === null || value === "" ? [] : [bullet(`${name}: ${value}`)];
	return [
		...field("name", item.name),
		...field("url", item.url),
		...field("kind", item.kind),
		...field("lifecycle", item.lifecycle),
		...field("folder", item.folder),
		...field("tags", item.tags.join(", ")),
		...field("appOwners", item.appOwners.join(", ")),
		...field("deployOwners", item.deployOwners.join(", ")),
		...field("hosting", item.hosting),
		...nested(
			"links:",
			item.links.map(({ label, url }) => `${label}: ${url}`),
		),
		...healthLines(item),
		...field("flags", flagsOf(item).join(", ")),
		...(item.frozen
			? nested(`frozen: until ${item.frozen.until}`, item.frozen.by.map(span))
			: [bullet("frozen: no")]),
		...nested("upcoming freezes:", upcomingFreezes),
		...nested(
			"dependsOn:",
			item.dependsOn.map(({ to, ref, required }) =>
				to === null
					? `${ref} (${need(required)}, not in the catalog)`
					: `${to} (${need(required)})`,
			),
		),
		...nested(
			"neededBy:",
			item.neededBy.map(({ from, required }) => `${from} (${need(required)})`),
		),
		...nested("meta:", metaTexts(item.meta)),
		...nested("agentMeta:", metaTexts(item.agentMeta)),
		bullet(`created: ${item.createdAt} by ${nameOf(item.createdBy)}`),
		bullet(`updated: ${item.updatedAt} by ${nameOf(item.updatedBy)}`),
		...noteLines(item.notes),
	];
}

const need = (required: boolean): string => (required ? "required" : "optional");

const metaTexts = (values: Record<string, MetaValue>): string[] =>
	Object.entries(values).map(([key, { value }]) => `${key}: ${value}`);

function healthLines({ health, check }: CatalogItem): string[] {
	const { state, own, since, last, flags } = health;
	const parts = [HEALTH_WORDS[state]];
	if (health.rootCauses.length > 0) parts.push(rootCauses(health.rootCauses));
	if (since !== null && (own === "up" || own === "down")) {
		parts.push(`its own check says ${own} since ${since}`);
	}
	const lines = [bullet(`health: ${parts.join("; ")}`)];

	if (last) {
		const outcome = [last.ok ? "passed" : "failed"];
		if (last.message !== null) outcome.push(last.message);
		else if (last.status !== null) outcome.push(`HTTP ${last.status}`);
		outcome.push(`${last.ms} ms`, ...flags);
		lines.push(bullet(`last check: ${last.at}, ${outcome.join(", ")}`));
	}
	if (check) {
		const { adapter, settings, intervalSec, timeoutSec, downAfter } = check;
		const how = [
			`${adapter} every ${intervalSec} s`,
			`time limit ${timeoutSec} s`,
			`down after failures in a row: ${downAfter}`,
		];
		if (Object.keys(settings).length > 0) {
			how.push(`settings ${JSON.stringify(settings)}`);
		}
		lines.push(bullet(`check: ${how.join(", ")}`));
	}
	return lines;
}

function flagsOf({ flags, inCycle }: CatalogItem): string[] {
	const words: string[] = [];
	if (flags.zombie) words.push("zombie");
	if (flags.notTriaged) words.push("not triaged");
	if (flags.noOwner) words.push("no owner");
	if (inCycle) words.push("in a circle of dependencies");
	return words;
}

/** The notes as they were written, except for the headings, inside the list item. */
function noteLines(notes: string | null): string[] {
	if (notes === null) return [];
	const lines = lowerHeadings(notes.trimEnd(), 3);
	return ["- notes:", "", ...lines.map((line) => (line === "" ? "" : `  ${line}`))];
}

/** Opens or closes a block of code, also as the content of a list item or a quote. */
const FENCE = /^\s*(?:(?:>|[-+*]|\d+[.)])\s*)*(`{3,}|~{3,})([^`]*)$/;
const HEADING = /^( {0,3})(#{1,6})(?=[ \t]|$)/;
/** Below a line of text, it makes that a heading of level 1 or 2. */
const UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
/** Starts something that is not a paragraph, so a line below is no underline. */
const NOT_TEXT = /^(?: {4}|\t|\s*(?:$|[>|]|[-+*]\s|\d+[.)]\s|[-*_][-*_ ]{2,}$))/;

/**
 * Moves the headings of a markdown text down, to level 6 at most, and leaves code alone.
 *
 * It reads lines and does not know all of markdown. That is enough, because the notes are
 * kept apart by where they are put, and the levels only tell a reader what belongs to what.
 *
 * @returns the lines.
 */
function lowerHeadings(markdown: string, by: number): string[] {
	const marks = (level: number) => "#".repeat(Math.min(level + by, 6));
	const lines: string[] = [];
	let fence: string | null = null;
	/** Whether the line before can be a heading with an underline. */
	let afterText = false;
	for (const line of markdown.split(/\r\n|[\r\n\u2028\u2029]/)) {
		const wasText = afterText;
		afterText = false;

		const [, fenceMarks = "", info = ""] = FENCE.exec(line) ?? [];
		if (fence !== null) {
			lines.push(line);
			if (fenceMarks.startsWith(fence) && info.trim() === "") fence = null;
			continue;
		}
		if (fenceMarks !== "") {
			fence = fenceMarks;
			lines.push(line);
			continue;
		}
		if (HEADING.test(line)) {
			lines.push(
				line.replace(HEADING, (_, indent, own) => indent + marks(own.length)),
			);
			continue;
		}
		const underline = wasText ? UNDERLINE.exec(line)?.[1] : undefined;
		if (underline !== undefined) {
			const title = lines.pop() ?? "";
			lines.push(`${marks(underline.startsWith("=") ? 1 : 2)} ${title.trim()}`);
			continue;
		}
		afterText = !NOT_TEXT.test(line);
		lines.push(line);
	}
	return lines;
}
