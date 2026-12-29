/**
 * The catalog's endpoints: their fields, the rules a write follows, and the log row each
 * change writes in its own transaction.
 *
 * @module
 */

import {
	type Driver,
	decode,
	decodeRow,
	deleteFrom,
	insert,
	json,
	type Row,
	sql,
	update,
} from "@marianmeres/sqlkit";
import type { Actor } from "../actor.ts";
import type { Bus } from "../bus.ts";
import { type ApiError, conflict, invalid, notFound } from "../errors.ts";
import { parseUrl, urlKey } from "../url.ts";
import type { Check } from "./checks.ts";
import { diffFields } from "./diff.ts";
import { appendLog } from "./log.ts";

export interface EndpointLink {
	label: string;
	url: string;
}

export interface Endpoint {
	id: string;
	name: string | null;
	/** As it was written. Two spellings of one address are compared by `urlKey`. */
	url: string | null;
	kind: string | null;
	/** The name of a configured lifecycle state. `null` is "not triaged". */
	lifecycle: string | null;
	/** What it belongs to, such as a client or a project: one, or none. */
	folder: string | null;
	tags: string[];
	appOwners: string[];
	deployOwners: string[];
	hosting: string | null;
	links: EndpointLink[];
	/** Markdown. */
	notes: string | null;
	createdAt: string;
	/** The actor's name, as in `updatedBy`. */
	createdBy: string;
	updatedAt: string;
	updatedBy: string;
}

/** The fields a write can set, in the order they are shown and logged. */
const FIELDS = [
	"name",
	"url",
	"kind",
	"lifecycle",
	"folder",
	"tags",
	"appOwners",
	"deployOwners",
	"hosting",
	"links",
	"notes",
] as const;

type Field = (typeof FIELDS)[number];
type Fields = Pick<Endpoint, Field>;

/** Only the fields that are there change. `null` clears one; a cleared list is empty. */
export type EndpointPatch = { [K in Field]?: Endpoint[K] | null };

/** What a write needs besides the database. The app's context is one. */
export interface CatalogContext {
	now: () => number;
	options: { lifecycleStates: readonly { readonly name: string }[] };
	/**
	 * Gets `check.changed` once a write that brings or takes a check is done. A caller with
	 * a transaction of its own passes a bus that holds the events back: see `holdBack`.
	 */
	bus: Pick<Bus, "publish">;
}

/** What a caller may take for a field, and the route that sets it. */
const SET_ELSEWHERE: Readonly<Record<string, string>> = {
	meta: "PUT /api/endpoints/[id]/meta",
	agentMeta: "PUT /api/endpoints/[id]/agent-meta",
	check: "PUT /api/endpoints/[id]/check",
	dependencies: "PUT /api/endpoints/[id]/dependencies",
};

const ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const MAX_NOTES_LENGTH = 100_000;

/** Whether the text can be an endpoint id. It says nothing about the catalog. */
export function isId(text: string): boolean {
	return typeof text === "string" && ID.test(text);
}

/** @throws {ApiError} `bad_id` when the text cannot be an endpoint id. */
export function validateId(id: string): void {
	if (!isId(id)) {
		throw invalid(
			"bad_id",
			"An id is 1 to 64 lower-case letters, digits, dots, underscores and dashes, " +
				"and starts with a letter or a digit",
			{ field: "id" },
		);
	}
}

/**
 * Refuses a field an endpoint does not have, so that a misspelled one is not lost silently.
 *
 * @throws {ApiError} `unknown_field`, whose message names the route that sets it, if any.
 */
export function checkFieldNames(fields: object): void {
	for (const field of Object.keys(fields)) {
		if ((FIELDS as readonly string[]).includes(field)) continue;
		const route = Object.hasOwn(SET_ELSEWHERE, field) ? SET_ELSEWHERE[field] : null;
		throw invalid(
			"unknown_field",
			route
				? `${field} is not set here, but with ${route}`
				: `${field} is not one of the fields: ${FIELDS.join(", ")}`,
			{ field, allowed: FIELDS },
		);
	}
}

/**
 * Tags as they are stored: trimmed, in lower case, with single spaces, each one once.
 *
 * @throws {ApiError} `bad_tag` for one that is empty or too long, `too_many_tags`.
 */
export function normalizeTags(tags: string[]): string[] {
	const out = new Set<string>();
	for (const tag of textList(tags, "tags")) {
		const label = tag.trim().replace(/\s+/g, " ").toLowerCase();
		if (label === "" || label.length > MAX_TAG_LENGTH) {
			throw invalid("bad_tag", `A tag has 1 to ${MAX_TAG_LENGTH} characters`, {
				field: "tags",
				tag,
			});
		}
		out.add(label);
	}
	if (out.size > MAX_TAGS) {
		throw invalid("too_many_tags", `An endpoint has up to ${MAX_TAGS} tags`, {
			field: "tags",
		});
	}
	return [...out];
}

