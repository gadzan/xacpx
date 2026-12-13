/**
 * Builds the raw text a one-click row quote inserts into the composer.
 *
 * Line endings are normalized to `\n` and the text is trimmed; blank
 * input yields `null` so callers can omit the affordance entirely. Very
 * long messages are truncated by code points (never splitting a
 * surrogate pair) at `maxChars` with an ellipsis appended, so quoting a
 * multi-thousand-character reply cannot flood the draft. The `> `
 * blockquote prefix itself is applied by the composer's insertQuote,
 * matching the selection-quote path.
 */
export function buildRowQuoteText(raw: string, maxChars = 600): string | null {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;
  const limit = Math.max(0, maxChars);
  const codePoints = Array.from(normalized);
  if (codePoints.length <= limit) return normalized;
  return `${codePoints.slice(0, limit).join("")}…`;
}
