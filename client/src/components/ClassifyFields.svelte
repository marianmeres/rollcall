<!--
	The fields that say what an endpoint is, for a form about one endpoint and for one about
	many. They have no element around them, so that they are cells of the form's own grid.
-->
<script lang="ts">
	import { FieldInput, FieldSelect } from "@marianmeres/stuic";
	import type { Snippet } from "svelte";
	import { catalog } from "../lib/catalog.svelte.ts";
	import type { FormFields } from "../lib/endpoint-fields.ts";
	import { session } from "../lib/session.svelte.ts";
	import { withHelp } from "../lib/with-help.ts";
	import OptionsInput from "./OptionsInput.svelte";
	import Suggestions from "./Suggestions.svelte";

	interface Props {
		fields: FormFields;
		/** What is wrong with a field, shown below it. */
		problemOf?: Snippet<[field: keyof FormFields]>;
	}

	let { fields = $bindable(), problemOf }: Props = $props();

	const kinds = $derived((session.options?.kinds ?? []).map((value) => ({ value })));

	const lifecycles = $derived.by(() => {
		const states = session.options?.lifecycleStates ?? [];
		const options = [
			{ value: "", label: "not set" },
			...states.map(({ name, label }) => ({ value: name, label })),
		];
		// one that is no longer configured stays until somebody chooses another
		const isKnown = options.some(({ value }) => value === fields.lifecycle);
		if (!isKnown) options.push({ value: fields.lifecycle, label: fields.lifecycle });
		return options;
	});

	let kindInput: HTMLInputElement | undefined = $state();

	/** What was pressed is gone after it, so the field gets the focus. */
	function chooseKind(kind: string): void {
		fields.kind = kind;
		kindInput?.focus();
	}

	const folders = $derived(catalog.items.flatMap(({ folder }) => folder ?? []));
	const tags = $derived(catalog.items.flatMap(({ tags }) => tags));
</script>

<div>
	<FieldInput
		bind:input={kindInput}
		bind:value={fields.kind}
		class="mb-0"
		label="Kind"
		{...withHelp("kind")}
		labelLeftBreakpoint={0}
		autocomplete="off"
		autocapitalize="none"
		spellcheck={false}
	/>
	<Suggestions
		label="Kind"
		all={kinds}
		text={fields.kind}
		taken={[fields.kind]}
		onselect={chooseKind}
	/>
	{@render problemOf?.("kind")}
</div>
<div>
	<FieldSelect
		bind:value={fields.lifecycle}
		class="mb-0"
		label="Lifecycle"
		{...withHelp("lifecycle")}
		labelLeftBreakpoint={0}
		options={lifecycles}
	/>
	{@render problemOf?.("lifecycle")}
</div>
<div>
	<OptionsInput
		label="Folder"
		help="folder"
		bind:value={
			() => (fields.folder ? [fields.folder] : []),
			([folder = ""]) => (fields.folder = folder)
		}
		options={folders}
		isSingle
		openLabel="Choose a folder"
	/>
	{@render problemOf?.("folder")}
</div>
<div>
	<OptionsInput
		label="Tags"
		help="tags"
		bind:value={fields.tags}
		options={tags}
		openLabel="Choose tags"
	/>
	{@render problemOf?.("tags")}
</div>
