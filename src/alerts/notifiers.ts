/**
 * The channels a message goes out through, and the log of what became of it.
 *
 * Another channel is another `Notifier`. What a message says is decided in `messages.ts`: a
 * channel adds nothing to it.
 *
 * @module
 */

import type { Logger } from "@marianmeres/clog";
import { createNtfySend, MESSAGE_SIZE_LIMIT, TITLE_SIZE_LIMIT } from "@marianmeres/ntfy";
import { html, join } from "@marianmeres/safe-html";
import type { EmailTransport } from "@marianmeres/send-email";
import { ROLLCALL } from "../actor.ts";
import type { AppContext } from "../context.ts";
import { appendLog } from "../db/log.ts";
import type { ResolvedOptions } from "../options.ts";
import { oneLine } from "../text.ts";
import type { TimerHandle } from "../time.ts";
import type { Dispatch, Message } from "./messages.ts";

export interface Notifier {
	/** As the log names the channel. */
	name: string;
	/**
	 * The addresses a message goes to, on a channel that has any. A message for nobody is
	 * not sent there.
	 */
	recipients?(message: Message): string[];
	/** @throws when the message did not go out. The reason goes into the log. */
	send(message: Message): Promise<void>;
}

/** How long a closing rollcall waits for the messages that are still on their way. */
const CLOSE_WAIT_MS = 5000;
const MAX_REASON_LENGTH = 300;

/** The symbols shown before the title, by the names ntfy has for them. */
const TAGS: Record<Message["kind"], string[]> = {
	down: ["red_circle"],
	recovered: ["white_check_mark"],
	freeze_notice: ["snowflake"],
	freeze_override: ["warning"],
	freeze_violation: ["rotating_light"],
};

/** Every message goes to the one topic. Whoever knows its name can read it. */
export function ntfyNotifier(
	{ server, topic, token }: NonNullable<ResolvedOptions["alerts"]["ntfy"]>,
	{ fetch, logger }: { fetch?: typeof globalThis.fetch; logger: Logger },
): Notifier {
	// a server can be given with its access token in the query
	const secrets = [topic, token ?? "", new URL(server).search].filter(Boolean);
	const hide = (value: unknown): string =>
		secrets.reduce((text, secret) => text.replaceAll(secret, "***"), String(value));

	const publish = createNtfySend({
		server,
		topic,
		token: token ?? undefined,
		fetch,
		logger: {
			warn: (...args) => logger.warn(...args.map(hide)),
			error: (...args) => logger.error(...args.map(hide)),
		},
		// the other one has the topic in the address
		transport: "json",
	});
	return {
		name: "ntfy",
		async send({ kind, title, text, priority, link }) {
			const { ok, error } = await publish({
				title: cut(title, TITLE_SIZE_LIMIT),
				message: cut(text, MESSAGE_SIZE_LIMIT),
				priority,
				tags: TAGS[kind],
				click: link ?? undefined,
			});
			if (!ok) throw new Error(hide(error ?? ""));
		},
	};
}

/** One mail to all who get the message, so that they see who else knows. */
export function emailNotifier({
	transport,
	from,
}: Pick<
	NonNullable<ResolvedOptions["alerts"]["email"]>,
	"transport" | "from"
>): Notifier {
	return {
		name: "email",
		recipients: ({ mailTo }) => mailTo,
		async send({ title, text, link, mailTo }) {
			if (mailTo.length === 0) return;
			const lines = join(text.split("\n"), html`<br>`);
			const open = link && html`<p><a href="${link}">Open in rollcall</a></p>`;
			await transport.send({
				from,
				to: mailTo,
				subject: title,
				text: link ? `${text}\n\n${link}` : text,
				html: String(html`<p>${lines}</p>${open}`),
			});
		},
	};
}

/**
 * Sends each message through every channel at once, and writes into the log what became of
 * it on each. A channel that fails does not hold up another. Without a channel, a message is
 * only passed to the logger.
 */
export function createDispatch(
	ctx: Pick<AppContext, "db" | "options" | "now" | "logger" | "onClose">,
	notifiers: Notifier[],
): Dispatch {
	const { db, now, logger } = ctx;
	if (notifiers.length === 0) {
		return ({ title, text }) => logger.log(`message: ${title}`, text);
	}
	const { timers } = ctx.options;
	/** The messages that are on their way, one for each channel. */
	const out = new Set<Promise<void>>();

	async function deliver(notifier: Notifier, message: Message): Promise<void> {
		const to = notifier.recipients?.(message);
		if (to?.length === 0) return;
		const { kind, title, endpointId } = message;
		const channel = notifier.name;
		const data = { channel, kind, title, ...(to && { to }) };
		const error = await notifier.send(message).then(() => null, reasonOf);
		if (error === null) {
			await appendLog(db, now, ROLLCALL, {
				action: "message.sent",
				endpointId,
				summary: `Sent by ${channel}: ${title}`,
				data,
			});
		} else {
			await appendLog(db, now, ROLLCALL, {
				action: "message.failed",
				endpointId,
				summary: `Not sent by ${channel}: ${title} (${error})`,
				data: { ...data, error },
			});
		}
	}

	ctx.onClose(async () => {
		// the database closes next, and what becomes of them goes into the log
		if (out.size === 0) return;
		let timer: TimerHandle = null;
		const enough = new Promise<void>((resolve) => {
			timer = timers.setTimeout(resolve, CLOSE_WAIT_MS);
		});
		await Promise.race([Promise.all(out), enough]);
		timers.clearTimeout(timer);
		if (out.size > 0) logger.warn(`messages still on their way: ${out.size}`);
	});

	return (message) => {
		for (const notifier of notifiers) {
			const delivery = deliver(notifier, message)
				.catch((e) => logger.error("a message could not be logged", e))
				.finally(() => out.delete(delivery));
			out.add(delivery);
		}
	};
}

/** Asks the mail server whether it would take a mail. Only a warning comes of it. */
export async function verifyMail(
	transport: EmailTransport,
	logger: Logger,
): Promise<void> {
	try {
		await transport.verify?.();
	} catch (e) {
		logger.warn(`mail cannot be sent for now: ${reasonOf(e)}`);
	}
}

/** Why it failed, on one line. */
function reasonOf(e: unknown): string {
	const reason =
		oneLine(e instanceof Error ? e.message : String(e)) || "no reason given";
	return reason.length > MAX_REASON_LENGTH
		? `${reason.slice(0, MAX_REASON_LENGTH)}…`
		: reason;
}

/** The start of the text, when it has more bytes in UTF-8 than a message may have. */
function cut(text: string, maxBytes: number): string {
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= maxBytes) return text;
	const end = "…";
	const start = bytes.subarray(0, maxBytes - Buffer.byteLength(end));
	// as a stream, so that a character cut in half is left out
	return new TextDecoder().decode(start, { stream: true }) + end;
}
