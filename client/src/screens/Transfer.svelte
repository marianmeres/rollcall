<!-- The catalog as one JSON document: read out, and applied after it was said what that does. -->
<script lang="ts">
	import { Button, CopyButton, FieldTextarea } from "@marianmeres/stuic";
	import { tick } from "svelte";
	import PageHead from "../components/PageHead.svelte";
	import Section from "../components/Section.svelte";
	import { api, errorText } from "../lib/api.ts";
	import { catalog } from "../lib/catalog.svelte.ts";
	import { confirm, noticeError } from "../lib/notices.ts";
	import { session } from "../lib/session.svelte.ts";
	import type { CatalogDocument, ImportReport } from "../lib/types.ts";

	/** What became of a text, or would. It is shown only while the field holds that text. */
	type Outcome = { text: string } & (
		{ error: string } | { content: unknown; report: ImportReport }
	);

	/** So long a browser may take to begin with a file that the page made. */
	const DOWNLOAD_MS = 60_000;

	const isPerson = $derived(session.actor?.kind === "user");

	let isDownloading = $state(false);

	let text = $state("");
	let outcome: Outcome | null = $state.raw(null);
	const shown = $derived.by(() => (outcome?.text === text ? outcome : null));
	/** A preview without a problem, of something that is not all in the catalog already. */
	const applicable = $derived.by(() => {
		if (!shown || !("report" in shown)) return null;
		const { dryRun, problems } = shown.report;
		return dryRun && problems.length === 0 && hasEffect(shown.report) ? shown : null;
	});
	let busy: "preview" | "apply" | null = $state(null);

	let fileInput: HTMLInputElement | undefined = $state();
	let result: HTMLDivElement | undefined = $state();

	async function download(): Promise<void> {
		// the button is not disabled meanwhile, because it would lose the focus
		if (isDownloading) return;
		isDownloading = true;
		try {
			const exported = await api.get<CatalogDocument>("api/export");
			const day = exported.rollcall.exportedAt.slice(0, 10);
			saveFile(`rollcall-export-${day}.json`, readable(exported));
		} catch (e) {
			noticeError(e);
		} finally {
			isDownloading = false;
		}
	}

	function saveFile(name: string, json: string): void {
		const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
		const link = document.createElement("a");
		link.href = url;
		link.download = name;
		link.click();
		setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_MS);
	}

	const readable = (exported: CatalogDocument) =>
		`${JSON.stringify(exported, null, 2)}\n`;

	async function readFile(): Promise<void> {
		const file = fileInput?.files?.[0];
		if (!fileInput || !file) return;
		// or the same file could not be chosen again after a change
		fileInput.value = "";
		try {
			text = await file.text();
		} catch (e) {
			noticeError(e);
		}
	}

	async function preview(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) return;
		let content: unknown;
		try {
			content = JSON.parse(text);
		} catch (e) {
			outcome = { text, error: `This is not JSON. ${errorText(e)}` };
			return;
		}
		busy = "preview";
		outcome = await send(content, true);
		busy = null;
	}

	async function apply(): Promise<void> {
		if (busy || !applicable) return;
		const { content, report } = applicable;
		const { created, updated } = report.endpoints;
		const isWanted = await confirm(
			`Endpoints to create: ${created}, to change: ${updated}. ` +
				`${othersOf(report)} Nothing is ever deleted.`,
			"Apply this import?",
			"Apply import",
		);
		if (!isWanted) return;
		busy = "apply";
		const applied = await send(content, false);
		if ("report" in applied && applied.report.applied) {
			// it is done, so the same document is not applied again by mistake
			text = "";
			outcome = { ...applied, text };
		} else {
			outcome = applied;
		}
		busy = null;
		await tick();
		// the button that was pressed is gone
		if (document.activeElement === document.body) result?.focus();
		await catalog.refresh();
	}

	async function send(content: unknown, dryRun: boolean): Promise<Outcome> {
		const asked = text;
		try {
			const body = { document: content, dryRun };
			const report = await api.post<ImportReport>("api/import", body);
			return { text: asked, content, report };
		} catch (e) {
			return { text: asked, error: errorText(e) };
		}
	}

	const hasEffect = ({ endpoints, freezes }: ImportReport) =>
		endpoints.created + endpoints.updated + freezes > 0;

	/** What it does besides creating and changing endpoints. Empty when that is all. */
	function othersOf({ checks, dependencies, freezes }: ImportReport): string {
		const parts = [
			checks > 0 && `checks set or changed: ${checks}`,
			dependencies > 0 && `dependencies added or changed: ${dependencies}`,
			freezes > 0 && `freezes created: ${freezes}`,
		].filter((part) => part !== false);
		return parts.length > 0 ? `With that, ${parts.join(", ")}.` : "";
	}
