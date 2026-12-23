import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { renderMarkdown } from "../client/src/lib/markdown.ts";

/** What the renderer may write, whatever the source is. */
const TAGS =
	/^<(?:\/?(?:a|blockquote|br|code|del|em|h[1-6]|hr|input|li|ol|p|pre|strong|table|tbody|td|th|thead|tr|ul))\b/;
const ATTRIBUTES: Record<string, RegExp> = {
	href: /^(?:https?:\/\/|mailto:)/i,
	target: /^_blank$/,
	rel: /^noopener$/,
	title: /^/,
	class: /^language-/,
	align: /^(?:left|center|right)$/,
	start: /^\d+$/,
	checked: /^$/,
	disabled: /^$/,
	type: /^checkbox$/,
};

/** Fails when a browser would find anything in it that is not on the two lists. */
function assertHarmless(html: string): void {
	const tags = html.match(/<[^>]*>?/g) ?? [];
	for (const tag of tags) {
		assert.match(tag, TAGS, html);
		assert.match(tag, /^<\/?[a-z][a-z1-6]*(?: [a-z]+="[^"<>]*")*>$/, html);
		for (const [, name = "", value = ""] of tag.matchAll(/ ([a-z]+)="([^"]*)"/g)) {
			assert.ok(Object.hasOwn(ATTRIBUTES, name), `${name} in ${html}`);
			assert.match(value, ATTRIBUTES[name] as RegExp, html);
		}
	}
}

