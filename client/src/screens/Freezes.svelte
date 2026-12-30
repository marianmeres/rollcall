<!-- What is frozen now, what will be and what was, and the form for a new freeze. -->
<script lang="ts">
	import { Button, CodeBlock, DismissibleMessage, Spinner } from "@marianmeres/stuic";
	import { type Snippet, tick } from "svelte";
	import FreezeDialog from "../components/FreezeDialog.svelte";
	import FreezeForm from "../components/FreezeForm.svelte";
	import PageHead from "../components/PageHead.svelte";
	import Section from "../components/Section.svelte";
	import Time from "../components/Time.svelte";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { endFreeze } from "../lib/end-freeze.ts";
	import type { FreezeTask } from "../lib/freeze-fields.ts";
	import { freezes } from "../lib/freezes.svelte.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { CoveringFreeze, Freeze } from "../lib/types.ts";

	const refreshSec = $derived(session.options?.refreshSec);
	$effect(() => {
		if (refreshSec === undefined) return;
		freezes.start(refreshSec);
		return () => freezes.stop();
	});

	const NEW: FreezeTask = { does: "create", endpoints: [] };

	let heading: HTMLHeadingElement | undefined = $state();
	let dialog: FreezeDialog | undefined = $state();
	let form: FreezeForm | undefined = $state();
	/** Counted up to have an empty form again. */
	let created = $state(0);
	let isBusy = $state(false);

	async function create(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		// the button is not disabled meanwhile, because it would lose the focus
		if (!form || isBusy) return;
		isBusy = true;
		if (await form.save()) created += 1;
		isBusy = false;
	}

	async function end(freeze: CoveringFreeze, isUpcoming: boolean): Promise<void> {
		await endFreeze(freeze.id, [...freeze.endpoints, ...freeze.protects], isUpcoming);
		await tick();
		// the button that was pressed is gone together with its row
		if (document.activeElement === document.body) heading?.focus();
	}

	const namesOf = ({ endpoints }: Freeze) => endpoints.join(", ") || "no endpoint";

	/** An endpoint for the example, a frozen one when there is one. */
	const example = $derived(
		catalog.items.find(({ frozen }) => frozen !== null) ?? catalog.items[0],
	);

	const command = $derived(
		[
			'curl --fail-with-body -sS -H "Authorization: Bearer $ROLLCALL_TOKEN"',
			'-H "Content-Type: application/json" -d \'{"type":"deploy","version":"2.4.1"}\'',
			`"${new URL(`api/endpoints/${example?.id ?? "acme-api"}/events`, document.baseURI)}"`,
		].join(" \\\n\t"),
	);

	const answer = $derived(
		JSON.stringify(
			{ error: { code: "frozen", message: "…", details: example?.frozen } },
			null,
			2,
		),
	);
</script>

