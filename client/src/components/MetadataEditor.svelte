<!-- One of the two sets of metadata, and the rows that change it. -->
<script lang="ts">
	import { Button, FieldInput, FieldTextarea } from "@marianmeres/stuic";
	import { tick } from "svelte";
	import { api, refusalOf } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { endpoint } from "../lib/endpoint.svelte.ts";
	import {
		filledRows,
		type MetaRow,
		repeatedAt,
		rowChanges,
		rowsOf,
	} from "../lib/metadata-rows.ts";
	import { confirm, notices } from "../lib/notices.ts";
	import type { CatalogItem } from "../lib/types.ts";
	import EditInPlace from "./EditInPlace.svelte";
	import Metadata from "./Metadata.svelte";

	interface Props {
		item: CatalogItem;
		/** Whose set it is. A person is asked before they change the agents'. */
		whose: "people" | "agents";
	}

	let { item, whose }: Props = $props();

	const isAgents = $derived(whose === "agents");
	const values = $derived(isAgents ? item.agentMeta : item.meta);
	const name = $derived(isAgents ? "agent metadata" : "metadata");

	let list: HTMLElement | undefined = $state();
	let addButton: HTMLElement | undefined = $state();

	/** As it was when the form was opened. The health check may have changed it since. */
	let before: MetaRow[] = [];
	let rows: MetaRow[] = $state([]);
	/** What is wrong, and with which row. -1 is with none of them. */
	let problem: { at: number; message: string } | null = $state.raw(null);

	async function open(): Promise<boolean> {
		const mayEdit =
			!isAgents ||
			(await confirm(
				"Agents maintain these values and may overwrite your change. Edit anyway?",
				"Edit agent metadata",
				"Edit anyway",
			));
		if (!mayEdit) return false;
		before = rowsOf(values);
		rows = before.length > 0 ? rowsOf(values) : [{ key: "", value: "" }];
		problem = null;
		return true;
	}

	async function save(): Promise<boolean> {
		problem = null;
		rows = filledRows(rows);
		const repeated = repeatedAt(rows);
		if (repeated >= 0) {
			problem = { at: repeated, message: "Another row has this key already" };
			return false;
		}
		const changes = rowChanges(before, rows);
		if (Object.keys(changes).length === 0) return true;
		try {
			await api.put(
				`api/endpoints/${encodeURIComponent(item.id)}/${isAgents ? "agent-meta" : "meta"}`,
				isAgents ? { values: changes, confirm: true } : { values: changes },
			);
		} catch (e) {
			const { message, key } = refusalOf(e);
			problem = { at: rows.findIndex((row) => row.key === key), message };
			return false;
		}
		notices.success(`The ${name} of ${item.id} is saved`);
		await Promise.all([endpoint.refresh(), catalog.refresh()]);
		return true;
	}

	async function addRow(): Promise<void> {
		rows.push({ key: "", value: "" });
		await tick();
		list?.querySelector<HTMLElement>("li:last-child input")?.focus();
	}

	function removeRow(index: number): void {
		rows.splice(index, 1);
		// it names a row by its place, which another one has now
		problem = null;
		addButton?.focus();
	}

	/** There can be more rows than fit on the screen. */
	const reveal = (element: HTMLElement) => element.scrollIntoView({ block: "center" });
</script>

<EditInPlace
	label={isAgents ? "Edit…" : "Edit"}
	name={`Edit ${name}`}
	onopen={open}
	onsave={save}
	error={problem?.at === -1 ? problem.message : null}
>
	{#snippet view()}
		<Metadata {values} />
	{/snippet}

	<!-- By hand, because the library's field for keys and values takes a value for JSON, and
	     makes 2.1 of the version 2.10. -->
	<ul bind:this={list} class="flex flex-col gap-2">
		{#each rows as row, i}
			<li>
				<div class="flex items-start gap-2">
					<div
						class="grid min-w-0 flex-1 grid-cols-1 gap-2 md:grid-cols-[1fr_2fr]"
					>
						<FieldInput
							bind:value={row.key}
							class="mb-0"
							aria-label={`Key of row ${i + 1}`}
							placeholder="Key"
							autocomplete="off"
							autocapitalize="none"
							spellcheck={false}
						/>
						<!-- A value can have several lines. -->
						<FieldTextarea
							bind:value={row.value}
							class="mb-0"
							classInput="min-h-0"
							rows={1}
							aria-label={`Value of row ${i + 1}`}
							placeholder="Value"
							autocapitalize="none"
							spellcheck={false}
							useTrim={false}
						/>
					</div>
					<Button
						type="button"
						x
						variant="ghost"
						aria-label={`Remove row ${i + 1}`}
						onclick={() => removeRow(i)}
					/>
				</div>
				{#if problem?.at === i}
					<p
						role="alert"
						class="mt-1 text-destructive wrap-anywhere"
						{@attach reveal}
					>
						{problem.message}
					</p>
				{/if}
			</li>
		{/each}
	</ul>

	{#snippet extra()}
		<Button
			bind:el={addButton}
			type="button"
			size="sm"
			variant="outline"
			onclick={addRow}
		>
			Add a row
		</Button>
	{/snippet}
</EditInPlace>
