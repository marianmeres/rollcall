// A config module: the options that the environment has no room for. `ROLLCALL_CONFIG` in
// `.env` names it. rollcall reads it once, when it starts. The people are not here, but in
// `people.csv` beside it, which is read all the time.
//
// Every key is optional, and what is set here wins over the environment. Secrets stay in the
// environment. The export may also be a function: it gets the options that the environment
// sets, and returns these.

/** @type {import("@marianmeres/rollcall").RollcallOptions} */
export default {
	// The list replaces the default one, which is this.
	lifecycleStates: [
		{ name: "live", label: "Live", alertWhenDown: true, zombieWhenUp: false },
		{
			name: "retiring",
			label: "Retiring",
			alertWhenDown: false,
			zombieWhenUp: false,
		},
		{ name: "retired", label: "Retired", alertWhenDown: false, zombieWhenUp: true },
	],

	// Checks of your own, next to `http`, `json`, `html` and `grpc`.
	adapters: {
		fast: {
			label: "Fast enough",
			description: "Passes on a 2xx status that arrives in time.",
			fields: [
				{ key: "maxMs", label: "At most, in ms", type: "number", required: true },
			],
			validate: ({ maxMs }) => (Number(maxMs) > 0 ? null : "maxMs must be above 0"),
			async run({ endpoint, settings, probe }) {
				const { status, elapsedMs, error } = await probe(endpoint.url ?? "");
				const ok = status >= 200 && status < 300 && elapsedMs <= settings.maxMs;
				const message = error?.message ?? `HTTP ${status} in ${elapsedMs} ms`;
				return { ok, status, elapsedMs, message };
			},
		},
	},
};
