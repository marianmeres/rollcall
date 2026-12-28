<!-- What an endpoint depends on. Each one can be changed by itself, and one can be added. -->
<script lang="ts">
	import { Button, ButtonGroupRadio, FieldInput, Pill } from "@marianmeres/stuic";
	import { tick } from "svelte";
	import { api, errorText } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { endpoint } from "../lib/endpoint.svelte.ts";
	import type { Suggestion } from "../lib/entries.ts";
	import { confirm, noticeError } from "../lib/notices.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { CatalogItem } from "../lib/types.ts";
	import EditInPlace from "./EditInPlace.svelte";
	import EndpointLink from "./EndpointLink.svelte";
	import Suggestions from "./Suggestions.svelte";

	interface Props {
		item: CatalogItem;
	}

	let { item }: Props = $props();

	let box: HTMLElement | undefined = $state();
	let input: HTMLInputElement | undefined = $state();

	/** What is typed: an id or a URL. */
	let target = $state("");
	let necessity = $state("required");
	let error: string | null = $state(null);
	/** A change is on its way. */
	let isBusy = false;

	const others: Suggestion[] = $derived(
		catalog.items
			.filter(({ id }) => id !== item.id)
			.map(({ id, name }) => ({ value: id, label: name ? `${name} (${id})` : id })),
	);
	const taken = $derived(item.dependsOn.flatMap(({ to }) => to ?? []));

	const pathOf = (ref: string) =>
		`api/endpoints/${encodeURIComponent(item.id)}/dependencies/${encodeURIComponent(ref)}`;

	const refresh = () => Promise.all([endpoint.refresh(), catalog.refresh()]);

	function open(): boolean {
		target = "";
		necessity = "required";
		error = null;
		return true;
	}

	async function add(): Promise<boolean> {
		error = null;
		const ref = target.trim();
		// at the end of a path the dots would lead to another one
		if (["", ".", ".."].includes(ref)) {
			error = "Type the id of an endpoint, or a URL";
			return false;
		}
		try {
			await api.put(pathOf(ref), { required: necessity === "required" });
		} catch (e) {
			error = errorText(e);
			return false;
		}
		await refresh();
		return true;
	}

	/** What was pressed is gone after it, so the field gets the focus. */
	function choose(id: string): void {
		target = id;
		input?.focus();
	}

	/** Changes one that is there. What is refused is told over the screen. */
	async function change(request: () => Promise<unknown>): Promise<void> {
		if (isBusy) return;
		isBusy = true;
		try {
			await request();
			await refresh();
		} catch (e) {
			noticeError(e);
		} finally {
			isBusy = false;
		}
	}

	const setRequired = (ref: string, required: boolean) =>
		change(() => api.put(pathOf(ref), { required }));

	async function remove(
		ref: string,
		source: string | undefined,
		{ currentTarget }: { currentTarget: HTMLElement },
	): Promise<void> {
		const isWanted = await confirm(
			`${item.id} is then no longer shown as depending on it.` +
				(source === "agent" ? " An agent added it, and may add it again." : ""),
			`Remove the dependency on ${ref}?`,
			"Remove",
		);
		if (isWanted) await change(() => api.del(pathOf(ref)));
		await tick();
		// the button is gone together with its row
		const next = currentTarget.isConnected
			? currentTarget
			: box?.querySelector<HTMLElement>("[data-add] button");
		next?.focus();
	}
</script>

<div bind:this={box}>
	<ul class="flex flex-col gap-3 md:gap-1">
		{#each item.dependsOn as { ref, to, required, source, createdBy } (ref)}
			<li class="flex items-center justify-between gap-4">
				<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					{#if to !== null}
						<EndpointLink id={to} />
					{/if}
					<!-- One endpoint can be there twice, by its id and by its URL. -->
					{#if ref !== to}
						<span class={["wrap-anywhere", to && "text-muted-foreground"]}>
							{ref}
						</span>
					{/if}
					{#if to === null}
						<Pill variant="outline" class="border-dashed">
							not in the catalog
						</Pill>
					{/if}
					<span class="text-muted-foreground">
						({required ? "required" : "optional"})
					</span>
					{#if createdBy}
						<span class="text-sm text-muted-foreground wrap-anywhere">
							added by {session.nameOf(createdBy)}{source === "agent"
								? " (agent)"
								: ""}
						</span>
					{/if}
				</div>
				<div class="flex shrink-0 items-center gap-1">
					<Button
						size="sm"
						variant="outline"
						aria-label={`Make ${ref} ${required ? "optional" : "required"}`}
						onclick={() => setRequired(ref, !required)}
					>
						Make {required ? "optional" : "required"}
					</Button>
					<Button
						x
						size="sm"
						variant="ghost"
						aria-label={`Remove ${ref}`}
						onclick={(event) => remove(ref, source, event)}
					/>
				</div>
			</li>
		{:else}
			<li class="text-muted-foreground">—</li>
		{/each}
	</ul>

	<div class="mt-3" data-add>
		<EditInPlace
			label="Add"
			name="Add a dependency"
			submitLabel="Add"
			onopen={open}
			onsave={add}
			{error}
		>
			<FieldInput
				bind:input
				bind:value={target}
				class="mb-0"
				label="Endpoint id or URL"
				labelLeftBreakpoint={0}
				autocomplete="off"
				autocapitalize="none"
				spellcheck={false}
			/>
			{#if target.trim() !== ""}
				<Suggestions
					label="Endpoint id or URL"
					all={others}
					text={target}
					taken={[target, ...taken]}
					onselect={choose}
				/>
			{/if}
			<ButtonGroupRadio
				bind:value={necessity}
				class="mt-3 w-fit"
				aria-label="Required or optional"
				options={["required", "optional"]}
			/>
			<p class="mt-1 text-sm text-muted-foreground">
				While a required one is down, this endpoint is impaired, and a freeze of
				this endpoint protects it too.
			</p>
		</EditInPlace>
	</div>
</div>
