import { isInsideFencedCodeBlock, type TextareaListEdit } from "./composer-list";

/**
 * Accept only a single bare http(s) URL: trimmed, no whitespace anywhere
 * (sentences and multiline pastes are not links), parseable by `new URL`,
 * with a non-empty hostname. Everything else — `javascript:`, `data:`,
 * `file:`, plain prose — is rejected so a paste can never smuggle a
 * dangerous scheme into a Markdown link.
 */
export function parseHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  return trimmed;
}

function escapeLinkLabel(label: string): string {
  // Backslashes first: a trailing backslash would otherwise escape the
  // closing bracket itself. Brackets second keeps mid-text backslashes
  // literal under CommonMark too.
  return label.replace(/\\/g, "\\\\").replace(/([\[\]])/g, "\\$1");
}

function encodeLinkUrl(url: string): string {
  return url.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/</g, "%3C").replace(/>/g, "%3E");
}

/**
 * Pasting a URL onto a non-empty selection turns the selection into a
 * Markdown link (`[label](url)`), like GitHub/Linear/Notion. Returns null
 * (native paste proceeds) for every case where wrapping would be wrong:
 * empty/cross-line/whitespace-only selections, a selection that is already
 * a URL (replace, don't nest), existing Markdown link syntax, inline code
 * or fenced code blocks, and a leading slash command. Surrounding spaces
 * of the selection stay outside the link; brackets in the label are
 * escaped and parentheses/angle brackets in the URL are percent-encoded
 * so the generated link cannot break its own structure.
 */
export function computePasteUrlLinkEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  pastedText: string,
): TextareaListEdit | null {
  if (!Number.isInteger(selectionStart) || !Number.isInteger(selectionEnd)) return null;
  if (selectionStart < 0 || selectionEnd > value.length || selectionStart >= selectionEnd) return null;
  const url = parseHttpUrl(pastedText);
  if (!url) return null;
  if (isInsideFencedCodeBlock(value, selectionStart)) return null;

  const selected = value.slice(selectionStart, selectionEnd);
  if (!selected.trim() || selected.includes("\n") || selected.includes("\r")) return null;
  if (parseHttpUrl(selected) !== null) return null;
  if (selected.includes("](")) return null;
  // Selecting inside an existing [label](url) must not nest a second link:
  // a `](` right after the selection or a `[` right before it means the
  // selection already belongs to link syntax.
  if (value.startsWith("](", selectionEnd)) return null;
  if (value[selectionStart - 1] === "[") return null;
  if (value.slice(selectionStart).startsWith("/") && selectionStart === 0) return null;
  // Inline code: an odd number of backticks earlier on the same line means
  // the selection sits inside a `...` span.
  const lineStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
  const backticksBefore = (value.slice(lineStart, selectionStart).match(/`/g) ?? []).length;
  if (backticksBefore % 2 === 1) return null;

  const leading = selected.match(/^\s*/)?.[0] ?? "";
  const trailing = selected.match(/\s*$/)?.[0] ?? "";
  const label = selected.slice(leading.length, selected.length - trailing.length);
  if (!label.trim()) return null;
  const link = `[${escapeLinkLabel(label)}](${encodeLinkUrl(url)})`;
  const insertText = `${leading}${link}${trailing}`;
  const nextValue = value.slice(0, selectionStart) + insertText + value.slice(selectionEnd);
  return {
    value: nextValue,
    caret: selectionStart + leading.length + link.length,
    rangeStart: selectionStart,
    rangeEnd: selectionEnd,
    insertText,
  };
}
