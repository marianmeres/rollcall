<!-- Adds many endpoints at once from pasted lines. The API says first what it would do. -->
<script lang="ts">
	import {
		Button,
		DataTable,
		type DataTableColumn,
		FieldInput,
		FieldTextarea,
		H,
	} from "@marianmeres/stuic";
	import ClassifyFields from "../components/ClassifyFields.svelte";
	import Help from "../components/Help.svelte";
	import OwnersInput from "../components/OwnersInput.svelte";
	import PageHead from "../components/PageHead.svelte";
	import { api, errorText } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { changesOf, emptyFields } from "../lib/endpoint-fields.ts";
	import { linesOf, type TypedLine } from "../lib/entries.ts";
	import type { AddAnswer, AddedItem, AddRequest } from "../lib/types.ts";

	/** So long nothing is typed before the API is asked. */
	const PAUSE_MS = 300;

	/** A line, and what became of it, or would. */
	type Row = TypedLine & { added: AddedItem };

	const COLUMNS: DataTableColumn<Row>[] = [
		{ key: "line", label: "Line", width: "34%", class: "whitespace-normal" },
		{ key: "id", label: "Id", width: "30%", class: "whitespace-normal" },
		{ key: "result", label: "Result", class: "whitespace-normal" },
	];

	const defaultsId = $props.id();

	let text = $state("");
	let fields = $state(emptyFields());
	/** The ids that were typed, by the key of the line. */
	let ids: Record<string, string> = $state({});

	const lines = $derived(linesOf(text));

	/** As JSON, which stays the same when only white space around something was typed. */
	const request = $derived(
		JSON.stringify({
			items: lines.map(({ line, key }) => ({ line, id: ids[key]?.trim() || null })),
			defaults: changesOf(emptyFields(), fields),
		} satisfies AddRequest),
	);

	/** What the API would do, and with which request. */
	let preview: { request: string; rows: Row[] } | null = $state.raw(null);
	/** What it did. The form is hidden until somebody wants to add more. */
	let done: Row[] | null = $state.raw(null);
	let error: string | null = $state(null);
	let isBusy = $state(false);
	/** Counted up to ask again with nothing changed. */
	let attempt = $state(0);

	const isUpToDate = $derived.by(() => preview?.request === request);

	$effect(() => {
		void attempt;
		error = null;
		if (lines.length === 0) {
			preview = null;
			return;
		}
		// read here, because by the end of the pause they can be others
		const [asked, askedLines] = [request, lines];
		const ended = new AbortController();
		const { signal } = ended;
		const pause = setTimeout(async () => {
			try {
				const rows = await send(asked, askedLines, true, signal);
				if (!signal.aborted) preview = { request: asked, rows };
			} catch (e) {
				if (!signal.aborted) error = errorText(e);
			}
		}, PAUSE_MS);
		return () => {
			clearTimeout(pause);
			ended.abort();
		};
	});

	async function create(): Promise<void> {
		if (!preview || !isUpToDate || isBusy) return;
		isBusy = true;
		error = null;
		try {
			// what was shown, and nothing that was typed since
			done = await send(preview.request, preview.rows, false);
			text = "";
			ids = {};
			await catalog.refresh();
		} catch (e) {
			error = errorText(e);
		} finally {
			isBusy = false;
		}
	}

	async function send(
		request: string,
		lines: TypedLine[],
		dryRun: boolean,
		signal?: AbortSignal,
	): Promise<Row[]> {
		const body = { ...(JSON.parse(request) as AddRequest), dryRun };
		const { items } = await api.post<AddAnswer>("api/endpoints", body, { signal });
		return items.flatMap((added, i) => {
			const line = lines[i];
			return line ? [{ ...line, added }] : [];
		});
	}

	function countCreated(rows: Row[]): number {
		return rows.filter(({ added }) => added.result === "created").length;
	}

	/** `2 endpoints` */
	const inWords = (count: number) =>
		`${count} ${count === 1 ? "endpoint" : "endpoints"}`;

	/** Whether there is an id to show or to change. Another one does not free a URL. */
	const hasId = ({ added }: Row) =>
		done ? added.endpoint !== null : added.result !== "duplicate_url";

	/** The endpoint in the way. Another line of the same paste is not in the catalog yet. */
	function existingId({ error }: AddedItem): string | null {
		const details = error?.details as { existingId?: string } | null | undefined;
		return catalog.items.find(({ id }) => id === details?.existingId)?.id ?? null;
	}
</script>

