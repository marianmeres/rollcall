<!-- An explanation, without its title: the paragraphs, and what each of the words means. -->
<script lang="ts">
	import type { Topic } from "../lib/help.ts";

	interface Props {
		topic: Topic;
		/** Each word has its meaning beside it, where there is room for that. */
		wide?: boolean;
	}

	let { topic, wide = false }: Props = $props();
</script>

<div class="flex flex-col gap-2">
	{#each topic.text as paragraph (paragraph)}
		<p>{paragraph}</p>
	{/each}
	{#if topic.terms}
		<dl class="flex flex-col gap-2">
			{#each topic.terms as [term, meaning] (term)}
				<div class={wide ? "grid gap-x-4 md:grid-cols-[9rem_minmax(0,1fr)]" : ""}>
					<dt class="font-semibold wrap-anywhere">{term}</dt>
					<dd class="text-muted-foreground">{meaning}</dd>
				</div>
			{/each}
		</dl>
	{/if}
</div>