/**
 * Creates the endpoint, or changes the fields the patch has. A new endpoint with a URL gets
 * a plain `http` check. A later write never adds one, so a check that was removed stays so.
 *
 * A write that changes nothing writes nothing, neither the endpoint nor the log.
 *
 * @param opts.withoutCheck a new endpoint gets no check here, because the caller knows which
 *   one it has, if any.
 * @returns the endpoint as it is now, and the names of the fields that were set or changed.
 * @throws {ApiError} for a value that breaks a rule, `unknown_field` for a key that is no
 *   field, and `url_in_use` when a new endpoint has the URL of another one.
 */
export async function upsertEndpoint(
	db: Driver,
	ctx: CatalogContext,
	actor: Readonly<Actor>,
	id: string,
	patch: EndpointPatch,
	opts: { withoutCheck?: boolean } = {},
): Promise<{ endpoint: Endpoint; created: boolean; changed: string[] }> {
	validateId(id);
	const sent = checkPatch(ctx, patch);

	// A savepoint is a transaction when none is open. Inside a caller's, it undoes this
	// write alone when it fails, so a bulk write may report the failure and go on.
	const written = await db.savepoint(async (tx) => {
		const time = ctx.now();
		const before = await getEndpoint(tx, id);
		const base = before ?? newEndpoint(id, time, actor);
		const endpoint: Endpoint = { ...base, ...sent };
		const changes = diffFields(base, endpoint, FIELDS);
		const changed = FIELDS.filter((field) => field in changes);

		if (!before) {
			await assertUrlIsFree(tx, endpoint.url);
			await tx.query(
				insert("endpoint", {
					id,
					...toColumns(endpoint),
					created_at: endpoint.createdAt,
					created_by: endpoint.createdBy,
					updated_at: endpoint.updatedAt,
					updated_by: endpoint.updatedBy,
				}),
			);
			await appendLog(tx, () => time, actor, {
				action: "endpoint.created",
				endpointId: id,
				summary: `Created ${id}`,
				data: Object.fromEntries(
					changed.map((field) => [field, endpoint[field]]),
				),
			});
			const isPlain = endpoint.url !== null && !opts.withoutCheck;
			const check = isPlain ? plainCheck() : null;
			if (check) await insertPlainCheck(tx, time, actor, id, check);
			return { endpoint, created: true, changed, check };
		}

		if (changed.length === 0) {
			return { endpoint: before, created: false, changed, check: null };
		}

		endpoint.updatedAt = new Date(time).toISOString();
		endpoint.updatedBy = actor.name;
		await tx.query(
			update(
				"endpoint",
				{
					...toColumns(endpoint),
					updated_at: endpoint.updatedAt,
					updated_by: endpoint.updatedBy,
				},
				{ id },
			),
		);
		await appendLog(tx, () => time, actor, {
			action: "endpoint.updated",
			endpointId: id,
			summary: `Changed ${id}: ${changed.join(", ")}`,
			data: changes,
		});
		return { endpoint, created: false, changed, check: null };
	});

	const { check, ...result } = written;
	if (check) ctx.bus.publish("check.changed", { endpointId: id, check });
	return result;
}

export async function getEndpoint(db: Driver, id: string): Promise<Endpoint | null> {
	const { rows } = await db.query(sql`select * from endpoint where id = ${id}`);
	return rows[0] ? toEndpoint(rows[0]) : null;
}

/**
 * The endpoint, for a write to something that belongs to it.
 *
 * @throws {ApiError} `unknown_endpoint` when there is none.
 */
export async function requireEndpoint(db: Driver, id: string): Promise<Endpoint> {
	const endpoint = await getEndpoint(db, id);
	if (!endpoint) throw unknownEndpoint(id);
	return endpoint;
}

/** 404: the catalog has no endpoint with this id. */
export function unknownEndpoint(id: string): ApiError {
	return notFound("unknown_endpoint", `There is no endpoint ${id}`, { id });
}

/** Every endpoint, by id. */
export async function listEndpoints(db: Driver): Promise<Endpoint[]> {
	const { rows } = await db.query(sql`select * from endpoint order by id`);
	return rows.map(toEndpoint);
}

/**
 * Removes the endpoint, its check with all it found, its metadata at both levels and the
 * dependencies it has, and takes it out of every freeze. A freeze stays, even with no
 * endpoint left. The dependencies other endpoints have on it stay too, and resolve again
 * when the id comes back. The log keeps its rows, and the whole endpoint as it was.
 *
 * @returns whether there was one.
 */