<!-- Only for a row that `hasId`. -->
{#snippet idOf({ key, line, added }: Row)}
	{#if done}
		<a href={`#/endpoints/${added.id}`} class="font-medium underline">{added.id}</a>
	{:else}
		<FieldInput
			bind:value={
				() => ids[key] ?? added.id ?? "", (id) => (ids[key] = String(id ?? ""))
			}
			class="mb-0"
			renderSize="sm"
			aria-label={`Id of ${line}`}
			placeholder={added.id ?? ""}
			autocomplete="off"
			autocapitalize="none"
			spellcheck={false}
		/>
	{/if}
{/snippet}

{#snippet resultOf({ added }: Row)}
	{#if added.endpoint}
		{done ? "created" : "new"}, {added.endpoint.url === null
			? "no URL: not monitored"
			: "watched with an http check"}
	{:else if existingId(added) !== null}
		<!-- In a tab of its own, because the lines are only here. -->
		<a
			href={`#/endpoints/${existingId(added)}`}
			target={done ? undefined : "_blank"}
			class="underline"
		>
			{added.error?.message}
		</a>
	{:else}
		<span class="text-destructive">{added.error?.message}</span>
	{/if}
{/snippet}

{#snippet table(rows: Row[])}
	<!-- Below the threshold each line is a card. -->
	<DataTable columns={COLUMNS} data={rows} getRowId={({ key }) => key}>
		{#snippet cell({ column, row })}
			{#if column.key === "line"}
				<span class="wrap-anywhere">{row.line}</span>
			{:else if column.key === "id"}
				<span class="wrap-anywhere">
					{#if hasId(row)}{@render idOf(row)}{:else}<span
							class="text-muted-foreground"
						>
							—
						</span>{/if}
				</span>
			{:else}
				<span class="wrap-anywhere">{@render resultOf(row)}</span>
			{/if}
		{/snippet}
		{#snippet mobileRow({ row })}
			<div class="panel flex flex-col gap-2 p-3 text-sm wrap-anywhere" data-card>
				<div class="font-medium">{row.line}</div>
				{#if hasId(row)}
					<div class="flex items-center gap-3">
						<span class="text-muted-foreground">Id</span>
						<div class="min-w-0 flex-1">{@render idOf(row)}</div>
					</div>
				{/if}
				<div>{@render resultOf(row)}</div>
			</div>
		{/snippet}
	</DataTable>
{/snippet}

<PageHead title="Add endpoints" guide="add" />

{#if done}
	<p role="status" class="mb-4 text-lg font-semibold">
		{countCreated(done) === 0
			? "Nothing was created"
			: `Created ${inWords(countCreated(done))}`}
	</p>
	{@render table(done)}
	<div class="mt-4 flex flex-wrap justify-end gap-2">
		<Button onclick={() => (done = null)}>Add more</Button>
		<Button href="#/" intent="primary">Overview</Button>
	</div>
{:else}
	<div class="panel mb-6 grid grid-cols-1 items-start gap-6 p-4 md:p-5 lg:grid-cols-2">
		<!-- White space stays, because taking it away would ask the API again. -->
		<FieldTextarea
			bind:value={text}
			class="mb-0"
			classInput="min-h-48"
			label="Paste URLs or names, one per line"
			labelLeftBreakpoint={0}
			placeholder={"https://demo.acme.example\nBilling worker"}
			autocapitalize="none"
			spellcheck={false}
			useAutogrow={{ max: 480 }}
			useTrim={false}
		/>
		<fieldset class="min-w-0" aria-labelledby={defaultsId}>
			<legend class="mb-1 flex items-center gap-1">
				<span id={defaultsId}>Applied to all (optional)</span>
				<Help topic="addDefaults" />
			</legend>
			<div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
				<ClassifyFields bind:fields />
				<div class="sm:col-span-2">
					<OwnersInput
						label="Deploy owners"
						help="deployOwners"
						bind:value={fields.deployOwners}
					/>
				</div>
			</div>
		</fieldset>
	</div>

	{#if error}
		<div class="mb-4 flex flex-wrap items-center gap-2" role="alert">
			<span class="text-destructive wrap-anywhere">{error}</span>
			<Button size="sm" onclick={() => attempt++}>Try again</Button>
		</div>
	{/if}
	{#if preview}
		<H level={2} renderLevel={5} class="mb-2">Will be created</H>
		{@render table(preview.rows)}
		<div class="mt-4 flex justify-end">
			<Button
				intent="primary"
				disabled={!isUpToDate || countCreated(preview.rows) === 0 || isBusy}
				onclick={create}
			>
				Create {inWords(countCreated(preview.rows))}
			</Button>
		</div>
	{/if}
{/if}
