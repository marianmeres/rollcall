<!-- The lifecycle of an endpoint. It has an outline, so that it never looks like health. -->
<script lang="ts">
	import { Pill } from "@marianmeres/stuic";
	import { session } from "../lib/session.svelte.ts";

	interface Props {
		/** The name of the state, or `null` when the endpoint is not triaged. */
		lifecycle: string | null;
	}

	let { lifecycle }: Props = $props();

	const label = $derived.by(() => {
		if (lifecycle === null) return "not triaged";
		const states = session.options?.lifecycleStates ?? [];
		// a state that is no longer configured has only its name
		return states.find(({ name }) => name === lifecycle)?.label ?? lifecycle;
	});
</script>

<Pill
	variant="outline"
	class={lifecycle === null ? "border-dashed" : ""}
	data-lifecycle={lifecycle ?? ""}
>
	{label}
</Pill>