export async function deleteEndpoint(
	db: Driver,
	ctx: CatalogContext,
	actor: Readonly<Actor>,
	id: string,
): Promise<boolean> {
	const { deleted, hadCheck } = await db.savepoint(async (tx) => {
		const endpoint = await getEndpoint(tx, id);
		if (!endpoint) return { deleted: false, hadCheck: false };
		const checks = await tx.query(deleteFrom("check_config", { endpoint_id: id }));
		await tx.query(deleteFrom("check_state", { endpoint_id: id }));
		await tx.query(deleteFrom("sample", { endpoint_id: id }));
		await tx.query(deleteFrom("health_change", { endpoint_id: id }));
		await tx.query(deleteFrom("metadata", { endpoint_id: id }));
		await tx.query(deleteFrom("dependency", { from_id: id }));
		await tx.query(deleteFrom("freeze_endpoint", { endpoint_id: id }));
		await tx.query(deleteFrom("endpoint", { id }));
		await appendLog(tx, ctx.now, actor, {
			action: "endpoint.deleted",
			endpointId: id,
			summary: `Deleted ${id}`,
			data: endpoint,
		});
		return { deleted: true, hadCheck: checks.rowCount > 0 };
	});
	if (hadCheck) ctx.bus.publish("check.changed", { endpointId: id, check: null });
	return deleted;
}

/** Every tag in use with the number of endpoints that have it, the most used first. */
export async function listTags(db: Driver): Promise<{ tag: string; count: number }[]> {
	const { rows } = await db.query<{ tag: string; count: number }>(
		sql`select t.value as tag, count(*) as count
			from endpoint, json_each(endpoint.tags) as t
			group by t.value order by count desc, tag`,
	);
	return rows;
}

function newEndpoint(id: string, time: number, actor: Readonly<Actor>): Endpoint {
	const at = new Date(time).toISOString();
	return {
		id,
		name: null,
		url: null,
		kind: null,
		lifecycle: null,
		folder: null,
		tags: [],
		appOwners: [],
		deployOwners: [],
		hosting: null,
		links: [],
		notes: null,
		createdAt: at,
		createdBy: actor.name,
		updatedAt: at,
		updatedBy: actor.name,
	};
}

/** Asks the endpoint's URL, wherever that points later, at the instance's timings. */
const plainCheck = (): Check => ({
	adapter: "http",
	settings: {},
	intervalSec: null,
	timeoutSec: null,
	downAfter: null,
});

async function insertPlainCheck(
	db: Driver,
	time: number,
	actor: Readonly<Actor>,
	id: string,
	check: Check,
): Promise<void> {
	await db.query(
		insert("check_config", {
			endpoint_id: id,
			adapter: check.adapter,
			settings: json(check.settings),
			updated_at: new Date(time).toISOString(),
			updated_by: actor.name,
		}),
	);
	await appendLog(db, () => time, actor, {
		action: "check.set",
		endpointId: id,
		summary: `Set the check of ${id}: ${check.adapter}, by default`,
		data: { before: null, after: check, auto: true },
	});
}

/** One deployment is not to be in the catalog twice. Only a create asks. */
async function assertUrlIsFree(db: Driver, url: string | null): Promise<void> {
	if (url === null) return;
	const { rows } = await db.query<{ id: string }>(
		sql`select id from endpoint where url_key = ${urlKey(url)} order by id limit 1`,
	);
	const existingId = rows[0]?.id;
	if (existingId !== undefined) {
		throw conflict("url_in_use", `The endpoint ${existingId} already has this URL`, {
			existingId,
		});
	}
}

function toColumns(fields: Fields): Record<string, unknown> {
	return {
		name: fields.name,
		url: fields.url,
		url_key: fields.url === null ? null : urlKey(fields.url),
		kind: fields.kind,
		lifecycle: fields.lifecycle,
		folder: fields.folder,
		hosting: fields.hosting,
		notes: fields.notes,
		tags: json(fields.tags),
		app_owners: json(fields.appOwners),
		deploy_owners: json(fields.deployOwners),
		links: json(fields.links),
	};
}

function toEndpoint(row: Row): Endpoint {
	const r = decodeRow(row, {
		tags: decode.json,
		app_owners: decode.json,
		deploy_owners: decode.json,
		links: decode.json,
	});
	return {
		id: r.id as string,
		name: r.name as string | null,
		url: r.url as string | null,
		kind: r.kind as string | null,
		lifecycle: r.lifecycle as string | null,
		folder: r.folder as string | null,
		tags: r.tags as string[],
		appOwners: r.app_owners as string[],
		deployOwners: r.deploy_owners as string[],
		hosting: r.hosting as string | null,
		links: r.links as EndpointLink[],
		notes: r.notes as string | null,
		createdAt: r.created_at as string,
		createdBy: r.created_by as string,
		updatedAt: r.updated_at as string,
		updatedBy: r.updated_by as string,
	};
}

