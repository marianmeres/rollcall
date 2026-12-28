/**
 * Who the people of this instance are, for a reader: the names behind the ids, and whom a
 * form can suggest. It never decides who may do what.
 *
 * @module
 */

import { loadPeople } from "@marianmeres/idgate";
import type { AppContext } from "./context.ts";
import { type KnownPerson, listKnownPeople } from "./db/people.ts";

export interface Person extends KnownPerson {
	/** `false` for one who is not in rollcall's own `people.csv` any more. */
	current: boolean;
}

/**
 * Everyone rollcall can name, by name: those in the `people.csv` of its own idgate, and those
 * who have been here. The idgate of a site does not say whom it knows, so there it is only
 * those who have been here.
 */
export async function listPeople({
	db,
	options,
}: Pick<AppContext, "db" | "options">): Promise<Person[]> {
	const known = await listKnownPeople(db);
	const { idgate, logger } = options;
	// with a source of the host's own, the file does not count
	if (idgate === null || idgate.identities) {
		return known.map((person) => ({ ...person, current: true }));
	}
	const listed = await loadPeople(idgate.configDir, logger);
	const ids = new Set(listed.map(({ id }) => id));
	return [
		...listed.map(({ id, name, email }) => ({
			id,
			name,
			email: email ?? "",
			current: true,
		})),
		...known
			.filter(({ id }) => !ids.has(id))
			.map((person) => ({ ...person, current: false })),
	].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** What to call whom a `createdBy` names: a person by name, and anyone else as it is. */
export function namer(people: KnownPerson[]): (who: string) => string {
	const names = new Map(people.map(({ id, name }) => [id, name]));
	return (who) => names.get(who) ?? who;
}
