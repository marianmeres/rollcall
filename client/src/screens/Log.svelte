<!-- Everything that changed or happened, newest first. The filters are in the address. -->
<script lang="ts">
	import {
		Breakpoint,
		Button,
		DataTable,
		type DataTableColumn,
		EmptyState,
		FieldInput,
		FieldSelect,
		Spinner,
	} from "@marianmeres/stuic";
	import { tick, untrack } from "svelte";
	import { SvelteSet } from "svelte/reactivity";
	import LogDetails from "../components/LogDetails.svelte";
	import PageHead from "../components/PageHead.svelte";
	import Time from "../components/Time.svelte";
	import { api, errorText } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { noticeError } from "../lib/notices.ts";
	import { route } from "../lib/route.svelte.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { AgentsAnswer, LogEntry, LogPage } from "../lib/types.ts";

	/** Named as the API names them. */
	const FILTERS = ["actor", "group", "endpoint", "q"] as const;
	type Filter = (typeof FILTERS)[number];

	/** The summary gets what the others leave. */
	const COLUMNS: DataTableColumn<LogEntry>[] = [
		{ key: "at", label: "When", width: "7rem" },
		{ key: "actor", label: "Actor", width: "17%" },
		{ key: "action", label: "Action", width: "15%" },
		{ key: "endpoint", label: "Endpoint", width: "17%" },
		{ key: "summary", label: "Summary" },
	];

	/** How long to wait for the next key before asking. */
	const PAUSE_MS = 200;

	const uid = $props.id();

	const search = $derived(
		new URLSearchParams(
			FILTERS.map((name) => [name, filter(name).trim()]).filter(([, text]) => text),
		).toString(),
	);

	/** The entries that are here, with the search that found them. */
	let found: (LogPage & { search: string }) | null = $state.raw(null);
	/** Why there are none. */
	let error: string | null = $state(null);
	/** Counted up to ask again. */
	let attempt = $state(0);
	let isLoadingMore = $state(false);

	/** The ids of the entries that show their details. */
	const opened = new SvelteSet<string>();

	function filter(name: Filter): string {
		return route.current.query[name] ?? "";
	}

	function read(search: string, before = "", signal?: AbortSignal): Promise<LogPage> {
		const params = new URLSearchParams(search);
		if (before) params.set("before", before);
		return api.get<LogPage>(`api/log?${params}`, { signal });
	}

	$effect(() => {
		void attempt;
		const wanted = search;
		const asking = new AbortController();
		const { signal } = asking;
		const load = async () => {
			try {
				const page = await read(wanted, "", signal);
				if (signal.aborted) return;
				found = { ...page, search: wanted };
				error = null;
			} catch (e) {
				if (!signal.aborted) error = errorText(e);
			}
		};
		const timer = setTimeout(load, untrack(() => found) ? PAUSE_MS : 0);
		return () => {
			clearTimeout(timer);
			asking.abort();
		};
	});

	async function loadMore(): Promise<void> {
		const shown = found;
		// the button is not disabled meanwhile, because it would lose the focus
		if (!shown?.nextBefore || isLoadingMore) return;
		isLoadingMore = true;
		try {
			const page = await read(shown.search, shown.nextBefore);
			// a filter may have been changed since, and then it is the wrong page
			if (found !== shown) return;
			found = { ...shown, ...page, items: [...shown.items, ...page.items] };
			await tick();
			// after the last page the button is gone
			if (document.activeElement !== document.body) return;
			const [first] = page.items;
			if (first) document.getElementById(idOf(first))?.focus();
		} catch (e) {
			noticeError(e);
		} finally {
			isLoadingMore = false;
		}
	}

	/** Of the button that opens the entry. */
	const idOf = ({ id }: LogEntry) => `${uid}-${id}`;

	function toggle(id: string): void {
		if (!opened.delete(id)) opened.add(id);
	}

	const groups = $derived([
		{ value: "", label: "all" },
		...new Set(session.options?.logActions.map(({ group }) => group)),
	]);

	let agentNames: string[] = $state.raw([]);
	$effect(() => {
		api.get<AgentsAnswer>("api/agents").then(
			({ items }) => {
				agentNames = items.map(({ name }) => name);
			},
			// without suggestions a name is just typed
			() => {},
		);
	});

	/** Everyone who is known, and whoever is in the entries, such as rollcall itself. */
	const actors = $derived.by(() => {
		const people = session.boot?.people ?? [];
		const entries = found?.items ?? [];
		return new Set([
			...people.map(({ name }) => name),
			...agentNames,
			...entries.map(({ actorName }) => actorName),
		]);
	});

	const endpoints = $derived(new Set(catalog.items.map(({ id }) => id)));
</script>

