<!-- What needs attention, and every endpoint. The filter and the order are in the address. -->
<script lang="ts">
	import {
		Breakpoint,
		Button,
		DataTable,
		type DataTableColumn,
		EmptyState,
		FieldInput,
		FieldSelect,
		Pill,
		Spinner,
		Stat,
	} from "@marianmeres/stuic";
	import FrozenBadge from "../components/FrozenBadge.svelte";
	import Help from "../components/Help.svelte";
	import HealthBadge from "../components/HealthBadge.svelte";
	import LifecycleBadge from "../components/LifecycleBadge.svelte";
	import Mark from "../components/Mark.svelte";
	import OwnerList from "../components/OwnerList.svelte";
	import PageHead from "../components/PageHead.svelte";
	import TagList from "../components/TagList.svelte";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { explainTopic } from "../lib/explain.ts";
	import {
		addToFilter,
		ATTENTION,
		FILTER_KEYS,
		matches,
		parseFilter,
		sortItems,
		SORTS,
	} from "../lib/filter.ts";
	import { rollOf } from "../lib/roll.ts";
	import { route } from "../lib/route.svelte.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { CatalogItem } from "../lib/types.ts";
	import { columnHead } from "../lib/with-help.ts";

	/** Those that hold a badge need so much, and the others get a share of the rest. */
	const COLUMNS: DataTableColumn<CatalogItem>[] = [
		{ key: "health", label: columnHead("Health", "health"), width: "10.5rem" },
		{ key: "endpoint", label: "Endpoint", class: "whitespace-normal" },
		{ key: "kind", label: columnHead("Kind", "kind"), width: "8%" },
		{ key: "lifecycle", label: columnHead("Lifecycle", "lifecycle"), width: "8rem" },
		{
			key: "owners",
			label: columnHead("Owners", "owners"),
			width: "16%",
			class: "whitespace-normal",
		},
		{ key: "tags", label: columnHead("Tags", "tags"), width: "14%" },
		{ key: "version", label: columnHead("Version", "version"), width: "10%" },
	];

	/** The colours of a tile's mark while there is something to count. */
	const MARKED: Record<(typeof ATTENTION)[number]["count"], string> = {
		down: "bg-surface-destructive text-surface-destructive-foreground",
		impaired: "bg-surface-warning text-surface-warning-foreground",
		zombie: "bg-surface-warning text-surface-warning-foreground",
		notTriaged: "bg-surface-primary text-surface-primary-foreground",
		noOwner: "bg-surface-primary text-surface-primary-foreground",
		frozen: "bg-surface-info text-surface-info-foreground",
	};

	/** Where the endpoint's own page is. */
	const hrefOf = ({ id }: CatalogItem) => `#/endpoints/${id}`;

	/** A click beside the link of a row. The end of selecting some text is a click too. */
	function openRow(item: CatalogItem): void {
		if (getSelection()?.isCollapsed === false) return;
		location.hash = hrefOf(item);
	}

	const filter = $derived(route.current.query.q ?? "");
	const sort = $derived(
		SORTS.find((name) => name === route.current.query.sort) ?? "attention",
	);

	const items = $derived.by(() => {
		const wanted = parseFilter(filter);
		const states = session.options?.lifecycleStates ?? [];
		return sortItems(
			catalog.items.filter((item) => matches(item, wanted)),
			sort,
			states.map(({ name }) => name),
		);
	});

	/** Whether the filter is just the one of the tile. */
	function isShown(tile: (typeof ATTENTION)[number]): boolean {
		return filter.trim() === tile.filter;
	}

	function setFilter(text: string): void {
		route.setQuery({ q: text });
	}
</script>

