/** Reading-position memory for one transcript. Kept in localStorage because it
 *  is disposable UI state: losing it only restores "latest", never data. */
export interface TranscriptScrollPosition {
  top: number;
  atBottom: boolean;
  updatedAt: number;
}

const KEY = "{{SECRET_0a2g9ay1}}";
const MAX_ENTRIES = 128;

function readAll(): Record<string, TranscriptScrollPosition> {
  if (typeof localStorage === "undefined") return {};
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, TranscriptScrollPosition> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<TranscriptScrollPosition> | null;
      if (!entry || typeof entry.top !== "number" || typeof entry.atBottom !== "boolean" || typeof entry.updatedAt !== "number") continue;
      out[key] = { top: Math.max(0, entry.top), atBottom: entry.atBottom, updatedAt: entry.updatedAt };
    }
    return out;
  } catch {
    return {};
  }
}

export function transcriptScrollKey(instanceId: string, threadId: string): string {
  return `${instanceId}:${threadId}`;
}

export function readTranscriptScroll(instanceId: string, threadId: string): TranscriptScrollPosition | null {
  return readAll()[transcriptScrollKey(instanceId, threadId)] ?? null;
}

export function writeTranscriptScroll(instanceId: string, threadId: string, position: Omit<TranscriptScrollPosition, "updatedAt">): void {
  if (typeof localStorage === "undefined") return;
  try {
    const all = readAll();
    all[transcriptScrollKey(instanceId, threadId)] = { ...position, updatedAt: Date.now() };
    const entries = Object.entries(all).sort((left, right) => right[1].updatedAt - left[1].updatedAt).slice(0, MAX_ENTRIES);
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* storage blocked: position memory is optional */ }
}

export function clearTranscriptScroll(): void {
  try { localStorage.removeItem(KEY); } catch { /* storage blocked */ }
}
