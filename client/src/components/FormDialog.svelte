<!-- A dialog with a form in it. While it holds changes it is not closed by mistake. -->
<script lang="ts">
	import { Button, DismissibleMessage, H, Modal } from "@marianmeres/stuic";
	import { type Snippet, tick } from "svelte";
	import { confirm } from "../lib/notices.ts";

	interface Props {
		title: string;
		/** What the button shows that sends the form. */
		submitLabel?: string;
		/** Whether anything is lost when it is closed. */
		isChanged: () => boolean;
		/** Resolves to whether the dialog can be closed. It must not reject. */
		onsave: () => Promise<boolean>;
		/** What is wrong, when no field is there to show it. Left out by fields that show that too. */
		error?: string | null;
		/** The fields. */
		children: Snippet;
	}

	let {
		title,
		submitLabel = "Save",
		isChanged,
		onsave,
		error = null,
		children,
	}: Props = $props();

	const uid = $props.id();

	let modal: Modal | undefined = $state();
	let box: HTMLDivElement | undefined = $state();
	let isBusy = $state(false);

	/** @param opener gets the focus back. */
	export function open(opener: MouseEvent): void {
		modal?.open(opener);
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (isBusy) return;
		isBusy = true;
		const isDone = await onsave();
		isBusy = false;
		if (isDone) modal?.close();
	}

	/** Escape is easily pressed by mistake. "Cancel" is not, and asks nothing. */
	async function mayClose(): Promise<boolean> {
		if (isBusy) return false;
		if (!isChanged()) return true;
		const focused = document.activeElement;
		const isSure = await confirm("What you changed is lost.", "Close it?");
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
		const onclose = () => modal?.close();
		dialog.addEventListener("cancel", oncancel);
		dialog.addEventListener("close", onclose);
		return () => {
			dialog.removeEventListener("cancel", oncancel);
			dialog.removeEventListener("close", onclose);
		};
	});
</script>

<Modal
	bind:this={modal}
	bind:el={box}
	labelledby={`${uid}-title`}
	noClickOutsideClose
	onEscape={mayClose}
	classHeader="border-b border-border p-4"
	classMain="p-4"
	classFooter="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4"
>
	{#snippet header()}
		<H level={2} renderLevel={4} id={`${uid}-title`} class="mb-0 wrap-anywhere">
			{title}
		</H>
	{/snippet}

	<form id={`${uid}-form`} onsubmit={submit}>
		{@render children()}
	</form>

	{#snippet footer()}
		<DismissibleMessage
			class="mb-0 w-full"
			message={error}
			intent="destructive"
			onDismiss={false}
			forceAsHtml={false}
		/>
		<Button disabled={isBusy} onclick={() => modal?.close()}>Cancel</Button>
		<Button type="submit" form={`${uid}-form`} intent="primary" disabled={isBusy}>
			{isBusy ? "Saving…" : submitLabel}
		</Button>
	{/snippet}
</Modal>
