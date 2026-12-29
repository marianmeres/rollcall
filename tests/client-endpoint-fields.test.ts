import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	changesOf,
	emptyFields,
	type FormFields,
	fieldsOf,
	filledLinks,
} from "../client/src/lib/endpoint-fields.ts";

const REPO = { label: "repo", url: "https://git.acme.example" };

const ITEM = {
	name: "Acme demo API",
	url: "https://api.acme.example/v2",
	kind: "api",
	lifecycle: "live",
	folder: null,
	hosting: null,
	tags: ["demo", "acme"],
	appOwners: ["Smith,  John"],
	deployOwners: [],
	links: [REPO],
};

/** What is sent after these fields were changed. */
const changed = (fields: Partial<FormFields>) =>
	changesOf(fieldsOf(ITEM), { ...fieldsOf(ITEM), ...fields });

describe("fieldsOf", () => {
	test("has an empty text for what is not set", () => {
		const { name, folder, tags, links } = fieldsOf(ITEM);
		assert.deepEqual(
			{ name, folder, tags, links },
			{ name: ITEM.name, folder: "", tags: ITEM.tags, links: ITEM.links },
		);
	});

	test("is a copy that can be changed", () => {
		const fields = fieldsOf(ITEM);
		fields.tags.push("new");
		for (const link of fields.links) link.label = "other";
		assert.deepEqual(ITEM.tags, ["demo", "acme"]);
		assert.deepEqual(ITEM.links, [REPO]);
	});
});

describe("changesOf", () => {
	test("is empty when nothing was changed, or only white space", () => {
		assert.deepEqual(changed({}), {});
		assert.deepEqual(changed({ name: " Acme demo API ", folder: "  " }), {});
		assert.deepEqual(changed({ links: [REPO, { label: " ", url: "" }] }), {});
		assert.deepEqual(changed({ tags: ["demo", "acme", "Demo"] }), {});
	});

	test("has only the fields that are different", () => {
		assert.deepEqual(changed({ name: "Other ", tags: ["acme"] }), {
			name: "Other",
			tags: ["acme"],
		});
		assert.deepEqual(changed({ deployOwners: ["ops"] }), { deployOwners: ["ops"] });
	});

	test("clears a text with null and a list with an empty one", () => {
		assert.deepEqual(changed({ lifecycle: "", kind: " ", tags: [], links: [] }), {
			lifecycle: null,
			kind: null,
			tags: [],
			links: [],
		});
	});

	test("sends a link that lacks something, for the API to refuse", () => {
		const half = { label: "logs", url: "" };
		assert.deepEqual(changed({ links: [REPO, half] }), { links: [REPO, half] });
	});

	test("of an empty form are the fields that were filled in", () => {
		const fields = { ...emptyFields(), kind: "app", tags: ["demo"] };
		assert.deepEqual(changesOf(emptyFields(), fields), {
			kind: "app",
			tags: ["demo"],
		});
	});
});

test("filledLinks leaves out those that nothing was typed into", () => {
	const links = [
		{ label: "", url: " " },
		{ label: " repo ", url: REPO.url },
	];
	assert.deepEqual(filledLinks(links), [REPO]);
});
