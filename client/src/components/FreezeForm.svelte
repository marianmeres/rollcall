<!--
	The fields of a freeze: those of a new one, or those that a change of one has. A dialog or
	a screen puts a form with a button around them. They are filled in when they appear, so
	for another freeze there have to be others.
-->
<script lang="ts">
	import {
		FieldCheckbox,
		FieldDate,
		FieldDateRange,
		FieldInput,
		FieldTextarea,
	} from "@marianmeres/stuic";
	import { untrack } from "svelte";
	import { api, type Refusal, refusalOf } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { refreshFrozen } from "../lib/end-freeze.ts";
	import type { Suggestion } from "../lib/entries.ts";
	import {
		alsoProtected,
		fieldsFor,
		type FreezeFields,
		type FreezeTask,
		momentsOf,
		writeOf,
	} from "../lib/freeze-fields.ts";
	import { graphOf } from "../lib/graph.ts";
	import { notices } from "../lib/notices.ts";
	import { withHelp } from "../lib/with-help.ts";
	import TagsInput from "./TagsInput.svelte";
	import Time from "./Time.svelte";

	interface Props {
		task: FreezeTask;
	}

	let { task }: Props = $props();

	/** As it was at first, and not as somebody else changed the freeze since. */
	const before = untrack(() => fieldsFor(task, new Date()));
	let fields = $state({ ...before });
	let refusal: Pick<Refusal, "field" | "message"> | null = $state.raw(null);

	const endpoints: Suggestion[] = $derived(
		catalog.items.map(({ id, name }) => ({
			value: id,
			label: name ? `${name} (${id})` : id,
		})),
	);
	const graph = $derived(graphOf(catalog.items));
	const protects = $derived(alsoProtected(graph, fields.endpoints));
	const moments = $derived(momentsOf(fields));

	const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;

	/** Which fields there are, as the API names them. */
	const shown = $derived(
		{
			create: ["endpoints", "from", "to", "forWhom", "reason"],
			extend: ["to"],
			edit: ["endpoints", "forWhom", "reason"],
		}[task.does],
	);

	export function isChanged(): boolean {
		return JSON.stringify(fields) !== JSON.stringify(before);
	}

	/** Resolves to whether it is saved. When it is not, the fields say why. */
	export async function save(): Promise<boolean> {
		refusal = null;
		const { body, problem } = writeOf(task, fields);
		if (problem) {
			refusal = problem;
			return false;
		}
		if (Object.keys(body).length === 0) return true;
		try {
			if (task.does === "create") {
				await api.post("api/freezes", { ...body });
			} else {
				const id = encodeURIComponent(task.freeze.id);
				await api.patch(`api/freezes/${id}`, { ...body });
			}
		} catch (e) {
			refusal = refusalOf(e);
			return false;
		}
		notices.success(
			task.does === "create" ? "The freeze is created" : "The freeze is saved",
		);
		await refreshFrozen();
		return true;
	}

	/** What both pickers of days have. Without a day there is no freeze, so none clears it. */
	const DAYS = {
		class: "mb-0",
		labelLeftBreakpoint: 0,
		clearable: false,
		// what is wrong is said by the form, as for the other fields
		validate: false,
		// the day before the month and a week from Monday, as `Time` has them
		locale: "en-GB",
	};

	/** In a dialog, which scrolls, what is wrong can be out of sight. */
	const reveal = (element: HTMLElement) => element.scrollIntoView({ block: "center" });
</script>

{#snippet refused(message: string)}
	<p role="alert" class="mt-1 text-destructive wrap-anywhere" {@attach reveal}>
		{message}
	</p>
{/snippet}

{#snippet problemOf(field: keyof FreezeFields | "from" | "to")}
	{#if refusal?.field === field}{@render refused(refusal.message)}{/if}
{/snippet}

<div class="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
	{#if shown.includes("endpoints")}
		<div class="md:col-span-2">
			<TagsInput
				label="Endpoints"
				bind:value={fields.endpoints}
				suggestions={endpoints}
				placeholder="id or name"
			/>
			<p
				class="mt-1 px-2 text-sm text-muted-foreground wrap-anywhere"
				aria-live="polite"
				data-protects
			>
				Also protects what they require: {protects.join(", ") || "—"}
			</p>
			{@render problemOf("endpoints")}
		</div>
	{/if}

	{#if shown.includes("to")}
		<div>
			{#if shown.includes("from")}
				<FieldDateRange
					bind:start={
						() => fields.fromDay || null,
						(day) => (fields.fromDay = day ?? "")
					}
					bind:end={
						() => fields.toDay || null, (day) => (fields.toDay = day ?? "")
					}
					label="From – to"
					showOutsideDays={false}
					{...DAYS}
				/>
				{@render problemOf("from")}
			{:else}
				<FieldDate
					bind:value={
						() => fields.toDay || null, (day) => (fields.toDay = day ?? "")
					}
					label="To"
					{...DAYS}
				/>
			{/if}
			{@render problemOf("to")}
		</div>
		{#if !fields.wholeDays}
			<div class="flex gap-4">
				{#if shown.includes("from")}
					<FieldInput
						bind:value={fields.fromTime}
						class="mb-0 min-w-0 flex-1"
						label="Start time"
						labelLeftBreakpoint={0}
						type="time"
					/>
				{/if}
				<FieldInput
					bind:value={fields.toTime}
					class="mb-0 min-w-0 flex-1"
					label="End time"
					labelLeftBreakpoint={0}
					type="time"
				/>
			</div>
		{/if}
		<div class="md:col-span-2">
			<FieldCheckbox
				bind:checked={fields.wholeDays}
				class="mb-0"
				label="Whole days"
			/>
			<p class="mt-1 px-2 text-sm text-muted-foreground" data-moments>
				{#if task.does === "extend"}
					Now until <Time iso={task.freeze.to} absolute />.
				{/if}
				{#if moments.from && moments.to && shown.includes("from")}
					From <Time iso={moments.from.toISOString()} absolute />
					until <Time iso={moments.to.toISOString()} absolute />.
				{:else if moments.to}
					Then until <Time iso={moments.to.toISOString()} absolute />.
				{/if}
				The time zone is {zone}.
			</p>
		</div>
	{/if}

	{#if shown.includes("forWhom")}
		<div class="md:col-span-2">
			<FieldInput
				bind:value={fields.forWhom}
				class="mb-0"
				label="For whom"
				{...withHelp("forWhom")}
				labelLeftBreakpoint={0}
				placeholder="Jana (sales)"
				autocomplete="off"
			/>
			{@render problemOf("forWhom")}
		</div>
		<div class="md:col-span-2">
			<FieldTextarea
				bind:value={fields.reason}
				class="mb-0"
				label="Reason"
				{...withHelp("freezeReason")}
				labelLeftBreakpoint={0}
				placeholder="client demo"
			/>
			{@render problemOf("reason")}
		</div>
	{/if}
</div>
{#if refusal && !shown.includes(refusal.field ?? "")}
	{@render refused(refusal.message)}
{/if}
