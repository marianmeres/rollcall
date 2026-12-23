<!-- A list of owners. Any text is one, and everyone who can sign in is suggested. -->
<script lang="ts">
	import type { Suggestion } from "../lib/entries.ts";
	import { session } from "../lib/session.svelte.ts";
	import TagsInput from "./TagsInput.svelte";

	interface Props {
		label: string;
		value: string[];
	}

	let { label, value = $bindable() }: Props = $props();

	const people: Suggestion[] = $derived(
		(session.boot?.people ?? []).map(({ login, displayName }) => ({
			value: login,
			label: displayName ? `${displayName} (${login})` : login,
		})),
	);
</script>

<TagsInput {label} bind:value suggestions={people} placeholder="login, email or name" />
