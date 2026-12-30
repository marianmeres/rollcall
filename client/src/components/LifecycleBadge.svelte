<!-- The lifecycle of an endpoint. It has an outline, so that it never looks like health. -->
<script lang="ts">
	import { Pill } from "@marianmeres/stuic";
	import { explain, explainTopic } from "../lib/explain.ts";
	import { meaningOf } from "../lib/help.ts";
	import { session } from "../lib/session.svelte.ts";

	interface Props {
		/** The name of the state, or `null` when the endpoint is not triaged. */
		lifecycle: string | null;
	}

	let { lifecycle }: Props = $props();

	/** Missing for one that is no longer configured, which has only its name. */
	const known = $derived(
		session.options?.lifecycleStates.find(({ name }) => name === lifecycle),
	);
	const label = $derived(
		lifecycle === null ? "not triaged" : (known?.label ?? lifecycle),
	);
	const explained = $derived.by(() => {
		if (lifecycle === null) return explainTopic("notTriaged");
		const meaning = known
			? meaningOf(known)
			: "This instance no longer has this lifecycle, so nothing follows from it.";
		return explain(() => [meaning]);
	});
</script>

<Pill
	variant="outline"
	class={lifecycle === null ? "border-dashed" : ""}
	data-lifecycle={lifecycle ?? ""}
	{@attach explained}
>
	{label}
</Pill>
