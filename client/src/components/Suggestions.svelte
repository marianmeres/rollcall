<!-- What a field can hold, to choose from instead of typing it. Each one is a button. -->
<script lang="ts">
	import { Pill } from "@marianmeres/stuic";
	import { type Suggestion, suggest } from "../lib/entries.ts";

	interface Props {
		/** The name of the field. */
		label: string;
		all: Suggestion[];
		/** What is typed. Only what has it in it is offered. */
		text: string;
		/** What the field holds already. */
		taken: string[];
		onselect: (value: string) => void;
	}

	let { label, all, text, taken, onselect }: Props = $props();

	const offered = $derived(suggest(all, text, taken));
</script>

{#if offered.length > 0}
	<div
		role="group"
		aria-label={`Suggestions for ${label}`}
		class="mt-2 flex flex-wrap gap-1"
	>
		{#each offered as { value, label = value }}
			<Pill variant="outline" class="max-w-full" onclick={() => onselect(value)}>
				<span class="truncate leading-normal">{label}</span>
			</Pill>
		{/each}
	</div>
{/if}
