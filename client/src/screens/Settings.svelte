<!-- What a person sets for themselves, and not for the instance: one `Section` for each. -->
<script lang="ts">
	import { ColorSchemeSwitcher, FieldSelect } from "@marianmeres/stuic";
	import PageHead from "../components/PageHead.svelte";
	import Section from "../components/Section.svelte";
	import { noticeError } from "../lib/notices.ts";
	import { theme } from "../lib/theme.svelte.ts";
	import { themeLabel } from "../lib/themes.ts";

	const themes = $derived(
		theme.names.map((name) => ({ value: name, label: themeLabel(name) })),
	);

	function chooseTheme(name: string | number | undefined): void {
		if (name) theme.choose(String(name)).catch(noticeError);
	}
</script>

<PageHead title="Settings" />

<div class="panel divide-y divide-border">
	<Section title="Appearance">
		<!-- With the library's longer labels it takes two lines on a phone. -->
		<ColorSchemeSwitcher showLabels labels={{ light: "Light", dark: "Dark" }} />
		<p class="mt-2 text-muted-foreground">
			System follows what your device is set to. The choice is kept in this browser
			only.
		</p>
	</Section>

	<!-- Most instances have only one. -->
	{#if themes.length > 1}
		<Section title="Theme">
			<FieldSelect
				bind:value={() => theme.current, chooseTheme}
				class="mb-0 w-full sm:w-64"
				aria-label="Theme"
				options={themes}
			/>
			<p class="mt-2 text-muted-foreground">
				{themes[0]?.label} is what this instance comes with. The choice is kept in this
				browser only.
			</p>
		</Section>
	{/if}
</div>
