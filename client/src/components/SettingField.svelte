<!-- One setting of a check, drawn from what its adapter says about it. -->
<script lang="ts">
	import { FieldCheckbox, FieldInput } from "@marianmeres/stuic";
	import type { SettingValue } from "../lib/check-fields.ts";
	import type { MetaRow } from "../lib/metadata-rows.ts";
	import type { AdapterField } from "../lib/types.ts";
	import MapInput from "./MapInput.svelte";
	import TagsInput from "./TagsInput.svelte";

	interface Props {
		field: AdapterField;
		value: SettingValue;
	}

	let { field, value = $bindable() }: Props = $props();

	const helpId = $props.id();

	const label = $derived(field.required ? `${field.label} (required)` : field.label);
	const describedby = $derived(field.help ? helpId : undefined);
</script>

<!-- The library takes a label that is a string for HTML. -->
{#snippet labelText()}{label}{/snippet}

<div>
	{#if field.type === "boolean"}
		<FieldCheckbox
			bind:checked={
				() => value === true, (isChecked) => (value = isChecked === true)
			}
			class="mb-0"
			label={labelText}
			aria-describedby={describedby}
		/>
	{:else if field.type === "list"}
		<TagsInput
			bind:value={() => value as string[], (list) => (value = list)}
			{label}
			{describedby}
			placeholder={field.placeholder}
		/>
	{:else if field.type === "map"}
		<MapInput
			bind:value={() => value as MetaRow[], (rows) => (value = rows)}
			{label}
			{describedby}
		/>
	{:else}
		<!-- Not of the type "number", which keeps a text that is no number to itself. -->
		<FieldInput
			bind:value={() => value as string, (text) => (value = String(text ?? ""))}
			class="mb-0"
			label={labelText}
			labelLeftBreakpoint={0}
			aria-describedby={describedby}
			placeholder={field.placeholder}
			inputmode={field.type === "number" ? "decimal" : undefined}
			autocomplete="off"
			autocapitalize="none"
			spellcheck={false}
		/>
	{/if}
	{#if field.help}
		<p id={helpId} class="mt-1 px-2 text-sm text-muted-foreground wrap-anywhere">
			{field.help}
		</p>
	{/if}
</div>
