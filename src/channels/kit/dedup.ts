/**
 * Channel Kit — inbound message deduplication.
 *
 * Platform plugins differ only in retention defaults, not in the algorithm:
 * first sighting wins, a duplicate inside the TTL is dropped, and the map is
 * bounded so a long-lived gateway cannot grow without limit.
 */
export interface MessageDedupOptions {
  ttlMs?: number;
  maxEntries?: number;
}

const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 5000;

/** Accepts a platform timestamp in seconds (string or number) or milliseconds. */
export function isMessageExpired(
  createTime: string | number | undefined,
  expiryMs = 30 * 60 * 1000,
): boolean {
  if (createTime === undefined || createTime === "") return false;
  const parsed = typeof createTime === "number" ? createTime : Number.parseInt(createTime, 10);
  if (!Number.isFinite(parsed)) return false;
  const timestamp = parsed > 10_000_000_000 ? parsed : parsed * 1000;
  return Date.now() - timestamp > expiryMs;
}

export class MessageDedup {
  private readonly store = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: MessageDedupOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  tryRecord(id: string, scope?: string): boolean {
    const key = scope ? `${scope}:${id}` : id;
    const now = Date.now();
    const existing = this.store.get(key);
    if (existing !== undefined && now - existing < this.ttlMs) return false;
    if (existing !== undefined) this.store.delete(key);
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, now);
    return true;
  }

  dispose(): void {
    this.store.clear();
  }
}
