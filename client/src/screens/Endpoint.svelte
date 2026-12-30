<!-- All there is to know about one endpoint. The page that an alert leads to. -->
<script lang="ts">
	import {
		Button,
		CopyButton,
		DescriptionList,
		DismissibleMessage,
		EmptyState,
		H,
		Pill,
		Spinner,
	} from "@marianmeres/stuic";
	import { tick } from "svelte";
	import CheckEditor from "../components/CheckEditor.svelte";
	import DependencyEditor from "../components/DependencyEditor.svelte";
	import EndpointForm from "../components/EndpointForm.svelte";
	import EndpointLink from "../components/EndpointLink.svelte";
	import FreezeBanner from "../components/FreezeBanner.svelte";
	import FreezeDialog from "../components/FreezeDialog.svelte";
	import Guide from "../components/Guide.svelte";
	import HealthBadge from "../components/HealthBadge.svelte";
	import LifecycleBadge from "../components/LifecycleBadge.svelte";
	import MetadataEditor from "../components/MetadataEditor.svelte";
	import NotesEditor from "../components/NotesEditor.svelte";
	import OwnerList from "../components/OwnerList.svelte";
	import ResponseTimes from "../components/ResponseTimes.svelte";
	import Section from "../components/Section.svelte";
	import TagList from "../components/TagList.svelte";
	import Time from "../components/Time.svelte";
	import { api } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { endFreeze } from "../lib/end-freeze.ts";
	import { endpoint } from "../lib/endpoint.svelte.ts";
	import { explainTopic } from "../lib/explain.ts";
	import { percentage } from "../lib/format.ts";
	import { confirm, noticeError, notices } from "../lib/notices.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { CatalogItem, EndpointAnswer, RunOutcome } from "../lib/types.ts";

	interface Props {
		id: string;
	}

	let { id }: Props = $props();

	const refreshSec = $derived(session.options?.refreshSec);
	$effect(() => {
		if (refreshSec === undefined) return;
		endpoint.start(id, refreshSec);
		return () => endpoint.stop();
	});

	const item = $derived(endpoint.current);

	const isPerson = $derived(session.actor?.kind === "user");

	let form: EndpointForm | undefined = $state();
	let freezeDialog: FreezeDialog | undefined = $state();
	let freezeButton: HTMLElement | undefined = $state();

	/** The endpoint whose check runs because somebody asked. The page may show another by now. */
	let checking: string | null = $state(null);

	async function checkNow(id: string): Promise<void> {
		checking = id;
		try {
			const { result } = await api.post<RunOutcome>(
				`api/endpoints/${encodeURIComponent(id)}/check-now`,
			);
			const text = `Check of ${id}: ${inWords(result)}`;
			if (result.ok) notices.success(text);
			else notices.error(text);
			await Promise.all([endpoint.refresh(), catalog.refresh()]);
		} catch (e) {
			noticeError(e);
		} finally {
			if (checking === id) checking = null;
		}
	}

	async function endFreezeOf(freezeId: string): Promise<void> {
		const covered = catalog.items.filter(({ frozen }) =>
			frozen?.by.some((entry) => entry.freezeId === freezeId),
		);
		await endFreeze(
			freezeId,
			covered.map(({ id }) => id),
		);
		await tick();
		// the button that was pressed is gone together with the banner
		if (document.activeElement === document.body) freezeButton?.focus();
	}

	async function remove({ id, neededBy }: CatalogItem): Promise<void> {
		const others = new Set(neededBy.map(({ from }) => from)).size;
		const needing =
			others === 1
				? "1 other endpoint depends on it"
				: `${others} other endpoints depend on it`;
		const isWanted = await confirm(
			"Its check and all that the check has found, its metadata, its notes and its own " +
				"dependencies are deleted with it, and it is taken out of every freeze. " +
				`Only the log is kept.${others > 0 ? ` ${needing}.` : ""}`,
			`Delete ${id}?`,
		);
		if (!isWanted) return;
		try {
			await api.del(`api/endpoints/${encodeURIComponent(id)}`);
		} catch (e) {
			noticeError(e);
			return;
		}
		notices.success(`${id} is deleted`);
		// in place of this page, so that the way back does not lead to what is gone
		location.replace("#/");
		await catalog.refresh();
	}

	/** `failed, HTTP 503` */
	function inWords({ ok, message }: { ok: boolean; message: string | null }): string {
		const outcome = ok ? "passed" : "failed";
		return message ? `${outcome}, ${message}` : outcome;
	}

	/** Of a down endpoint, one is the endpoint itself. */
	const otherCauses = ({ id, health }: CatalogItem) =>
		health.rootCauses.filter((cause) => cause !== id);

	const UPTIME = [
		{ key: "day", label: "24 h" },
		{ key: "week", label: "7 d" },
		{ key: "month", label: "30 d" },
	] as const;
</script>