{#snippet links(ids: string[])}
	{#each ids as id, i (id)}{i > 0 ? ", " : ""}<a
			href={`#/endpoints/${id}`}
			class="underline wrap-anywhere"
		>
			{id}
		</a>{/each}
{/snippet}

<!-- One freeze: what it lists, then when it is, for whom and why, and who made and ended it. -->
{#snippet entry(freeze: Freeze, when: Snippet<[Freeze]>, more?: Snippet)}
	<div class="flex min-w-0 flex-col gap-1">
		<p class="font-medium">
			{#if freeze.endpoints.length > 0}
				{@render links(freeze.endpoints)}
			{:else}
				<span class="text-muted-foreground">
					Its endpoints are no longer in the catalog
				</span>
			{/if}
		</p>
		{@render more?.()}
		<p class="wrap-anywhere">
			{@render when(freeze)}{freeze.forWhom
				? `, for ${freeze.forWhom}`
				: ""}{freeze.reason ? `: ${freeze.reason}` : ""}
		</p>
		<p class="text-sm text-muted-foreground wrap-anywhere">
			created by {session.nameOf(freeze.createdBy)}{freeze.createdByKind === "agent"
				? " (agent)"
				: ""}, <Time iso={freeze.createdAt} />
			{#if freeze.endedAt !== null}
				· {freeze.endedAt < freeze.from ? "cancelled" : "ended"} by {session.nameOf(
					freeze.endedBy ?? "",
				)},
				<Time iso={freeze.endedAt} absolute />
			{/if}
		</p>
	</div>
{/snippet}

{#snippet until({ to }: Freeze)}
	until <Time iso={to} absolute />
{/snippet}

{#snippet fromTo({ from, to }: Freeze)}
	<Time iso={from} absolute /> to <Time iso={to} absolute />
{/snippet}

{#snippet open(list: CoveringFreeze[], isUpcoming: boolean)}
	<ul class="flex flex-col gap-3">
		{#each list as freeze (freeze.id)}
			<!-- One that runs has the colour of the badge that it gives to its endpoints. -->
			<li
				class={[
					"flex flex-wrap items-start justify-between gap-x-6 gap-y-3 rounded-lg border p-3",
					isUpcoming
						? "border-border"
						: "border-surface-info-border bg-surface-info",
				]}
			>
				{#snippet protects()}
					{#if freeze.protects.length > 0}
						<p class="text-muted-foreground">
							+{freeze.protects.length} through dependencies: {@render links(
								freeze.protects,
							)}
						</p>
					{/if}
				{/snippet}
				{@render entry(freeze, isUpcoming ? fromTo : until, protects)}
				<div class="flex flex-wrap gap-2">
					<Button
						size="sm"
						aria-label={`Extend the freeze of ${namesOf(freeze)}`}
						onclick={(event) =>
							dialog?.open(event, { does: "extend", freeze })}
					>
						Extend
					</Button>
					<Button
						size="sm"
						aria-label={`Edit the freeze of ${namesOf(freeze)}`}
						onclick={(event) => dialog?.open(event, { does: "edit", freeze })}
					>
						Edit
					</Button>
					{#if session.actor?.kind === "user"}
						<Button
							size="sm"
							intent="destructive"
							variant="outline"
							aria-label={`${isUpcoming ? "Cancel" : "End"} the freeze of ${namesOf(freeze)}`}
							onclick={() => end(freeze, isUpcoming)}
						>
							{isUpcoming ? "Cancel" : "End"}
						</Button>
					{/if}
				</div>
			</li>
		{:else}
			<li class="text-muted-foreground">—</li>
		{/each}
	</ul>
{/snippet}

<PageHead title="Freezes" guide="freezes" bind:el={heading} />

<!-- When nothing at all is answered, the frame says so. -->
{#if freezes.error && !catalog.error}
	<DismissibleMessage
		message={`What you see may be out of date. ${freezes.error}`}
		intent="warning"
		onDismiss={false}
		forceAsHtml={false}
	/>
{/if}
{#if freezes.current}
	<div class="flex flex-col gap-4 md:gap-6">
		<div class="panel divide-y divide-border">
			<Section title="Frozen now" help="frozenNow">
				{@render open(freezes.current.running, false)}
			</Section>
			<Section title="Upcoming" help="upcoming">
				{@render open(freezes.current.upcoming, true)}
			</Section>
		</div>
		<div class="panel">
			<Section title="New freeze">
				<form onsubmit={create} aria-label="New freeze">
					{#key created}
						<FreezeForm bind:this={form} task={NEW} />
					{/key}
					<div class="mt-4 flex justify-end">
						<Button type="submit" intent="primary" aria-disabled={isBusy}>
							{isBusy ? "Creating…" : "Create freeze"}
						</Button>
					</div>
				</form>
			</Section>
		</div>
		<div class="panel">
			<Section title="What a deploy script gets">
				<p class="mb-3">
					rollcall cannot stop a deploy, so a script asks before it starts.
					While the endpoint is frozen, the answer is <strong>
						423 Locked
					</strong>, with until when, through what, for whom and why, and this
					command fails:
				</p>
				<CodeBlock lang="sh" code={command} wrap />
				{#if example?.frozen}
					<p class="mt-4 mb-3 wrap-anywhere">
						Now, for {example.id}, the answer is:
					</p>
					<CodeBlock lang="json" code={answer} copy={false} wrap />
				{/if}
			</Section>
		</div>
		<!-- At the end, because there can be fifty of them. -->
		<div class="panel">
			<Section title="Past" help="pastFreezes">
				<ul class="flex flex-col divide-y divide-border">
					{#each freezes.current.past as freeze (freeze.id)}
						<li class="py-3 first:pt-0 last:pb-0">
							{@render entry(freeze, fromTo)}
						</li>
					{:else}
						<li class="text-muted-foreground">—</li>
					{/each}
				</ul>
			</Section>
		</div>
	</div>
	<FreezeDialog bind:this={dialog} />
{:else if !freezes.error}
	<Spinner />
{/if}
