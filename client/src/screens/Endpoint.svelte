<script lang="ts">
	import { H } from "@marianmeres/stuic";

	interface Props {
		id: string;
	}

	let { id }: Props = $props();
</script>

<H level={1} class="wrap-anywhere">{id}</H>
