<!-- What an entry of the log says beside its summary, with the values before and after. -->
<script lang="ts">
	import { detailsOf, valueText } from "../lib/log-details.ts";
	import type { LogEntry } from "../lib/types.ts";
	import Time from "./Time.svelte";

	interface Props {
		entry: LogEntry;
	}

	let { entry }: Props = $props();

	const details = $derived(detailsOf(entry));

	const SOURCES = { ui: "the UI", api: "the API", system: "rollcall itself" };
</script>

{#snippet text(value: unknown)}
	{#if valueText(value)}{valueText(value)}{:else}<span class="text-muted-foreground">
			—
		</span>{/if}
{/snippet}

<div class="flex flex-col gap-4 text-sm" data-details>
	{#each details.changes as { field, before, after }, i (i)}
		<div role="group" aria-label={field ?? "Change"} data-change={field ?? ""}>
			{#if field !== null}
				<p class="mb-1 font-medium wrap-anywhere">{field}</p>
			{/if}
			<dl class="grid grid-cols-2 gap-3">
				{#each [{ side: "Before", value: before }, { side: "After", value: after }] as { side, value } (side)}
					<div class="rounded-md border border-border p-2">
						<dt class="text-muted-foreground">{side}</dt>
						<dd class="whitespace-pre-wrap wrap-anywhere">
							{@render text(value)}
						</dd>
					</div>
				{/each}
			</dl>
		</div>
	{/each}
	<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
		{#each details.rest as [name, value] (name)}
			<dt class="text-muted-foreground">{name}</dt>
			<dd class="whitespace-pre-wrap wrap-anywhere">{@render text(value)}</dd>
		{/each}
		<dt class="text-muted-foreground">When</dt>
		<dd><Time iso={entry.at} absolute /></dd>
		<dt class="text-muted-foreground">Action</dt>
		<dd class="wrap-anywhere">{entry.action}</dd>
		<dt class="text-muted-foreground">Through</dt>
		<dd>{SOURCES[entry.source]}</dd>
	</dl>
</div>
