/**
 * Notes as they are shown. They are written in markdown, by anybody who may write, so what
 * comes out of here is safe to put into the page: `{@html renderMarkdown(notes)}`.
 *
 * @module
 */

import { Marked, Renderer, type Tokens } from "marked";

/** Where a link may lead. An address of any other form, a relative one too, is no link. */
const ADDRESS = /^(?:https?:\/\/|mailto:)/i;

/** The links in what the renderer below made. There, a `>` in an attribute is escaped. */
const ANCHORS = /<\/?a\b[^>]*>/g;

/**
 * The library sanitises nothing. Its own output is safe but for HTML in the source, which it
 * hands through, and for the addresses of links and images.
 */
class SafeRenderer extends Renderer {
	/** HTML is shown as it is written. */
	override html({ text, block }: Tokens.HTML | Tokens.Tag): string {
		const shown = text.replace(/[&<>"']/g, toReference);
		return block ? `<p>${shown}</p>\n` : shown;
	}

	/** After a tag such as `<script>` the library takes the text for HTML too. */
	override text(token: Tokens.Text | Tokens.Escape): string {
		return super.text({ ...token, escaped: false } as Tokens.Text);
	}

	override link({ href, title, tokens }: Tokens.Link): string {
		const label = this.parser.parseInline(tokens);
		if (!ADDRESS.test(href)) return label;
		const tooltip = title ? ` title="${escapeValue(title)}"` : "";
		// a link holds no other, and an image in it would be one
		const text = label.replace(ANCHORS, "");
		return `<a href="${escapeValue(href)}"${tooltip} target="_blank" rel="noopener">${text}</a>`;
	}

	/** A link to it, because the page shows nothing from elsewhere. */
	override image({ raw, href, title, tokens }: Tokens.Image): string {
		const text = this.parser.parseInline(tokens, this.parser.textRenderer) || href;
		const label: Tokens.Text = { type: "text", raw: text, text };
		return this.link({ type: "link", raw, href, title, text, tokens: [label] });
	}
}

const marked = new Marked().setOptions({ renderer: new SafeRenderer() });

/** @returns HTML in which the only links are to `http`, `https` and `mailto` addresses. */
export function renderMarkdown(source: string): string {
	return marked.parse(source, { async: false });
}

/** For an attribute. A character reference, such as `&amp;`, is one in markdown too. */
function escapeValue(text: string): string {
	return text.replace(/[<>"']|&(?!#?\w+;)/g, toReference);
}

function toReference(char: string): string {
	return `&#${char.charCodeAt(0)};`;
}
