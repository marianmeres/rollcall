<!--
	What depends on what, as boxes in layers with a line for each dependency. It says no more
	than the tree does, which is the one of the two for a screen reader.
-->
<script lang="ts">
	import { Pill } from "@marianmeres/stuic";
	import { onMount } from "svelte";
	import type { Graph } from "../lib/graph.ts";
	import { BOX, layout, pathOf } from "../lib/layout.ts";
	import type { CatalogItem } from "../lib/types.ts";
	import HealthBadge from "./HealthBadge.svelte";

	interface Props {
		graph: Graph;
		/** What is in the drawing, as `shownFrom` has it. */
		ids: string[];
		/** The catalog, by id. */
		items: Map<string, CatalogItem>;
		/** The endpoint that is in sight at first, or `null` for the top left corner. */
		start: string | null;
	}

	let { graph, ids, items, start }: Props = $props();

	/** The names of the parts that others refer to have to be the page's only ones. */
	const uid = $props.id();

	/** From the edge of a box to its second outline. */
	const INSET = 4;

	const drawing = $derived(layout(graph, ids));

	let frame: HTMLElement;

	// only once: what the catalog brings later moves nothing under the reader's eyes
	onMount(() => {
		const box = drawing.boxes.find(({ id }) => id === start);
		if (!box) return;
		frame.scrollLeft = box.x + (BOX.width - frame.clientWidth) / 2;
		frame.scrollTop = box.y + (BOX.height - frame.clientHeight) / 2;
	});
</script>

<!-- In a group, because a snippet that begins with a title is taken for HTML. -->
{#snippet content(id: string, item: CatalogItem | undefined)}
	<g>
		<title>{item?.name ? `${item.name} (${id})` : id}</title>
		<rect
			width={BOX.width}
			height={BOX.height}
			rx="8"
			class={[
				"fill-background stroke-muted-foreground",
				item
					? "group-hover:fill-surface-1 group-focus-visible:stroke-foreground group-focus-visible:stroke-3"
					: "[stroke-dasharray:6_4]",
			]}
		/>
		{#if item?.frozen}
			<rect
				x={INSET}
				y={INSET}
				width={BOX.width - 2 * INSET}
				height={BOX.height - 2 * INSET}
				rx="5"
				class="fill-none stroke-info stroke-2"
				data-frozen
			/>
		{/if}
		<foreignObject x="12" y="10" width={BOX.width - 24} height={BOX.height - 20}>
			<div class="flex h-full flex-col justify-center gap-1 text-sm">
				<div class="flex shrink-0 items-center gap-2">
					{#if item}
						<HealthBadge state={item.health.state} />
						{#if item.frozen}
							<Pill intent="info" variant="solid" roundedFull={false}>
								FROZEN
							</Pill>
						{/if}
					{:else}
						<span class="text-muted-foreground">not in the catalog</span>
					{/if}
				</div>
				<!-- There is room for two lines. -->
				<div class="max-h-10 font-medium wrap-anywhere">{item?.name ?? id}</div>
			</div>
		</foreignObject>
	</g>
{/snippet}

<!-- On a ground with dots, as something that is moved about is. They move with the boxes. -->
<div bind:this={frame} class="canvas max-h-[80vh] overflow-auto rounded-lg p-2">
	<svg
		width={drawing.width}
		height={drawing.height}
		role="group"
		aria-label="Drawing of the dependencies"
	>
		<defs>
			<marker
				id={`${uid}-arrow`}
				viewBox="0 0 10 10"
				refX="10"
				refY="5"
				markerWidth="10"
				markerHeight="10"
				markerUnits="userSpaceOnUse"
				orient="auto"
			>
				<path d="M 0 0 L 10 5 L 0 10 z" class="fill-muted-foreground" />
			</marker>
		</defs>
		<g aria-hidden="true">
			{#each drawing.lines as line (`${line.from} ${line.to}`)}
				<path
					d={pathOf(line)}
					marker-end={`url(#${uid}-arrow)`}
					class={[
						"fill-none stroke-muted-foreground stroke-[1.5]",
						!line.required && "[stroke-dasharray:6_4]",
					]}
					data-line={`${line.from} ${line.to}`}
				/>
			{/each}
		</g>
		{#each drawing.boxes as { id, x, y } (id)}
			{const item = $derived(items.get(id))}
			<g transform={`translate(${x} ${y})`} data-box={id}>
				{#if item}
					<a href={`#/endpoints/${id}`} class="group outline-none">
						{@render content(id, item)}
					</a>
				{:else}
					{@render content(id, item)}
				{/if}
			</g>
		{/each}
	</svg>
</div>
<p class="mt-4 text-sm text-muted-foreground">
	An arrow leads to what an endpoint depends on. It is solid when that is required, and
	dashed when it is optional. A second outline is a freeze.
</p>

<style>
	.canvas {
		background-color: var(--rollcall-wash);
		background-image: radial-gradient(
			circle,
			color-mix(in srgb, var(--stuic-color-foreground) 18%, transparent) 1px,
			transparent 1.25px
		);
		background-size: 1.5rem 1.5rem;
		background-attachment: local;
	}
</style>