/**
 * The fields the patch has, as they are stored. A patch comes from a request body, so the
 * types are checked too.
 */
function checkPatch(ctx: CatalogContext, patch: EndpointPatch): Partial<Fields> {
	checkFieldNames(patch);
	const out: Partial<Fields> = {};
	if (patch.name !== undefined) out.name = line(patch.name, "name");
	if (patch.url !== undefined) out.url = checkUrl(patch.url);
	if (patch.kind !== undefined) out.kind = line(patch.kind, "kind");
	if (patch.lifecycle !== undefined) {
		out.lifecycle = checkLifecycle(ctx, patch.lifecycle);
	}
	if (patch.folder !== undefined) out.folder = checkFolder(patch.folder);
	if (patch.tags !== undefined) out.tags = normalizeTags(patch.tags ?? []);
	if (patch.appOwners !== undefined) {
		out.appOwners = checkOwners(patch.appOwners, "appOwners");
	}
	if (patch.deployOwners !== undefined) {
		out.deployOwners = checkOwners(patch.deployOwners, "deployOwners");
	}
	if (patch.hosting !== undefined) out.hosting = line(patch.hosting, "hosting");
	if (patch.links !== undefined) out.links = checkLinks(patch.links);
	if (patch.notes !== undefined) out.notes = checkNotes(patch.notes);
	return out;
}

/** Trimmed text. Blank text clears the field, as `null` does. */
function line(value: unknown, field: Field): string | null {
	return value === null ? null : text(value, field).trim() || null;
}

/**
 * A folder can be in another one, as in `acme/shop`. It is still one text, and each way to
 * type it is stored as the same one: `/acme / shop/` too.
 */
function checkFolder(value: unknown): string | null {
	const parts = (line(value, "folder") ?? "").split("/");
	const names = parts.map((part) => part.trim().replace(/\s+/g, " "));
	return names.filter((name) => name !== "").join("/") || null;
}

function checkUrl(value: unknown): string | null {
	const url = line(value, "url");
	if (url !== null && !parseUrl(url, ["http:", "https:"])) {
		throw invalid("bad_url", "The URL must be an http or https address", {
			field: "url",
		});
	}
	return url;
}

function checkLifecycle(ctx: CatalogContext, value: unknown): string | null {
	if (value === null) return null;
	const names = ctx.options.lifecycleStates.map((state) => state.name);
	const name = text(value, "lifecycle");
	if (!names.includes(name)) {
		throw invalid(
			"bad_lifecycle",
			`The lifecycle must be one of ${names.join(", ")}, or null`,
			{ field: "lifecycle", allowed: names },
		);
	}
	return name;
}

/** Trimmed, without the empty ones, each one once whatever its case. */
function checkOwners(value: unknown, field: Field): string[] {
	const out = new Map<string, string>();
	for (const entry of textList(value ?? [], field)) {
		const owner = entry.trim();
		const key = owner.toLowerCase();
		if (owner !== "" && !out.has(key)) out.set(key, owner);
	}
	return [...out.values()];
}

function checkLinks(value: unknown): EndpointLink[] {
	return list(value ?? [], "links").map((entry, index) => {
		const { label, url } = (entry ?? {}) as Record<string, unknown>;
		const link = {
			label: typeof label === "string" ? label.trim() : "",
			url: typeof url === "string" ? url.trim() : "",
		};
		if (link.label === "" || !parseUrl(link.url, ["http:", "https:", "mailto:"])) {
			throw invalid(
				"bad_link",
				"A link needs a label and an http, https or mailto URL",
				{ field: "links", index },
			);
		}
		return link;
	});
}

/** Kept as written, because white space means something in markdown. */
function checkNotes(value: unknown): string | null {
	if (value === null) return null;
	const notes = text(value, "notes");
	if (notes.length > MAX_NOTES_LENGTH) {
		throw invalid(
			"notes_too_long",
			`The notes have up to ${MAX_NOTES_LENGTH} characters`,
			{ field: "notes" },
		);
	}
	return notes.trim() === "" ? null : notes;
}

function text(value: unknown, field: Field): string {
	if (typeof value === "string") return value;
	throw invalid("bad_value", `${field} must be text`, { field });
}

function list(value: unknown, field: Field): unknown[] {
	if (Array.isArray(value)) return value;
	throw invalid("bad_value", `${field} must be a list`, { field });
}

function textList(value: unknown, field: Field): string[] {
	return list(value, field).map((entry) => {
		if (typeof entry === "string") return entry;
		throw invalid("bad_value", `${field} must be a list of texts`, { field });
	});
}
