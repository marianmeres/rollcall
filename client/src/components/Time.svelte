<!-- A moment: how long ago it was, or its day and hour. The tooltip has the other one. -->
<script lang="ts" module>
	import { createSubscriber } from "svelte/reactivity";

	/** One clock for all of them. It runs only while there is one to keep up to date. */
	const tick = createSubscriber((update) => {
		const timer = setInterval(update, 10_000);
		return () => clearInterval(timer);
	});
</script>

<script lang="ts">
	import { absoluteTime, relativeTime } from "../lib/format.ts";

	interface Props {
		/** As the API writes it. */
		iso: string;
		/** Shows the day and the hour. */
		absolute?: boolean;
	}

	let { iso, absolute = false }: Props = $props();

	const texts = $derived.by(() => {
		tick();
		const now = Date.now();
		return { relative: relativeTime(iso, now), absolute: absoluteTime(iso, now) };
	});
</script>

<time datetime={iso} title={absolute ? texts.relative : texts.absolute}>
	{absolute ? texts.absolute : texts.relative}
</time>
