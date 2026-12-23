/**
 * The catalog as one readable document: written out, and applied to this instance or to
 * another one.
 *
 * An import is a row of ordinary writes in one transaction, so every rule and every log row
 * is the same as for a single write. It creates and changes, and it never deletes: what the
 * document lacks stays as it is.
 *
 * @module
 */

import type { Driver } from "@marianmeres/sqlkit";
import type { Actor } from "./actor.ts";
import { type Bus, holdBack } from "./bus.ts";
import type { AppContext } from "./context.ts";
import { type Check, listChecks, type NewCheck, setCheck } from "./db/checks.ts";
import { type Edge, listEdges, putDependency } from "./db/dependencies.ts";
import {
	type Endpoint,
	listEndpoints,
	upsertEndpoint,
	validateId,
} from "./db/endpoints.ts";
import { createFreeze, type Freeze, listFreezes, type NewFreeze } from "./db/freezes.ts";
import { appendLog } from "./db/log.ts";
import { listMetadata, type MetaValue, setMetadata } from "./db/metadata.ts";
import { ApiError, invalid } from "./errors.ts";
import { phase } from "./freeze-state.ts";

/** What the document looks like. A change that an older rollcall cannot read makes it 2. */
const FORMAT = 1;

export interface CatalogDocument extends Catalog {
	rollcall: { format: typeof FORMAT; exportedAt: string; instance: string };
}

interface Catalog {
	/** Every endpoint, by id. */
	endpoints: ExportedEndpoint[];
	/** The running and the upcoming ones, by their start. */
	freezes: ExportedFreeze[];
}

/** An endpoint without who changed it and when. That is in the log, which stays here. */
export interface ExportedEndpoint
	extends Omit<Endpoint, "createdAt" | "createdBy" | "updatedAt" | "updatedBy"> {
	/** The people's metadata. */
	meta: Record<string, string>;
	/** The agents' metadata. */
	agentMeta: Record<string, string>;
	/** As it is stored, so a timing that is `null` follows the instance. `null` without one. */
	check: Check | null;
	dependsOn: Pick<Edge, "to" | "required" | "source">[];
}

export type ExportedFreeze = Pick<
	Freeze,
	"id" | "endpoints" | "from" | "to" | "forWhom" | "reason"
>;

/** Something in the document that cannot be used. */
export interface ImportProblem {
	/** Where it is: `endpoints[3].lifecycle`. */
	path: string;
	code: string;
	message: string;
	details: unknown;
}

/** What an import changed, or would. */
export interface ImportCounts {
	/**
	 * The endpoints of the document. `updated` is one of which anything changed, also only
	 * its metadata, its check or its dependencies.
	 */
	endpoints: { created: number; updated: number; unchanged: number };
	/** The checks that were set or changed, those of new endpoints included. */
	checks: number;
	/** The dependencies that were added or changed, in the same way. */
	dependencies: number;
	/** The freezes that were created. */
	freezes: number;
}

/** The counts are all zero when there are problems, because nothing is applied then. */
export interface ImportReport extends ImportCounts {
	dryRun: boolean;
	/** `false` for a dry run, and when there are problems. */
	applied: boolean;
	problems: ImportProblem[];
}

/** The catalog, without what was found out about it, the log, the agents and the people. */
export async function exportCatalog({
	db,
	now,
	options,
}: Pick<AppContext, "db" | "now" | "options">): Promise<CatalogDocument> {
	const exportedAt = new Date(now()).toISOString();
	const catalog = await db.transaction((tx) => readCatalog(tx, exportedAt), {
		readOnly: true,
	});
	return {
		rollcall: { format: FORMAT, exportedAt, instance: options.instanceName },
		...catalog,
	};
}

type ImportContext = Pick<AppContext, "db" | "now" | "options"> & {
	bus: Pick<Bus, "publish">;
};

