const EFFORT_META_KEYS = ["available", "current", "known"] as const;

function uniqueStrings(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const option = value.trim();
    if (!option || seen.has(option)) continue;
    seen.add(option);
    options.push(option);
  }
  return options;
}

/**
 * Runtime capabilities expose efforts as either the documented
 * `{ available, current, known }` record, a bare list, or the legacy
 * `{ low: {}, high: {} }` map. Never let the record's metadata keys leak into
 * the picker.
 */
export function extractEffortOptions(efforts: unknown): string[] {
  if (Array.isArray(efforts)) return uniqueStrings(efforts);
  if (typeof efforts !== "object" || efforts === null) return [];

  const record = efforts as Record<string, unknown>;
  const isDocumentedRecord = EFFORT_META_KEYS.some((key) => Object.prototype.hasOwnProperty.call(record, key));
  if (isDocumentedRecord) {
    return Array.isArray(record.available) ? uniqueStrings(record.available) : [];
  }

  const seen = new Set<string>();
  const options: string[] = [];
  for (const [rawKey, value] of Object.entries(record)) {
    const option = rawKey.trim();
    if (!option || value === false || seen.has(option)) continue;
    seen.add(option);
    options.push(option);
  }
  return options;
}