{#snippet text(value: string | null)}
	{#if value}{value}{:else}<span class="text-muted-foreground">—</span>{/if}
{/snippet}

{#snippet external(url: string, label: string)}
	<a href={url} target="_blank" rel="noopener" class="underline wrap-anywhere">
		{label}
	</a>
{/snippet}

{#snippet head(item: EndpointAnswer)}
	<div class="mb-6 flex flex-wrap items-start justify-between gap-x-6 gap-y-4 pt-2">
		<div class="flex min-w-0 flex-col gap-2">
			<div class="flex flex-wrap items-baseline gap-x-3">
				<H level={1} class="mb-0 wrap-anywhere">{item.name ?? item.id}</H>
				{#if item.name !== null}
					<span class="text-muted-foreground wrap-anywhere">{item.id}</span>
				{/if}
				<div class="self-center"><Guide name="endpoint" /></div>
			</div>
			<div class="flex flex-wrap items-center gap-2" data-status>
				<HealthBadge state={item.health.state} />
				{#if item.flags.zombie}
					<Pill
						intent="warning"
						variant="outline"
						data-zombie
						{@attach explainTopic("zombie")}
					>
						ZOMBIE
					</Pill>
				{/if}
				{#if otherCauses(item).length > 0}
					<span>
						cause: {#each otherCauses(item) as cause, i (cause)}{i > 0
								? ", "
								: ""}<a
								href={`#/endpoints/${cause}`}
								class="underline wrap-anywhere"
							>
								{cause}
							</a>{/each}
					</span>
				{/if}
				<LifecycleBadge lifecycle={item.lifecycle} />
			</div>
			{#if item.url}
				<div class="flex items-center gap-1">
					{@render external(item.url, item.url)}
					<CopyButton text={item.url} />
				</div>
			{/if}
		</div>
		<div class="flex flex-wrap gap-2">
			{#if item.check}
				<Button
					intent="primary"
					disabled={checking === item.id}
					onclick={() => checkNow(item.id)}
				>
					{checking === item.id ? "Checking…" : "Check now"}
				</Button>
			{/if}
			<Button
				bind:el={freezeButton}
				onclick={(event) =>
					freezeDialog?.open(event, { does: "create", endpoints: [item.id] })}
			>
				Freeze…
			</Button>
			<Button onclick={(event) => form?.open(event)}>Edit</Button>
			{#if isPerson}
				<Button
					intent="destructive"
					variant="outline"
					onclick={() => remove(item)}
				>
					Delete
				</Button>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet catalogFields(item: EndpointAnswer)}
	<DescriptionList divide="none">
		<div>
			<dt>Kind</dt>
			<dd>{@render text(item.kind)}</dd>
		</div>
		<div>
			<dt>Folder</dt>
			<dd>{@render text(item.folder)}</dd>
		</div>
		<div>
			<dt>Tags</dt>
			<dd><TagList tags={item.tags} /></dd>
		</div>
		<div>
			<dt>Hosting</dt>
			<dd class="whitespace-pre-wrap">{@render text(item.hosting)}</dd>
		</div>
		<div>
			<dt>Links</dt>
			<dd>
				{#each item.links as { label, url }, i (i)}
					<div>{@render external(url, label)}</div>
				{:else}
					{@render text(null)}
				{/each}
			</dd>
		</div>
	</DescriptionList>
{/snippet}

{#snippet owners(item: EndpointAnswer)}
	<DescriptionList divide="none">
		<div>
			<dt>App</dt>
			<dd><OwnerList owners={item.appOwners} links={item.ownerLinks} /></dd>
		</div>
		<div>
			<dt>Deploy</dt>
			<dd><OwnerList owners={item.deployOwners} links={item.ownerLinks} /></dd>
		</div>
	</DescriptionList>
{/snippet}

{#snippet check({ check, health }: EndpointAnswer)}
	{#if check}
		{const asked = $derived(check.settings.url ?? check.settings.target)}
		<DescriptionList divide="none">
			<div>
				<dt>Adapter</dt>
				<dd>
					{check.adapter}{check.settings.contract === true ? ", contract" : ""}
				</dd>
			</div>
			{#if typeof asked === "string"}
				<div>
					<dt>Asks</dt>
					<dd>{asked}</dd>
				</div>
			{/if}
			<div>
				<dt>Runs</dt>
				<dd>
					every {check.intervalSec} s, time limit {check.timeoutSec} s, down after
					{check.downAfter}
					{check.downAfter === 1 ? "failure" : "failures"}
				</dd>
			</div>
			<div>
				<dt>Last result</dt>
				{#if health.last}
					<dd data-last-result>
						{inWords(health.last)} · {health.last.ms} ms · <Time
							iso={health.last.at}
						/>
					</dd>
					{#if health.flags.includes("id_mismatch")}
						<dd>The answer has the id of another endpoint.</dd>
					{/if}
				{:else}
					<dd class="text-muted-foreground">no result yet</dd>
				{/if}
			</div>
		</DescriptionList>
	{:else}
		<span class="text-muted-foreground">Not monitored</span>
	{/if}
{/snippet}

{#snippet necessity(required: boolean)}
	<span class="text-muted-foreground">({required ? "required" : "optional"})</span>
{/snippet}

<!-- A list of endpoints, or what stands for an empty one. -->
{#snippet neededBy(item: EndpointAnswer)}
	<ul class="flex flex-col gap-2">
		<!-- One endpoint can have two of them, to the id and to the URL. -->
		{#each item.neededBy as { from, ref, required } (`${from} ${ref}`)}
			<li class="flex flex-wrap items-center gap-x-2">
				<EndpointLink id={from} />
				{@render necessity(required)}
			</li>
		{:else}
			<li class="text-muted-foreground">—</li>
		{/each}
	</ul>
{/snippet}

{#snippet breaks(item: EndpointAnswer)}
	<ul class="flex flex-col gap-2">
		{#each item.breaks as id (id)}
			<li class="flex flex-wrap items-center gap-x-2"><EndpointLink {id} /></li>
		{:else}
			<li class="text-muted-foreground">—</li>
		{/each}
	</ul>
{/snippet}

{#snippet uptime({ stats }: EndpointAnswer)}
	<dl class="mb-3 flex flex-wrap gap-x-8 gap-y-2">
		{#each UPTIME as { key, label } (key)}
			<div class="flex items-baseline gap-2">
				<dt class="text-muted-foreground">{label}</dt>
				<dd class="text-lg font-semibold tabular-nums">
					{@render text(
						stats.uptime[key] === null ? null : percentage(stats.uptime[key]),
					)}
				</dd>
			</div>
		{/each}
	</dl>
	<ResponseTimes times={stats.responseTimes} />
{/snippet}

{#snippet recentLog(item: EndpointAnswer)}
	<ol class="mb-3 flex flex-col gap-3">
		{#each item.recentLog as { id, at, actorName, action, summary } (id)}
			<li>
				<p class="wrap-anywhere">{summary}</p>
				<p class="text-sm text-muted-foreground wrap-anywhere">
					{session.actionLabel(action)} · {actorName} · <Time iso={at} />
				</p>
			</li>
		{/each}
	</ol>
	<a href={`#/log?endpoint=${encodeURIComponent(item.id)}`} class="underline">
		Full log
	</a>
{/snippet}

{#if item}
	{#if item.frozen}
		<FreezeBanner frozen={item.frozen} onend={isPerson ? endFreezeOf : undefined} />
	{/if}
	<!-- When nothing at all is answered, the frame says so. -->
	{#if endpoint.error && !catalog.error}
		<DismissibleMessage
			message={`What you see may be out of date. ${endpoint.error}`}
			intent="warning"
			onDismiss={false}
			forceAsHtml={false}
		/>
	{/if}
	{@render head(item)}
	<!--
		Two columns where there is room: what the endpoint is, and beside it what is written,
		watched and needed. A panel holds what belongs together.
	-->
	<div
		class="grid items-start gap-4 md:gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]"
	>
		<div class="panel divide-y divide-border">
			<Section stacked title="Catalog" help="catalogFields">
				{@render catalogFields(item)}
			</Section>
			<Section stacked title="Owners" help="owners">{@render owners(item)}</Section>
			<Section stacked title="Metadata" help="metadata">
				<MetadataEditor {item} whose="people" />
			</Section>
			<Section stacked title="Agent metadata" help="agentMetadata">
				<MetadataEditor {item} whose="agents" />
			</Section>
		</div>
		<div class="flex min-w-0 flex-col gap-4 md:gap-6">
			<div class="panel">
				<Section stacked title="Notes" help="notes">
					<NotesEditor {item} />
				</Section>
			</div>
			<div class="panel divide-y divide-border">
				<Section stacked title="Check" help="check">
					<CheckEditor {item}>
						{#snippet view()}{@render check(item)}{/snippet}
					</CheckEditor>
				</Section>
				<Section stacked title="Uptime" help="uptime">
					{@render uptime(item)}
				</Section>
			</div>
			<div class="panel divide-y divide-border">
				<Section stacked title="Depends on" help="dependsOn">
					<DependencyEditor {item} />
				</Section>
				<Section stacked title="Needed by" help="neededBy">
					{@render neededBy(item)}
				</Section>
				<Section stacked title="Breaks without it" help="breaks">
					{@render breaks(item)}
				</Section>
			</div>
		</div>
		<!-- as wide as both, because its lines are long -->
		<div class="panel lg:col-span-2">
			<Section title="Recent log" help="recentLog">
				{@render recentLog(item)}
			</Section>
		</div>
	</div>
	<EndpointForm bind:this={form} {item} />
	<FreezeDialog bind:this={freezeDialog} />
{:else if endpoint.isMissing}
	<EmptyState title={`${id} is not in the catalog`}>
		{#snippet actions()}
			<Button href="#/">Overview</Button>
		{/snippet}
	</EmptyState>
{:else if endpoint.error}
	<EmptyState title={`${id} cannot be shown`} description={endpoint.error}>
		{#snippet actions()}
			<Button onclick={() => endpoint.refresh()}>Try again</Button>
		{/snippet}
	</EmptyState>
{:else}
	<Spinner />
{/if}
