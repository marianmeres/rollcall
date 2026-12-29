<!--
	A small drawing for what asks for attention, beside its count. The cross and the triangle
	are the marks of the health of the same name. It stands beside a word and says nothing by
	itself, so it is hidden from who cannot see it.
-->
<script lang="ts" module>
	export type MarkName =
		"down" | "impaired" | "zombie" | "notTriaged" | "noOwner" | "frozen";
</script>

<script lang="ts">
	interface Props {
		name: MarkName;
	}

	let { name }: Props = $props();
</script>

<svg
	viewBox="0 0 24 24"
	class="size-4 fill-none stroke-current"
	stroke-width="2.5"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	{#if name === "down"}
		<path d="M6 6l12 12m0-12L6 18" />
	{:else if name === "impaired"}
		<path d="M12 5l8.5 14h-17z" class="fill-current" />
	{:else if name === "zombie"}
		<!-- should be gone -->
		<circle cx="12" cy="12" r="8.5" />
		<path d="M6 18L18 6" />
	{:else if name === "notTriaged"}
		<!-- the outline of the lifecycle that nobody has set -->
		<circle cx="12" cy="12" r="8.5" stroke-dasharray="3.4 4.5" />
	{:else if name === "noOwner"}
		<circle cx="12" cy="8" r="4" />
		<path d="M4.5 20.5c.8-3.7 3.8-5.5 7.5-5.5s6.7 1.8 7.5 5.5" />
	{:else}
		<path d="M12 3v18M4.2 7.5l15.6 9m0-9l-15.6 9" />
	{/if}
</svg>
