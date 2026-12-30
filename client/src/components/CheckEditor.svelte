<!--
	The form that says how an endpoint is checked. Its settings are drawn from what the adapter
	says about them, so that an instance's own adapters have a form too.
-->
<script lang="ts">
	import {
		Button,
		ButtonGroupRadio,
		FieldInput,
		FieldTextarea,
		Pill,
	} from "@marianmeres/stuic";
	import type { Snippet } from "svelte";
	import { api, type Refusal, refusalOf } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import {
		type CheckForm,
		draftOf,
		findingsOf,
		formOf,
		isTypedAsJson,
		slotOf,
		type Timing,
	} from "../lib/check-fields.ts";
	import { endpoint } from "../lib/endpoint.svelte.ts";
	import { confirm, escapeHtml, noticeError, notices } from "../lib/notices.ts";
	import type {
		AdaptersAnswer,
		AppliedCheck,
		CatalogItem,
		CheckTest,
		CheckTestAnswer,
	} from "../lib/types.ts";
	import { withHelp } from "../lib/with-help.ts";
	import EditInPlace from "./EditInPlace.svelte";
	import SettingField from "./SettingField.svelte";

	interface Props {
		item: CatalogItem;
		/** The check as it is, shown until the form is open. */
		view: Snippet;
	}

	let { item, view }: Props = $props();

	const jsonHintId = $props.id();
	const path = $derived(`api/endpoints/${encodeURIComponent(item.id)}/check`);

	const TIMINGS: { timing: Timing; label: string }[] = [
		{ timing: "intervalSec", label: "Every (seconds)" },
		{ timing: "timeoutSec", label: "Time limit (seconds)" },
		{ timing: "downAfter", label: "Down after (failures)" },
	];

	const REFUSED_TARGETS = {
		any: "Link-local addresses, such as cloud metadata, are always refused.",
		public: "Only public addresses are checked. Loopback, private and link-local ones are refused.",
	};

	let editor: EditInPlace | undefined = $state();

	/** Until the form is open, which waits for the answer. */
	const NOTHING: AdaptersAnswer = {
		items: [],
		defaults: { intervalSec: 0, timeoutSec: 0, downAfter: 0 },
		targets: "any",
	};

	let known: AdaptersAnswer = $state.raw(NOTHING);
	/** The check when the form was opened, and not as somebody else changed it since. */
	let before: AppliedCheck | null = $state.raw(null);
	let form: CheckForm = $state(formOf(NOTHING, null));
	let refusal: Pick<Refusal, "field" | "message"> | null = $state.raw(null);

	/** The last test, and the draft that it was a test of. */
	let tested: { result: CheckTest; draft: string } | null = $state.raw(null);
	let isTesting = $state(false);
	/** Tells a test that this form began from one of a form that was closed since. */
	let opened = {};

	const options = $derived(
		known.items.map(({ name }) => ({ label: escapeHtml(name), value: name })),
	);
	const adapter = $derived(known.items.find(({ name }) => name === form.adapter));
	const draft = $derived(draftOf(known, form, before));
	const draftJson = $derived(JSON.stringify(draft.check));
	/** What the form said when it was opened. */
	let openedJson = "";

	async function open(): Promise<boolean> {
		try {
			known = await api.get<AdaptersAnswer>("api/adapters");
		} catch (e) {
			noticeError(e);
			return false;
		}
		before = item.check;
		form = formOf(known, before);
		openedJson = draftJson;
		refusal = null;
		tested = null;
		isTesting = false;
		opened = {};
		return true;
	}

	async function save(): Promise<boolean> {
		refusal = null;
		if (!draft.check) {
			refusal = { field: null, message: draft.problem };
			return false;
		}
		// it is written as a whole, so this would undo what somebody else changed
		if (item.check && draftJson === openedJson) return true;
		try {
			await api.put(path, draft.check);
		} catch (e) {
			refusal = refusalOf(e);
			return false;
		}
		notices.success(`The check of ${item.id} is saved`);
		await Promise.all([endpoint.refresh(), catalog.refresh()]);
		return true;
	}

	async function test(): Promise<void> {
		// the button is not disabled meanwhile, because it would lose the focus
		if (isTesting) return;
		refusal = null;
		tested = null;
		if (!draft.check) {
			refusal = { field: null, message: draft.problem };
			return;
		}
		const mine = opened;
		const sent = draftJson;
		isTesting = true;
		try {
			const { result } = await api.post<CheckTestAnswer>(
				`${path}/test`,
				draft.check,
			);
			if (mine === opened) tested = { result, draft: sent };
			// the log has it
			void endpoint.refresh();
		} catch (e) {
			if (mine === opened) refusal = refusalOf(e);
		} finally {
			if (mine === opened) isTesting = false;
		}
	}

	async function remove(): Promise<void> {
		const isWanted = await confirm(
			"The endpoint is then not monitored, and nobody is told when it goes down.",
			`Remove the check of ${item.id}?`,
			"Remove",
		);
		if (!isWanted) return;
		try {
			await api.del(path);
		} catch (e) {
			noticeError(e);
			return;
		}
		notices.success(`The check of ${item.id} is removed`);
		await Promise.all([endpoint.refresh(), catalog.refresh()]);
		await editor?.close();
	}

	/** On a phone the field can be out of sight. */
	const reveal = (element: HTMLElement) => element.scrollIntoView({ block: "center" });

	const isAtTiming = $derived(TIMINGS.some(({ timing }) => timing === refusal?.field));
