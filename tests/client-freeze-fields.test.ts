import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
	alsoProtected,
	type FreezeFields,
	type FreezeTask,
	fieldsFor,
	momentsOf,
	withOffset,
	writeOf,
} from "../client/src/lib/freeze-fields.ts";
import { graphOf } from "../client/src/lib/graph.ts";
import type { Freeze } from "../client/src/lib/types.ts";

// every time here is in the time zone of whoever runs this, as the form's are
const NOW = new Date(2026, 11, 23, 10, 30);

const iso = (...parts: [number, number, number, number, number]) =>
	new Date(...parts).toISOString();

const FREEZE: Freeze = {
	id: "019b5a3c-7d10-7f3a-8b62-5e4d9c7a1b20",
	endpoints: ["acme-api", "acme-deck"],
	from: iso(2026, 11, 23, 8, 0),
	to: iso(2026, 11, 24, 17, 30),
	forWhom: "Jana",
	reason: null,
	createdAt: NOW.toISOString(),
	createdBy: "anna",
	createdByKind: "user",
	endedAt: null,
	endedBy: null,
};

const CREATE: FreezeTask = { does: "create", endpoints: ["acme-api"] };
const EXTEND: FreezeTask = { does: "extend", freeze: FREEZE };
const EDIT: FreezeTask = { does: "edit", freeze: FREEZE };

/** What is sent, or why nothing is, after these fields were changed. */
const written = (task: FreezeTask, fields: Partial<FreezeFields>) =>
	writeOf(task, { ...fieldsFor(task, NOW), ...fields });

/** The body, with its times in UTC, because the offset depends on who runs this. */
function bodyOf(task: FreezeTask, fields: Partial<FreezeFields>) {
	const { body, problem } = written(task, fields);
	assert.equal(problem, null);
	const inUtc = (time?: string) => time && new Date(time).toISOString();
	const times = { from: inUtc(body?.from), to: inUtc(body?.to) };
	return Object.fromEntries(
		Object.entries({ ...body, ...times }).filter(([, value]) => value !== undefined),
	);
}

describe("fieldsFor", () => {
	test("a new freeze is for the whole of today", () => {
		assert.deepEqual(fieldsFor(CREATE, NOW), {
			endpoints: ["acme-api"],
			wholeDays: true,
			fromDay: "2026-12-23",
			fromTime: "08:00",
			toDay: "2026-12-23",
			toTime: "17:00",
			forWhom: "",
			reason: "",
		});
	});

	test("one that is there keeps its times and texts", () => {
		assert.deepEqual(fieldsFor(EDIT, NOW), {
			endpoints: ["acme-api", "acme-deck"],
			wholeDays: false,
			fromDay: "2026-12-23",
			fromTime: "08:00",
			toDay: "2026-12-24",
			toTime: "17:30",
			forWhom: "Jana",
			reason: "",
		});
	});

	test("an end at midnight is the end of the day before", () => {
		const freeze = { ...FREEZE, to: iso(2027, 0, 1, 0, 0) };
		const fields = fieldsFor({ does: "extend", freeze }, NOW);
		assert.equal(fields.wholeDays, true);
		assert.equal(fields.toDay, "2026-12-31");
		assert.equal(momentsOf(fields).to?.toISOString(), freeze.to);
	});
});

describe("momentsOf", () => {
	const of = (fields: Partial<FreezeFields>) => {
		const { from, to } = momentsOf({ ...fieldsFor(CREATE, NOW), ...fields });
		return [from?.toISOString() ?? null, to?.toISOString() ?? null];
	};

	test("whole days include the last one", () => {
		assert.deepEqual(of({ fromDay: "2026-12-30", toDay: "2026-12-31" }), [
			iso(2026, 11, 30, 0, 0),
			iso(2027, 0, 1, 0, 0),
		]);
	});

	test("the times count when the days are not whole", () => {
		const fields = { wholeDays: false, fromTime: "09:15", toTime: "18:00" };
		assert.deepEqual(of(fields), [
			iso(2026, 11, 23, 9, 15),
			iso(2026, 11, 23, 18, 0),
		]);
	});

	test("one that is not complete is no moment", () => {
		assert.deepEqual(of({ fromDay: "", toDay: "" }), [null, null]);
		assert.deepEqual(of({ wholeDays: false, fromTime: "", toTime: "" }), [
			null,
			null,
		]);
	});
});

