/**
 * The messages rollcall sends, and the one way they go out.
 *
 * A message goes through services outside, so it holds an endpoint's name and id, what
 * happened and through whom, what is affected, whether it is frozen and for whom, and a link
 * back. It holds nothing else: no URL of an endpoint, no notes, no metadata, not what a check
 * answered, and no reason that somebody wrote. A builder asks only for what may be in it.
 *
 * @module
 */

import type { Endpoint } from "../db/endpoints.ts";
import type { Freeze } from "../db/freezes.ts";
import type { OwnState } from "../graph.ts";
import type { ResolvedOptions } from "../options.ts";
import { isEmail, oneLine } from "../text.ts";

export interface Message {
	kind: "down" | "recovered" | "freeze_notice" | "freeze_override" | "freeze_violation";
	title: string;
	text: string;
	priority: "default" | "high" | "urgent";
	endpointId: string | null;
	/** Back to rollcall. `null` without a public URL. */
	link: string | null;
	/** Who gets it by mail. Empty when nobody does. */
	mailTo: string[];
}

/** Sends a message through every channel. It never throws, and nobody waits for it. */
export type Dispatch = (message: Message) => void;

type MessageOptions = Pick<ResolvedOptions, "publicUrl" | "mountPath" | "alerts">;

/** An endpoint as a message names it. */
export type Named = Pick<Endpoint, "id" | "name">;

/** The endpoint a message is about, with those who hear of it. */
export type Subject = Named & Pick<Endpoint, "deployOwners">;

/** What a message tells of a freeze. The reason is not in it. */
export type FreezeSpan = Pick<Freeze, "from" | "to" | "forWhom" | "createdAt">;

/** What somebody did to a frozen endpoint, as a message tells it. */
export interface Touch {
	/** The endpoints it is frozen for, because they require it. */
	affected: Named[];
	/** For whom it is frozen, as far as that is known. */
	frozenFor: string[];
	/** The name of who did it, or of who noticed. */
	by: string;
}

/** An endpoint is down, and it is the cause of what it affects. */
export function downMessage(
	options: MessageOptions,
	root: Subject,
	affected: Named[],
	/** For whom it is frozen, as far as that is known, or `null` when it is not frozen. */
	frozenFor: string[] | null,
): Message {
	const lines = [`${nameAndId(root)} is down.`];
	if (affected.length > 0) lines.push(`Affected: ${list(affected)}.`);
	if (frozenFor) lines.push(`It is frozen${forWhom(frozenFor)}.`);
	return {
		kind: "down",
		title: `${shortName(root)} is down${frozenFor ? " while frozen" : ""}`,
		text: lines.join("\n"),
		priority: frozenFor ? "urgent" : "high",
		...about(options, root),
	};
}

/**
 * The alert of an endpoint is over.
 *
 * @param state its own state now, or `null` when it is not in the catalog any more. It is
 *   not always up, and then the message does not say so.
 */
export function recoveredMessage(
	options: MessageOptions,
	root: Subject,
	affected: Named[],
	state: OwnState | null,
): Message {
	const what = howItEnded(state);
	const lines = [`${nameAndId(root)} ${what}.`];
	if (affected.length > 0) lines.push(`It had affected: ${list(affected)}.`);
	return {
		kind: "recovered",
		title: `${shortName(root)} ${what}`,
		text: lines.join("\n"),
		priority: "default",
		...about(options, root),
	};
}

/**
 * Endpoints are not to be touched for a while. By mail it goes to the global list only.
 *
 * @param what whether the freeze is new, or was announced before and starts now.
 */
export function freezeNotice(
	options: MessageOptions,
	what: "created" | "started",
	{ from, to, forWhom: whom, createdAt }: FreezeSpan,
	listed: Named[],
	/** What it protects besides, because a listed one requires it. */
	required: Named[],
): Message {
	const only = listed.length === 1 ? (listed[0] ?? null) : null;
	const isAhead = what === "created" && from > createdAt;
	const verb = isAhead ? "will be" : only ? "is" : "are";
	const frozen = `${verb}${what === "started" ? " now" : ""} frozen`;
	const span = `${isAhead ? ` from ${moment(from)}` : ""} until ${moment(to)}`;
	const lines = [`${list(listed)} ${frozen}${forWhom(whom ? [whom] : [])}${span}.`];
	if (required.length > 0) lines.push(`Protected with it: ${list(required)}.`);
	return {
		kind: "freeze_notice",
		title: `${only ? shortName(only) : `${listed.length} endpoints`} ${frozen}`,
		text: lines.join("\n"),
		priority: "default",
		endpointId: only?.id ?? null,
		link: linkTo(options, "freezes"),
		mailTo: recipients(options.alerts.email?.to ?? []),
	};
}

