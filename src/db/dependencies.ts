/**
 * The dependency edges: "A depends on B", required or optional.
 *
 * B is written as an endpoint id or as a URL, and need not be in the catalog. This module
 * keeps the text; which endpoint it means is for the graph functions to say.
 *
 * @module
 */

import {
	type Driver,
	decode,
	decodeRow,
	deleteFrom,
	insert,
	type Row,
	sql,
	update,
} from "@marianmeres/sqlkit";
import type { Actor } from "../actor.ts";
import { forbidden, invalid } from "../errors.ts";
import { parseUrl, urlKey } from "../url.ts";
import { diffFields } from "./diff.ts";
import {
	type CatalogContext,
	type Endpoint,
	isId,
	requireEndpoint,
} from "./endpoints.ts";
import { appendLog } from "./log.ts";

export interface Edge {
	/** The id of the endpoint that depends. */
	from: string;
	/** What it depends on: an endpoint id in lower case, or a URL as it was written. */
	to: string;
	required: boolean;
	/** The kind of actor that added the edge. A declared list replaces only its own kind's. */
	source: "user" | "agent";
	/** The actor's name. */
	createdBy: string;
	createdAt: string;
}

/** One entry of a declared list. `required` defaults to `true`. */
export interface DeclaredDependency {
	to: string;
	required?: boolean;
}

/**
 * Adds one edge, or changes whether an existing one is required. A changed edge still
 * counts as added by whoever added it.
 *
 * @param opts.source the kind of actor that the edge counts as added by, also when it is
 *   there already. For an import, which brings the edges of both kinds.
 * @returns the edge as it is now.
 * @throws {ApiError} `unknown_endpoint`, `bad_dependency` for a text that is neither an id
 *   nor a URL, `self_dependency`.
 */
export async function putDependency(
	db: Driver,
	ctx: Pick<CatalogContext, "now">,
	actor: Readonly<Actor>,
	from: string,
	to: string,
	required = true,
	opts: { source?: Edge["source"] } = {},
): Promise<Edge> {
	const source = opts.source ?? sourceOf(actor);
	const ref = checkRef(to);
	checkRequired(required);

	return await db.savepoint(async (tx) => {
		assertNotSelf(await requireEndpoint(tx, from), ref);
		const before = (await edgesFrom(tx, from)).find((edge) => edge.to === ref);

		const time = ctx.now();
		if (before) {
			const edge: Edge = {
				...before,
				required,
				source: opts.source ?? before.source,
			};
			const changes = diffFields(before, edge, ["required", "source"]);
			if (Object.keys(changes).length === 0) return before;

			await updateEdge(tx, edge);
			const addedBy = edge.source === "agent" ? "an agent" : "a person";
			await appendLog(tx, () => time, actor, {
				action: "dependency.updated",
				endpointId: from,
				summary:
					`Changed dependency of ${from} on ${ref} to ${word(required)}` +
					(changes.source ? `, as added by ${addedBy}` : ""),
				data: { to: ref, ...changes },
			});
			return edge;
		}

		const edge: Edge = {
			from,
			to: ref,
			required,
			source,
			createdBy: actor.name,
			createdAt: new Date(time).toISOString(),
		};
		await insertEdge(tx, edge);
		await appendLog(tx, () => time, actor, {
			action: "dependency.added",
			endpointId: from,
			summary: `Added ${word(required)} dependency of ${from} on ${ref}`,
			data: { to: ref, required },
		});
		return edge;
	});
}

/**
 * Removes one edge, whoever added it.
 *
 * @returns whether there was one.
 */
export async function removeDependency(
	db: Driver,
	ctx: Pick<CatalogContext, "now">,
	actor: Readonly<Actor>,
	from: string,
	to: string,
): Promise<boolean> {
	const ref = checkRef(to);
	return await db.savepoint(async (tx) => {
		const edge = (await edgesFrom(tx, from)).find((edge) => edge.to === ref);
		if (!edge) return false;
		await deleteEdge(tx, from, ref);
		await appendLog(tx, ctx.now, actor, {
			action: "dependency.removed",
			endpointId: from,
			summary: `Removed dependency of ${from} on ${ref}`,
			data: { to: ref, required: edge.required, source: edge.source },
		});
		return true;
	});
}

/**
 * Makes the list the whole set of edges that this kind of actor has added: an agent's list
 * replaces what agents added, a person's what people added.
 *
 * An edge of the other kind is never touched. One that is in the list too stays the other
 * kind's, as it is, and is not added a second time. When the list names one target twice,
 * the last entry counts.
 *
 * One call writes one log row, with this kind's edges before and after, and none when it
 * changes nothing.
 *
 * @returns the targets of the edges that were added and removed. An edge that only became
 *   required or optional is in neither; the log row has it.
 * @throws {ApiError} as `putDependency` does. Then nothing is written.
 */
