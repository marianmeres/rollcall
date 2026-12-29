/**
 * The schema, as versions the toolkit runs in order.
 *
 * **Append only.** A change to the schema is a new version after the highest one below;
 * a version that is here is never edited. The database stores one active version, not a
 * list of what ran, so a version added below the active one would never run.
 *
 * `docs/diagrams/schema.mmd` is a drawing of the result, with a PNG beside it. A new version
 * changes both: see "A migration" in `AGENTS.md`.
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

	// `level` is 'people' or 'agents'. `to_ref` is an endpoint id or a URL, and nothing has
	// to have it. `source` is 'user' or 'agent': the kind of actor that added the edge.
	migrate.addVersion("1.2.0", ({ db }) =>
		db.exec(`
			create table metadata (
				endpoint_id text not null,
				level text not null,
				key text not null,
				value text not null,
				updated_at text not null,
				updated_by_kind text not null,
				updated_by text not null,
				primary key (endpoint_id, level, key)
			);
			create table dependency (
				from_id text not null,
				to_ref text not null,
				required integer not null,
				source text not null,
				created_at text not null,
				created_by text not null,
				primary key (from_id, to_ref)
			);
		`),
	);

	// The name of a revoked agent stays taken. The token itself is stored nowhere.
	migrate.addVersion("1.3.0", ({ db }) =>
		db.exec(`
			create table agent (
				id text primary key,
				name text not null unique,
				access text not null,
				token_hash text not null unique,
				token_hint text not null,
				created_at text not null,
				created_by text not null,
				revoked_at text,
				revoked_by text,
				last_seen_at text
			);
		`),
	);

	// The times are ISO strings in UTC, so they compare as text. `start_notified` is set once
	// the start of the freeze has been looked at for a notice.
	migrate.addVersion("1.4.0", ({ db }) =>
		db.exec(`
			create table freeze (
				id text primary key,
				starts_at text not null,
				ends_at text not null,
				for_whom text,
				reason text,
				created_at text not null,
				created_by_kind text not null,
				created_by text not null,
				ended_at text,
				ended_by text,
				start_notified integer not null default 0
			);
			create table freeze_endpoint (
				freeze_id text not null,
				endpoint_id text not null,
				primary key (freeze_id, endpoint_id)
			);
		`),
	);

	// `outcome` is 'accepted', 'refused', 'override' or 'violation'. `freeze_id` is the
	// freeze that lasts longest of those that covered the endpoint; the log has them all.
	migrate.addVersion("1.5.0", ({ db }) =>
		db.exec(`
			create table script_event (
				id text primary key,
				endpoint_id text not null,
				type text not null,
				at text not null,
				actor_kind text not null,
				actor text not null,
				version text,
				commit_hash text,
				note text,
				outcome text not null,
				freeze_id text,
				override_reason text
			);
			create index script_event_endpoint on script_event (endpoint_id, at);
		`),
	);

	// A timing that is null follows the instance default. `settings` is a JSON object, whose
	// keys the adapter knows.
	migrate.addVersion("1.6.0", ({ db }) =>
		db.exec(`
			create table check_config (
				endpoint_id text primary key,
				adapter text not null,
				settings text not null,
				interval_sec integer,
				timeout_sec integer,
				down_after integer,
				updated_at text not null,
				updated_by text not null
			);
		`),
	);

	// `state` is 'unknown', 'up' or 'down', and `next_at` is when the next run is due. The
	// states of a change can be 'none' too, for an endpoint whose check was removed.
	migrate.addVersion("1.7.0", ({ db }) =>
		db.exec(`
			create table check_state (
				endpoint_id text primary key,
				state text not null,
				since text not null,
				fails integer not null,
				last_at text,
				last_ok integer,
				last_status integer,
				last_ms integer,
				last_message text,
				flags text not null default '[]',
				next_at text not null
			);
			create table sample (
				endpoint_id text not null,
				at text not null,
				ok integer not null,
				status integer,
				ms integer not null,
				message text
			);
			create index sample_endpoint on sample (endpoint_id, at);
			create table health_change (
				id text primary key,
				endpoint_id text not null,
				at text not null,
				from_state text not null,
				to_state text not null,
				message text
			);
			create index health_change_endpoint on health_change (endpoint_id, at);
		`),
	);

	// `root_id` is the endpoint that is down, and `affected` a JSON array of ids. The two
	// flags say which of its messages went out. An endpoint has one open incident at most.
	migrate.addVersion("1.8.0", ({ db }) =>
		db.exec(`
			create table incident (
				id text primary key,
				root_id text not null,
				opened_at text not null,
				closed_at text,
				affected text not null,
				frozen integer not null,
				open_notified integer not null default 0,
				close_notified integer not null default 0
			);
			create unique index incident_open on incident (root_id) where closed_at is null;
		`),
	);

	// what is behind an id that `created_by`, `actor` and the like hold for a person
	migrate.addVersion("1.9.0", ({ db }) =>
		db.exec(`
			create table person (
				id text primary key,
				name text not null,
				email text not null
			);
		`),
	);

	// a group of people is something else, and so is a group of log actions
	migrate.addVersion("1.10.0", ({ db }) =>
		db.exec("alter table endpoint rename column grp to folder"),
	);

	return await migrate.up();
}
