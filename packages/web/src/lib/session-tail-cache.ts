import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

/** Account-scoped tail of a Thread timeline.
 *
 *  The authoritative source stays `threads.timeline.get`; this cache only paints
 *  a cold pane instantly and disappears as soon as that RPC settles. Every
 *  record is keyed by the current account namespace first, so a logout or
 *  account switch can neither read nor write another account's tail.
 *
 *  IndexedDB may be unavailable, blocked or full. Every operation is best
 *  effort and resolves to an empty result instead of becoming an error source. */
const DB_NAME = "xacpx.session-tail";
const DB_VERSION = 1;
const STORE = "tails";
const CONFIG_KEY = "xacpx.session-tail.config.v1";
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RECORDS = 256;

export interface TailCacheConfig {
  maxEvents: number;
  maxBytes: number;
}

export const DEFAULT_TAIL_CACHE_CONFIG: TailCacheConfig = {
  maxEvents: 200,
  maxBytes: 4 * 1024 * 1024,
};

export interface TailCachePage {
  events: ThreadEvent[];
  clearEpoch: number;
  lastAccess: number;
  droppedTotal: number;
}

interface TailRecord {
  namespace: string;
  instanceId: string;
  threadId: string;
  events: ThreadEvent[];
  clearEpoch: number;
  lastAccess: number;
  bytes: number;
  droppedTotal: number;
}

type CacheKey = [string, string, string];

const keyOf = (namespace: string, instanceId: string, threadId: string): CacheKey => [namespace, instanceId, threadId];

function finiteInt(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export function readTailCacheConfig(): TailCacheConfig {
  if (typeof localStorage === "undefined") return { ...DEFAULT_TAIL_CACHE_CONFIG };
  try {
    const parsed = JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "{}") as Partial<TailCacheConfig>;
    return {
      maxEvents: finiteInt(parsed.maxEvents, DEFAULT_TAIL_CACHE_CONFIG.maxEvents, 10, 2_000),
      maxBytes: finiteInt(parsed.maxBytes, DEFAULT_TAIL_CACHE_CONFIG.maxBytes, 64 * 1024, 32 * 1024 * 1024),
    };
  } catch {
    return { ...DEFAULT_TAIL_CACHE_CONFIG };
  }
}

export function configureTailCache(config: Partial<TailCacheConfig>): TailCacheConfig {
  const current = readTailCacheConfig();
  const next: TailCacheConfig = {
    maxEvents: finiteInt(config.maxEvents, current.maxEvents, 10, 2_000),
    maxBytes: finiteInt(config.maxBytes, current.maxBytes, 64 * 1024, 32 * 1024 * 1024),
  };
  try { localStorage.setItem(CONFIG_KEY, JSON.stringify(next)); } catch { /* storage blocked: keep in-memory defaults */ }
  return next;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("indexeddb-unavailable")); return; }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE);
      const store = db.createObjectStore(STORE, { keyPath: ["namespace", "instanceId", "threadId"] });
      // [lastAccess, bytes] lets one key-cursor walk evict by LRU and budget
      // without deserializing any stored event payload.
      store.createIndex("lru", ["lastAccess", "bytes"]);
      store.createIndex("account", ["namespace"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("open-failed"));
    request.onblocked = () => reject(new Error("open-blocked"));
  });
  dbPromise = opened;
  opened.catch(() => { if (dbPromise === opened) dbPromise = null; });
  return opened;
}

const asPromise = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("request-failed"));
});

const txDone = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error ?? new Error("tx-aborted"));
  tx.onerror = () => reject(tx.error ?? new Error("tx-failed"));
});

/** Test hook: drop the cached connection so a fresh fake IndexedDB can be used. */
export async function resetTailCacheForTests(): Promise<void> {
  const pending = dbPromise;
  dbPromise = null;
  if (!pending) return;
  try { (await pending).close(); } catch { /* already broken */ }
}

function plainEvent(event: ThreadEvent): ThreadEvent | null {
  try {
    const copy = JSON.parse(JSON.stringify(event)) as ThreadEvent;
    return copy && typeof copy.id === "string" && typeof copy.seq === "number" ? copy : null;
  } catch {
    return null;
  }
}

function estimateBytes(events: readonly ThreadEvent[]): number {
  let bytes = 0;
  for (const event of events) {
    try { bytes += JSON.stringify(event).length * 2; } catch { bytes += 4_096; }
  }
  return bytes;
}

function normalizeEvents(events: readonly ThreadEvent[], config: TailCacheConfig): { kept: ThreadEvent[]; dropped: number } {
  const byId = new Map<string, ThreadEvent>();
  for (const event of events) {
    const plain = plainEvent(event);
    if (plain) byId.set(plain.id, plain);
  }
  const ordered = [...byId.values()].sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id));
  let kept = ordered.slice(-config.maxEvents);
  let dropped = ordered.length - kept.length;
  let bytes = estimateBytes(kept);
  while (kept.length > 1 && bytes > config.maxBytes) {
    const drop = Math.max(1, Math.floor(kept.length / 4));
    kept = kept.slice(drop);
    dropped += drop;
    bytes = estimateBytes(kept);
  }
  return { kept, dropped };
}

