<!-- The top of a screen: its title, a line about what it shows, and what can be done there. -->
<script lang="ts">
	import { H } from "@marianmeres/stuic";
	import type { Snippet } from "svelte";
	import type { GuideName } from "../lib/help.ts";
	import Guide from "./Guide.svelte";

	interface Props {
		title: string;
		/** What there is to say of the screen in a line. */
		lead?: string | null;
		/** What the "?" beside the title explains. */
		guide?: GuideName;
		/** The title itself, for a screen that gives it the focus. */
		el?: HTMLHeadingElement;
		/** The buttons, at the other end where there is room. */
		actions?: Snippet;
	}

	let { title, lead = null, guide, el = $bindable(), actions }: Props = $props();
</script>

<div class="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 pt-2">
	<div class="min-w-0">
		<div class="flex items-center gap-2">
			<H level={1} bind:el tabindex={-1} class="mb-0 w-fit">{title}</H>
			{#if guide}<Guide name={guide} />{/if}
		</div>
		{#if lead}
			<p class="mt-1 text-muted-foreground" data-lead>{lead}</p>
		{/if}
	</div>
	{#if actions}
		<div class="flex flex-wrap gap-2">{@render actions()}</div>
	{/if}
</div>
