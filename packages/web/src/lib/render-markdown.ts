import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import DOMPurify from "dompurify";
import remend from "remend";
import { normalizeMarkdownTables } from "./normalize-markdown";
import { encodeMermaidSource } from "./mermaid-source";

// Single shared parser. html:false escapes any raw HTML in the markdown source,
// so agent output cannot inject markup; DOMPurify is a second, defense-in-depth pass
// over the rendered HTML.
const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
});

// Wrap tables in a horizontally scrollable container so a wide table scrolls within the
// message instead of overflowing the viewport — without display:block on the <table>,
// which would collapse its column layout into a stacked single column.
md.renderer.rules.table_open = () => '<div class="md-table-wrap"><table>';
md.renderer.rules.table_close = () => "</table></div>";

// Intercept ```mermaid fences: emit a placeholder carrying the diagram source as
// attribute-safe base64. render-mermaid hydrates it into SVG after the HTML is mounted.
// The escaped <code> is the fallback shown before hydration, while streaming, and on
// render error. Every other fence is wrapped in a code-block shell with a quiet header.
const defaultFence =
  md.renderer.rules.fence ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

/** The first info word, lower-cased: authors already write `ts` / `bash` / `json`. */
function fenceLanguage(info: string): string {
  return info.trim().split(/\s+/g)[0]?.toLowerCase() ?? "";
}

type DiffLineKind = "add" | "del" | "hunk" | "file" | "ctx";

/**
 * Classify one line of a ```diff / ```patch fence. `+++` / `---` / `diff --git`
 * are file headers even though they start with a change symbol, and a `@@` range
 * is metadata rather than a change, so neither takes the add/del colours.
 */
const DIFF_HUNK_RE = /^@@\s.*\s@@/;

function classifyDiffLine(line: string): DiffLineKind {
  if (DIFF_HUNK_RE.test(line)) return "hunk";
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")) return "file";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

/**
 * Render a diff fence as classified rows. Each row keeps its original text, so
 * the `<pre>` textContent is still the raw diff and Copy hands over exactly what
 * the author wrote.
 */
function renderDiffFence(content: string, langName: string): string {
  const body = content.endsWith("\n") ? content.slice(0, -1) : content;
  const rows = body === ""
    ? []
    : body.split("\n").map((line) => {
      const kind = classifyDiffLine(line);
      return `<span class="md-diff-line md-diff-${kind}">${md.utils.escapeHtml(line)}</span>`;
    });
  return `<pre class="md-diff"><code class="language-${md.utils.escapeHtml(langName)}">${rows.join("\n")}</code></pre>`;
}

/**
 * Quiet header above a fenced block: the language on the left, one copy button on
 * the right. The button stays `hidden` until a host that owns the click handler
 * reveals it, so a surface rendering this HTML without one (the SDK element)
 * never shows a control that does nothing.
 */
function renderCodeBlockHead(langName: string): string {
  const label = langName ? `<span class="md-code-lang">${md.utils.escapeHtml(langName)}</span>` : "";
  return `<div class="md-code-head">${label}<button type="button" class="md-code-copy" data-md-copy hidden></button></div>`;
}

md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  const langName = fenceLanguage(token.info);
  if (langName === "mermaid") {
    const encoded = encodeMermaidSource(token.content);
    const fallback = md.utils.escapeHtml(token.content);
    return `<pre class="mermaid-block" data-mermaid="${encoded}"><code>${fallback}</code></pre>`;
  }
  const body = langName === "diff" || langName === "patch"
    ? renderDiffFence(token.content, langName)
    : defaultFence(tokens, idx, options, env, self);
  return `<div class="md-code-block">${renderCodeBlockHead(langName)}${body}</div>`;
};

// Force every surviving link to open safely in a new tab. Registered once at module
// load; DOMPurify is a singleton and this app only sanitizes through this module.
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.nodeName === "A" && node.hasAttribute("href")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer nofollow");
  }
});

export interface RenderMarkdownOptions {
  /**
   * When true the source is run through `remend` first, which auto-closes
   * unterminated markdown (a half-typed `**bold`, an open code fence, a partial
   * link) so mid-stream frames render cleanly instead of swallowing the rest of
   * the message. Use for live streaming buffers; leave false for finalized text.
   */
  streaming?: boolean;
}

