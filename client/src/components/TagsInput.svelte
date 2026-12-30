<!-- A list of short texts: a field in which Enter or a comma makes a pill of what is typed. -->
<script lang="ts">
	import { FieldInput, Pill } from "@marianmeres/stuic";
	import { addEntries, splitTyped, type Suggestion } from "../lib/entries.ts";
	import type { TopicName } from "../lib/help.ts";
	import { withHelp } from "../lib/with-help.ts";
	import Suggestions from "./Suggestions.svelte";

	interface Props {
		label: string;
		/** What the "?" beside the label explains. */
		help?: TopicName;
		/**
		 * The pills, and at the end what is typed and is no pill yet. So nothing is lost when
		 * a form is sent before Enter was pressed.
		 */
		value: string[];
		/** Offered while something is typed. */
		suggestions?: Suggestion[];
		placeholder?: string;
		/** The id of a text that explains the field. */
		describedby?: string;
	}

	let {
		label,
		help,
		value = $bindable(),
		suggestions = [],
		placeholder = "",
		describedby,
	}: Props = $props();

	let typed = $state("");
	let input: HTMLInputElement | undefined = $state();

	const isTyping = $derived(typed.trim() !== "");
	const pills = $derived(isTyping ? value.slice(0, -1) : value);

	function set(pills: string[], text = ""): void {
		typed = text;
		value = text.trim() === "" ? pills : [...pills, text.trim()];
	}

	/** Also of a text that was pasted, and with a keyboard on a screen, which sends no keys. */
	function type(text: string): void {
		const { complete, rest } = splitTyped(text);
		set(addEntries(pills, complete), rest);
	}

	function onkeydown(event: KeyboardEvent): void {
		if (event.isComposing) return;
		if (event.key === "Enter") {
			// it does not send the form, not even when there is nothing to add
			event.preventDefault();
			set(addEntries(pills, [typed]));
		} else if (event.key === "Backspace" && typed === "" && !event.repeat) {
			set(pills.slice(0, -1));
		}
	}

	/** What was pressed is gone after it, and typing goes on. */
	function setAndGoOn(pills: string[]): void {
		set(pills);
		input?.focus();
	}
</script>

<!-- The library takes a label that is a string for HTML. -->
{#snippet labelText()}{label}{/snippet}

<div>
	<FieldInput
		bind:input
		bind:value={() => typed, (text) => type(String(text ?? ""))}
		class="mb-0"
		classInputBoxWrap="[&>.flex]:flex-wrap"
		classInput="min-w-32"
		label={labelText}
		{...help ? withHelp(help) : {}}
		labelLeftBreakpoint={0}
		aria-describedby={describedby}
		placeholder={pills.length > 0 ? "" : placeholder}
		autocomplete="off"
		autocapitalize="none"
		spellcheck={false}
		useTrim={false}
		{onkeydown}
	>
		{#snippet inputBefore()}
			{#if pills.length > 0}
				<ul
					aria-label={label}
					class="flex max-w-full flex-wrap items-center gap-1 py-1 pl-2"
				>
					{#each pills as pill (pill)}
						<li class="max-w-full">
							<Pill
								class="max-w-full"
								dismissible
								dismissLabel={`Remove ${pill}`}
								ondismiss={() =>
									setAndGoOn(pills.filter((other) => other !== pill))}
							>
								<span class="truncate leading-normal">{pill}</span>
							</Pill>
						</li>
					{/each}
				</ul>
			{/if}
		{/snippet}
	</FieldInput>
	{#if isTyping}
		<Suggestions
			{label}
			all={suggestions}
			text={typed}
			taken={pills}
			onselect={(chosen) => setAndGoOn(addEntries(pills, [chosen]))}
		/>
	{/if}
</div>