async function evict(tx: IDBTransaction, freshKey: CacheKey, now: number, config: TailCacheConfig): Promise<void> {
  const store = tx.objectStore(STORE);
  const keys: Array<{ primaryKey: CacheKey; lastAccess: number; bytes: number }> = [];
  await new Promise<void>((resolve, reject) => {
    const request = store.index("lru").openKeyCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(); return; }
      const [lastAccess, bytes] = cursor.key as [number, number];
      keys.push({ primaryKey: cursor.primaryKey as CacheKey, lastAccess, bytes });
      cursor.continue();
    };
    request.onerror = () => reject(request.error ?? new Error("cursor-failed"));
  });
  let bytes = keys.reduce((sum, entry) => sum + (entry.bytes || 0), 0);
  let records = keys.length;
  for (const entry of keys) {
    if (entry.primaryKey.every((part, index) => part === freshKey[index])) continue;
    if (now - entry.lastAccess > TTL_MS || records > MAX_RECORDS || bytes > config.maxBytes * 8) {
      store.delete(entry.primaryKey);
      records -= 1;
      bytes -= entry.bytes || 0;
    }
  }
}

export async function writeTailCache(
  namespace: string | null,
  instanceId: string,
  threadId: string,
  events: readonly ThreadEvent[],
  clearEpoch: number,
): Promise<{ stored: number; dropped: number }> {
  if (!namespace) return { stored: 0, dropped: 0 };
  if (events.length === 0) {
    // An authoritative empty timeline means the old tail is stale (cleared or
    // deleted), not that the cache should keep painting it.
    await dropTailCache(namespace, instanceId, threadId);
    return { stored: 0, dropped: 0 };
  }
  try {
    const db = await openDb();
    const config = readTailCacheConfig();
    const { kept, dropped } = normalizeEvents(events, config);
    if (kept.length === 0) return { stored: 0, dropped };
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const key = keyOf(namespace, instanceId, threadId);
    const previous = await asPromise<TailRecord | undefined>(store.get(key) as IDBRequest<TailRecord | undefined>);
    const record: TailRecord = {
      namespace,
      instanceId,
      threadId,
      events: kept,
      clearEpoch,
      lastAccess: Date.now(),
      bytes: estimateBytes(kept),
      droppedTotal: (previous?.clearEpoch === clearEpoch ? previous.droppedTotal : 0) + dropped,
    };
    store.put(record);
    await evict(tx, key, record.lastAccess, config);
    await txDone(tx);
    return { stored: kept.length, dropped };
  } catch (error) {
    console.debug("[xacpx-web] session tail cache write failed", error);
    return { stored: 0, dropped: 0 };
  }
}

export async function readTailCache(
  namespace: string | null,
  instanceId: string,
  threadId: string,
  clearEpoch?: number,
): Promise<TailCachePage | null> {
  if (!namespace) return null;
  try {
    const db = await openDb();
    const key = keyOf(namespace, instanceId, threadId);
    const record = await asPromise<TailRecord | undefined>(
      db.transaction(STORE, "readonly").objectStore(STORE).get(key) as IDBRequest<TailRecord | undefined>,
    );
    if (!record || !Array.isArray(record.events) || record.events.length === 0) return null;
    const config = readTailCacheConfig();
    const normalized = normalizeEvents(record.events, config);
    if (normalized.kept.length === 0) return null;
    const now = Date.now();
    if (now - record.lastAccess > TTL_MS || (clearEpoch !== undefined && record.clearEpoch !== clearEpoch)) {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(key);
      await txDone(tx);
      return null;
    }
    // LRU touch, re-read inside the write transaction so a concurrent write is
    // never rolled back to the snapshot above.
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const fresh = await asPromise<TailRecord | undefined>(store.get(key) as IDBRequest<TailRecord | undefined>);
    if (fresh) store.put({ ...fresh, lastAccess: now });
    await txDone(tx);
    return { events: normalized.kept, clearEpoch: record.clearEpoch, lastAccess: now, droppedTotal: record.droppedTotal + normalized.dropped };
  } catch (error) {
    console.debug("[xacpx-web] session tail cache read failed", error);
    return null;
  }
}

export async function dropTailCache(namespace: string | null, instanceId: string, threadId: string): Promise<void> {
  if (!namespace) return;
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(keyOf(namespace, instanceId, threadId));
    await txDone(tx);
  } catch { /* best effort */ }
}

/** Clear the current account only, or every account when namespace is omitted. */
export async function clearTailCache(namespace?: string | null): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    if (!namespace) {
      store.clear();
    } else {
      await new Promise<void>((resolve, reject) => {
        const request = store.index("account").openKeyCursor(IDBKeyRange.only([namespace]));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) { resolve(); return; }
          store.delete(cursor.primaryKey);
          cursor.continue();
        };
        request.onerror = () => reject(request.error ?? new Error("cursor-failed"));
      });
    }
    await txDone(tx);
  } catch { /* best effort */ }
}