/** Apply the exact source preprocessing used before every markdown-it render. */
export function preprocessMarkdownSource(
  text: string,
  options: RenderMarkdownOptions = {},
): string {
  const healed = options.streaming ? remend(text) : text;
  return normalizeMarkdownTables(healed);
}

/** Parse one inline Markdown stream with the same parser and document env as full rendering. */
export function parseMarkdownInline(
  source: string,
  env: Record<string, unknown> = {},
): Token[] {
  const inline = md.parseInline(source, env).find((token) => token.type === "inline");
  return inline?.children ?? [];
}

/** Render a token fragment as one paragraph through the shared sanitizer. */
export function renderMarkdownInlineFragment(
  tokens: Token[],
  env: Record<string, unknown> = {},
): string {
  const inner = md.renderer.renderInline(tokens, md.options, env);
  return DOMPurify.sanitize(`<p>${inner}</p>`);
}

/**
 * Plaintext projection of already-parsed Markdown tokens: the single Copy
 * contract for every layout node. Text and inline code contribute their
 * visible content, fenced/indented code contributes its source, images
 * contribute their alt text (falling back to the URL when alt is empty, so a
 * visible image never copies as nothing), links contribute their label (never
 * the destination), and soft/hard breaks become newlines. Table cells are
 * separated by spaces and rows by newlines; paragraphs and headings are
 * separated by blank lines. Block containers contribute their inline
 * children; everything else — emphasis/link delimiters, fences metadata,
 * thematic breaks — contributes nothing. Reference definitions are invisible
 * by construction: md.parse drops them from the token stream, so they can
 * never leak into the clipboard.
 */
export function markdownTokensToPlainText(tokens: readonly Token[]): string {
  const parts: string[] = [];
  const visit = (token: Token): void => {
    switch (token.type) {
      case "text":
      case "code_inline":
        parts.push(token.content);
        return;
      case "softbreak":
      case "hardbreak":
        parts.push("\n");
        return;
      case "image": {
        const alt = token.children?.map((child) => child.content).join("") ?? token.content;
        parts.push(alt || token.attrs?.find(([name]) => name === "src")?.[1] || "");
        return;
      }
      case "fence":
      case "code_block":
      case "html_block":
        parts.push(token.content);
        return;
      case "th_close":
      case "td_close":
        parts.push(" ");
        return;
      case "tr_close":
        // Drop only the synthetic separator the cell close just added, so a
        // table row ends cleanly without touching real trailing spaces inside
        // fenced/indented code content elsewhere in the parts.
        if (parts[parts.length - 1] === " ") parts[parts.length - 1] = "\n";
        else parts.push("\n");
        return;
      case "paragraph_close":
      case "heading_close":
        parts.push("\n\n");
        return;
      default:
        if (token.children) {
          for (const child of token.children) visit(child);
        }
    }
  };
  for (const token of tokens) visit(token);
  return parts.join("");
}

/**
 * Plaintext projection of a Markdown source string through the exact
 * preprocessing used for rendering, so Copy always describes what the healed
 * HTML shows rather than the raw pre-heal source. The env is shallow-copied
 * so document reference definitions resolve exactly as in the display parse.
 */
export function markdownSourceToPlainText(
  text: string,
  options: RenderMarkdownOptions = {},
  env: Record<string, unknown> = {},
): string {
  const source = preprocessMarkdownSource(text, options);
  if (!source.trim()) return "";
  return markdownTokensToPlainText(md.parse(source, { ...env }));
}

export interface TopLevelBlockInfo {
  type: string;
  startOffset: number;
  endOffset: number;
  source: string;
  inlineSource: string | null;
  /**
   * Raw-narrative offset where `inlineSource` begins, or null when it cannot be
   * proven. markdown-it derives paragraph inline content via `asciiTrim` (plus
   * at most an indent-strip on continuation lines), so `inlineSource` is NOT in
   * general a view of `source` at a raw offset. Marker planning must only use
   * this proven projection; anything else stays atomic.
   */
  inlineStartOffset: number | null;
  tokens: Token[];
}

export interface MarkdownDocumentAnalysis {
  boundaries: number[];
  blocks: TopLevelBlockInfo[];
  env: Record<string, unknown>;
}

