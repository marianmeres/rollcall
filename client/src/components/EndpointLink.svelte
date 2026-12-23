<!-- Another endpoint: its health, and the way to its page. -->
<script lang="ts">
	import { catalog } from "../lib/catalog.svelte.ts";
	import HealthBadge from "./HealthBadge.svelte";

	interface Props {
		id: string;
	}

	let { id }: Props = $props();

	/** Missing until the catalog is here. */
	const item = $derived(catalog.items.find((item) => item.id === id));
</script>

{#if item}
	<HealthBadge state={item.health.state} />
{/if}
<a href={`#/endpoints/${id}`} class="font-medium underline wrap-anywhere">
	{item?.name ?? id}
</a>
{#if item?.name}
	<span class="text-muted-foreground wrap-anywhere">{id}</span>
{/if}