</script>

{#snippet counts(report: ImportReport)}
	<p class="font-medium">
		{#if report.applied}
			Applied: created {report.endpoints.created}, changed {report.endpoints
				.updated}, left {report.endpoints.unchanged}
		{:else}
			Endpoints: would create {report.endpoints.created}, change {report.endpoints
				.updated}, leave {report.endpoints.unchanged} · nothing is ever deleted
		{/if}
	</p>
	{#if othersOf(report)}
		<p>{othersOf(report)}</p>
	{/if}
	{#if !hasEffect(report)}
		<p class="text-muted-foreground">
			The catalog has all of this already, so there is nothing to apply.
		</p>
	{/if}
{/snippet}

{#snippet problems({ dryRun, problems }: ImportReport)}
	<p class="font-medium text-destructive">
		Nothing {dryRun ? "would be" : "was"} applied, because of {problems.length}
		{problems.length === 1 ? "problem" : "problems"} in the document
	</p>
	<ul class="flex flex-col gap-2" aria-label="Problems">
		{#each problems as { path, message }, i (i)}
			<li
				class="rounded-lg border border-surface-destructive-border bg-surface-destructive p-3 wrap-anywhere"
			>
				<code class="font-medium">{path || "document"}</code>
				<p>{message}</p>
			</li>
		{/each}
	</ul>
{/snippet}

<PageHead title="Import and export" />

<div class="panel divide-y divide-border">
	<Section title="Export">
		<p class="mb-3">
			Every endpoint with its metadata, its check and its dependencies, and the
			running and upcoming freezes. The results of checks, the log, the agents and
			the people are not in it. The log says who exported.
		</p>
		<div class="flex flex-wrap items-center gap-2">
			<Button onclick={download} aria-disabled={isDownloading}>
				{isDownloading ? "Reading…" : "Download catalog JSON"}
			</Button>
			<CopyButton
				text={async () => readable(await api.get<CatalogDocument>("api/export"))}
				label="Copy"
				variant="outline"
				size="md"
				onError={noticeError}
			/>
		</div>
		<p class="mt-4">
			Snapshot for agents:
			<a href="api/snapshot.md" target="_blank" rel="noopener" class="underline">
				snapshot.md
			</a>
		</p>
	</Section>

	{#if isPerson}
		<Section title="Import">
			<form onsubmit={preview} aria-label="Import">
				<p class="mb-3">
					An import creates what is new and changes what differs. Nothing is
					ever deleted: what the document lacks stays as it is.
				</p>
				<!-- Read only meanwhile, because the answer is about the text that was sent. -->
				<FieldTextarea
					bind:value={text}
					class="mb-0"
					classInput="min-h-48 font-mono"
					label="Paste JSON, or choose a file"
					labelLeftBreakpoint={0}
					placeholder={'{ "rollcall": { "format": 1 }, "endpoints": [] }'}
					autocapitalize="none"
					spellcheck={false}
					readonly={busy !== null}
					useAutogrow={{ max: 480 }}
					useTrim={false}
				/>
				<input
					bind:this={fileInput}
					type="file"
					accept=".json,application/json"
					class="hidden"
					aria-label="File to import"
					onchange={readFile}
				/>
				<div class="mt-3 flex flex-wrap justify-between gap-2">
					<Button
						type="button"
						variant="outline"
						aria-disabled={busy !== null}
						onclick={() => busy === null && fileInput?.click()}
					>
						Choose a file
					</Button>
					<Button
						type="submit"
						disabled={text.trim() === ""}
						aria-disabled={busy !== null}
					>
						{busy === "preview" ? "Checking…" : "Preview"}
					</Button>
				</div>
			</form>

			<div
				bind:this={result}
				role="status"
				tabindex="-1"
				class="mt-4 flex flex-col gap-2"
				data-result
			>
				{#if shown && "error" in shown}
					<p class="text-destructive wrap-anywhere">{shown.error}</p>
				{:else if shown && shown.report.problems.length > 0}
					{@render problems(shown.report)}
				{:else if shown}
					{@render counts(shown.report)}
				{/if}
			</div>
			{#if applicable}
				<div class="mt-4 flex justify-end">
					<Button
						intent="primary"
						aria-disabled={busy !== null}
						onclick={apply}
					>
						{busy === "apply" ? "Applying…" : "Apply import"}
					</Button>
				</div>
			{/if}
		</Section>
	{/if}
</div>
