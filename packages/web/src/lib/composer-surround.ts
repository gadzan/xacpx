import { isInsideFencedCodeBlock } from "./composer-list";

/**
 * A surround edit replaces `[rangeStart, rangeEnd)` with `insertText` and
 * then re-selects `[selectionStart, selectionEnd)` in the new value, so
 * the wrapped inner text stays selected (VS Code / GitHub behaviour) and
 * the user can immediately confirm, extend, or unwrap it.
 */
export interface TextareaSurroundEdit {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  rangeStart: number;
  rangeEnd: number;
  insertText: string;
}

const PAIRS: Record<string, readonly [string, string]> = {
  "(": ["(", ")"],
  "[": ["[", "]"],
  "{": ["{", "}"],
  '"': ['"', '"'],
};

function validRange(value: string, selectionStart: number, selectionEnd: number): boolean {
  return Number.isInteger(selectionStart)
    && Number.isInteger(selectionEnd)
    && selectionStart >= 0
    && selectionStart < selectionEnd
    && selectionEnd <= value.length;
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return longest;
}

function buildEdit(
  value: string,
  rangeStart: number,
  rangeEnd: number,
  insertText: string,
  selectionStart: number,
  selectionEnd: number,
): TextareaSurroundEdit {
  return {
    value: value.slice(0, rangeStart) + insertText + value.slice(rangeEnd),
    selectionStart,
    selectionEnd,
    rangeStart,
    rangeEnd,
    insertText,
  };
}

/** Wrap a single-line selection in inline code, escalating the fence runs
 *  per CommonMark so embedded backticks cannot break the span open. */
function inlineCodeWrap(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  selected: string,
): TextareaSurroundEdit {
  const run = "`".repeat(longestBacktickRun(selected) + 1);
  const needsSpace = selected.startsWith("`") || selected.endsWith("`");
  const inner = needsSpace ? ` ${selected} ` : selected;
  const insertText = `${run}${inner}${run}`;
  const innerStart = selectionStart + run.length + (needsSpace ? 1 : 0);
  return buildEdit(value, selectionStart, selectionEnd, insertText, innerStart, innerStart + selected.length);
}

/** Wrap a multi-line selection in a fenced code block whose run length
 *  exceeds any backtick run inside the selection, so it always closes. */
function fencedWrap(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  selected: string,
): TextareaSurroundEdit {
  const run = "`".repeat(Math.max(3, longestBacktickRun(selected) + 1));
  const insertText = `${run}\n${selected}\n${run}`;
  const innerStart = selectionStart + run.length + 1;
  return buildEdit(value, selectionStart, selectionEnd, insertText, innerStart, innerStart + selected.length);
}

function backtickWrap(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): TextareaSurroundEdit | null {
  if (isInsideFencedCodeBlock(value, selectionStart)) return null;
  const selected = value.slice(selectionStart, selectionEnd);
  if (selected.includes("\n")) return fencedWrap(value, selectionStart, selectionEnd, selected);
  return inlineCodeWrap(value, selectionStart, selectionEnd, selected);
}

/**
 * Surround a non-empty selection with a paired character (`` ` ``, `(`,
 * `[`, `{`, `"`). Empty selections return null so ordinary typing is never
 * hijacked. The backtick key refuses to act inside a fenced code block
 * and escalates to a fenced block / longer runs for multi-line or
 * backtick-bearing selections.
 */
export function computeSurroundSelectionEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  key: string,
): TextareaSurroundEdit | null {
  if (!validRange(value, selectionStart, selectionEnd)) return null;
  if (key === "`") return backtickWrap(value, selectionStart, selectionEnd);
  const pair = PAIRS[key];
  if (!pair) return null;
  const selected = value.slice(selectionStart, selectionEnd);
  const insertText = `${pair[0]}${selected}${pair[1]}`;
  const innerStart = selectionStart + pair[0].length;
  return buildEdit(value, selectionStart, selectionEnd, insertText, innerStart, innerStart + selected.length);
}

/**
 * `Cmd/Ctrl+E` toggle: if the selection is already hugged by a single
 * backtick pair, unwrap it; otherwise wrap with the backtick logic
 * (inline code for one line, a fenced block for several).
 */
export function computeToggleInlineCodeEdit(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): TextareaSurroundEdit | null {
  if (!validRange(value, selectionStart, selectionEnd)) return null;
  if (isInsideFencedCodeBlock(value, selectionStart)) return null;
  const selected = value.slice(selectionStart, selectionEnd);
  if (!selected.includes("\n")
    && value[selectionStart - 1] === "`"
    && value[selectionEnd] === "`") {
    // A doubled backtick on either side means the hug is really a longer
    // run (e.g. `` ``code`` ``), not a single pair — leave it to wrap logic.
    const beforeSingle = value[selectionStart - 2] !== "`";
    const afterSingle = value[selectionEnd + 1] !== "`";
    if (beforeSingle && afterSingle) {
      return buildEdit(value, selectionStart - 1, selectionEnd + 1, selected, selectionStart - 1, selectionEnd - 1);
    }
  }
  return backtickWrap(value, selectionStart, selectionEnd);
}
