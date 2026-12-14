/**
 * Smart list & quote continuation for the plain composer textarea.
 * Semantics mirror Cindy `composerListContinuation` + `composerListTextarea`
 * (reimplemented natively): Shift+Enter continues or exits a list/quote
 * prefix, one Backspace at an empty prefix clears it wholesale, and fenced
 * code blocks are never disturbed.
 */

export interface ListPrefixMatch {
  prefixLength: number;
  nextPrefix: string;
}

export type ListContinuation =
  | { action: "continue"; insert: string }
  | { action: "exit" };

/** An edit the host can apply natively (preserving the undo stack) or fall
 *  back to assigning directly. `insertText` replaces `[rangeStart, rangeEnd)`. */
export interface TextareaListEdit {
  value: string;
  caret: number;
  rangeStart: number;
  rangeEnd: number;
  insertText: string;
}

const CHECKBOX_RE = /^(\s*)([-+*])(\s+)\[[ xX]\](\s+|$)/;
// `(?![\[\]])`-style guard via lookahead: a bare `[]` after the marker is
// literal text, not a list continuation trigger.
const BULLET_RE = /^(\s*)([-+*•])(\s+)(?!\[\])/;
// Fifteen digits is one past the widest prefix this can increment without
// losing integer precision; a produced 10-digit number must keep matching, or
// the chain would break the moment `999999999.` continued once.
const ORDERED_RE = /^(\s*)(\d{1,15})([.)])(\s+)/;
const ORDERED_CJK_RE = /^(\s*)(\d{1,15})(、)(\s*)/;
const QUOTE_RE = /^(\s*)(>)(\s+)/;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

/** The textarea normalizes every newline to `\n`; a model that still carries
 *  `\r\n` from a paste, a draft or a restored edit would desync every caret
 *  offset from the DOM, so edits are computed on the normalized value. */
export function normalizeComposerNewlines(value: string): string {
  return value.includes("\r") ? value.replace(/\r\n?/g, "\n") : value;
}

export function matchListPrefix(line: string): ListPrefixMatch | null {
  let m = line.match(CHECKBOX_RE);
  if (m) {
    return {
      prefixLength: m[0].length,
      nextPrefix: `${m[1]}${m[2]}${m[3]}[ ]${m[4] || " "}`,
    };
  }
  m = line.match(BULLET_RE);
  if (m) return { prefixLength: m[0].length, nextPrefix: m[0] };
  m = line.match(ORDERED_RE);
  if (m) {
    return {
      prefixLength: m[0].length,
      nextPrefix: `${m[1]}${Number(m[2]) + 1}${m[3]}${m[4]}`,
    };
  }
  m = line.match(ORDERED_CJK_RE);
  if (m) {
    return {
      prefixLength: m[0].length,
      nextPrefix: `${m[1]}${Number(m[2]) + 1}${m[3]}${m[4]}`,
    };
  }
  m = line.match(QUOTE_RE);
  if (m) return { prefixLength: m[0].length, nextPrefix: m[0] };
  return null;
}

function hasVisibleText(value: string): boolean {
  return /\S/.test(value);
}

export function computeListContinuation(
  lineBeforeCaret: string,
  lineAfterCaret = "",
): ListContinuation | null {
  const match = matchListPrefix(lineBeforeCaret);
  if (!match) return null;
  const rest = lineBeforeCaret.slice(match.prefixLength);
  if (!hasVisibleText(rest) && !hasVisibleText(lineAfterCaret)) return { action: "exit" };
  return { action: "continue", insert: match.nextPrefix };
}

/**
 * True when the caret sits inside a fenced code block: scan the lines
 * before the caret's line, pairing fences by character and requiring the
 * closing run to be at least as long as the opening one. CommonMark rules:
 * a closing fence may be followed only by whitespace (so an example line
 * like ```ts inside a block never closes it), and a backtick fence's info
 * string may not contain backticks (so inline ```code``` never opens one).
 */
export function isInsideFencedCodeBlock(value: string, caret: number): boolean {
  const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
  const before = value.slice(0, lineStart);
  let openChar: string | null = null;
  let openLen = 0;
  for (const line of before.split("\n")) {
    const fence = line.match(FENCE_RE);
    if (!fence) continue;
    const run = fence[1]!;
    const ch = run[0]!;
    const rest = line.slice(fence[0].length);
    if (openChar === null) {
      if (ch === "`" && rest.includes("`")) continue;
      openChar = ch;
      openLen = run.length;
    } else if (ch === openChar && run.length >= openLen && !/\S/.test(rest)) {
      openChar = null;
      openLen = 0;
    }
  }
  return openChar !== null;
}

function lineStartOffset(value: string, caret: number): number {
  return value.lastIndexOf("\n", caret - 1) + 1;
}

/** Shift+Enter: continue the list/quote prefix, or exit an empty item. */
export function computeTextareaListContinuation(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): TextareaListEdit | null {
  if (selectionStart !== selectionEnd) return null;
  const source = normalizeComposerNewlines(value);
  const caret = selectionStart;
  if (isInsideFencedCodeBlock(source, caret)) return null;
  const lineStart = lineStartOffset(source, caret);
  const lineBeforeCaret = source.slice(lineStart, caret);
  const lineEnd = source.indexOf("\n", caret);
  const lineAfterCaret = source.slice(caret, lineEnd === -1 ? source.length : lineEnd);

  const continuation = computeListContinuation(lineBeforeCaret, lineAfterCaret);
  if (!continuation) return null;

  if (continuation.action === "exit") {
    return {
      value: source.slice(0, lineStart) + source.slice(caret),
      caret: lineStart,
      rangeStart: lineStart,
      rangeEnd: caret,
      insertText: "",
    };
  }

  const insertText = `\n${continuation.insert}`;
  return {
    value: source.slice(0, caret) + insertText + source.slice(caret),
    caret: caret + insertText.length,
    rangeStart: caret,
    rangeEnd: caret,
    insertText,
  };
}

/** Backspace at the end of an empty list/quote item clears the whole prefix. */
export function computeTextareaListBackspace(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): TextareaListEdit | null {
  if (selectionStart !== selectionEnd) return null;
  const source = normalizeComposerNewlines(value);
  const caret = selectionStart;
  const nextChar = source[caret];
  if (nextChar !== undefined && nextChar !== "\n") return null;
  if (isInsideFencedCodeBlock(source, caret)) return null;
  const lineStart = lineStartOffset(source, caret);
  const line = source.slice(lineStart, caret);
  if (computeListContinuation(line)?.action !== "exit") return null;
  return {
    value: source.slice(0, lineStart) + source.slice(caret),
    caret: lineStart,
    rangeStart: lineStart,
    rangeEnd: caret,
    insertText: "",
  };
}
