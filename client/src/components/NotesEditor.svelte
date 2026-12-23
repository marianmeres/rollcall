<!-- The notes of an endpoint, and the text area that changes them. -->
<script lang="ts">
	import { Button, FieldTextarea } from "@marianmeres/stuic";
	import { api, errorText } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { endpoint } from "../lib/endpoint.svelte.ts";
	import { notices } from "../lib/notices.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { CatalogItem } from "../lib/types.ts";
	import EditInPlace from "./EditInPlace.svelte";
	import Markdown from "./Markdown.svelte";

	interface Props {
		item: CatalogItem;
	}

	let { item }: Props = $props();

	const hintId = $props.id();

	/** The notes when the form was opened, and not as somebody else changed them since. */
	let before = "";
	let text = $state("");
	let isPreview = $state(false);
	let error: string | null = $state(null);

	function open(): boolean {
		before = item.notes ?? "";
		text = before || template();
		isPreview = false;
		error = null;
		return true;
	}

	/** Every heading with an empty line below it. */
	function template(): string {
		const headings = session.options?.notesTemplate ?? [];
		return headings.map((heading) => `## ${heading}\n`).join("\n");
	}

	async function save(): Promise<boolean> {
		error = null;
		if (text === before) return true;
		try {
			await api.put(`api/endpoints/${encodeURIComponent(item.id)}`, {
				notes: text,
			});
		} catch (e) {
			error = errorText(e);
			return false;
		}
		notices.success(`The notes of ${item.id} are saved`);
		await Promise.all([endpoint.refresh(), catalog.refresh()]);
		return true;
	}
</script>

<EditInPlace label="Edit" name="Edit notes" onopen={open} onsave={save} {error}>
	{#snippet view()}
		{#if item.notes}
			<Markdown source={item.notes} />
		{:else}
			<span class="text-muted-foreground">—</span>
		{/if}
	{/snippet}

	{#if isPreview}
		<div class="rounded-md border border-border p-3" data-preview>
			<Markdown source={text} />
		</div>
	{/if}
	<!-- It stays during the preview, so that what was typed can still be undone after it. -->
	<FieldTextarea
		bind:value={text}
		class={isPreview ? "mb-0 hidden" : "mb-0"}
		classInput="min-h-48"
		aria-label="Notes, in markdown"
		aria-describedby={hintId}
		useAutogrow={{ max: 600 }}
		useTrim={false}
	/>
	<p id={hintId} class="mt-1 text-sm text-muted-foreground">
		Notes hold pointers to secrets, never the values: write where a secret is kept.
	</p>

	{#snippet extra()}
		<Button
			type="button"
			size="sm"
			variant="outline"
			onclick={() => (isPreview = !isPreview)}
		>
			{isPreview ? "Write" : "Preview"}
		</Button>
	{/snippet}
</EditInPlace>
