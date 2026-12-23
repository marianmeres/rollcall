<!--
	The fields that say what an endpoint is, for a form about one endpoint and for one about
	many. They have no element around them, so that they are cells of the form's own grid.
-->
<script lang="ts">
	import { FieldInput, FieldSelect } from "@marianmeres/stuic";
	import type { Snippet } from "svelte";
	import { api } from "../lib/api.ts";
	import type { FormFields } from "../lib/endpoint-fields.ts";
	import type { Suggestion } from "../lib/entries.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { TagsAnswer } from "../lib/types.ts";
	import Suggestions from "./Suggestions.svelte";
	import TagsInput from "./TagsInput.svelte";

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

	let tags: Suggestion[] = $state.raw([]);
	$effect(() => {
		api.get<TagsAnswer>("api/tags").then(
			({ items }) => {
				tags = items.map(({ tag }) => ({ value: tag }));
			},
			// without suggestions a tag is just typed
			() => {},
		);
	});
</script>

<div>
	<FieldInput
		bind:input={kindInput}
		bind:value={fields.kind}
		class="mb-0"
		label="Kind"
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
		labelLeftBreakpoint={0}
		options={lifecycles}
	/>
	{@render problemOf?.("lifecycle")}
</div>
<div>
	<FieldInput
		bind:value={fields.group}
		class="mb-0"
		label="Group"
		labelLeftBreakpoint={0}
		autocomplete="off"
	/>
	{@render problemOf?.("group")}
</div>
<div>
	<TagsInput label="Tags" bind:value={fields.tags} suggestions={tags} />
	{@render problemOf?.("tags")}
</div>
