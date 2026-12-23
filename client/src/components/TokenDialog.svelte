<!-- The dialog that shows the token of a new agent, the only time it can be read. -->
<script lang="ts">
	import { Button, CodeBlock, CopyButton } from "@marianmeres/stuic";
	import type { NewAgentAnswer } from "../lib/types.ts";
	import Dialog from "./Dialog.svelte";

	let dialog: Dialog | undefined = $state();
	/** `null` again as soon as the dialog is closed. */
	let created: NewAgentAnswer | null = $state.raw(null);
	let isCopied = $state(false);

	/** @param opener gets the focus back. */
	export function open(opener: HTMLElement | null, answer: NewAgentAnswer): void {
		created = answer;
		isCopied = false;
		dialog?.open(opener);
	}

	const command = [
		'curl --fail-with-body -sS -H "Authorization: Bearer $ROLLCALL_TOKEN"',
		`"${new URL("api/guide.md", document.baseURI)}"`,
	].join(" \\\n\t");
</script>

<Dialog
	bind:this={dialog}
	title={`Token for ${created?.agent.name ?? ""}`}
	loss={() =>
		isCopied ? null : "The token is not copied, and it cannot be shown again."}
	onclose={() => (created = null)}
>
	{#if created}
		<div class="flex flex-col gap-4">
			<p>
				This is the only time it is shown. Copy it now: only its hash is stored,
				so it <strong>cannot be shown again</strong>.
			</p>
			<div
				class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-surface-1 p-3 text-surface-1-foreground"
			>
				<code class="min-w-0 text-base select-all wrap-anywhere" data-token>
					{created.token}
				</code>
				<CopyButton
					text={created.token}
					label="Copy token"
					variant="outline"
					onCopied={() => (isCopied = true)}
				/>
			</div>
			<p>
				The agent sends it with every request. With the token in
				<code>ROLLCALL_TOKEN</code>, this gets the guide, which tells an agent all
				that it can do:
			</p>
			<CodeBlock lang="sh" code={command} wrap />
		</div>
	{/if}

	{#snippet footer()}
		<Button intent="primary" onclick={() => dialog?.close()}>Done</Button>
	{/snippet}
</Dialog>
