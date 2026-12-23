<!-- The dialog that creates a freeze or changes one. -->
<script lang="ts">
	import type { FreezeTask } from "../lib/freeze-fields.ts";
	import FormDialog from "./FormDialog.svelte";
	import FreezeForm from "./FreezeForm.svelte";

	let dialog: FormDialog | undefined = $state();
	/** There is one only while the dialog is open. */
	let form: FreezeForm | undefined = $state();
	let task: FreezeTask = $state.raw({ does: "create", endpoints: [] });

	/** @param opener gets the focus back. */
	export function open(opener: MouseEvent, what: FreezeTask): void {
		task = what;
		dialog?.open(opener);
	}

	const LABELS = {
		create: { title: "New freeze", submit: "Create freeze" },
		extend: { title: "Extend the freeze", submit: "Extend" },
		edit: { title: "Edit the freeze", submit: "Save" },
	};

	const title = $derived.by(() => {
		const { title } = LABELS[task.does];
		const endpoints = task.does === "create" ? [] : task.freeze.endpoints;
		return endpoints.length > 0 ? `${title} of ${endpoints.join(", ")}` : title;
	});
</script>

<FormDialog
	bind:this={dialog}
	{title}
	submitLabel={LABELS[task.does].submit}
	isChanged={() => form?.isChanged() ?? false}
	onsave={async () => (await form?.save()) ?? false}
>
	<FreezeForm bind:this={form} {task} />
</FormDialog>
