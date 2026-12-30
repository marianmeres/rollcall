<!-- The "?" beside what it explains. It is a drawing, so that it is no part of a text near it. -->
<script lang="ts">
	import type { HTMLButtonAttributes } from "svelte/elements";

	interface Props extends HTMLButtonAttributes {
		/** Its name, such as `Help: Uptime`. */
		label: string;
		el?: HTMLButtonElement;
	}

	let { label, el = $bindable(), class: classProp, ...rest }: Props = $props();
</script>

<!-- A finger gets more room than the drawing takes, and not so much that it covers a field. -->
<button
	bind:this={el}
	type="button"
	aria-label={label}
	class={[
		"relative inline-grid size-6 shrink-0 cursor-pointer place-items-center rounded-full text-muted-foreground before:absolute before:-inset-x-2 before:-inset-y-1 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-expanded:text-foreground",
		classProp,
	]}
	{...rest}
>
	<svg
		viewBox="0 0 24 24"
		class="size-5 fill-none stroke-current"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<circle cx="12" cy="12" r="9.5" />
		<path d="M9.2 9.2a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.8-2.8 2.8m0 3.6h.01" />
	</svg>
</button>
