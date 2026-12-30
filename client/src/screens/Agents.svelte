<!-- The agents, and the form for a new one. Its token is shown once, in a dialog. -->
<script lang="ts">
	import {
		Breakpoint,
		Button,
		ButtonGroupRadio,
		DataTable,
		type DataTableColumn,
		DismissibleMessage,
		EmptyState,
		FieldInput,
		Spinner,
	} from "@marianmeres/stuic";
	import { tick } from "svelte";
	import PageHead from "../components/PageHead.svelte";
	import Section from "../components/Section.svelte";
	import Time from "../components/Time.svelte";
	import TokenDialog from "../components/TokenDialog.svelte";
	import { agents } from "../lib/agents.svelte.ts";
	import { api, type Refusal, refusalOf } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { confirm, noticeError, notices } from "../lib/notices.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { Agent, NewAgentAnswer } from "../lib/types.ts";
	import { columnHead } from "../lib/with-help.ts";

	/** The cells say themselves that they wrap, because on a phone they are not in a column. */
	const COLUMNS: DataTableColumn<Agent>[] = [
		{ key: "name", label: "Name" },
		{ key: "access", label: columnHead("Access", "access"), width: "10%" },
		{ key: "created", label: "Created", width: "25%" },
		{ key: "seen", label: columnHead("Last seen", "lastSeen"), width: "12%" },
		{ key: "token", label: columnHead("Token", "token"), width: "28%" },
	];

	const ACCESS = {
		write: "It may change the catalog, report deploys and create freezes.",
		read: "It may read everything, and change nothing.",
	};

	const refreshSec = $derived(session.options?.refreshSec);
	$effect(() => {
		if (refreshSec === undefined) return;
		agents.start(refreshSec);
		return () => agents.stop();
	});

	/** The revoked ones come last. */
	const items = $derived(
		agents.items?.toSorted(
			(a, b) => Number(a.revokedAt !== null) - Number(b.revokedAt !== null),
		),
	);

	const isPerson = $derived(session.actor?.kind === "user");

	let heading: HTMLHeadingElement | undefined = $state();
	let dialog: TokenDialog | undefined = $state();

	let name = $state("");
	let access: keyof typeof ACCESS = $state("write");
	let refusal: Refusal | null = $state.raw(null);
	let isBusy = $state(false);

	async function create(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		// the button is not disabled meanwhile, because it would lose the focus
		if (isBusy) return;
		isBusy = true;
		refusal = null;
		try {
			const body = { name: name.trim(), access };
			const answer = await api.post<NewAgentAnswer>("api/agents", body);
			dialog?.open(event.submitter, answer);
			name = "";
			await agents.refresh();
		} catch (e) {
			refusal = refusalOf(e);
		} finally {
			isBusy = false;
		}
	}

	async function revoke({ id, name }: Agent): Promise<void> {
		const isWanted = await confirm(
			"Its token stops working now, and for good. The agent stays in this list, and no " +
				"other one can have its name.",
			`Revoke ${name}?`,
			"Revoke",
		);
		if (!isWanted) return;
		try {
			await api.post(`api/agents/${encodeURIComponent(id)}/revoke`);
			notices.success(`${name} is revoked`);
		} catch (e) {
			noticeError(e);
		}
		await agents.refresh();
		await tick();
		// the button that was pressed is gone
		if (document.activeElement === document.body) heading?.focus();
	}
</script>

{#snippet token(agent: Agent)}
	{#if agent.revokedAt !== null}
		<span class="text-muted-foreground whitespace-normal wrap-anywhere">
			revoked by {session.nameOf(agent.revokedBy ?? "")}, <Time
				iso={agent.revokedAt}
				absolute
			/>
		</span>
	{:else if isPerson}
		<Button
			size="sm"
			intent="destructive"
			variant="outline"
			aria-label={`Revoke ${agent.name}`}
			onclick={() => revoke(agent)}
		>
			Revoke
		</Button>
	{:else}
		works
	{/if}
{/snippet}

<PageHead title="Agents" guide="agents" bind:el={heading} />

<!-- When nothing at all is answered, the frame says so. -->
{#if agents.error && !catalog.error}
	<DismissibleMessage
		message={`What you see may be out of date. ${agents.error}`}
		intent="warning"
		onDismiss={false}
		forceAsHtml={false}
	/>
{/if}
{#if items}
	<DataTable
		class="mb-6"
		columns={COLUMNS}
		data={items}
		getRowId={({ id }) => id}
		small={!Breakpoint.instance.lg}
	>
		{#snippet cell({ column, row })}
			{#if column.key === "name"}
				<span
					class="font-medium whitespace-normal wrap-anywhere"
					data-agent={row.name}
				>
					{row.name}
				</span>
			{:else if column.key === "access"}
				{row.access}
			{:else if column.key === "created"}
				<span class="whitespace-normal wrap-anywhere">
					{session.nameOf(row.createdBy)}, <Time iso={row.createdAt} absolute />
				</span>
			{:else if column.key === "seen"}
				{#if row.lastSeenAt !== null}
					<Time iso={row.lastSeenAt} />
				{:else}
					<span class="text-muted-foreground">never</span>
				{/if}
			{:else if column.key === "token"}
				{@render token(row)}
			{/if}
		{/snippet}
		{#snippet empty()}
			<EmptyState
				title="There is no agent"
				description="An agent is a script or an AI agent that uses the API with a token of its own."
			/>
		{/snippet}
	</DataTable>
	{#if isPerson}
		<div class="panel">
			<Section title="New agent">
				<form onsubmit={create} aria-label="New agent" class="max-w-xl">
					<FieldInput
						bind:value={name}
						class="mb-0"
						label="Name"
						labelLeftBreakpoint={0}
						placeholder="deploy-bot"
						autocomplete="off"
						autocapitalize="none"
						spellcheck={false}
					/>
					{#if refusal}
						<p role="alert" class="mt-1 px-2 text-destructive wrap-anywhere">
							{refusal.message}
						</p>
					{/if}
					<ButtonGroupRadio
						bind:value={access}
						class="mt-4 w-fit"
						aria-label="Access"
						options={Object.keys(ACCESS)}
					/>
					<p class="mt-1 px-2 text-sm text-muted-foreground" aria-live="polite">
						{ACCESS[access]}
					</p>
					<div class="mt-4 flex justify-end">
						<Button type="submit" intent="primary" aria-disabled={isBusy}>
							{isBusy ? "Creating…" : "Create agent"}
						</Button>
					</div>
				</form>
			</Section>
		</div>
	{/if}
	<TokenDialog bind:this={dialog} />
{:else if !agents.error}
	<Spinner />
{/if}
