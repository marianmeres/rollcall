/**
 * The agents: scripts and AI agents that use the API with a token of their own.
 *
 * The token leaves this module once, from `createAgent`. Only its hash is stored, and
 * neither is ever in an `Agent` or in a log row.
 *
 * @module
 */

import { hashToken, newToken } from "@marianmeres/idgate";
import { type Driver, insert, type Row, sql, update } from "@marianmeres/sqlkit";
import { uuidv7 } from "@marianmeres/uid";
import type { Actor } from "../actor.ts";
import { conflict, invalid, notFound } from "../errors.ts";
import { appendLog } from "./log.ts";

export interface Agent {
	id: string;
	name: string;
	access: Actor["access"];
	/** The first characters of the token. */
	tokenHint: string;
	createdAt: string;
	/** A person's id, as in `revokedBy`. */
	createdBy: string;
	/** `null` while the token works. */
	revokedAt: string | null;
	revokedBy: string | null;
	/** To the minute. `null` when the agent has never sent a request. */
	lastSeenAt: string | null;
}

interface Clock {
	now: () => number;
}

const NAME = /^[a-z0-9._-]{1,64}$/;

/** Enough of a token to tell one from another: what all of them start with, and 4 more. */
const HINT_LENGTH = 8;
const ACCESS: readonly unknown[] = ["read", "write"] satisfies Actor["access"][];

/** How long an agent is not marked as seen again, so that reading rarely writes. */
const SEEN_FOR_MS = 60 * 1000;

/**
 * Creates an agent and its token. This is the only time the token can be read.
 *
 * @throws {ApiError} `bad_name`, `bad_access`, and `name_in_use` when an agent has or had
 *   the name, or a person has it as their id.
 */
export async function createAgent(
	db: Driver,
	ctx: Clock,
	actor: Readonly<Actor>,
	fields: { name: string; access: Actor["access"] },
): Promise<{ agent: Agent; token: string }> {
	const { name, access } = checkFields(fields);
	const token = newToken();

	return await db.savepoint(async (tx) => {
		// a revoked one counts too: the log refers to an agent by its name
		const { rows: taken } = await tx.query(
			sql`select id from agent where name = ${name}`,
		);
		if (taken.length > 0) {
			throw conflict("name_in_use", `The name ${name} is or was an agent's`, {
				field: "name",
			});
		}
		const { rows: people } = await tx.query(
			sql`select id from person where id = ${name}`,
		);
		if (people.length > 0) {
			throw conflict("name_in_use", `${name} is the id of a person`, {
				field: "name",
			});
		}

		const time = ctx.now();
		const { rows } = await tx.query(
			insert(
				"agent",
				{
					id: uuidv7(time),
					name,
					access,
					token_hash: hashToken(token),
					token_hint: token.slice(0, HINT_LENGTH),
					created_at: new Date(time).toISOString(),
					created_by: actor.name,
				},
				{ returning: "*" },
			),
		);
		const agent = toAgent(rows[0] as Row);
		await appendLog(tx, () => time, actor, {
			action: "agent.created",
			summary: `Created the agent ${name} with ${access} access`,
			data: { id: agent.id, name, access },
		});
		return { agent, token };
	});
}

/** Every agent, also the revoked ones, by name. */
export async function listAgents(db: Driver): Promise<Agent[]> {
	const { rows } = await db.query(sql`select * from agent order by name`);
	return rows.map(toAgent);
}

/**
 * Makes the agent's token stop working, for good. One that is revoked already stays as it
 * is, and nothing is logged.
 *
 * @returns the agent as it is now.
 * @throws {ApiError} `unknown_agent` when there is none.
 */
export async function revokeAgent(
	db: Driver,
	ctx: Clock,
	actor: Readonly<Actor>,
	id: string,
): Promise<Agent> {
	return await db.savepoint(async (tx) => {
		const { rows } = await tx.query(sql`select * from agent where id = ${id}`);
		if (!rows[0]) throw notFound("unknown_agent", `There is no agent ${id}`, { id });
		const agent = toAgent(rows[0]);
		if (agent.revokedAt !== null) return agent;

		const time = ctx.now();
		agent.revokedAt = new Date(time).toISOString();
		agent.revokedBy = actor.name;
		await tx.query(
			update(
				"agent",
				{ revoked_at: agent.revokedAt, revoked_by: agent.revokedBy },
				{ id },
			),
		);
		await appendLog(tx, () => time, actor, {
			action: "agent.revoked",
			summary: `Revoked the agent ${agent.name}`,
			data: { id, name: agent.name },
		});
		return agent;
	});
}

/** The agent whose token this is, or `null` when it is nobody's or was revoked. */
export async function findAgentByToken(db: Driver, token: string): Promise<Agent | null> {
	// How long the lookup takes tells something about the hash at most, and a token cannot
	// be found from that, so it needs no comparison in constant time.
	const { rows } = await db.query(
		sql`select * from agent
			where token_hash = ${hashToken(token)} and revoked_at is null`,
	);
	return rows[0] ? toAgent(rows[0]) : null;
}

/** Marks the agent as seen now, unless that was done less than a minute ago. */
export async function touchAgent(
	db: Driver,
	ctx: Clock,
	agent: Pick<Agent, "id" | "lastSeenAt">,
): Promise<void> {
	const time = ctx.now();
	const { id, lastSeenAt } = agent;
	if (lastSeenAt !== null && time - Date.parse(lastSeenAt) < SEEN_FOR_MS) return;
	await db.query(
		update("agent", { last_seen_at: new Date(time).toISOString() }, { id }),
	);
}

/** The fields come from a request body, so the types are checked too. */
function checkFields(fields: { name: unknown; access: unknown }): {
	name: string;
	access: Actor["access"];
} {
	const { name, access } = fields;
	if (typeof name !== "string" || !NAME.test(name)) {
		throw invalid(
			"bad_name",
			"An agent's name is 1 to 64 lower-case letters, digits, dots, underscores " +
				"and dashes",
			{ field: "name" },
		);
	}
	if (!ACCESS.includes(access)) {
		throw invalid("bad_access", `The access must be one of ${ACCESS.join(", ")}`, {
			field: "access",
			allowed: ACCESS,
		});
	}
	return { name, access: access as Actor["access"] };
}

/** Field by field, so that the hash is left behind. */
function toAgent(row: Row): Agent {
	return {
		id: row.id as string,
		name: row.name as string,
		access: row.access as Agent["access"],
		tokenHint: row.token_hint as string,
		createdAt: row.created_at as string,
		createdBy: row.created_by as string,
		revokedAt: row.revoked_at as string | null,
		revokedBy: row.revoked_by as string | null,
		lastSeenAt: row.last_seen_at as string | null,
	};
}
