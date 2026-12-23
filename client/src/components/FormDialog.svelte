<!-- A dialog with a form in it. While it holds changes it is not closed by mistake. -->
<script lang="ts">
	import { Button, DismissibleMessage } from "@marianmeres/stuic";
	import type { Snippet } from "svelte";
	import Dialog from "./Dialog.svelte";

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

	let dialog: Dialog | undefined = $state();
	let isBusy = $state(false);

	/** @param opener gets the focus back. */
	export function open(opener: MouseEvent): void {
		dialog?.open(opener);
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (isBusy) return;
		isBusy = true;
		const isDone = await onsave();
		isBusy = false;
		if (isDone) dialog?.close();
	}
</script>

<Dialog
	bind:this={dialog}
	{title}
	{isBusy}
	loss={() => (isChanged() ? "What you changed is lost." : null)}
>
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
		<Button disabled={isBusy} onclick={() => dialog?.close()}>Cancel</Button>
		<Button type="submit" form={`${uid}-form`} intent="primary" disabled={isBusy}>
			{isBusy ? "Saving…" : submitLabel}
		</Button>
	{/snippet}
</Dialog>
