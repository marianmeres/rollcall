<!-- A text that is written in markdown, such as the notes. -->
<script lang="ts">
	import { renderMarkdown } from "../lib/markdown.ts";

	interface Props {
		source: string;
	}

	let { source }: Props = $props();
</script>

<div class="markdown">{@html renderMarkdown(source)}</div>

<style>
	/* The elements have no classes, and Tailwind takes the browser's own styles from them.
	   The variables of Tailwind are not for here: it writes only those that it sees in use. */
	.markdown {
		overflow-wrap: anywhere;

		:global {
			> * + * {
				margin-top: 0.75rem;
			}
			:is(h1, h2, h3, h4, h5, h6) {
				font-weight: 600;
			}
			> * + :is(h1, h2, h3, h4, h5, h6) {
				margin-top: 1.5rem;
			}
			h1 {
				font-size: 1.25rem;
			}
			h2 {
				font-size: 1.125rem;
			}
			a {
				text-decoration: underline;
			}
			:is(ul, ol) {
				padding-left: 1.5rem;
			}
			ul {
				list-style: disc;
			}
			ol {
				list-style: decimal;
			}
			li:has(> input) {
				list-style: none;
			}
			blockquote {
				border-left: 3px solid var(--stuic-color-border);
				padding-left: 0.75rem;
			}
			:is(code, pre) {
				border-radius: 0.25rem;
				background: var(--stuic-color-muted);
				font-size: 0.875rem;
			}
			code {
				padding: 0.125rem 0.25rem;
			}
			/* what is wider than the page scrolls by itself */
			:is(pre, table) {
				display: block;
				max-width: 100%;
				overflow-x: auto;
			}
			pre {
				padding: 0.75rem;
				overflow-wrap: normal;
			}
			pre code {
				padding: 0;
			}
			:is(th, td) {
				border: 1px solid var(--stuic-color-border);
				padding: 0.25rem 0.5rem;
				overflow-wrap: normal;
			}
			hr {
				border-color: var(--stuic-color-border);
			}
		}
	}
</style>
