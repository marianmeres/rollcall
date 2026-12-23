<!-- A dialog with a title. While something would be lost with it, it is not closed by mistake. -->
<script lang="ts">
	import { H, Modal } from "@marianmeres/stuic";
	import { type Snippet, tick } from "svelte";
	import { confirm } from "../lib/notices.ts";

	interface Props {
		title: string;
		/** What is lost when it is closed now, to ask with. `null` when nothing is. */
		loss: () => string | null;
		/** Something is under way, and it stays open. */
		isBusy?: boolean;
		/** It is closed, in whatever way. */
		onclose?: () => void;
		children: Snippet;
		/** The buttons. What closes the dialog there calls `close`, which asks nothing. */
		footer: Snippet;
	}

	let { title, loss, isBusy = false, onclose, children, footer }: Props = $props();

	const uid = $props.id();

	let modal: Modal | undefined = $state();
	let box: HTMLDivElement | undefined = $state();
	let isOpen = $state(false);

	/** @param opener gets the focus back. */
	export function open(opener: MouseEvent | HTMLElement | null): void {
		modal?.open(opener);
	}

	export function close(): void {
		modal?.close();
	}

	/** Escape is easily pressed by mistake. A button is not. */
	async function mayClose(): Promise<boolean> {
		if (isBusy) return false;
		const lost = loss();
		if (lost === null) return true;
		const focused = document.activeElement;
		const isSure = await confirm(lost, "Close it?");
		if (!isSure) {
			// the question has to be gone first
			await tick();
			if (focused instanceof HTMLElement) focused.focus();
		}
		return isSure;
	}

	// The library hears Escape only when the focus is in the dialog. What else closes one, such
	// as the way back on a phone, is between it and the browser.
	$effect(() => {
		const dialog = box?.closest("dialog");
		if (!dialog) return;
		const oncancel = async (event: Event) => {
			event.preventDefault();
			if (await mayClose()) modal?.close();
		};
		// the browser does not let itself be stopped twice in a row
		const onnativeclose = () => modal?.close();
		dialog.addEventListener("cancel", oncancel);
		dialog.addEventListener("close", onnativeclose);
		return () => {
			dialog.removeEventListener("cancel", oncancel);
			dialog.removeEventListener("close", onnativeclose);
		};
	});
</script>

<Modal
	bind:this={modal}
	bind:el={box}
	bind:visible={
		() => isOpen,
		(visible) => {
			const isClosed = isOpen && !visible;
			isOpen = visible;
			if (isClosed) onclose?.();
		}
	}
	labelledby={`${uid}-title`}
	noClickOutsideClose
	onEscape={mayClose}
	classHeader="border-b border-border p-4"
	classMain="p-4"
	classFooter="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4"
	{footer}
>
	{#snippet header()}
		<H level={2} renderLevel={4} id={`${uid}-title`} class="mb-0 wrap-anywhere">
			{title}
		</H>
	{/snippet}
	{@render children()}
</Modal>
