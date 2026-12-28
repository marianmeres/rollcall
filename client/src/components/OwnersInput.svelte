<!-- A list of owners. Any text is one. The people are suggested, each by the email address. -->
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
		(session.boot?.people ?? [])
			.filter(({ email, current }) => email && current)
			.map(({ name, email }) => ({ value: email, label: `${name} (${email})` })),
	);
</script>

<TagsInput {label} bind:value suggestions={people} placeholder="email or name" />