export async function declareDependencies(
	db: Driver,
	ctx: Pick<CatalogContext, "now">,
	actor: Readonly<Actor>,
	from: string,
	list: DeclaredDependency[],
): Promise<{ added: string[]; removed: string[] }> {
	const source = sourceOf(actor);
	const declared = checkList(list);

	return await db.savepoint(async (tx) => {
		const endpoint = await requireEndpoint(tx, from);
		for (const ref of declared.keys()) assertNotSelf(endpoint, ref);

		const time = ctx.now();
		const existing = new Map((await edgesFrom(tx, from)).map((e) => [e.to, e]));
		const before = [...existing.values()].filter((e) => e.source === source);
		const added: string[] = [];
		const updated: string[] = [];
		for (const [to, required] of declared) {
			const edge = existing.get(to);
			if (!edge) {
				await insertEdge(tx, {
					from,
					to,
					required,
					source,
					createdBy: actor.name,
					createdAt: new Date(time).toISOString(),
				});
				added.push(to);
			} else if (edge.source === source && edge.required !== required) {
				await updateEdge(tx, { ...edge, required });
				updated.push(to);
			}
		}
		const removed = before.map((e) => e.to).filter((to) => !declared.has(to));
		for (const to of removed) await deleteEdge(tx, from, to);

		if (added.length + updated.length + removed.length > 0) {
			const after = (await edgesFrom(tx, from)).filter((e) => e.source === source);
			await appendLog(tx, () => time, actor, {
				action: "dependency.declared",
				endpointId: from,
				summary:
					`Declared dependencies of ${from}: ${added.length} added, ` +
					`${updated.length} changed, ${removed.length} removed`,
				data: { before: before.map(toDeclared), after: after.map(toDeclared) },
			});
		}
		return { added, removed };
	});
}

/** Every edge, by the endpoint that depends and then by what it depends on. */
export async function listEdges(db: Driver): Promise<Edge[]> {
	const { rows } = await db.query(
		sql`select * from dependency order by from_id, to_ref`,
	);
	return rows.map(toEdge);
}

async function edgesFrom(db: Driver, from: string): Promise<Edge[]> {
	const { rows } = await db.query(
		sql`select * from dependency where from_id = ${from} order by to_ref`,
	);
	return rows.map(toEdge);
}

async function insertEdge(db: Driver, edge: Edge): Promise<void> {
	await db.query(
		insert("dependency", {
			from_id: edge.from,
			to_ref: edge.to,
			required: edge.required,
			source: edge.source,
			created_at: edge.createdAt,
			created_by: edge.createdBy,
		}),
	);
}

async function updateEdge(
	db: Driver,
	{ from, to, required, source }: Edge,
): Promise<void> {
	await db.query(
		update("dependency", { required, source }, { from_id: from, to_ref: to }),
	);
}

async function deleteEdge(db: Driver, from: string, to: string): Promise<void> {
	await db.query(deleteFrom("dependency", { from_id: from, to_ref: to }));
}

function toEdge(row: Row): Edge {
	const r = decodeRow(row, { required: decode.bool });
	return {
		from: r.from_id as string,
		to: r.to_ref as string,
		required: r.required === true,
		source: r.source as Edge["source"],
		createdBy: r.created_by as string,
		createdAt: r.created_at as string,
	};
}

const toDeclared = ({ to, required }: Edge) => ({ to, required });

const word = (required: boolean) => (required ? "required" : "optional");

/** An edge belongs to people or to agents. rollcall itself has none to add. */
function sourceOf(actor: Readonly<Actor>): Edge["source"] {
	if (actor.kind === "system") {
		throw forbidden("system_actor", "Only a person or an agent adds dependencies");
	}
	return actor.kind;
}

/**
 * The target as it is stored. Two spellings of one URL are two targets, which the graph
 * resolves to the same endpoint.
 */
function checkRef(value: unknown): string {
	const ref = typeof value === "string" ? value.trim() : "";
	if (parseUrl(ref, ["http:", "https:"])) return ref;
	const id = ref.toLowerCase();
	if (isId(id)) return id;
	throw invalid(
		"bad_dependency",
		"A dependency is an endpoint id, or an http or https URL",
		{ field: "to", to: value },
	);
}

function checkRequired(value: unknown): asserts value is boolean {
	if (typeof value === "boolean") return;
	throw invalid("bad_value", "required must be true or false", { field: "required" });
}

/** The list comes from a request body, so the types are checked too. */
function checkList(list: unknown): Map<string, boolean> {
	if (!Array.isArray(list)) {
		throw invalid("bad_value", "dependencies must be a list", {
			field: "dependencies",
		});
	}
	const out = new Map<string, boolean>();
	for (const entry of list) {
		const { to, required = true } = (entry ?? {}) as Record<string, unknown>;
		const ref = checkRef(to);
		checkRequired(required);
		out.set(ref, required);
	}
	return out;
}

/** An endpoint names itself by its id, or by its own URL in any spelling. */
function assertNotSelf(endpoint: Endpoint, ref: string): void {
	const isSelf =
		ref === endpoint.id ||
		(endpoint.url !== null && urlKey(ref) === urlKey(endpoint.url));
	if (isSelf) {
		throw invalid("self_dependency", `${endpoint.id} cannot depend on itself`, {
			field: "to",
			to: ref,
		});
	}
}
