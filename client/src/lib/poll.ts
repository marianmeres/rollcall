/**
 * Asking again and again, but not for a page that nobody looks at.
 *
 * @module
 */

/** What is needed of `document`, which is one. */
export interface Page {
	readonly hidden: boolean;
	addEventListener(type: "visibilitychange", listener: () => void): void;
	removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface Poll {
	/**
	 * Runs the job now. When it is running already, it runs once more after that, because the
	 * answer on its way may be older than what the caller has just written.
	 *
	 * @returns when a run that began after the call has ended.
	 */
	refresh(): Promise<void>;
	/** Ends it, and aborts the run in progress. */
	stop(): void;
}

/**
 * Runs the job now, and then every `everyMs` from the end of the last run. While the page is
 * hidden it waits, and it runs as soon as the page is seen again.
 *
 * @param job must not reject. The signal aborts when the poll is stopped.
 */
export function startPoll(
	job: (signal: AbortSignal) => Promise<void>,
	everyMs: number,
	page: Page,
): Poll {
	const ended = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running: Promise<void> | null = null;
	let next: Promise<void> | null = null;

	const run = (): Promise<void> => {
		clearTimeout(timer);
		if (ended.signal.aborted) return Promise.resolve();
		running = job(ended.signal).finally(() => {
			running = null;
			if (next || page.hidden || ended.signal.aborted) return;
			timer = setTimeout(run, everyMs);
		});
		return running;
	};

	const refresh = (): Promise<void> => {
		if (next) return next;
		if (!running) return run();
		next = running.then(() => {
			next = null;
			return run();
		});
		return next;
	};

	const onVisibilityChange = (): void => {
		if (page.hidden) clearTimeout(timer);
		else void refresh();
	};
	page.addEventListener("visibilitychange", onVisibilityChange);
	void run();

	return {
		refresh,
		stop() {
			page.removeEventListener("visibilitychange", onVisibilityChange);
			clearTimeout(timer);
			ended.abort();
		},
	};
}
