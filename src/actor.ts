/**
 * Who does something. Every function that changes data takes an actor, and the log row it
 * writes names that actor.
 *
 * @module
 */

export interface Actor {
	kind: "user" | "agent" | "system";
	/** The person's login, the agent's name, or the part of rollcall that acts. */
	name: string;
	/** What the actor came through. `system` is rollcall itself, through neither. */
	source: "ui" | "api" | "system";
	access: "read" | "write";
}

/** The server itself: alerts, messages, backups. */
export const ROLLCALL: Readonly<Actor> = Object.freeze({
	kind: "system",
	name: "rollcall",
	source: "system",
	access: "write",
});

/** The scheduled health checks. */
export const HEALTH_CHECK: Readonly<Actor> = Object.freeze({
	kind: "system",
	name: "health check",
	source: "system",
	access: "write",
});
