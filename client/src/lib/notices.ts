/**
 * What the page tells or asks over the screen: a notice that goes away by itself, and a
 * question that has to be answered. `App.svelte` shows both.
 *
 * @module
 */

import {
	AlertConfirmPromptStack,
	createConfirm,
	NotificationsStack,
} from "@marianmeres/stuic";
import { errorText } from "./api.ts";

/** `notices.success("Saved")`. */
export const notices = new NotificationsStack();

/** Tells of a request that failed, when the screen has no better place for it. */
export function noticeError(error: unknown): void {
	notices.error(errorText(error));
}

export const dialogs = new AlertConfirmPromptStack();

const ask = createConfirm(dialogs);

/**
 * Asks, and resolves to whether the answer was yes: `await confirm("Delete it?")`.
 *
 * The library's dialog takes a text for HTML, whatever its `forceAsHtml` is set to, and a
 * name in the text can be anybody's. So every text is escaped here, and nothing else puts
 * one into `dialogs`.
 *
 * @param yes what the button says that agrees.
 * @param no what the other one says.
 */
export function confirm(
	text: string,
	title = "Confirm",
	yes = "OK",
	no = "Cancel",
): Promise<boolean> {
	return ask(escapeHtml(text), {
		title: escapeHtml(title),
		labelOk: escapeHtml(yes),
		labelCancel: escapeHtml(no),
	});
}

/** The text for a component of the library that takes one for HTML, and nothing else. */
export function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
