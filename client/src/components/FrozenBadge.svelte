<!-- Says that an endpoint must not be touched: until when, or through which other endpoints. -->
<script lang="ts">
	import { Pill } from "@marianmeres/stuic";
	import { explainTopic } from "../lib/explain.ts";
	import type { Frozen } from "../lib/types.ts";
	import Time from "./Time.svelte";

	interface Props {
		frozen: Frozen;
	}

	let { frozen }: Props = $props();

	/** Empty when a freeze lists the endpoint itself. */
	const via = $derived.by(() => {
		const through = new Set(frozen.by.map((entry) => entry.via));
		return through.has(null) ? [] : [...through];
	});
</script>

<!-- An id can be longer than a phone is wide, so the text may break. -->
<Pill
	intent="info"
	variant="solid"
	roundedFull={false}
	class="max-w-full text-left leading-snug wrap-anywhere whitespace-normal"
	data-frozen
	{@attach explainTopic("frozen")}
>
	<span>
		FROZEN
		{#if via.length > 0}
			via {via.join(", ")}
		{:else}
			until <Time iso={frozen.until} absolute />
		{/if}
	</span>
</Pill>
