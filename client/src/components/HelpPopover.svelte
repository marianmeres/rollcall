<!--
	What `Help` opens. It has the focus while it is open, so that a screen reader reads it, and
	is closed when the focus goes elsewhere. The library cannot do that: inside of a dialog it
	hears of no click beside the popover, and there Escape would close the dialog.
-->
<script lang="ts">
	import type { Topic } from "../lib/help.ts";
	import HelpText from "./HelpText.svelte";

	interface Props {
		id: string;
		topic: Topic;
		/** The "?" that opened it. */
		opener: () => HTMLElement | undefined;
		onclose: () => void;
	}

	let { id, topic, opener, onclose }: Props = $props();

	function onkeydown(event: KeyboardEvent): void {
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
		} else if (event.key !== "Tab") {
			return;
		}
		// from there Tab goes on to what comes after the "?"
		opener()?.focus();
		onclose();
	}

	function onfocusout({ relatedTarget }: FocusEvent): void {
		// The "?" closes it by itself. Another window takes the focus only for a while.
		if (relatedTarget === opener() || !document.hasFocus()) return;
		onclose();
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div {id} role="document" tabindex="-1" class="p-4 outline-none" {onkeydown} {onfocusout}>
	<p class="mb-1 font-semibold">{topic.title}</p>
	<HelpText {topic} />
</div>
