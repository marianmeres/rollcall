/**
 * The types a check adapter is written against. Declared here so the options type is
 * complete; the request module and the built-in adapters implement them.
 *
 * @module
 */

/** What one request made by a check returned. `probe()` resolves with it and never throws. */
export interface ProbeResponse {
	/** A response arrived, with any status. */
	ok: boolean;
	status: number | null;
	headers: Headers | null;
	finalUrl: string | null;
	redirects: string[];
	elapsedMs: number;
	/** The body, at most `probe.maxBodyBytes`; `""` when there is none. */
	text(): Promise<string>;
	error?: {
		kind:
			| "timeout"
			| "network"
			| "refused_target"
			| "too_large"
			| "too_many_redirects"
			| "other";
		message: string;
	};
}

/** What an adapter's `run` receives. */
export interface CheckContext {
	endpoint: { id: string; url: string | null };
	settings: Record<string, unknown>;
	timeoutMs: number;
	/** Makes one request under the address rule and the limits. Never throws. */
	probe(url: string, init?: { timeoutMs?: number }): Promise<ProbeResponse>;
	now(): number;
}

/** What an adapter's `run` resolves with. */
export interface CheckResult {
	ok: boolean;
	status?: number | null;
	elapsedMs?: number;
	/** One short line, shown to people. */
	message?: string;
	/** Values for the agents' metadata. */
	declared?: Record<string, string>;
	/** For example `"id_mismatch"`. */
	flags?: string[];
}

/** One setting of an adapter, described so the UI can draw a form for it. */
export interface AdapterField {
	key: string;
	label: string;
	type: "text" | "number" | "boolean" | "list" | "map";
	required?: boolean;
	placeholder?: string;
	help?: string;
}

/** A check adapter: built in (`http`, `json`, `html`) or passed in the `adapters` option. */
export interface CheckAdapter {
	label?: string;
	description?: string;
	/** Lets the UI draw a form for any adapter. */
	fields?: AdapterField[];
	/** A message, or `null` when the settings are fine. */
	validate?(settings: Record<string, unknown>): string | null;
	run(ctx: CheckContext): Promise<CheckResult>;
}
