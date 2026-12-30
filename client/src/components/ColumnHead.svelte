<!--
	The head of a column, which a tooltip explains. The line below it says so, where there is a
	pointer that can rest on it. "About this page" has the same, for everybody else.
-->
<script lang="ts">
	import { explainTopic } from "../lib/explain.ts";
	import type { TopicName } from "../lib/help.ts";

	interface Props {
		label: string;
		topic: TopicName;
	}

	let { label, topic }: Props = $props();
</script>

<span
	class="decoration-muted-foreground decoration-dotted underline-offset-4 pointer-fine:cursor-help pointer-fine:underline"
	{@attach explainTopic(topic)}
>
	{label}
</span>