</script>

{#snippet found({ result, draft: of }: { result: CheckTest; draft: string })}
	<div class="mt-4 flex flex-col gap-1">
		<p class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<Pill intent={result.ok ? "success" : "destructive"}>
				<span aria-hidden="true">{result.ok ? "●" : "✕"}</span>
				{result.ok ? "passed" : "failed"}
			</Pill>
			<span class="wrap-anywhere">{findingsOf(result).join(" · ")}</span>
		</p>
		{#if Object.keys(result.declared).length > 0}
			<p class="wrap-anywhere">
				Would read: {Object.entries(result.declared)
					.map(([key, value]) => `${key} ${value}`)
					.join(", ")}
			</p>
		{/if}
		{#if result.flags.includes("id_mismatch")}
			<p>The answer has the id of another endpoint.</p>
		{/if}
		{#if of !== draftJson}
			<p class="text-sm text-muted-foreground">
				This was before your last change. Test again.
			</p>
		{/if}
	</div>
{/snippet}

<EditInPlace
	bind:this={editor}
	label={item.check ? "Edit" : "Add a check"}
	name={item.check ? "Edit check" : "Add a check"}
	onopen={open}
	onsave={save}
	error={isAtTiming ? null : (refusal?.message ?? null)}
	{view}
>
	<div class="flex flex-col gap-4">
		<div>
			<ButtonGroupRadio
				bind:value={form.adapter}
				class="w-fit max-w-full"
				aria-label="Adapter"
				{options}
			/>
			{#if adapter}
				<p class="mt-1 px-2 text-sm text-muted-foreground wrap-anywhere">
					{adapter.label}{adapter.description ? `: ${adapter.description}` : ""}
				</p>
			{/if}
		</div>

		{#if adapter && isTypedAsJson(adapter, before)}
			<div>
				<FieldTextarea
					bind:value={form.json[adapter.name]}
					class="mb-0"
					classInput="font-mono"
					label="Settings, as JSON"
					labelLeftBreakpoint={0}
					aria-describedby={adapter.fields.length > 0 ? jsonHintId : undefined}
					autocapitalize="none"
					spellcheck={false}
				/>
				{#if adapter.fields.length > 0}
					<p id={jsonHintId} class="mt-1 px-2 text-sm text-muted-foreground">
						They are JSON here because this check has settings that the form
						of its adapter does not show.
					</p>
				{/if}
			</div>
		{:else if adapter}
			<div class="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
				{#each adapter.fields as field (slotOf(field))}
					<SettingField {field} bind:value={form.values[slotOf(field)]!} />
				{/each}
			</div>
		{/if}

		<div>
			<div class="grid grid-cols-1 items-start gap-4 md:grid-cols-3">
				{#each TIMINGS as { timing, label } (timing)}
					<div>
						<FieldInput
							bind:value={form.timings[timing]}
							class="mb-0"
							{label}
							{...timing === "downAfter" ? withHelp(timing) : {}}
							labelLeftBreakpoint={0}
							placeholder={String(known.defaults[timing])}
							inputmode="numeric"
							autocomplete="off"
						/>
						{#if refusal?.field === timing}
							<p
								role="alert"
								class="mt-1 text-destructive wrap-anywhere"
								{@attach reveal}
							>
								{refusal.message}
							</p>
						{/if}
					</div>
				{/each}
			</div>
			<p class="mt-1 px-2 text-sm text-muted-foreground">
				Where nothing is typed, the default of this instance counts.
			</p>
		</div>

		<div>
			<p class="px-2 text-sm text-muted-foreground">
				{REFUSED_TARGETS[known.targets]}
			</p>
			<!-- Always there, so that a screen reader tells what comes into it. -->
			<div role="status" data-test-result>
				{#if tested}{@render found(tested)}{/if}
			</div>
		</div>
	</div>

	{#snippet extra()}
		<Button
			type="button"
			size="sm"
			variant="outline"
			aria-disabled={isTesting}
			onclick={test}
		>
			{isTesting ? "Testing…" : "Test"}
		</Button>
		{#if item.check}
			<Button
				type="button"
				size="sm"
				variant="outline"
				intent="destructive"
				onclick={remove}
			>
				Remove check
			</Button>
		{/if}
	{/snippet}
</EditInPlace>
