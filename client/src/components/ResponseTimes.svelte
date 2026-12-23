<!-- How long the checks of the last day took, as a small line with its slowest result. -->
<script lang="ts">
	import { TrendChart } from "@marianmeres/stuic/trend-chart";
	import type { ResponseTime } from "../lib/types.ts";

	interface Props {
		/** Oldest first. */
		times: ResponseTime[];
	}

	let { times }: Props = $props();

	const slowest = $derived(Math.max(0, ...times.map(({ ms }) => ms)));
	const line = $derived(times.map(({ at, ms }) => ({ x: Date.parse(at), y: ms })));
</script>

{#if times.length > 0}
	<p>
		<span class="text-muted-foreground">Response time, 24 h</span>
		<span class="tabular-nums">up to {slowest} ms</span>
	</p>
	<!-- One point is no line. -->
	{#if line.length > 1}
		<!-- From zero, so that a few milliseconds more do not look like a mountain. -->
		<TrendChart
			data={line}
			sparkline
			options={{
				domainY: [0, Math.max(1, slowest)],
				ariaLabel: `Response times of the last 24 hours, up to ${slowest} ms`,
			}}
			class="mt-1 max-w-xl"
		/>
	{/if}
{/if}
