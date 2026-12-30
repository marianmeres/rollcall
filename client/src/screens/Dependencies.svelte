<!--
	What depends on what, as a tree or as a drawing. It starts from one endpoint or shows all of
	them, and goes in either direction, which is in the address like the tab.
-->
<script lang="ts">
	import {
		Button,
		ButtonGroupRadio,
		EmptyState,
		FieldSelect,
		Pill,
		Spinner,
		TabbedMenu,
		Tree,
	} from "@marianmeres/stuic";
	import DependencyDrawing from "../components/DependencyDrawing.svelte";
	import FrozenBadge from "../components/FrozenBadge.svelte";
	import HealthBadge from "../components/HealthBadge.svelte";
	import PageHead from "../components/PageHead.svelte";
	import { catalog } from "../lib/catalog.svelte.ts";
	import {
		type DependencyRow,
		rowsOf,
		shownFrom,
		startsOf,
	} from "../lib/dependency-tree.ts";
	import { graphOf } from "../lib/graph.ts";
	import { route } from "../lib/route.svelte.ts";
	import { withQuery } from "../lib/routes.ts";

	interface Props {
		/** The endpoint to start from, or `null` for all of them. */
		id: string | null;
	}

	let { id }: Props = $props();

	const DIRECTIONS = [
		{ value: "dependsOn", label: "depends on" },
		{ value: "neededBy", label: "needed by" },
	];

	const VIEWS = [
		{ id: "tree", label: "Tree" },
		{ id: "drawing", label: "Drawing" },
	];

	/** Marks the arrow of a row, which only opens and closes what is below the row. */
	const ARROW = "tree-arrow";

	const direction = $derived(
		route.current.query.direction === "neededBy" ? "neededBy" : "dependsOn",
	);
	const view = $derived(route.current.query.view === "drawing" ? "drawing" : "tree");

	const items = $derived(new Map(catalog.items.map((item) => [item.id, item])));
	const graph = $derived(graphOf(catalog.items));
	const roots = $derived(
		id === null ? startsOf(graph, [...items.keys()], direction) : [id],
	);
	const rows = $derived(rowsOf(graph, roots, direction));
	const shown = $derived(shownFrom(graph, roots, direction));

	const starts = $derived([
		{ value: "", label: "all endpoints" },
		...catalog.items.map(({ id, name }) => ({
			value: id,
			label: name ? `${name} (${id})` : id,
		})),
	]);

	function startFrom(id: string): void {
		const path = id === "" ? "#/dependencies" : `#/dependencies/${id}`;
		location.hash = withQuery(path, route.current.query);
	}

	function setDirection(value: string | undefined): void {
		// the buttons tell it also when it is what they were given
		if (value === direction) return;
		route.setQuery({ direction: value === "neededBy" ? value : "" });
	}

	let isOnArrow = false;

	function noteArrow({ target }: MouseEvent): void {
		isOnArrow = target instanceof Element && target.closest(`.${ARROW}`) !== null;
	}

	/** After a click or a key. The tree has opened or closed the row before it says so. */
	function choose({ value, children }: DependencyRow): void {
		const isToggled = isOnArrow && children.length > 0;
		isOnArrow = false;
		if (isToggled || value.id === null) return;
		location.hash = `#/endpoints/${value.id}`;
	}

	/**
	 * Whether the focus is on a row. The tree lets Tab reach a row only after it had the focus
	 * once. So the tree itself is what Tab reaches from outside, and it hands the focus on.
	 */
	let isInside = $state(false);

	function enter({ target, currentTarget }: FocusEvent): void {
		if (!(currentTarget instanceof Element) || target !== currentTarget) return;
		const row =
			currentTarget.querySelector<HTMLElement>('button[tabindex="0"]') ??
			currentTarget.querySelector<HTMLElement>("button");
		row?.focus();
	}
</script>

{#snippet row({ value }: DependencyRow, depth: number)}
	{const item = $derived(value.id === null ? undefined : items.get(value.id))}
	<span class="flex flex-wrap items-center gap-x-2 gap-y-1 py-0.5">
		{#if item}
			<HealthBadge state={item.health.state} />
		{/if}
		<span class="font-medium wrap-anywhere">
			{item?.name ?? value.id ?? value.ref}
		</span>
		{#if item?.name}
			<span class="text-muted-foreground wrap-anywhere">{item.id}</span>
		{/if}
		{#if depth > 0}
			<span class="text-muted-foreground">
				({value.required ? "required" : "optional"})
			</span>
		{/if}
		{#if value.state === "cycle"}
			<Pill variant="outline" class="border-dashed">cycle, see above</Pill>
		{:else if value.state === "unresolved"}
			<Pill variant="outline" class="border-dashed">not in the catalog</Pill>
		{/if}
		{#if item?.frozen}
			<FrozenBadge frozen={item.frozen} />
		{/if}
	</span>
{/snippet}

<PageHead title="Dependencies" guide="dependencies" />

{#if catalog.counts === null}
	{#if !catalog.error}
		<Spinner />
	{/if}
{:else if catalog.counts.total === 0}
	<EmptyState title="The catalog is empty" variant="dashed">
		{#snippet actions()}
			<Button href="#/add" intent="primary">Add endpoints</Button>
		{/snippet}
	</EmptyState>
{:else}
	<div class="mb-4 flex flex-wrap items-end gap-x-6 gap-y-3">
		<FieldSelect
			bind:value={() => id ?? "", (value) => startFrom(String(value ?? ""))}
			class="mb-0 w-full sm:w-96"
			label="Start from"
			labelLeftBreakpoint={0}
			options={starts}
		/>
		<ButtonGroupRadio
			bind:value={() => direction, setDirection}
			class="w-fit"
			aria-label="Direction"
			options={DIRECTIONS}
		/>
	</div>
	<div class="panel">
		<TabbedMenu
			bind:value={
				() => view,
				(value) => route.setQuery({ view: value === "tree" ? "" : `${value}` })
			}
			class="border-b border-border px-4 pt-3 md:px-5"
			aria-label="View"
			items={VIEWS}
		/>
		<div
			class="p-4 md:p-5"
			role="tabpanel"
			aria-label={view === "tree" ? "Tree" : "Drawing"}
		>
			{#if id !== null && !items.has(id)}
				<EmptyState title={`${id} is not in the catalog`}>
					{#snippet actions()}
						<Button onclick={() => startFrom("")}>All endpoints</Button>
					{/snippet}
				</EmptyState>
			{:else}
				<!--
				What is open is decided when a tree appears, so another start gets another one.
				So does a drawing, which appears with its start in sight.
				The library cuts a label at the end of its line, and makes it as pale as an icon.
			-->
				{#key `${direction} ${id}`}
					{#if view === "drawing"}
						<DependencyDrawing {graph} ids={shown} {items} start={id} />
					{:else}
						<Tree
							items={rows}
							renderItem={row}
							defaultExpanded
							onSelect={choose}
							onclickcapture={noteArrow}
							tabindex={isInside ? -1 : 0}
							onfocus={enter}
							onfocusin={() => (isInside = true)}
							onfocusout={() => (isInside = false)}
							class="gap-1"
							classChildren="gap-1 pt-1"
							classItem="items-start focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
							classChevron={`${ARROW} inline-flex size-7! items-center justify-center`}
							classLabel="text-clip whitespace-normal opacity-100"
							aria-label="Dependencies"
						/>
					{/if}
				{/key}
				<p class="mt-4 text-sm text-muted-foreground">
					A failure passes through a required dependency to what depends on it,
					and a freeze to what it depends on. An optional one passes neither.
				</p>
			{/if}
		</div>
	</div>
{/if}
