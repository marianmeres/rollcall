<!-- The dialog that changes the fields of an endpoint. `open` fills it in anew. -->
<script lang="ts">
	import { Button, FieldInput, FieldTextarea } from "@marianmeres/stuic";
	import { tick } from "svelte";
	import { api, type Refusal, refusalOf } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { endpoint } from "../lib/endpoint.svelte.ts";
	import {
		changesOf,
		emptyFields,
		fieldsOf,
		filledLinks,
		type FormFields,
	} from "../lib/endpoint-fields.ts";
	import { notices } from "../lib/notices.ts";
	import type { CatalogItem } from "../lib/types.ts";
	import { withHelp } from "../lib/with-help.ts";
	import ClassifyFields from "./ClassifyFields.svelte";
	import FormDialog from "./FormDialog.svelte";
	import Help from "./Help.svelte";
	import OwnersInput from "./OwnersInput.svelte";

	interface Props {
		item: CatalogItem;
	}

	let { item }: Props = $props();

	const linksId = $props.id();

	let dialog: FormDialog | undefined = $state();
	let linkList: HTMLElement | undefined = $state();
	let addLinkButton: HTMLElement | undefined = $state();

	/** As it was when the dialog was opened, and not as somebody else changed it since. */
	let before = $state.raw(emptyFields());
	let fields = $state(emptyFields());
	let refusal: Refusal | null = $state.raw(null);

	export function open(opener: MouseEvent): void {
		before = fieldsOf(item);
		fields = fieldsOf(item);
		refusal = null;
		dialog?.open(opener);
	}

	const isChanged = () => Object.keys(changesOf(before, fields)).length > 0;

	async function save(): Promise<boolean> {
		refusal = null;
		// a refused link is named by its place among those that are sent
		fields.links = filledLinks(fields.links);
		if (!isChanged()) return true;
		try {
			await api.put(
				`api/endpoints/${encodeURIComponent(item.id)}`,
				changesOf(before, fields),
			);
		} catch (e) {
			refusal = refusalOf(e);
			return false;
		}
		notices.success(`${item.id} is saved`);
		await Promise.all([endpoint.refresh(), catalog.refresh()]);
		return true;
	}

	async function addLink(): Promise<void> {
		fields.links.push({ label: "", url: "" });
		await tick();
		linkList?.querySelector<HTMLElement>("li:last-child input")?.focus();
	}

	function removeLink(index: number): void {
		fields.links.splice(index, 1);
		// it names a link by its place, which another one has now
		if (refusal?.field === "links") refusal = null;
		addLinkButton?.focus();
	}

	/** What is wrong with no field of the form, such as a server that does not answer. */
	const generalError = $derived.by(() => {
		if (!refusal) return null;
		const { field, message } = refusal;
		return field !== null && Object.hasOwn(fields, field) ? null : message;
	});

	/** The dialog scrolls, so what is wrong can be out of sight. */
	const reveal = (element: HTMLElement) => element.scrollIntoView({ block: "center" });
</script>

{#snippet refused({ message }: Refusal)}
	<p role="alert" class="mt-1 text-destructive wrap-anywhere" {@attach reveal}>
		{message}
	</p>
{/snippet}

{#snippet problemOf(field: keyof FormFields)}
	{#if refusal?.field === field}{@render refused(refusal)}{/if}
{/snippet}

<FormDialog
	bind:this={dialog}
	title={`Edit ${item.id}`}
	{isChanged}
	onsave={save}
	error={generalError}
>
	<div class="grid grid-cols-1 gap-4 md:grid-cols-2">
		<div>
			<FieldInput
				bind:value={fields.name}
				class="mb-0"
				label="Name"
				labelLeftBreakpoint={0}
				placeholder={item.id}
				autocomplete="off"
			/>
			{@render problemOf("name")}
		</div>
		<div>
			<!-- Not of the type "url", so that what is wrong with it is said by the API. -->
			<FieldInput
				bind:value={fields.url}
				class="mb-0"
				label="URL"
				labelLeftBreakpoint={0}
				inputmode="url"
				autocomplete="off"
				autocapitalize="none"
				spellcheck={false}
			/>
			{@render problemOf("url")}
		</div>
		<ClassifyFields bind:fields {problemOf} />
		<div>
			<OwnersInput
				label="App owners"
				help="appOwners"
				bind:value={fields.appOwners}
			/>
			{@render problemOf("appOwners")}
		</div>
		<div>
			<OwnersInput
				label="Deploy owners"
				help="deployOwners"
				bind:value={fields.deployOwners}
			/>
			{@render problemOf("deployOwners")}
		</div>
		<div class="md:col-span-2">
			<FieldTextarea
				bind:value={fields.hosting}
				class="mb-0"
				label="Hosting"
				{...withHelp("hosting")}
				labelLeftBreakpoint={0}
			/>
			{@render problemOf("hosting")}
		</div>
		<fieldset class="min-w-0 md:col-span-2" aria-labelledby={linksId}>
			<legend class="mb-1 flex items-center gap-1 px-2">
				<span id={linksId}>Links</span>
				<Help topic="links" />
			</legend>
			<ul bind:this={linkList} class="flex flex-col gap-2">
				{#each fields.links as link, i}
					<li>
						<div class="flex items-center gap-2">
							<div
								class="grid min-w-0 flex-1 grid-cols-1 gap-2 md:grid-cols-[1fr_2fr]"
							>
								<FieldInput
									bind:value={link.label}
									class="mb-0"
									aria-label={`Label of link ${i + 1}`}
									placeholder="Label"
									autocomplete="off"
								/>
								<FieldInput
									bind:value={link.url}
									class="mb-0"
									aria-label={`Address of link ${i + 1}`}
									placeholder="https://"
									inputmode="url"
									autocomplete="off"
									autocapitalize="none"
									spellcheck={false}
								/>
							</div>
							<Button
								type="button"
								x
								variant="ghost"
								aria-label={`Remove link ${i + 1}`}
								onclick={() => removeLink(i)}
							/>
						</div>
						{#if refusal?.index === i}{@render problemOf("links")}{/if}
					</li>
				{/each}
			</ul>
			{#if refusal?.index === null}{@render problemOf("links")}{/if}
			<Button
				bind:el={addLinkButton}
				type="button"
				variant="outline"
				size="sm"
				class={fields.links.length > 0 ? "mt-2" : ""}
				onclick={addLink}
			>
				Add a link
			</Button>
		</fieldset>
	</div>
</FormDialog>
