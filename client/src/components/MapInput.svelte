<!-- Rows of a key and a value, as one field of a form. -->
<script lang="ts">
	import { Button, FieldInput } from "@marianmeres/stuic";
	import { tick } from "svelte";
	import type { MetaRow } from "../lib/metadata-rows.ts";

	interface Props {
		label: string;
		value: MetaRow[];
		/** The id of a text that explains the field. */
		describedby?: string;
	}

	let { label, value = $bindable(), describedby }: Props = $props();

	let list: HTMLElement | undefined = $state();
	let addButton: HTMLElement | undefined = $state();

	const PARTS = [
		{ part: "key", placeholder: "Key" },
		{ part: "value", placeholder: "Value" },
	] as const;

	function set(index: number, part: keyof MetaRow, text: string): void {
		value = value.map((row, i) => (i === index ? { ...row, [part]: text } : row));
	}

	async function addRow(): Promise<void> {
		value = [...value, { key: "", value: "" }];
		await tick();
		list?.querySelector<HTMLElement>("li:last-child input")?.focus();
	}

	function removeRow(index: number): void {
		value = value.filter((_, i) => i !== index);
		addButton?.focus();
	}
</script>

<fieldset class="min-w-0" aria-describedby={describedby}>
	<legend class="mb-1 px-2">{label}</legend>
	{#if value.length > 0}
		<ul bind:this={list} class="mb-2 flex flex-col gap-2">
			{#each value as row, i}
				<li class="flex items-center gap-2">
					<div class="grid min-w-0 flex-1 grid-cols-2 gap-2">
						{#each PARTS as { part, placeholder } (part)}
							<FieldInput
								bind:value={
									() => row[part],
									(text) => set(i, part, String(text ?? ""))
								}
								class="mb-0"
								aria-label={`${label}, ${part} of row ${i + 1}`}
								{placeholder}
								autocomplete="off"
								autocapitalize="none"
								spellcheck={false}
							/>
						{/each}
					</div>
					<Button
						type="button"
						x
						variant="ghost"
						aria-label={`${label}, remove row ${i + 1}`}
						onclick={() => removeRow(i)}
					/>
				</li>
			{/each}
		</ul>
	{/if}
	<Button
		bind:el={addButton}
		type="button"
		variant="outline"
		size="sm"
		aria-label={`${label}, add a row`}
		onclick={addRow}
	>
		Add a row
	</Button>
</fieldset>
