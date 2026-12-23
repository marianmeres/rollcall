<!-- The tags of an endpoint. -->
<script lang="ts">
	import { Pill } from "@marianmeres/stuic";

	interface Props {
		tags: string[];
		/** Makes each tag a button. */
		onselect?: (tag: string) => void;
	}

	let { tags, onselect }: Props = $props();
</script>

{#if tags.length > 0}
	<span class="inline-flex max-w-full flex-wrap gap-1">
		{#each tags as tag (tag)}
			<Pill
				class="max-w-full"
				onclick={onselect ? () => onselect(tag) : undefined}
				data-tag={tag}
			>
				<span class="truncate leading-normal">{tag}</span>
			</Pill>
		{/each}
	</span>
{:else}
	<span class="text-muted-foreground">—</span>
{/if}
