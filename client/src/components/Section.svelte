<!--
	A part of a page with its title, which is beside it where there is room. It has no frame
	of its own: one or more of them are in a `panel`, which also draws the lines between them.
	What changes its content has its button at the end of the title's line: `EditInPlace`.
-->
<script lang="ts">
	import { H } from "@marianmeres/stuic";
	import type { Snippet } from "svelte";

	interface Props {
		title: string;
		/** The title stays above, for a column that is narrower than the window. */
		stacked?: boolean;
		children: Snippet;
	}

	let { title, stacked = false, children }: Props = $props();

	const id = $props.id();
</script>

<section
	aria-labelledby={id}
	class={[
		"relative grid gap-x-6 gap-y-3 p-4 md:p-5",
		!stacked && "md:grid-cols-[10rem_minmax(0,1fr)]",
	]}
>
	<H level={2} renderLevel={6} {id} class="mb-0">{title}</H>
	<div class="min-w-0">{@render children()}</div>
</section>