/**
 * A script goes ahead on a frozen endpoint. The reason it gave is free text, so it stays in
 * the log.
 */
export function overrideMessage(
	options: MessageOptions,
	endpoint: Subject,
	type: "deploy" | "shutdown",
	{ affected, frozenFor, by }: Touch,
): Message {
	const lines = [`${by} overrode a freeze for a ${type} of ${nameAndId(endpoint)}.`];
	if (affected.length > 0) lines.push(`Affected: ${list(affected)}.`);
	lines.push(`It is frozen${forWhom(frozenFor)}.`);
	return {
		kind: "freeze_override",
		title: `${type === "deploy" ? "Deploy" : "Shutdown"} of ${shortName(endpoint)} while frozen`,
		text: lines.join("\n"),
		priority: "high",
		...about(options, endpoint),
	};
}

/** A frozen endpoint was started, or is another version now, and nobody had said so. */
export function violationMessage(
	options: MessageOptions,
	endpoint: Subject,
	{ affected, frozenFor, by }: Touch,
): Message {
	const lines = [
		`${nameAndId(endpoint)} was restarted or changed without an announced deploy.`,
	];
	if (affected.length > 0) lines.push(`Affected: ${list(affected)}.`);
	lines.push(`It is frozen${forWhom(frozenFor)}.`, `Reported by ${by}.`);
	return {
		kind: "freeze_violation",
		title: `Unannounced restart or change of ${shortName(endpoint)} while frozen`,
		text: lines.join("\n"),
		priority: "urgent",
		...about(options, endpoint),
	};
}

/** Why an endpoint does not count as down any more, to follow its name. */
export function howItEnded(state: OwnState | null): string {
	return state === null ? "is no longer in the catalog" : ENDS[state];
}

const ENDS: Record<OwnState, string> = {
	up: "is up again",
	unknown: "has a changed check, with no result yet",
	none: "is no longer monitored",
	// it was over, and rollcall ended before it could tell
	down: "had recovered, and is down again",
};

function about(
	options: MessageOptions,
	{ id, deployOwners }: Subject,
): Pick<Message, "endpointId" | "link" | "mailTo"> {
	return {
		endpointId: id,
		link: linkTo(options, `endpoints/${id}`),
		mailTo: recipients([...deployOwners, ...(options.alerts.email?.to ?? [])]),
	};
}

/** The address of a page of the client. */
function linkTo({ publicUrl, mountPath }: MessageOptions, page: string): string | null {
	if (publicUrl === null) return null;
	// the address people reach rollcall at may have been given with the mount path in it
	const isMounted = new URL(publicUrl).pathname.endsWith(mountPath);
	return `${publicUrl}${isMounted ? "" : mountPath}/#/${page}`;
}

/** The entries that are mail addresses, each one once. An owner entry can be any text. */
function recipients(entries: string[]): string[] {
	const out = new Map<string, string>();
	for (const entry of entries) {
		const key = entry.toLowerCase();
		if (isEmail(entry) && !out.has(key)) out.set(key, entry);
	}
	return [...out.values()];
}

const shortName = ({ id, name }: Named): string => (name ? oneLine(name) : id);

const nameAndId = ({ id, name }: Named): string =>
	name ? `${oneLine(name)} (${id})` : id;

const list = (endpoints: Named[]): string => endpoints.map(nameAndId).join(", ");

/** ` for Jana (sales), Petr`, or nothing when it is not known. */
const forWhom = (whom: string[]): string =>
	whom.length > 0 ? ` for ${whom.map(oneLine).join(", ")}` : "";

/** `2026-05-14 15:00 UTC`. The reader's time zone is not known here. */
const moment = (iso: string): string => `${iso.slice(0, 16).replace("T", " ")} UTC`;
