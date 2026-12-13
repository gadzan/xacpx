export const LONG_PASTE_LINE_THRESHOLD = 24;
export const LONG_PASTE_CHAR_THRESHOLD = 4_000;
export const LONG_PASTE_MAX_CHARS = 2_000_000;
export const PASTED_DRAFT_MAX_TOTAL_CHARS = 500_000;

export interface PastedTextSnippet {
  id: string;
  text: string;
  lines: number;
  chars: number;
}

export function countPasteLines(text: string): number {
  if (!text.length) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      lines += 1;
      if (text.charCodeAt(i + 1) === 10) i += 1;
    } else if (code === 10) {
      lines += 1;
    }
  }
  return lines;
}

export function isLongPasteText(text: string): boolean {
  if (!text.length || text.length > LONG_PASTE_MAX_CHARS) return false;
  if (text.length >= LONG_PASTE_CHAR_THRESHOLD) return true;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      lines += 1;
      if (text.charCodeAt(i + 1) === 10) i += 1;
      if (lines >= LONG_PASTE_LINE_THRESHOLD) return true;
    } else if (code === 10) {
      lines += 1;
      if (lines >= LONG_PASTE_LINE_THRESHOLD) return true;
    }
  }
  return false;
}

export function createPastedTextSnippet(text: string, id?: string): PastedTextSnippet {
  return {
    id: id ?? `paste-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    text,
    lines: countPasteLines(text),
    chars: text.length,
  };
}

export function pastedSnippetPreview(text: string, maxChars = 72): string {
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const trimmed = rawLine.trim().replace(/\s+/g, " ");
    if (!trimmed) continue;
    return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1)}…` : trimmed;
  }
  return "";
}

export function formatPastedCharCount(chars: number): string {
  if (chars >= 10_000) return `${(chars / 1_000).toFixed(1)}k`;
  return String(chars);
}

/** Combine typed composer text with collapsed pasted snippets on submit.
 *  Typed text stays at index 0 so mention byte ranges remain exact. */
export function composeTextWithPastedSnippets(
  text: string,
  snippets: readonly PastedTextSnippet[],
): string {
  if (!snippets.length) return text;
  const pasted = snippets.map((entry) => entry.text).join("\n\n");
  if (!text.trim().length) return pasted;
  const separator = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return `${text}${separator}${pasted}`;
}

export function serializePastedDraft(snippets: readonly PastedTextSnippet[]): string | null {
  if (!snippets.length) return null;
  let total = 0;
  for (const entry of snippets) total += entry.text.length;
  if (total > PASTED_DRAFT_MAX_TOTAL_CHARS) return null;
  return JSON.stringify(snippets.map(({ id, text }) => ({ id, text })));
}

export function parsePastedDraft(raw: string | null | undefined): PastedTextSnippet[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: PastedTextSnippet[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as { id?: unknown; text?: unknown };
      if (typeof record.text !== "string" || !record.text.length) continue;
      const id = typeof record.id === "string" && record.id.trim() ? record.id : undefined;
      out.push(createPastedTextSnippet(record.text, id));
    }
    return out;
  } catch {
    return [];
  }
}
