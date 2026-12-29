/**
 * The fields of an endpoint as a form holds them, and what of them a write has to send.
 *
 * @module
 */

import { addEntries } from "./entries.ts";
import type { CatalogItem, EndpointLink, EndpointPatch } from "./types.ts";

const TEXTS = ["name", "url", "kind", "lifecycle", "folder", "hosting"] as const;
const LISTS = ["tags", "appOwners", "deployOwners"] as const;

type TextField = (typeof TEXTS)[number];
type ListField = (typeof LISTS)[number];

/** A text that is not set is empty. */
export type FormFields = Record<TextField, string> &
	Record<ListField, string[]> & { links: EndpointLink[] };

export function emptyFields(): FormFields {
	return {
		name: "",
		url: "",
		kind: "",
		lifecycle: "",
		folder: "",
		hosting: "",
		tags: [],
		appOwners: [],
		deployOwners: [],
		links: [],
	};
}

/** A copy, so that the form can change it. */
export function fieldsOf(
	item: Pick<CatalogItem, TextField | ListField | "links">,
): FormFields {
	const fields = emptyFields();
	for (const field of TEXTS) fields[field] = item[field] ?? "";
	for (const field of LISTS) fields[field] = [...item[field]];
	fields.links = item.links.map((link) => ({ ...link }));
	return fields;
}

/** The links without those that nothing was typed into. */
export function filledLinks(links: readonly EndpointLink[]): EndpointLink[] {
	return links
		.map(({ label, url }) => ({ label: label.trim(), url: url.trim() }))
		.filter(({ label, url }) => label !== "" || url !== "");
}

/**
 * Only what is different, so that a write leaves alone what somebody else has changed in the
 * meantime. A text that was emptied is `null`, which clears the field.
 */
export function changesOf(
	before: Readonly<FormFields>,
	after: Readonly<FormFields>,
): EndpointPatch {
	const patch: EndpointPatch = {};
	for (const field of TEXTS) {
		const text = after[field].trim();
		if (text !== before[field].trim()) patch[field] = text || null;
	}
	for (const field of LISTS) {
		const list = addEntries([], after[field]);
		if (!isSame(list, addEntries([], before[field]))) patch[field] = list;
	}
	const links = filledLinks(after.links);
	if (!isSame(links, filledLinks(before.links))) patch.links = links;
	return patch;
}

function isSame(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}
