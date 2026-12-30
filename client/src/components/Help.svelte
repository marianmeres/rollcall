<!-- A "?" that explains what it is beside, in a popover. The texts are in lib/help.ts. -->
<script lang="ts">
	import { closePopover, popover } from "@marianmeres/stuic";
	import { topicOf, type TopicName } from "../lib/help.ts";
	import { session } from "../lib/session.svelte.ts";
	import HelpButton from "./HelpButton.svelte";
	import HelpPopover from "./HelpPopover.svelte";

	interface Props {
		topic: TopicName;
		class?: string;
	}

	let { topic: name, class: classProp }: Props = $props();

	const uid = $props.id();
	const id = `${uid}-help`;

	const topic = $derived(topicOf(name, session.options));

	let button: HTMLButtonElement | undefined = $state();

	function onShow(): void {
		const content = document.getElementById(id);
		// the library's dialog has no name
		content?.closest("[role=dialog]")?.setAttribute("aria-label", topic.title);
		content?.focus({ preventScroll: true });
	}

	function onHide(): void {
		// nothing else was chosen, so the focus is where it came from
		if (document.activeElement === document.body) {
			button?.focus({ preventScroll: true });
		}
	}

	function explain(element: HTMLElement): void {
		popover(element, () => ({
			id,
			content: {
				component: HelpPopover,
				props: {
					id,
					topic,
					opener: () => button,
					onclose: () => closePopover(id),
				},
			},
			position: "bottom-span-right",
			// a dialog lets clicks through where it has no content of its own
			class: "pointer-events-auto w-88 max-w-[calc(100vw-2rem)] overflow-y-auto text-base",
			onShow,
			onHide,
		}));
	}
</script>

<!-- Pressing it takes no focus, or the popover would be closed before the click closes it. -->
<HelpButton
	bind:el={button}
	label={`Help: ${topic.title}`}
	class={classProp}
	onmousedown={(event) => event.preventDefault()}
	{@attach explain}
/>
