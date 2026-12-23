<!-- The search over any screen: the button in the header, and the dialog that it opens. -->
<script lang="ts">
	import {
		Button,
		CommandMenu,
		type CommandMenuGetOptionsContext,
		iconSearch,
		isMac,
		KbdShortcut,
	} from "@marianmeres/stuic";
	import { tick } from "svelte";
	import { api } from "../lib/api.ts";
	import { noticeError, notices } from "../lib/notices.ts";
	import { optionsOf, type SearchOption } from "../lib/search-options.ts";
	import type { SearchResult } from "../lib/types.ts";

	let menu: CommandMenu | undefined = $state();
	let input: HTMLInputElement | undefined = $state();
	/** Counted up to have an empty dialog again: the library's keeps the text and the list. */
	let opened = $state(0);

	/** What is listed, and the text that found it. `null` before the first answer. */
	let listed: { text: string; options: SearchOption[] } | null = null;
	/** The text with which Enter was pressed before its answer was here. */
	let awaited: string | null = null;

	/** @param opener gets the focus back. */
	async function open(opener: Element | null): Promise<void> {
		listed = null;
		awaited = null;
		opened += 1;
		await tick();
		menu?.open(opener instanceof HTMLElement ? opener : null);
	}

	/** The only key of the app that is not a usual one. */
	function onShortcut(event: KeyboardEvent): void {
		// picking a suggestion of a field sends the event without a key
		const isShortcut =
			event.key?.toLowerCase() === "k" &&
			event.metaKey !== event.ctrlKey &&
			!event.shiftKey &&
			!event.altKey;
		if (!isShortcut) return;
		// a browser has a use of its own for it
		event.preventDefault();
		// Not over a dialog: a hit leads to another screen, and what is typed there is lost.
		// A closed one is not in the page, and one without `open` is just being opened.
		if (document.querySelector("dialog")) return;
		void open(document.activeElement);
	}

	async function find(
		text: string,
		_current: unknown,
		{ signal }: CommandMenuGetOptionsContext,
	): Promise<SearchOption[]> {
		try {
			const query = new URLSearchParams({ q: text });
			const answer = await api.get<SearchResult>(`api/search?${query}`, { signal });
			if (signal.aborted) return [];
			const options = optionsOf(answer);
			listed = { text, options };
			// without the field it was closed meanwhile
			if (options[0] && awaited === text && input) leaveTo(options[0]);
			return options;
		} catch (e) {
			if (!signal.aborted) {
				listed = null;
				noticeError(e);
			}
			return [];
		}
	}

	/**
	 * Enter in the field opens the first hit. The library opens only what was reached with the
	 * arrows, and otherwise says that something has to be selected.
	 */
	function onEnter(event: KeyboardEvent): void {
		if (event.key !== "Enter" || event.isComposing || event.target !== input) return;
		if (input.hasAttribute("aria-activedescendant")) return;
		const text = input.value;
		const isListed = listed?.text === text;
		const first = isListed ? listed?.options[0] : undefined;
		// the library says that nothing is found
		if (isListed && !first) return;
		event.preventDefault();
		event.stopPropagation();
		if (first) leaveTo(first);
		else awaited = text;
	}

	function leaveTo({ href }: SearchOption): void {
		menu?.close();
		location.hash = href;
	}
</script>

<svelte:window onkeydown={onShortcut} />

<Button
	variant="ghost"
	size="sm"
	class="max-md:px-2"
	aria-label="Search"
	aria-keyshortcuts="Meta+K Control+K"
	onclick={(event) => open(event.currentTarget)}
>
	{@html iconSearch({ size: 20 })}
	<!-- A phone has no room for the word, and no such keys. -->
	<span class="max-md:hidden">Search</span>
	{#await isMac() then mac}
		<KbdShortcut metas={[mac ? "cmd" : "ctrl"]} keys="K" class="max-md:hidden" />
	{/await}
</Button>

<!-- The browser can close a dialog by itself, as with the way back on a phone, and the library
     does not hear of it. -->
<div
	role="presentation"
	class="contents"
	onkeydowncapture={onEnter}
	oninputcapture={() => (awaited = null)}
	onclosecapture={() => menu?.close()}
>
	{#key opened}
		<CommandMenu
			bind:this={menu}
			bind:input
			bind:value={
				() => null as SearchOption | null, (option) => option && leaveTo(option)
			}
			getOptions={find}
			renderOptionLabel={({ label }) => label}
			sortOptions={false}
			searchPlaceholder="Search"
			notifications={notices}
			classOption="wrap-anywhere"
		/>
	{/key}
</div>
