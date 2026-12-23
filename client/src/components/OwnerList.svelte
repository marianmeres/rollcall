<!-- The owners of an endpoint. One who can sign in is shown by name, with the login as the tooltip. -->
<script lang="ts">
	interface Props {
		/** As they are written: a login, or any other text. */
		owners: string[];
		/** The names of those who can sign in, by the entry: `ownerLinks` of the endpoint. */
		links: Record<string, string>;
	}

	let { owners, links }: Props = $props();

	const shown = $derived(
		owners.map((owner) => {
			const name = Object.hasOwn(links, owner) ? links[owner] : undefined;
			return { text: name ?? owner, login: name === undefined ? undefined : owner };
		}),
	);
</script>

{#each shown as { text, login }, i (i)}{i > 0 ? ", " : ""}<span
		class="wrap-anywhere"
		title={login}
	>
		{text}
	</span>{:else}<span class="text-muted-foreground">—</span>{/each}
