/**
 * The people who have used rollcall: what is behind the ids that the rest of the database
 * holds. idgate says who somebody is when they send a request, and at no other time. So their
 * name and address are kept here as they were the last time.
 *
 * Nobody signs in by this table, and nobody is ever taken out of it: the log is kept for good,
 * and it has to be readable for as long.
 *
 * @module
 */

import { type Driver, sql } from "@marianmeres/sqlkit";

/** A person as rollcall knows them. The id never changes, and the other two may. */
export interface KnownPerson {
	id: string;
	name: string;
	/** In lower case. */
	email: string;
}

/** Keeps the person's name and address, when they are new or have changed. */
export async function rememberPerson(
	db: Driver,
	{ id, name, email }: { id: string; name: string; email: string | null },
): Promise<void> {
	const address = email ?? "";
	// this runs with every request, and most of them must not write
	const { rows } = await db.query<{ name: string; email: string }>(
		sql`select name, email from person where id = ${id}`,
	);
	if (rows[0]?.name === name && rows[0].email === address) return;
	await db.query(
		sql`insert into person (id, name, email) values (${id}, ${name}, ${address})
			on conflict (id) do update set name = excluded.name, email = excluded.email`,
	);
}

/** Everyone who is kept, by name. */
export async function listKnownPeople(db: Driver): Promise<KnownPerson[]> {
	const { rows } = await db.query(
		sql`select id, name, email from person order by name, id`,
	);
	return rows.map((row) => ({
		id: row.id as string,
		name: row.name as string,
		email: row.email as string,
	}));
}
