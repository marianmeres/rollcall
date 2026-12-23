<!-- Tells whoever opens an endpoint to leave it alone: until when, for whom and why. -->
<script lang="ts">
	import type { Frozen } from "../lib/types.ts";
	import Time from "./Time.svelte";

	interface Props {
		frozen: Frozen;
	}

	let { frozen }: Props = $props();

	/** Each freeze once. It can cover the endpoint through several others. */
	const freezes = $derived(
		[...Map.groupBy(frozen.by, ({ freezeId }) => freezeId).values()].flatMap(
			(entries) => {
				const [first] = entries;
				if (!first) return [];
				const via = entries.map((entry) => entry.via);
				// one that lists the endpoint itself needs no other
				const through = via.includes(null) ? [] : via.filter((id) => id !== null);
				return [{ ...first, through }];
			},
		),
	);
</script>

<div
	role="note"
	aria-label="Freeze"
	class="mb-4 rounded-md bg-info p-3 text-info-foreground wrap-anywhere"
>
	{#each freezes as { freezeId, until, forWhom, reason, through } (freezeId)}
		<p class="font-semibold">
			FROZEN until <Time iso={until} absolute />{#each through as id, i (id)}{i ===
				0
					? ", through "
					: " and "}<a href={`#/endpoints/${id}`} class="underline">
					{id}
				</a>{/each}{forWhom ? `, for ${forWhom}` : ""}{reason
				? `: ${reason}`
				: ""}
		</p>
	{/each}
	<p>Do not deploy or restart it.</p>
</div>
