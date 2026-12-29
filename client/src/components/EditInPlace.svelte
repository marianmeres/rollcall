<!--
	Something with a button that puts a form in its place. The focus goes into the form, and
	back to the button when the form is closed.
-->
<script lang="ts">
	import { Button } from "@marianmeres/stuic";
	import { type Snippet, tick } from "svelte";

	interface Props {
		/** What the button shows. */
		label: string;
		/** The name of the button. It says what is edited, because a page has many of them. */
		name: string;
		/** What the button shows that sends the form. */
		submitLabel?: string;
		/** Fills the form in. It stays closed when this is, or resolves to, `false`. */
		onopen: () => boolean | Promise<boolean>;
		/** Resolves to whether the form can be closed. It must not reject. */
		onsave: () => Promise<boolean>;
		/** What is wrong, when no field is there to show it. */
		error: string | null;
		/** What is shown until the form is open. */
		view?: Snippet;
		/** The fields. */
		children: Snippet;
		/** More buttons of the form. */
		extra?: Snippet;
	}

	let {
		label,
		name,
		submitLabel = "Save",
		onopen,
		onsave,
		error,
		view,
		children,
		extra,
	}: Props = $props();

	let isOpen = $state(false);
	let isBusy = $state(false);
	let button: HTMLElement | undefined = $state();
	let form: HTMLFormElement | undefined = $state();

	async function open(): Promise<void> {
		if (!(await onopen())) {
			await close();
			return;
		}
		isOpen = true;
		await tick();
		// a choice between buttons has none of the two in it
		const field = form?.querySelector<HTMLElement>(
			"input, textarea, [role=radio][aria-checked=true]",
		);
		// a long text is read from its start
		if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
			field.setSelectionRange(0, 0);
		}
		field?.focus();
	}

	/** Without saving. For a button among the `extra` ones after which there is no form. */
	export async function close(): Promise<void> {
		isOpen = false;
		await tick();
		button?.focus();
	}

	async function submit(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (isBusy) return;
		isBusy = true;
		const isDone = await onsave();
		isBusy = false;
		if (isDone) await close();
	}
</script>

{#if isOpen}
	<form bind:this={form} onsubmit={submit} aria-label={name}>
		{@render children()}
		{#if error}
			<p role="alert" class="mt-2 text-destructive wrap-anywhere">{error}</p>
		{/if}
		<div class="mt-3 flex flex-wrap items-center gap-2">
			{@render extra?.()}
			<div class="ml-auto flex gap-2">
				<Button type="button" size="sm" disabled={isBusy} onclick={close}>
					Cancel
				</Button>
				<Button type="submit" size="sm" intent="primary" disabled={isBusy}>
					{isBusy ? "Saving…" : submitLabel}
				</Button>
			</div>
		</div>
	</form>
{:else}
	{#if view}
		<div class="min-w-0">{@render view()}</div>
	{/if}
	<!--
		With something to show, it is at the end of the title's line, which is the first of the
		`Section` that it is in. It is higher than that line, and in the middle of it.
	-->
	<Button
		bind:el={button}
		size="sm"
		variant="outline"
		class={view ? "absolute top-1 right-4 md:top-2 md:right-5" : ""}
		aria-label={name}
		onclick={open}
	>
		{label}
	</Button>
{/if}