{#snippet field(name: Filter, label: string, list?: string)}
	<FieldInput
		bind:value={
			() => filter(name), (value) => route.setQuery({ [name]: String(value ?? "") })
		}
		class="mb-0"
		{label}
		labelLeftBreakpoint={0}
		type="search"
		{list}
		autocomplete="off"
		autocapitalize="none"
		spellcheck={false}
		useTrim={false}
	/>
{/snippet}

{#snippet actor({ actorName, actorKind }: LogEntry)}
	{actorName}
	{#if actorKind === "agent"}<span class="text-muted-foreground">(agent)</span>{/if}
{/snippet}

<!-- One that is deleted has no page, and its entries stay. -->
{#snippet endpoint(id: string)}
	{#if endpoints.has(id)}
		<a href={`#/endpoints/${id}`} class="underline">{id}</a>
	{:else}
		{id}
	{/if}
{/snippet}

{#snippet summary(entry: LogEntry)}
	<button
		type="button"
		id={idOf(entry)}
		class="flex w-full cursor-pointer items-start gap-2 text-left hover:underline"
		aria-expanded={opened.has(entry.id)}
		onclick={() => toggle(entry.id)}
	>
		<span aria-hidden="true">{opened.has(entry.id) ? "▾" : "▸"}</span>
		<span class="min-w-0 wrap-anywhere">{entry.summary}</span>
	</button>
{/snippet}

<PageHead title="Log" guide="log" />

<div class="mb-4 grid grid-cols-2 gap-x-3 gap-y-2 lg:grid-cols-4" role="search">
	{@render field("actor", "Actor", `${uid}-actors`)}
	<datalist id={`${uid}-actors`}>
		{#each actors as name (name)}<option value={name}></option>{/each}
	</datalist>
	<FieldSelect
		bind:value={
			() => filter("group"),
			(value) => route.setQuery({ group: String(value ?? "") })
		}
		class="mb-0"
		label="Action"
		labelLeftBreakpoint={0}
		options={groups}
	/>
	{@render field("endpoint", "Endpoint", `${uid}-endpoints`)}
	<datalist id={`${uid}-endpoints`}>
		{#each endpoints as id (id)}<option value={id}></option>{/each}
	</datalist>
	{@render field("q", "Text")}
</div>

{#if error}
	<EmptyState title="The log cannot be shown" description={error}>
		{#snippet actions()}
			<Button onclick={() => (attempt += 1)}>Try again</Button>
		{/snippet}
	</EmptyState>
{:else if found}
	<!-- Below the threshold the columns have no room, and each entry is a card. -->
	<DataTable
		columns={COLUMNS}
		data={found.items}
		getRowId={({ id }) => id}
		small={!Breakpoint.instance.lg}
	>
		{#snippet row({ row })}
			<tr
				class={[
					"*:align-top *:wrap-anywhere *:whitespace-normal",
					opened.has(row.id) && "border-b-0",
				]}
				data-hoverable="true"
				data-entry={row.action}
			>
				<td><Time iso={row.at} /></td>
				<td>{@render actor(row)}</td>
				<td>{session.actionLabel(row.action)}</td>
				<td>
					{#if row.endpointId}{@render endpoint(row.endpointId)}{:else}<span
							class="text-muted-foreground"
						>
							—
						</span>{/if}
				</td>
				<td>{@render summary(row)}</td>
			</tr>
			{#if opened.has(row.id)}
				<tr>
					<td colspan={COLUMNS.length} class="whitespace-normal">
						<LogDetails entry={row} />
					</td>
				</tr>
			{/if}
		{/snippet}
		{#snippet mobileRow({ row })}
			<div class="panel flex flex-col gap-1 p-3" data-entry={row.action}>
				<p class="text-sm wrap-anywhere">
					<Time iso={row.at} /> · {@render actor(row)} · {session.actionLabel(
						row.action,
					)}
				</p>
				{@render summary(row)}
				{#if row.endpointId}
					<p class="text-sm wrap-anywhere">
						{@render endpoint(row.endpointId)}
					</p>
				{/if}
				{#if opened.has(row.id)}
					<div class="mt-2 border-t border-border pt-3">
						<LogDetails entry={row} />
					</div>
				{/if}
			</div>
		{/snippet}
		{#snippet empty()}
			{#if search}
				<EmptyState
					title="No entry matches the filters"
					description="An actor and an endpoint are found by the whole name."
				>
					{#snippet actions()}
						<Button
							onclick={() =>
								route.setQuery({
									actor: "",
									group: "",
									endpoint: "",
									q: "",
								})}
						>
							Clear the filters
						</Button>
					{/snippet}
				</EmptyState>
			{:else}
				<EmptyState title="The log is empty" />
			{/if}
		{/snippet}
	</DataTable>
	{#if found.nextBefore}
		<div class="mt-4 flex justify-center">
			<Button onclick={loadMore} aria-disabled={isLoadingMore}>
				{isLoadingMore ? "Loading…" : "Load more"}
			</Button>
		</div>
	{/if}
{:else}
	<Spinner />
{/if}
