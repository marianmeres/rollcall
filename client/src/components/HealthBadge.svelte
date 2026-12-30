<!--
	The health of an endpoint, as a mark and a word. A theme may draw every state in the same
	colour, so the colour is only an addition.
-->
<script lang="ts" module>
	import type { Health } from "../lib/types.ts";

	const STATES = {
		up: { mark: "●", word: "up", intent: "success" },
		impaired: { mark: "▲", word: "impaired", intent: "warning" },
		down: { mark: "✕", word: "down", intent: "destructive" },
		unknown: { mark: "○", word: "no result yet", intent: undefined },
		none: { mark: "–", word: "not monitored", intent: undefined },
	} as const satisfies Record<Health, unknown>;
</script>

<script lang="ts">
	import { Pill } from "@marianmeres/stuic";
	import { explainTopic } from "../lib/explain.ts";

	interface Props {
		state: Health;
	}

	let { state }: Props = $props();

	const { mark, word, intent } = $derived(STATES[state]);
</script>

<Pill {intent} data-health={state} {@attach explainTopic(state)}>
	<span aria-hidden="true">{mark}</span>
	{word}
</Pill>
