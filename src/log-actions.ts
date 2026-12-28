/**
 * Every action the log can hold, with the group and the words it is shown under. A new
 * action is added here together with the `appendLog` call that writes it: a test compares
 * the two.
 *
 * @module
 */

export type LogGroup =
	| "Catalog"
	| "Health"
	| "Scripts"
	| "Freezes"
	| "Messages"
	| "Access"
	| "Transfer"
	| "Upkeep";

export interface LogAction {
	/** As it is stored: `endpoint.created`. */
	action: string;
	group: LogGroup;
	/** What happened, for a person to read. */
	label: string;
}

/** In the order they are offered as a filter. */
export const LOG_ACTIONS: readonly LogAction[] = [
	{ action: "endpoint.created", group: "Catalog", label: "Endpoint created" },
	{ action: "endpoint.updated", group: "Catalog", label: "Endpoint changed" },
	{ action: "endpoint.deleted", group: "Catalog", label: "Endpoint deleted" },
	{ action: "meta.set", group: "Catalog", label: "Metadata changed" },
	{ action: "agentmeta.set", group: "Catalog", label: "Agents' metadata changed" },
	{ action: "dependency.added", group: "Catalog", label: "Dependency added" },
	{ action: "dependency.updated", group: "Catalog", label: "Dependency changed" },
	{ action: "dependency.removed", group: "Catalog", label: "Dependency removed" },
	{ action: "dependency.declared", group: "Catalog", label: "Dependencies declared" },
	{ action: "check.set", group: "Catalog", label: "Check set" },
	{ action: "check.removed", group: "Catalog", label: "Check removed" },
	{ action: "health.changed", group: "Health", label: "Health changed" },
	{ action: "incident.opened", group: "Health", label: "Alert opened" },
	{ action: "incident.closed", group: "Health", label: "Alert closed" },
	{ action: "check.run", group: "Health", label: "Check run by hand" },
	{ action: "check.tested", group: "Health", label: "Check tested" },
	{ action: "script.deploy", group: "Scripts", label: "Deploy" },
	{ action: "script.boot", group: "Scripts", label: "Boot" },
	{ action: "script.shutdown", group: "Scripts", label: "Shutdown" },
	{ action: "script.refused", group: "Scripts", label: "Refused by a freeze" },
	{ action: "script.override", group: "Scripts", label: "Freeze overridden" },
	{ action: "script.violation", group: "Scripts", label: "Freeze violated" },
	{ action: "freeze.created", group: "Freezes", label: "Freeze created" },
	{ action: "freeze.updated", group: "Freezes", label: "Freeze changed" },
	{ action: "freeze.ended", group: "Freezes", label: "Freeze ended" },
	{ action: "message.sent", group: "Messages", label: "Message sent" },
	{ action: "message.failed", group: "Messages", label: "Message not sent" },
	{ action: "auth.code_requested", group: "Access", label: "Sign-in code asked for" },
	{ action: "auth.login", group: "Access", label: "Sign-in" },
	{ action: "auth.login_failed", group: "Access", label: "Failed sign-in" },
	{ action: "auth.logout", group: "Access", label: "Sign-out" },
	{ action: "agent.created", group: "Access", label: "Agent created" },
	{ action: "agent.revoked", group: "Access", label: "Agent revoked" },
	{ action: "transfer.export", group: "Transfer", label: "Catalog exported" },
	{ action: "transfer.import", group: "Transfer", label: "Catalog imported" },
	{ action: "backup.failed", group: "Upkeep", label: "Backup failed" },
];
