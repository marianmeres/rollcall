<!--
	One or more short texts, picked from those that are in use, in a dialog of the UI library.
	A new one can be added there.
-->
<script lang="ts">
	import { createFieldOptionsT, FieldOptions } from "@marianmeres/stuic";
	import { fromPicked, optionsFor, toPicked } from "../lib/entries.ts";
	import type { TopicName } from "../lib/help.ts";
	import { notices } from "../lib/notices.ts";
	import { withHelp } from "../lib/with-help.ts";

	interface Props {
		label: string;
		/** What the "?" beside the label explains. */
		help?: TopicName;
		value: string[];
		/** What can be picked. */
		options: string[];
		/** No more than one can be picked. */
		isSingle?: boolean;
		/** The name of the button that opens the dialog, such as `Choose tags`. */
		openLabel: string;
	}

	let {
		label,
		help,
		value = $bindable(),
		options,
		isSingle = false,
		openLabel,
	}: Props = $props();

	const uid = $props.id();

	const t = $derived(
		createFieldOptionsT({
			chips_placeholder: "none",
			chips_open: openLabel,
			search_submit_placeholder: "Search, or type a new one",
			unknown_allowed: "Pick, or type a new one and add it",
			click_add_new: "It is new, so add it first",
			// it closes the dialog, and does not send the form that the field is in
			submit: "Done",
		}),
	);
</script>

<!-- The library takes a label that is a string for HTML. -->
{#snippet labelText()}{label}{/snippet}

<!--
	Always as pills, also a single one: the library takes the text of its other form for HTML.
	`aria-label` is for the field in the dialog. The library has text of 12 px in there.

	The group is named, because the library's label is for an input that is hidden.
-->
<div role="group" aria-label={label}>
	<FieldOptions
		bind:value={
			() => toPicked(value), (picked) => (value = fromPicked(picked, value))
		}
		name={`${uid}-picked`}
		class="mb-0"
		classModalField="[&_.stuic-field-options-muted]:text-sm"
		label={labelText}
		{...help ? withHelp(help) : {}}
		labelLeftBreakpoint={0}
		aria-label={label}
		getOptions={async (text, picked) => ({
			found: optionsFor(
				text,
				options,
				picked.map(({ id }) => ({ id: String(id) })),
			),
		})}
		cardinality={isSingle ? 1 : -1}
		allowUnknown
		chips
		notifications={notices}
		{t}
	/>
</div>