{#snippet health({ health, flags }: CatalogItem)}
	<span class="inline-flex flex-wrap gap-1">
		<HealthBadge state={health.state} />
		{#if flags.zombie}
			<Pill
				intent="warning"
				variant="outline"
				data-zombie
				{@attach explainTopic("zombie")}
			>
				ZOMBIE
			</Pill>
		{/if}
	</span>
{/snippet}

{#snippet title({ id, name }: CatalogItem)}
	<span class="font-medium wrap-anywhere">{name ?? id}</span>
	{#if name !== null}
		<span class="text-muted-foreground wrap-anywhere">{id}</span>
	{/if}
{/snippet}

{#snippet owners({ appOwners, deployOwners, ownerLinks }: CatalogItem)}
	<OwnerList
		owners={[...new Set([...appOwners, ...deployOwners])]}
		links={ownerLinks}
	/>
{/snippet}

{#snippet tags(item: CatalogItem)}
	<TagList
		tags={item.tags}
		onselect={(tag) => setFilter(addToFilter(filter, "tag", tag))}
	/>
{/snippet}

{#snippet text(value: string | null | undefined)}
	{#if value}{value}{:else}<span class="text-muted-foreground">—</span>{/if}
{/snippet}

<PageHead title="Overview" lead={rollOf(catalog.items)} guide="overview">
	{#snippet actions()}
		<!-- an empty catalog has the button in its middle -->
		{#if catalog.counts && catalog.counts.total > 0}
			<Button href="#/add" intent="primary">Add endpoints</Button>
		{/if}
	{/snippet}
</PageHead>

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
	<!-- A tile with nothing to count is pale, so the others are found at a glance. -->
	<div class="mb-6 grid grid-cols-3 gap-2 md:gap-3 lg:grid-cols-6">
		{#each ATTENTION as tile (tile.count)}
			{const count = $derived(catalog.counts[tile.count])}
			<Stat
				class="gap-2 p-3 aria-pressed:border-primary aria-pressed:bg-surface-primary aria-pressed:ring-2 aria-pressed:ring-primary"
				aria-pressed={isShown(tile)}
				onclick={() => setFilter(isShown(tile) ? "" : tile.filter)}
				{@attach explainTopic(tile.count)}
			>
				<span class="flex items-start justify-between gap-2">
					<span
						class={[
							"text-3xl leading-none font-semibold tabular-nums",
							count === 0 && "text-muted-foreground",
						]}
					>
						{count}
					</span>
					<span
						class={[
							"grid size-7 shrink-0 place-items-center rounded-md",
							count > 0
								? MARKED[tile.count]
								: "bg-muted text-muted-foreground",
						]}
					>
						<Mark name={tile.count} />
					</span>
				</span>
				<span class="text-sm text-muted-foreground">{tile.label}</span>
			</Stat>
		{/each}
	</div>

	<div class="mb-4 flex flex-wrap items-start gap-2">
		<FieldInput
			bind:value={() => filter, (value) => setFilter(String(value ?? ""))}
			class="mb-0 w-full lg:w-auto lg:flex-1"
			classDescBox="opacity-100 text-muted-foreground"
			type="search"
			aria-label="Filter"
			placeholder="tag:demo health:down acme"
			description={`Words, and ${FILTER_KEYS.map((key) => `${key}:`).join(" ")}`}
			autocomplete="off"
			autocapitalize="none"
			spellcheck={false}
			useTrim={false}
		>
			{#snippet inputAfter()}
				<Help topic="filter" class="mr-3 self-center" />
			{/snippet}
		</FieldInput>
		<FieldSelect
			bind:value={
				() => sort, (value) => route.setQuery({ sort: String(value ?? "") })
			}
			class="mb-0 flex-1 lg:flex-none"
			aria-label="Sort"
			options={SORTS.map((name) => ({ value: name, label: `Sort: ${name}` }))}
		/>
	</div>

	<!--
		Below the threshold the columns have no room, and each endpoint is a card. A pill has a
		cursor of its own, which would say that a row cannot be clicked there.
	-->
	<DataTable
		class="[&_tbody_.stuic-pill]:cursor-pointer"
		columns={COLUMNS}
		data={items}
		getRowId={({ id }) => id}
		onRowClick={openRow}
		rowHref={hrefOf}
		rowHrefColumn="endpoint"
		classRowLink="block"
		small={!Breakpoint.instance.lg}
	>
		{#snippet cell({ column, row })}
			{#if column.key === "health"}
				{@render health(row)}
			{:else if column.key === "endpoint"}
				{@render title(row)}
				{#if row.frozen}
					<span class="mt-1 block"><FrozenBadge frozen={row.frozen} /></span>
				{/if}
			{:else if column.key === "kind"}
				{@render text(row.kind)}
			{:else if column.key === "lifecycle"}
				<LifecycleBadge lifecycle={row.lifecycle} />
			{:else if column.key === "owners"}
				{@render owners(row)}
			{:else if column.key === "tags"}
				{@render tags(row)}
			{:else if column.key === "version"}
				{@render text(row.agentMeta.version?.value)}
			{/if}
		{/snippet}
		{#snippet mobileRow({ row })}
			<!-- The link covers the card, and only the tags are above it. -->
			<div class="panel relative flex flex-col gap-2 p-3 text-sm" data-card>
				<div class="flex flex-wrap items-center gap-1">
					{@render health(row)}
					<LifecycleBadge lifecycle={row.lifecycle} />
				</div>
				<a href={hrefOf(row)} class="text-base after:absolute after:inset-0">
					{@render title(row)}
				</a>
				{#if row.frozen}
					<div><FrozenBadge frozen={row.frozen} /></div>
				{/if}
				<dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
					<dt class="text-muted-foreground">Kind</dt>
					<dd class="wrap-anywhere">{@render text(row.kind)}</dd>
					<dt class="text-muted-foreground">Owners</dt>
					<dd>{@render owners(row)}</dd>
					<dt class="text-muted-foreground">Version</dt>
					<dd class="truncate">{@render text(row.agentMeta.version?.value)}</dd>
				</dl>
				{#if row.tags.length > 0}
					<div class="relative z-1 w-fit max-w-full">{@render tags(row)}</div>
				{/if}
			</div>
		{/snippet}
		{#snippet empty()}
			<EmptyState title="No endpoint matches the filter">
				{#snippet actions()}
					<Button onclick={() => setFilter("")}>Clear the filter</Button>
				{/snippet}
			</EmptyState>
		{/snippet}
	</DataTable>
{/if}
