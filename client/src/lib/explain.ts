/**
 * The explanations of `help.ts` as tooltips.
 *
 * @module
 */

import { tooltip } from "@marianmeres/stuic";
import type { Attachment } from "svelte/attachments";
import { type TopicName, topicOf } from "./help.ts";
import { escapeHtml } from "./notices.ts";
import { session } from "./session.svelte.ts";

/**
 * Shows the paragraphs while the pointer is over the element, or the focus on it. On a touch
 * screen the library shows no tooltip, so nothing may be said only in one.
 */
export function explain(text: () => readonly string[]): Attachment<HTMLElement> {
	return (element) =>
		tooltip(element, () => ({
			// the library takes a text for HTML
			content: text()
				.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`)
				.join(""),
			class: "max-w-80 px-3 py-2 tracking-normal [&>p+p]:mt-2",
		}));
}

export const explainTopic = (name: TopicName): Attachment<HTMLElement> =>
	explain(() => topicOf(name, session.options).text);