/**
 * Applies a document. An endpoint is created, or the fields it has in the document are
 * changed, where `null` clears one. Metadata, a check and dependencies are set when they are
 * there. A freeze is created unless one with its id exists or it is over.
 *
 * All of it is applied or nothing: one part that is refused is enough, and the report names
 * every such part. A dry run does the same work and then undoes it, so its report is what a
 * real run gives.
 *
 * @throws {ApiError} `bad_value` when the request itself cannot be used.
 */
export async function importCatalog(
	ctx: ImportContext,
	actor: Readonly<Actor>,
	document: unknown,
	{ dryRun = false }: { dryRun?: boolean } = {},
): Promise<ImportReport> {
	const parsed = asObject(document, "document", { field: "document" });
	// anything else than a clear "no" must not write by mistake
	if (typeof dryRun !== "boolean") {
		throw invalid("bad_value", "dryRun must be true or false", { field: "dryRun" });
	}

	const problems: ImportProblem[] = [];
	let counts: ImportCounts = {
		endpoints: { created: 0, updated: 0, unchanged: 0 },
		checks: 0,
		dependencies: 0,
		freezes: 0,
	};
	const undo = new Error("nothing of this import is to be kept");
	const { bus, release } = holdBack(ctx.bus);
	try {
		await ctx.db.savepoint(async (tx) => {
			// all of it happens at one moment
			const time = ctx.now();
			const now = () => time;
			const at = new Date(time).toISOString();

			const before = await readCatalog(tx, at);
			const inside = { ...ctx, db: tx, now, bus };
			const size = await applyDocument(inside, actor, parsed, before, problems);
			if (problems.length > 0) throw undo;
			counts = countChanges(before, await readCatalog(tx, at), size);
			if (dryRun) throw undo;

			const { endpoints, freezes } = counts;
			if (endpoints.created + endpoints.updated + freezes === 0) return;
			await appendLog(tx, now, actor, {
				action: "transfer.import",
				summary:
					`Imported a catalog: endpoints created ${endpoints.created}, ` +
					`changed ${endpoints.updated}; freezes created ${freezes}`,
				data: counts,
			});
		});
		release();
	} catch (e) {
		if (e !== undo) throw e;
	}
	return { dryRun, applied: !dryRun && problems.length === 0, ...counts, problems };
}

async function readCatalog(db: Driver, at: string): Promise<Catalog> {
	const metadata = await listMetadata(db);
	const checks = await listChecks(db);
	const edges = Map.groupBy(await listEdges(db), ({ from }) => from);
	const endpoints = (await listEndpoints(db)).map((endpoint): ExportedEndpoint => {
		const { createdAt, createdBy, updatedAt, updatedBy, ...fields } = endpoint;
		const { meta, agentMeta } = metadata.get(endpoint.id) ?? {};
		return {
			...fields,
			meta: plainValues(meta),
			agentMeta: plainValues(agentMeta),
			check: checks.get(endpoint.id) ?? null,
			dependsOn: (edges.get(endpoint.id) ?? []).map(({ to, required, source }) => ({
				to,
				required,
				source,
			})),
		};
	});
	const freezes = (await listFreezes(db))
		// one whose endpoints were all deleted protects nothing, and no import would take it
		.filter((freeze) => phase(freeze, at) !== "past" && freeze.endpoints.length > 0)
		.map(
			({ id, endpoints, from, to, forWhom, reason }): ExportedFreeze => ({
				id,
				endpoints,
				from,
				to,
				forWhom,
				reason,
			}),
		);
	return { endpoints, freezes };
}

const plainValues = (values: Record<string, MetaValue> = {}): Record<string, string> =>
	Object.fromEntries(Object.entries(values).map(([key, { value }]) => [key, value]));

/** Compares the catalog before and after. `size` is how many endpoints the document has. */
function countChanges(before: Catalog, after: Catalog, size: number): ImportCounts {
	const old = new Map(before.endpoints.map((endpoint) => [endpoint.id, endpoint]));
	let created = 0;
	let updated = 0;
	let checks = 0;
	let dependencies = 0;
	for (const endpoint of after.endpoints) {
		const was = old.get(endpoint.id);
		if (!was) created++;
		else if (!isSame(was, endpoint)) updated++;
		if (!isSame(was?.check ?? null, endpoint.check)) checks++;
		dependencies += endpoint.dependsOn.filter(
			(edge) => !was?.dependsOn.some((other) => isSame(other, edge)),
		).length;
	}
	return {
		endpoints: { created, updated, unchanged: size - created - updated },
		checks,
		dependencies,
		freezes: after.freezes.length - before.freezes.length,
	};
}

