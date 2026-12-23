/**
 * Adding many endpoints at once from as little as a URL or a name each: what a line means,
 * the id an endpoint gets when it brings none, and the report on every one of them.
 *
 * @module
 */

import type { Driver } from "@marianmeres/sqlkit";
import type { Actor } from "./actor.ts";
import { holdBack } from "./bus.ts";
import {
	type CatalogContext,
	checkFieldNames,
	type Endpoint,
	type EndpointPatch,
	listEndpoints,
	upsertEndpoint,
	validateId,
} from "./db/endpoints.ts";
import { ApiError, conflict, invalid } from "./errors.ts";
import { parseUrl } from "./url.ts";

/** One endpoint to add: a line, the fields themselves, or a line and some fields. */
export interface NewItem extends EndpointPatch {
	/** A URL, a host or a name. A field given next to it wins. */
	line?: string;
	/** Made from the URL or the name when it is missing or `null`. */
	id?: string | null;
}

export interface AddRequest {
	items: NewItem[];
	/** The value of a field for every item that leaves it out. */
	defaults?: EndpointPatch;
	/** Report what would happen, and write nothing. */
	dryRun?: boolean;
}

/** What became of one item, or would. */
export interface AddedItem {
	/** `null` when the item has no id that can be used. */
	id: string | null;
	result: "created" | "exists" | "duplicate_url" | "invalid";
	/** The new endpoint. `null` for every other result. */
	endpoint: Endpoint | null;
	/**
	 * Why nothing was created, else `null`. `details.existingId` is the endpoint in the
	 * way, for `exists` and `duplicate_url`.
	 */
	error: { code: string; message: string; details: unknown } | null;
}

/** The refusals that have a result of their own. */
const RESULTS: Readonly<Record<string, AddedItem["result"]>> = {
	id_in_use: "exists",
	url_in_use: "duplicate_url",
};

const MAX_ID_LENGTH = 64;

/**
 * Creates the items, one after the other, and changes no endpoint that exists. An item that
 * cannot be created is reported and does not stop the others.
 *
 * A dry run does the same work and then undoes it, so its report is what a real run gives.
 *
 * @returns one report for each item, in their order.
 * @throws {ApiError} when the request itself cannot be used. Then nothing is written.
 */
export async function addEndpoints(
	db: Driver,
	ctx: CatalogContext,
	actor: Readonly<Actor>,
	request: AddRequest,
): Promise<AddedItem[]> {
	const { items, defaults, dryRun } = checkRequest(request);
	const report: AddedItem[] = [];
	const undo = new Error("the end of a dry run");
	const { bus, release } = holdBack(ctx.bus);
	const inside = { ...ctx, bus };
	try {
		await db.savepoint(async (tx) => {
			const ids = new Set((await listEndpoints(tx)).map(({ id }) => id));
			for (const item of items) {
				const added = await addOne(tx, inside, actor, item, defaults, ids);
				if (added.endpoint) ids.add(added.endpoint.id);
				report.push(added);
			}
			if (dryRun) throw undo;
		});
		release();
	} catch (e) {
		if (e !== undo) throw e;
	}
	return report;
}

/**
 * What a line says: a URL when it is one, or when it is a host with a dot that only lacks
 * `https://`. Anything else is a name.
 *
 * Whether the URL can be used is for the write to say, so `ftp://example.com` is one here.
 */
export function parseLine(line: string): { url: string } | { name: string } {
	const text = line.trim();
	// the slashes count, because `example.com:8080` and `Billing: worker` parse as URLs too
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return { url: text };
	const url = parseUrl(`https://${text}`, ["https:"]);
	// an email address parses as well, with its first part as the user
	const isHost = url !== null && url.username === "" && /.\../.test(url.hostname);
	return isHost ? { url: `https://${text}` } : { name: text };
}

/**
 * An id made from the host and the path of the URL, or without a URL from the name: in lower
 * case, with a dash for everything that is not a letter or a digit. One that is taken gets
 * `-2`, `-3` and so on.
 *
 * @returns `null` when there is nothing to make it from.
 */
export function deriveId(
	from: { url?: string | null; name?: string | null },
	isTaken: (id: string) => boolean,
): string | null {
	const base = slug(addressOf(from.url)) || slug(from.name);
	if (base === "") return null;
	let id = cut(base, MAX_ID_LENGTH);
	for (let n = 2; isTaken(id); n++) {
		const suffix = `-${n}`;
		id = cut(base, MAX_ID_LENGTH - suffix.length) + suffix;
	}
	return id;
}

async function addOne(
	tx: Driver,
	ctx: CatalogContext,
	actor: Readonly<Actor>,
	item: NewItem,
	defaults: EndpointPatch,
	ids: ReadonlySet<string>,
): Promise<AddedItem> {
	let id: string | null = null;
	try {
		const { id: ownId, fields } = readItem(item);
		const patch = { ...defaults, ...fields };
		id = ownId ?? deriveId(patch, (id) => ids.has(id));
		if (id === null) {
			throw invalid(
				"missing_id",
				"There is no id, and no URL or name to make one from",
				{ field: "id" },
			);
		}
		if (ids.has(id)) {
			throw conflict("id_in_use", `There is an endpoint ${id} already`, {
				existingId: id,
			});
		}
		const { endpoint } = await upsertEndpoint(tx, ctx, actor, id, patch);
		return { id, result: "created", endpoint, error: null };
	} catch (e) {
		if (!(e instanceof ApiError)) throw e;
		const { code, message, details } = e;
		return {
			id,
			result: RESULTS[code] ?? "invalid",
			endpoint: null,
			error: { code, message, details },
		};
	}
}

/** The items come from a request body, so the types are checked too. */
function readItem(item: unknown): { id: string | null; fields: EndpointPatch } {
	if (!isObject(item)) {
		throw invalid(
			"bad_value",
			"An item must be an object with a line or with fields",
			{
				field: "items",
			},
		);
	}
	const { line, id = null, ...fields } = item;
	if (id !== null) validateId(id as string);
	if (line === undefined) return { id: id as string | null, fields };
	if (typeof line !== "string") {
		throw invalid("bad_value", "line must be text", { field: "line" });
	}
	return { id: id as string | null, fields: { ...parseLine(line), ...fields } };
}

function checkRequest(request: AddRequest): Required<AddRequest> {
	const { items, defaults = {}, dryRun = false } = request;
	if (!Array.isArray(items)) {
		throw invalid("bad_value", "items must be a list", { field: "items" });
	}
	if (!isObject(defaults)) {
		throw invalid("bad_value", "defaults must be an object of fields", {
			field: "defaults",
		});
	}
	checkFieldNames(defaults);
	// anything else than a clear "no" must not write by mistake
	if (typeof dryRun !== "boolean") {
		throw invalid("bad_value", "dryRun must be true or false", { field: "dryRun" });
	}
	return { items, defaults, dryRun };
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The host and the path. A text that is no URL stays as it is, for the write to refuse. */
function addressOf(url: unknown): unknown {
	if (typeof url !== "string" || !URL.canParse(url)) return url;
	const { host, pathname } = new URL(url);
	return host.replace(/^www\./, "") + pathname;
}

/** Empty when nothing is left, or when it is no text. An accent goes, its letter stays. */
function slug(value: unknown): string {
	if (typeof value !== "string") return "";
	return value
		.normalize("NFKD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");
}

function cut(slug: string, length: number): string {
	return slug.slice(0, length).replace(/-$/, "");
}
