<!-- One of the two sets of metadata: every value with who wrote it and when. -->
<script lang="ts">
	import { DescriptionList } from "@marianmeres/stuic";
	import { session } from "../lib/session.svelte.ts";
	import type { MetaValue } from "../lib/types.ts";
	import Time from "./Time.svelte";

	interface Props {
		values: Record<string, MetaValue>;
	}

	let { values }: Props = $props();

	const entries = $derived(Object.entries(values));
</script>

{#if entries.length > 0}
	<DescriptionList divide="none">
		{#each entries as [key, { value, updatedAt, updatedBy }] (key)}
			<div data-key={key}>
				<dt class="wrap-anywhere">{key}</dt>
				<dd class="whitespace-pre-wrap">{value}</dd>
				<dd>{session.nameOf(updatedBy)}, <Time iso={updatedAt} /></dd>
			</div>
		{/each}
	</DescriptionList>
{:else}
	<span class="text-muted-foreground">—</span>
{/if}