/** Two values that are written as the same JSON, as in the log. */
const isSame = (a: unknown, b: unknown): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

/** Where a refused value is, below the part that was written. The errors have it. */
interface Place {
	field?: string;
	index?: number;
	key?: string;
}

/** An endpoint or a freeze of the document whose id can be used. */
interface Entry {
	path: string;
	id: string;
	/** All but the id. */
	rest: Record<string, unknown>;
}

/**
 * Writes everything the document has. A part that is refused is added to the problems, and
 * the others are written without it: that finds all problems at once, and is undone.
 *
 * @returns how many endpoints the document has.
 */
async function applyDocument(
	ctx: ImportContext,
	actor: Readonly<Actor>,
	document: Record<string, unknown>,
	before: Catalog,
	problems: ImportProblem[],
): Promise<number> {
	const { db } = ctx;

	/** @returns where the refused value is, or `null` when nothing was refused. */
	async function attempt(path: string, write: () => unknown): Promise<Place | null> {
		try {
			await write();
			return null;
		} catch (e) {
			if (!(e instanceof ApiError)) throw e;
			const { code, message, details } = e;
			const place = placeOf(e);
			problems.push({ path: pathOf(path, place), code, message, details });
			return place;
		}
	}

	/** Writes an object. A field or a key that is refused is left out of the next try. */
	async function writeParts(
		path: string,
		name: "field" | "key",
		parts: Record<string, unknown>,
		write: (parts: Record<string, unknown>) => Promise<unknown>,
	): Promise<void> {
		const rest = { ...parts };
		for (;;) {
			const refused = (await attempt(path, () => write(rest)))?.[name];
			if (refused === undefined || !Object.hasOwn(rest, refused)) return;
			delete rest[refused];
		}
	}

	async function readEntries(
		name: "endpoints" | "freezes",
		checkId: (id: string) => void,
	): Promise<Entry[]> {
		const entries: Entry[] = [];
		const seen = new Set<string>();
		await attempt("", async () => {
			for (const [index, value] of asList(document[name], name).entries()) {
				const path = `${name}[${index}]`;
				await attempt(path, () => {
					const { id: given, ...rest } = asObject(value, path);
					const id = given as string;
					checkId(id);
					if (seen.has(id)) {
						throw invalid("duplicate_id", `${id} is in the document twice`, {
							field: "id",
						});
					}
					seen.add(id);
					entries.push({ path, id, rest });
				});
			}
		});
		return entries;
	}

	async function importEndpoint({ path, id, rest }: Entry): Promise<void> {
		const { meta, agentMeta, check, dependsOn, ...fields } = rest;
		await writeParts(path, "field", fields, (fields) =>
			// a document that says `null` knows that there is no check
			upsertEndpoint(db, ctx, actor, id, fields, {
				withoutCheck: check !== undefined,
			}),
		);
		await importMetadata(path, id, "meta", meta);
		await importMetadata(path, id, "agentMeta", agentMeta);
		if (check !== undefined && check !== null) {
			await attempt(`${path}.check`, () => {
				const input = asObject(check, "check") as unknown as NewCheck;
				return setCheck(db, ctx, actor, id, input);
			});
		}
		await attempt(path, async () => {
			for (const [index, edge] of asList(dependsOn, "dependsOn").entries()) {
				await attempt(`${path}.dependsOn[${index}]`, () =>
					importDependency(id, edge),
				);
			}
		});
	}

	async function importMetadata(
		path: string,
		id: string,
		field: "meta" | "agentMeta",
		values: unknown,
	): Promise<void> {
		if (values === undefined) return;
		if (!isObject(values)) {
			await attempt(path, () => asObject(values, field, { field }));
			return;
		}
		const level = field === "meta" ? "people" : "agents";
		await writeParts(path, "key", values, (values) => {
			const removed = Object.keys(values).find((key) => values[key] === null);
			if (removed !== undefined) {
				throw invalid(
					"bad_value",
					`The value of ${removed} must be text: an import removes no key`,
					{ field, key: removed },
				);
			}
			return setMetadata(
				db,
				ctx,
				actor,
				id,
				level,
				values as Record<string, string>,
				// to import is to confirm, and a person's change of these is logged as such
				{ confirmed: level === "agents" },
			);
		});
	}

	async function importDependency(id: string, edge: unknown): Promise<void> {
		const { to, required, source, ...others } = asObject(edge, "A dependency");
		refuseOthers(others, ["to", "required", "source"]);
		if (source !== undefined && source !== "user" && source !== "agent") {
			throw invalid("bad_value", "source must be user or agent", {
				field: "source",
			});
		}
		// what they hold is checked by the write
		await putDependency(
			db,
			ctx,
			actor,
			id,
			to as string,
			required as boolean | undefined,
			{ source },
		);
	}

	const { rollcall, endpoints: _, freezes: __, ...others } = document;
	const format = isObject(rollcall) ? rollcall.format : undefined;
	const unreadable = await attempt("rollcall.format", () => {
		if (format === FORMAT) return;
		throw invalid(
			"unknown_format",
			`This rollcall reads exports of the format ${FORMAT}, and this is not one`,
		);
	});
	// what it means by the rest is not known then
	if (unreadable) return 0;
	await attempt("", () => refuseOthers(others, ["rollcall", "endpoints", "freezes"]));

	// The existing ones first. A URL that one of them gives up may be that of a new one.
	const known = new Set(before.endpoints.map(({ id }) => id));
	const endpoints = await readEntries("endpoints", validateId);
	const isNew = ({ id }: Entry) => !known.has(id);
	for (const entry of endpoints) if (!isNew(entry)) await importEndpoint(entry);
	for (const entry of endpoints) if (isNew(entry)) await importEndpoint(entry);

	const taken = new Set((await listFreezes(db)).map(({ id }) => id));
	for (const { path, id, rest } of await readEntries("freezes", validateFreezeId)) {
		if (taken.has(id) || isOver(rest.to, ctx.now())) continue;
		await attempt(path, () =>
			createFreeze(db, ctx, actor, rest as unknown as NewFreeze, { id }),
		);
	}
	return endpoints.length;
}