/**
 * Prove the raw-narrative projection of a top-level paragraph's inline content.
 * markdown-it builds paragraph inline content with `getLines(...)` (which strips
 * at most the block indent, never content) followed by a leading/trailing ASCII
 * trim, so the proof is exact: find the largest leading run and smallest trailing
 * run of ASCII-trimmable characters whose removal reproduces `inlineSource`, then
 * verify the middle slice byte-for-byte. Returns the raw start offset of the
 * inline content, or null when no such projection exists (indented-code-looking
 * blocks, list/quote/heading wrappers, tabs expanded by getLines, ...). Callers
 * must treat null as "marker path unprovable, stay atomic".
 */
export function locateInlineProjection(
  source: string,
  startOffset: number,
  inlineSource: string,
): number | null {
  if (inlineSource.length === 0) return null;
  // markdown-it trims only ASCII space/tab/LF/CR at block edges; anything else
  // (unicode spaces, content) must match byte-for-byte below.
  let leading = 0;
  while (leading < source.length) {
    const code = source.charCodeAt(leading)!;
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) break;
    leading += 1;
  }
  let trailing = 0;
  while (trailing < source.length - leading) {
    const code = source.charCodeAt(source.length - 1 - trailing)!;
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) break;
    trailing += 1;
  }
  const candidate = source.slice(leading, source.length - trailing);
  if (candidate !== inlineSource) return null;
  return startOffset + leading;
}

/** Parse a Markdown document once and retain all top-level block ranges plus the
 * document env populated by markdown-it (notably reference link definitions).
 * Gaps between blocks stay attached to the preceding boundary, so activity after
 * "\n\n" lands before the next block.
 */
export function analyzeMarkdownDocument(
  text: string,
  env: Record<string, unknown> = {},
): MarkdownDocumentAnalysis {
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") lineStarts.push(i + 1);
  }

  const tokens = md.parse(text, env);
  const topLevelEntries = tokens
    .map((token, tokenIndex) => ({ token, tokenIndex }))
    .filter(({ token }) => token.level === 0 && token.map !== null)
    .filter(({ token }, index, all) =>
      index === 0
      || token.map![0] !== all[index - 1]!.token.map![0]
      || token.map![1] !== all[index - 1]!.token.map![1],
    );
  const blocks = topLevelEntries.map(({ token, tokenIndex }, index): TopLevelBlockInfo => {
    const startOffset = lineStarts[token.map![0]] ?? 0;
    const endOffset = lineStarts[token.map![1]] ?? text.length;
    const blockSource = text.slice(startOffset, endOffset);
    const blockTokens = tokens.slice(
      tokenIndex,
      topLevelEntries[index + 1]?.tokenIndex ?? tokens.length,
    );
    const inlineSource = blockTokens.find((blockToken) => blockToken.type === "inline")?.content ?? null;
    const inlineStartOffset = token.type === "paragraph_open" && inlineSource !== null
      ? locateInlineProjection(blockSource, startOffset, inlineSource)
      : null;
    return {
      type: token.type,
      startOffset,
      endOffset,
      source: blockSource,
      inlineSource,
      inlineStartOffset,
      tokens: blockTokens,
    };
  });
  const boundaries = blocks.length === 0 ? [text.length] : blocks.map((_, index) => {
    const nextStartLine = topLevelEntries[index + 1]?.token.map![0];
    return nextStartLine === undefined
      ? text.length
      : (lineStarts[nextStartLine] ?? text.length);
  });

  return { boundaries, blocks, env };
}

/** Render already-parsed block tokens in their original document environment. */
export function renderMarkdownTokens(
  tokens: Token[],
  env: Record<string, unknown> = {},
): string {
  return DOMPurify.sanitize(md.renderer.render(tokens, md.options, env));
}

/** Render markdown to sanitized, XSS-safe HTML. */
export function renderMarkdown(text: string, options: RenderMarkdownOptions = {}): string {
  return renderMarkdownWithEnv(text, options, {});
}

/**
 * Render markdown reusing a previously parsed document env, so reference-style
 * links keep resolving even when preprocessing rewrites the block source and
 * forces a standalone reparse. The env is shallow-copied: definitions already
 * collected by the full document parse win over anything the reparse sees.
 */
export function renderMarkdownWithEnv(
  text: string,
  options: RenderMarkdownOptions = {},
  env: Record<string, unknown> = {},
): string {
  const source = preprocessMarkdownSource(text, options);
  const rawHtml = md.render(source, { ...env });
  return DOMPurify.sanitize(rawHtml);
}