/** What a person reads: without the tags, and with the references resolved. */
function textOf(html: string): string {
	const names: Record<string, string> = { lt: "<", gt: ">", quot: '"', amp: "&" };
	return html
		.replace(/<[^>]*>/g, "")
		.replace(/&(?:#(\d+)|(\w+));/g, (all, code, name) =>
			code ? String.fromCharCode(Number(code)) : (names[name] ?? all),
		)
		.trim();
}

const link = (href: string, text: string) =>
	`<a href="${href}" target="_blank" rel="noopener">${text}</a>`;

describe("what is harmful comes out harmless", () => {
	test("HTML is shown as it is written", () => {
		for (const source of [
			"<script>alert(1)</script>",
			'<img src="x" onerror="alert(1)">',
			'<div onclick="a_b_c">\n  text\n</div>',
			"<!-- a comment -->",
			"Press <kbd>Enter</kbd> twice",
			'Read <a href="https://acme.example">this</a>',
			"A <b title='&amp;'>bold</b> word",
			"<iframe src=//evil.example>",
			"<svg/onload=alert(1)>",
		]) {
			const html = renderMarkdown(source);
			assertHarmless(html);
			assert.equal(textOf(html), source);
		}
	});

	test("text after a tag that opens a raw block is still text", () => {
		// the library hands on what follows these as it is
		for (const tag of ["script", "pre", "style", "code", "kbd"]) {
			const source = `Then <${tag}><img src=x onerror=alert(1) `;
			const html = renderMarkdown(source);
			assertHarmless(html);
			assert.equal(textOf(html), source.trim());
		}
	});

	test("a link that leads elsewhere than to a page or to a mail is only its text", () => {
		for (const address of [
			"javascript:alert(1)",
			"JavaScript:alert(1)",
			"javascript&#58;alert(1)",
			"javascript&colon;alert(1)",
			"&#106;avascript:alert(1)",
			"<\tjavascript:alert(1)>",
			"data:text/html,x",
			"data:text/html;base64,PHNjcmlwdD4=",
			"vbscript:x",
			"file:///etc/passwd",
			"//evil.example",
			"./runbook",
			"#/log",
		]) {
			assert.equal(renderMarkdown(`[here](${address})`), "<p>here</p>\n", address);
			assert.equal(
				renderMarkdown(`[here]\n\n[here]: ${address}`),
				"<p>here</p>\n",
				address,
			);
			assert.equal(renderMarkdown(`![here](${address})`), "<p>here</p>\n", address);
		}
		assert.equal(
			renderMarkdown("<javascript:alert(1)>"),
			"<p>javascript:alert(1)</p>\n",
		);
	});

	test("HTML in the title or the address of a link is text", () => {
		for (const source of [
			'[a](https://acme.example "<img src=x onerror=alert(1)>")',
			`[a](https://acme.example '"><script>alert(1)</script>')`,
			`[a](https://acme.example '" onmouseover="alert(1)')`,
			'[a](https://acme.example/"><script>alert(1)</script>)',
			'[a](https://acme.example/"onmouseover="alert(1))',
			'![a](https://acme.example/a.png "\'><img src=x onerror=alert(1)>")',
		]) {
			const html = renderMarkdown(source);
			assert.match(html, /^<p><a href="https:\/\/acme\.example/, source);
			assertHarmless(html);
			assert.equal(textOf(html), "a", source);
		}
	});

	test("so is HTML in a label, in code and in the name of a language", () => {
		for (const source of [
			"[<img src=x onerror=alert(1)>](https://acme.example)",
			"![<img src=x onerror=alert(1)>](https://acme.example/a.png)",
			"`<script>alert(1)</script>`",
			'```"><script>\n<script>alert(1)</script>\n```',
			"    <script>alert(1)</script>",
			"# <script>alert(1)</script>",
			"- <script>alert(1)</script>",
			"> <script>alert(1)</script>",
			"| <b>a</b> |\n| --- |\n| <script>alert(1)</script> |",
			"\\<script>alert(1)\\</script>",
			"&lt;script&gt;alert(1)&lt;/script&gt;",
			"&#60;script&#62;alert(1)&#60;/script&#62;",
		]) {
			assertHarmless(renderMarkdown(source));
		}
	});
});

describe("what is written in markdown is rendered", () => {
	test("headings, paragraphs and emphasis", () => {
		assert.equal(
			renderMarkdown("## Deploy\n\nNot **now**, _later_.\n\n### By hand"),
			"<h2>Deploy</h2>\n<p>Not <strong>now</strong>, <em>later</em>.</p>\n<h3>By hand</h3>\n",
		);
	});

	test("lists, also one to tick off", () => {
		assert.equal(
			renderMarkdown("1. build\n2. ship\n\n- [x] told\n- [ ] stopped"),
			"<ol>\n<li>build</li>\n<li>ship</li>\n</ol>\n" +
				'<ul>\n<li><input checked="" disabled="" type="checkbox"> told</li>\n' +
				'<li><input disabled="" type="checkbox"> stopped</li>\n</ul>\n',
		);
	});

	test("code, in a line and in a block", () => {
		assert.equal(
			renderMarkdown('Run `a && b`:\n\n```sh\necho "<x>" > y\n```'),
			"<p>Run <code>a &amp;&amp; b</code>:</p>\n" +
				'<pre><code class="language-sh">echo &quot;&lt;x&gt;&quot; &gt; y\n</code></pre>\n',
		);
	});

	test("tables", () => {
		assertHarmless(renderMarkdown("| a | b |\n| :-- | --: |\n| 1 | 2 |"));
		assert.match(
			renderMarkdown("| a |\n| --- |\n| 1 |"),
			/^<table>.*<th>a<\/th>.*<td>1<\/td>/s,
		);
	});

	test("links open in a tab of their own", () => {
		assert.equal(
			renderMarkdown("The [runbook](https://docs.acme.example/a?b=1&c=2)."),
			`<p>The ${link("https://docs.acme.example/a?b=1&#38;c=2", "runbook")}.</p>\n`,
		);
		assert.equal(
			renderMarkdown("[mail](mailto:ops@acme.example)"),
			`<p>${link("mailto:ops@acme.example", "mail")}</p>\n`,
		);
		assert.equal(
			renderMarkdown('[a](http://acme.example "The \\"old\\" one")'),
			'<p><a href="http://acme.example" title="The &#34;old&#34; one" ' +
				'target="_blank" rel="noopener">a</a></p>\n',
		);
		// an address with a reference in it, as it is copied from HTML
		assert.equal(
			renderMarkdown("[a](https://acme.example/?b=1&amp;c=2)"),
			`<p>${link("https://acme.example/?b=1&amp;c=2", "a")}</p>\n`,
		);
	});

	test("a bare address is a link", () => {
		assert.equal(
			renderMarkdown("See https://acme.example/x."),
			`<p>See ${link("https://acme.example/x", "https://acme.example/x")}.</p>\n`,
		);
		assert.equal(
			renderMarkdown("Ask ops@acme.example"),
			`<p>Ask ${link("mailto:ops@acme.example", "ops@acme.example")}</p>\n`,
		);
	});

	test("an image is a link to it", () => {
		const address = "https://acme.example/map.png";
		assert.equal(
			renderMarkdown(`![The **map**](${address})`),
			`<p>${link(address, "The map")}</p>\n`,
		);
		assert.equal(
			renderMarkdown(`![](${address})`),
			`<p>${link(address, address)}</p>\n`,
		);
	});

	test("an image in a link is the text of the link", () => {
		assert.equal(
			renderMarkdown(
				"[**![build](https://ci.example/a.svg)**](https://ci.example)",
			),
			`<p>${link("https://ci.example", "<strong>build</strong>")}</p>\n`,
		);
	});

	test("nothing is nothing", () => {
		assert.equal(renderMarkdown(""), "");
	});
});