/** Whether the end of a freeze has passed. What is no time is for the write to refuse. */
const isOver = (to: unknown, now: number): boolean =>
	typeof to === "string" && Date.parse(to) <= now;

/** A freeze keeps its id, so that the same document does not create it a second time. */
function validateFreezeId(id: string): void {
	if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return;
	throw invalid("bad_id", "The id of a freeze is a UUID in lower case", {
		field: "id",
	});
}

function placeOf({ code, details }: ApiError): Place {
	// it names the endpoint in the way, and not the field
	if (code === "url_in_use") return { field: "url" };
	return isObject(details) ? details : {};
}

/** The path of the part and the place in it as one: `endpoints[3].links[1]`. */
function pathOf(path: string, { field, index, key }: Place): string {
	const steps = [path, field, key].filter((step) => step !== undefined && step !== "");
	return steps.join(".") + (index === undefined ? "" : `[${index}]`);
}

function refuseOthers(others: object, allowed: string[]): void {
	const [field] = Object.keys(others);
	if (field === undefined) return;
	throw invalid(
		"unknown_field",
		`${field} is not one of the fields: ${allowed.join(", ")}`,
		{ field, allowed },
	);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function asObject(
	value: unknown,
	name: string,
	details: Place | null = null,
): Record<string, unknown> {
	if (isObject(value)) return value;
	throw invalid("bad_value", `${name} must be an object`, details);
}

/** A list that is not there is empty. */
function asList(value: unknown = [], field: string): unknown[] {
	if (Array.isArray(value)) return value;
	throw invalid("bad_value", `${field} must be a list`, { field });
}
