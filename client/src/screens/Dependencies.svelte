<script lang="ts">
	import { H } from "@marianmeres/stuic";

	interface Props {
		/** The endpoint to start from, or `null` for all that nothing depends on. */
		id: string | null;
	}

	let { id }: Props = $props();
</script>

<H level={1} class="wrap-anywhere">Dependencies{id === null ? "" : ` of ${id}`}</H>