describe("writeOf", () => {
	test("a new freeze is sent as a whole", () => {
		const fields = {
			endpoints: ["acme-api", "acme-db", " acme-api "],
			reason: " demo ",
		};
		assert.deepEqual(bodyOf(CREATE, fields), {
			endpoints: ["acme-api", "acme-db"],
			from: iso(2026, 11, 23, 0, 0),
			to: iso(2026, 11, 24, 0, 0),
			forWhom: null,
			reason: "demo",
		});
	});

	test("a day or a time that is missing is named", () => {
		assert.deepEqual(written(CREATE, { fromDay: "" }).problem, {
			field: "from",
			message: "Choose a day",
		});
		assert.deepEqual(written(CREATE, { wholeDays: false, toTime: "" }).problem, {
			field: "to",
			message: "Choose a day and a time",
		});
		assert.equal(written(EXTEND, { toDay: "" }).problem?.field, "to");
	});

	test("extending sends the end alone, and only a later one", () => {
		const later = { ...FREEZE, forWhom: "somebody else" };
		assert.deepEqual(bodyOf({ does: "extend", freeze: later }, { toTime: "18:00" }), {
			to: iso(2026, 11, 24, 18, 0),
		});
		for (const toTime of ["17:30", "17:00"]) {
			assert.deepEqual(written(EXTEND, { toTime }).problem, {
				field: "to",
				message: "The new end must be later than the present one",
			});
		}
	});

	test("editing sends what is different, and no times", () => {
		assert.deepEqual(bodyOf(EDIT, {}), {});
		// the order says nothing, and neither does white space
		const same = { endpoints: ["acme-deck", "acme-api"], forWhom: " Jana " };
		assert.deepEqual(bodyOf(EDIT, same), {});
		assert.deepEqual(bodyOf(EDIT, { toDay: "2027-01-01", forWhom: "" }), {
			forWhom: null,
		});
		assert.deepEqual(bodyOf(EDIT, { endpoints: ["acme-api"], reason: "a demo" }), {
			endpoints: ["acme-api"],
			reason: "a demo",
		});
		assert.deepEqual(bodyOf(EDIT, { endpoints: ["acme-api", "acme-db"] }), {
			endpoints: ["acme-api", "acme-db"],
		});
	});
});

describe("withOffset", () => {
	test("is the same moment, on the clock of who reads it", () => {
		// one in winter and one in summer
		for (const month of [0, 6]) {
			const date = new Date(2026, month, 15, 17, 5);
			const text = withOffset(date);
			assert.match(text, /^2026-0[17]-15T17:05:00[+-]\d\d:\d\d$/);
			assert.equal(new Date(text).getTime(), date.getTime());
		}
	});
});

describe("alsoProtected", () => {
	const item = (id: string, requires: string[] = [], optional: string[] = []) => ({
		id,
		url: null,
		dependsOn: [
			...requires.map((ref) => ({ from: id, ref, to: ref, required: true })),
			...optional.map((ref) => ({ from: id, ref, to: ref, required: false })),
		],
	});
	const graph = graphOf([
		item("deck", ["api"], ["mail"]),
		item("api", ["db"]),
		item("db"),
		item("mail"),
	]);

	test("is all that they require, through any chain, and not they themselves", () => {
		assert.deepEqual(alsoProtected(graph, ["deck"]), ["api", "db"]);
		assert.deepEqual(alsoProtected(graph, ["deck", "api"]), ["db"]);
		assert.deepEqual(alsoProtected(graph, ["mail"]), []);
	});

	test("an id that is typed only in part protects nothing", () => {
		assert.deepEqual(alsoProtected(graph, ["mail", "dec"]), []);
	});
});
