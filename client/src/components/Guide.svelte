<!-- The "?" beside the title of a screen, and the dialog that explains the screen. -->
<script lang="ts">
	import { Button, H } from "@marianmeres/stuic";
	import { type GuideName, GUIDES, topicOf } from "../lib/help.ts";
	import { session } from "../lib/session.svelte.ts";
	import Dialog from "./Dialog.svelte";
	import HelpButton from "./HelpButton.svelte";
	import HelpText from "./HelpText.svelte";

	interface Props {
		name: GuideName;
	}

	let { name }: Props = $props();

	const uid = $props.id();

	let dialog: Dialog | undefined = $state();

	const topics = $derived(GUIDES[name].map((topic) => topicOf(topic, session.options)));
</script>

<HelpButton label="About this page" onclick={(event) => dialog?.open(event)} />

<Dialog bind:this={dialog} title="About this page" loss={() => null}>
	<div class="flex flex-col gap-6">
		{#each topics as topic, i (topic.title)}
			<section aria-labelledby={`${uid}-${i}`}>
				<H level={3} renderLevel={6} id={`${uid}-${i}`} class="mb-1">
					{topic.title}
				</H>
				<HelpText {topic} wide />
			</section>
		{/each}
	</div>

	{#snippet footer()}
		<Button intent="primary" onclick={() => dialog?.close()}>Close</Button>
	{/snippet}
</Dialog>
