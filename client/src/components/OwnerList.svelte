<!-- The owners of an endpoint. A known person is shown by name, with the address as the tooltip. -->
<script lang="ts">
	interface Props {
		/** As they are written: an email address, or any other text. */
		owners: string[];
		/** The names of the known people, by the entry: `ownerLinks` of the endpoint. */
		links: Record<string, string>;
	}

	let { owners, links }: Props = $props();

	const shown = $derived(
		owners.map((owner) => {
			const name = Object.hasOwn(links, owner) ? links[owner] : undefined;
			return { text: name ?? owner, email: name === undefined ? undefined : owner };
		}),
	);
</script>

{#each shown as { text, email }, i (i)}{i > 0 ? ", " : ""}<span
		class="wrap-anywhere"
		title={email}
	>
		{text}
	</span>{:else}<span class="text-muted-foreground">—</span>{/each}
