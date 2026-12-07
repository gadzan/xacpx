const HISTORY_PREFIX = "xacpx.composer.history.v1.";
const MAX_HISTORY = 50;

export const COMPOSER_HISTORY_STORAGE_PREFIX = HISTORY_PREFIX;

/** Account- and thread-scoped: switching accounts can never reveal older prompts. */
export function composerHistoryKey(namespace: string | null, draftKey: string | undefined): string | null {
  if (!namespace || !draftKey) return null;
  return `${HISTORY_PREFIX}${encodeURIComponent(namespace)}.${encodeURIComponent(draftKey)}`;
}

function sanitize(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  const seen = new Set<string>();
  const history: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") continue;
    const value = entry.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    history.push(value);
    if (history.length >= MAX_HISTORY) break;
  }
  return history;
}

export function readComposerHistory(namespace: string | null, draftKey: string | undefined): string[] {
  const key = composerHistoryKey(namespace, draftKey);
  if (!key || typeof localStorage === "undefined") return [];
  try {
    return sanitize(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return [];
  }
}

export function writeComposerHistory(
  namespace: string | null,
  draftKey: string | undefined,
  entries: readonly string[],
): void {
  const key = composerHistoryKey(namespace, draftKey);
  if (!key || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(sanitize(entries)));
  } catch {
    // Quota/private mode must never block typing or sending.
  }
}

export function appendComposerHistory(entries: readonly string[], value: string): string[] {
  const text = value.trim();
  if (!text) return [...entries];
  return [text, ...entries.filter((entry) => entry !== text)].slice(0, MAX_HISTORY);
}
