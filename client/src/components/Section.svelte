<!-- A part of a page with its title, which is beside it where there is room. -->
<script lang="ts">
	import { H } from "@marianmeres/stuic";
	import type { Snippet } from "svelte";

	interface Props {
		title: string;
		children: Snippet;
	}

	let { title, children }: Props = $props();

	const id = $props.id();
</script>

<section
	aria-labelledby={id}
	class="grid gap-x-6 gap-y-2 border-t border-border py-4 md:grid-cols-[10rem_minmax(0,1fr)]"
>
	<H level={2} renderLevel={6} {id} class="mb-0">{title}</H>
	<div class="min-w-0">{@render children()}</div>
</section>
