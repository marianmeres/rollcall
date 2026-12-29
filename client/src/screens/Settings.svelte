<!-- What a person sets for themselves, and not for the instance: one `Section` for each. -->
<script lang="ts">
	import { ColorSchemeSwitcher, H } from "@marianmeres/stuic";
	import Section from "../components/Section.svelte";
</script>

<H level={1} class="mb-4">Settings</H>

<Section title="Appearance">
	<!-- With the library's longer labels it takes two lines on a phone. -->
	<ColorSchemeSwitcher showLabels labels={{ light: "Light", dark: "Dark" }} />
	<p class="mt-2 text-muted-foreground">
		System follows what your device is set to. The choice is kept in this browser
		only.
	</p>
</Section>
