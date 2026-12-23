/**
 * The messages rollcall sends, and the one way they go out.
 *
 * A message goes through services outside, so it holds an endpoint's name and id, what
 * happened, what is affected, whether it is frozen and for whom, and a link back. It holds
 * nothing else: no URL of an endpoint, no notes, no metadata, and not what a check answered.
 * A builder asks only for what may be in it.
 *
 * @module
 */

import type { Endpoint } from "../db/endpoints.ts";
import type { OwnState } from "../graph.ts";
import type { ResolvedOptions } from "../options.ts";
import { isEmail } from "../text.ts";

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
	if (frozenFor) {
		const whom = frozenFor.length > 0 ? ` for ${frozenFor.join(", ")}` : "";
		lines.push(`It is frozen${whom}.`);
	}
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

const shortName = ({ id, name }: Named): string => name ?? id;

const nameAndId = ({ id, name }: Named): string => (name ? `${name} (${id})` : id);

const list = (endpoints: Named[]): string => endpoints.map(nameAndId).join(", ");
