<!-- The mark of rollcall: a list, and each on it has answered. The page's icon is the same. -->
<script lang="ts">
	interface Props {
		class?: string;
	}

	let { class: classes = "" }: Props = $props();
</script>

<svg viewBox="0 0 32 32" class={classes} aria-hidden="true">
	<rect width="32" height="32" rx="8" class="fill-primary" />
	<path
		d="M8 10.5l2 2 3.5-4M8 21.5l2 2 3.5-4M17.5 11H25M17.5 22H25"
		class="fill-none stroke-primary-foreground"
		stroke-width="2.5"
		stroke-linecap="round"
		stroke-linejoin="round"
	/>
</svg>
