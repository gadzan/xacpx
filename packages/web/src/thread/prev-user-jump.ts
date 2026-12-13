/**
 * Pure model for the "jump to previous own message" chip: preview text
 * extraction and previous-row picking. Layout-free — callers supply each
 * own row's offset from the scroller's visible top.
 */

/** First non-empty line of `raw`, whitespace collapsed, truncated to
 *  `maxChars` with an ellipsis when longer. Empty input yields "". */
export function firstNonEmptyLine(raw: string, maxChars = 60): string {
  for (const line of raw.split(/\r\n|\r|\n/)) {
    const collapsed = line.trim().replace(/\s+/g, " ");
    if (!collapsed) continue;
    // Truncate by Unicode code point, never by UTF-16 unit: slicing can
    // split a surrogate pair and leave a lone surrogate in the label.
    const points = Array.from(collapsed);
    if (points.length <= maxChars) return collapsed;
    return `${points.slice(0, Math.max(0, maxChars - 1)).join("").trimEnd()}…`;
  }
  return "";
}

export interface PrevOwnEntry {
  key: string;
  /** Row top relative to the scroller's visible top (px). */
  top: number;
  text: string;
}

export interface PrevOwnPick {
  key: string;
  preview: string;
}

/**
 * The nearest own row strictly above the viewport (`top < -fudgePx`).
 * The fudge keeps a row snapped just at the top from being re-picked,
 * so repeated clicks walk further back one message at a time.
 */
export function pickPreviousOwnRowKey(
  entries: ReadonlyArray<PrevOwnEntry>,
  fudgePx = 24,
): PrevOwnPick | null {
  let best: PrevOwnEntry | null = null;
  for (const entry of entries) {
    if (!(entry.top < -fudgePx)) continue;
    if (!best || entry.top > best.top) best = entry;
  }
  if (!best) return null;
  return { key: best.key, preview: firstNonEmptyLine(best.text) };
}
