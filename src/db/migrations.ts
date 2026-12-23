/**
 * The schema, as versions the toolkit runs in order.
 *
 * **Append only.** A change to the schema is a new version after the highest one below;
 * a version that is here is never edited. The database stores one active version, not a
 * list of what ran, so a version added below the active one would never run.
 *
 * They are TypeScript rather than `.sql` files because the build is plain `tsc`, which
 * copies no other file.
 *
 * @module
 */

import type { Driver } from "@marianmeres/sqlkit";
import { createMigrate } from "@marianmeres/sqlkit/migrate";

/**
 * Brings the database to the newest version. Does nothing when it is there already.
 *
 * @returns how many versions ran.
 * @throws when a version fails, or when the database was upgraded by a newer rollcall.
 */
export async function migrateDatabase(db: Driver): Promise<number> {
	const migrate = createMigrate(db);

	migrate.addVersion("1.0.0", ({ db }) =>
		db.exec(`
			create table log (
				id text primary key,
				at text not null,
				actor_kind text not null,
				actor text not null,
				source text not null,
				action text not null,
				endpoint_id text,
				summary text not null,
				data text
			);
			create index log_at on log (at);
			create index log_endpoint on log (endpoint_id, at);
			create index log_action on log (action, at);
		`),
	);

	// `grp`, because `group` is a keyword. The four lists are JSON arrays.
	migrate.addVersion("1.1.0", ({ db }) =>
		db.exec(`
			create table endpoint (
				id text primary key,
				name text,
				url text,
				url_key text,
				kind text,
				lifecycle text,
				grp text,
				hosting text,
				notes text,
				tags text not null default '[]',
				app_owners text not null default '[]',
				deploy_owners text not null default '[]',
				links text not null default '[]',
				created_at text not null,
				created_by text not null,
				updated_at text not null,
				updated_by text not null
			);
			create index endpoint_url_key on endpoint (url_key);
		`),
	);

	return await migrate.up();
}
