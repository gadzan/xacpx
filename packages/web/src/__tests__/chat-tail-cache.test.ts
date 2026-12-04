import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, test, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import type { MessageRecordDto } from "@ganglion/xacpx-relay-protocol";
import {
  readOlder,
  readRow,
  readTranscript,
  resetTailCacheForTests,
  TAIL_ROWS,
  TRANSCRIPT_MAX_ROWS,
  writeTranscript,
} from "../lib/session-tail-cache";
import {
  read as readViewSnapshot,
  resetViewSnapshotCacheForTests,
  write as writeViewSnapshot,
} from "../lib/view-snapshot-cache";

const getMock = vi.fn();
const rpc = vi.fn();
const post = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {
    constructor(public code: string, public status: number) {
      super(code);
    }
  },
  api: {
    get: (path: string) => getMock(path),
    rpc: (instanceId: string, type: string, payload?: unknown) => rpc(instanceId, type, payload),
    post: (path: string, body?: unknown) => post(path, body),
  },
}));

import { useAuthStore } from "../stores/auth";
import { useChatStore } from "../stores/chat";
import { useInstancesStore } from "../stores/instances";

const row = (id: number, text = `m${id}`): MessageRecordDto => ({
  id, instanceId: "i1", sessionAlias: "s1", direction: "out", text, createdAt: "2026-07-28T00:00:00.000Z",
});

const write = async (
  user: string,
  instanceId: string,
  alias: string,
  rows: MessageRecordDto[],
  incarnation = "",
): Promise<void> => {
  await writeTranscript(user, instanceId, alias, rows, incarnation);
};

const read = async (
  user: string,
  instanceId: string,
  alias: string,
  incarnation = "",
): Promise<MessageRecordDto[] | null> =>
  (await readTranscript(user, instanceId, alias, incarnation, TAIL_ROWS))?.rows ?? null;

/** The cache write-back is fire-and-forget; poll until the entry appears. */
async function readEventually(user: string, instanceId: string, alias: string): Promise<MessageRecordDto[] | null> {
  for (let i = 0; i < 100; i += 1) {
    const rows = await read(user, instanceId, alias);
    if (rows) return rows;
    await new Promise((r) => setTimeout(r, 5));
  }
  return null;
}

/** When a snapshot of the SAME entry already exists, "the entry appeared" is not
 *  enough: the debounced write-back is async, so a read a couple of ms early
 *  still sees the previous snapshot. Poll until the content reaches `ok`. */
async function readUntil(
  user: string,
  instanceId: string,
  alias: string,
  ok: (rows: MessageRecordDto[]) => boolean,
): Promise<MessageRecordDto[] | null> {
  let last: MessageRecordDto[] | null = null;
  for (let i = 0; i < 100; i += 1) {
    const rows = await read(user, instanceId, alias);
    if (rows) {
      last = rows;
      if (ok(rows)) return rows;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  return last;
}

/** Purges are fire-and-forget too; poll until the entry is gone. */
async function goneEventually(user: string, instanceId: string, alias: string): Promise<boolean> {
  for (let i = 0; i < 100; i += 1) {
    if ((await read(user, instanceId, alias)) === null) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
}

beforeEach(async () => {
  setActivePinia(createPinia());
  await resetTailCacheForTests();
  await resetViewSnapshotCacheForTests();
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  localStorage.clear();
  getMock.mockReset();
  rpc.mockReset();
  post.mockClear();
  useAuthStore().account = { username: "alice" };
});

test("select() seeds the transcript from the cached tail before any fetch (no skeleton)", async () => {
  await write("alice", "i1", "s1", [row(1), row(2)]);
  const chat = useChatStore();
  chat.select("i1", "s1");
  await vi.waitFor(() => expect(chat.messages.map((m) => m.id)).toEqual([1, 2]));
  expect(chat.loadingHistory).toBe(false);
});

test("a cache hit keeps the seeded tail visible during a slow fetch (skeleton suppressed)", async () => {
  await write("alice", "i1", "s1", [row(1), row(2)]);
  const chat = useChatStore();
  chat.select("i1", "s1");
  let resolveFetch!: (v: { messages: MessageRecordDto[]; hasMore: boolean }) => void;
  getMock.mockReturnValue(new Promise((r) => { resolveFetch = r; }));
  const load = chat.loadHistory();
  // The skeleton renders only when `loadingHistory && messages.length === 0` —
  // the awaited seed must land before loadingHistory is raised.
  await vi.waitFor(() => expect(chat.loadingHistory).toBe(true));
  expect(chat.messages.map((m) => m.id)).toEqual([1, 2]);
  resolveFetch({ messages: [row(1), row(2), row(3)], hasMore: false });
  await load;
  expect(chat.messages.map((m) => m.id)).toEqual([1, 2, 3]);
  chat.clearSelection(); // flush/cancel pending write-back so no timer leaks
});

test("select() leaves the transcript empty on cache miss or when logged out", async () => {
  const chat = useChatStore();
  chat.select("i1", "s1");
  await new Promise((r) => setTimeout(r, 20));
  expect(chat.messages).toEqual([]);
  await write("alice", "i1", "s2", [row(1)]);
  useAuthStore().account = null;
  chat.select("i1", "s2");
  await new Promise((r) => setTimeout(r, 20));
  expect(chat.messages).toEqual([]);
});

test("authoritative loadHistory replaces the seeded tail and writes back on the next switch", async () => {
  await write("alice", "i1", "s1", [row(1, "stale")]);
  const chat = useChatStore();
  chat.select("i1", "s1");
  await vi.waitFor(() => expect(chat.messages.map((m) => m.id)).toEqual([1]));

  const fresh = Array.from({ length: 50 }, (_, i) => row(i + 1, `fresh${i + 1}`));
  getMock.mockResolvedValue({ messages: fresh, hasMore: false });
  await chat.loadHistory();
  expect(chat.messages.length).toBe(50); // full replace, stale row converged

  // The write-back is debounced; switching sessions flushes it for the outgoing
  // session. It is also async, so poll until the CONTENT is the 50-row snapshot
  // (the previous [1] entry is readable for a few ms while the write lands).
  chat.select("i1", "other");
  const cached = (await readUntil("alice", "i1", "s1", (rows) => rows.length === TAIL_ROWS))!;
  expect(cached.length).toBe(TAIL_ROWS); // tail only
  expect(cached.at(-1)).toMatchObject({ id: 50, text: "fresh50" });
});

test("optimistic rows (no id) are never written to the cache", async () => {
  const chat = useChatStore();
  chat.select("i1", "s1");
  getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
  await chat.loadHistory();
  // A streamed turn flushes an optimistic out-row without an id.
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-output", chatKey: "c", sessionAlias: "s1", chunk: "live" } });
  chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-finished", chatKey: "c", sessionAlias: "s1", ok: true } });
  chat.select("i1", "other"); // flush pending write-back
  expect((await readEventually("alice", "i1", "s1"))!.map((r) => r.id)).toEqual([1]);
});

test("a history row with attachments is cached on switch-away (reactive proxy vs structured clone)", async () => {
  const chat = useChatStore();
  chat.select("i1", "s1");
  // First visit pins an old snapshot [1] so a silent write failure is observable.
  getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
  await chat.loadHistory();
  chat.select("i1", "other");
  expect((await readEventually("alice", "i1", "s1"))!.map((r) => r.id)).toEqual([1]);
  // Second visit: the tail now holds an attachment row. Read off the deeply
  // reactive transcript it is a Vue Proxy, which IDB's structured clone rejects
  // (DataCloneError) — the write must re-plain it, not silently fail and leave
  // the cache frozen at [1] forever.
  const withAttachment: MessageRecordDto = {
    ...row(2, "here is a file"),
    attachments: [{ id: "a1", filename: "shot.png", mimeType: "image/png", size: 123, kind: "image" }],
  };
  getMock.mockResolvedValue({ messages: [row(1), withAttachment], hasMore: false });
  chat.select("i1", "s1");
  await chat.loadHistory();
  chat.select("i1", "other"); // flush the write-back
  await vi.waitFor(async () => {
    expect((await read("alice", "i1", "s1"))!.map((r) => r.id)).toEqual([1, 2]);
  });
  expect((await read("alice", "i1", "s1"))![1]!.attachments).toEqual(withAttachment.attachments);
});

test("loadHistory failure keeps showing the cached tail", async () => {
  await write("alice", "i1", "s1", [row(1), row(2)]);
  const chat = useChatStore();
  chat.select("i1", "s1");
  await vi.waitFor(() => expect(chat.messages.map((m) => m.id)).toEqual([1, 2]));
  getMock.mockRejectedValue(new Error("network"));
  await expect(chat.loadHistory()).rejects.toThrow();
  expect(chat.messages.map((m) => m.id)).toEqual([1, 2]);
});

test("removeSession purges the cache; archiveSession (sleep) keeps it", async () => {
  await write("alice", "i1", "s1", [row(1)]);
  await write("alice", "i1", "s2", [row(2)]);
  await writeViewSnapshot("alice", "session-model", "i1", "s2", { current: "old-model" });
  rpc.mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.list") {
      return { sessions: [
        { alias: "s1", agent: "a", workspace: "w", transportSession: "t", running: false, archived: true },
      ] };
    }
    return { agents: [], sessions: [] };
  });
  const instances = useInstancesStore();
  // Sleeping a session must NOT drop its cache — waking it should paint instantly.
  await instances.archiveSession("i1", "s1");
  await new Promise((r) => setTimeout(r, 20));
  expect(await read("alice", "i1", "s1")).not.toBeNull();
  await instances.removeSession("i1", "s2");
  expect(await goneEventually("alice", "i1", "s2")).toBe(true);
  expect(await readViewSnapshot("alice", "session-model", "i1", "s2")).toBeNull();
});

test("full cache reconciliation keeps archived cache entries after an active-only load", async () => {
  await write("alice", "i1", "alive", [row(1)]);
  await write("alice", "i1", "sleeping", [row(2)]);
  await write("alice", "i1", "gone", [row(3)]);
  rpc.mockImplementation(async (_id: string, type: string, payload?: { includeArchived?: boolean }) => {
    if (type === "control.sessions.list") {
      return payload?.includeArchived
        ? { sessions: [
          { alias: "alive", agent: "a", workspace: "w", transportSession: "t", running: false, archived: false },
          { alias: "sleeping", agent: "a", workspace: "w", transportSession: "t", running: false, archived: true },
        ], hasMore: false }
        : { sessions: [{ alias: "alive", agent: "a", workspace: "w", transportSession: "t", running: false, archived: false }] };
    }
    return { agents: [] };
  });
  const store = useInstancesStore();
  await store.loadSessions("i1");
  await store.loadArchivedSessions("i1");
  expect(await goneEventually("alice", "i1", "gone")).toBe(true); // full query removes deleted sessions
  expect(await read("alice", "i1", "alive")).not.toBeNull();
  expect(await read("alice", "i1", "sleeping")).not.toBeNull(); // slept elsewhere → kept
});

test("full archived-session load is the authoritative tail-cache reconciliation", async () => {
  await write("alice", "i1", "alive", [row(1)]);
  await write("alice", "i1", "sleeping", [row(2)]);
  await write("alice", "i1", "gone", [row(3)]);
  rpc.mockImplementation(async (_id: string, type: string, payload?: { includeArchived?: boolean }) => {
    if (type === "control.sessions.list" && payload?.includeArchived) {
      return { sessions: [
        { alias: "alive", agent: "a", workspace: "w", transportSession: "t", running: false, archived: false },
        { alias: "sleeping", agent: "a", workspace: "w", transportSession: "t", running: false, archived: true },
      ], hasMore: false, nextOffset: 2 };
    }
    return { agents: [] };
  });
  const store = useInstancesStore();
  store.instances = [{ id: "i1", name: "pc", online: true, lastSeenAt: null, sessions: [], sessionsLoaded: true, agents: [{ name: "a", driver: "codex" }], workspaces: [], agentCatalog: [] }];
  await store.loadArchivedSessions("i1");
  expect(await goneEventually("alice", "i1", "gone")).toBe(true);
  expect(await read("alice", "i1", "sleeping")).not.toBeNull();
});

test("a same-alias recreation from another client does not resurrect the old tail", async () => {
  // Old tail cached under incarnation t-old (e.g. before the browser was closed).
  await write("alice", "i1", "s1", [row(1, "pre-delete")], "t-old");
  rpc.mockImplementation(async (_id: string, type: string) => {
    if (type === "control.sessions.list") {
      return { sessions: [
        // Same alias, new transport incarnation: deleted + recreated elsewhere.
        { alias: "s1", agent: "a", workspace: "w", transportSession: "t-new", running: false, archived: false },
      ] };
    }
    return { agents: [] };
  });
  const store = useInstancesStore();
  await store.loadSessions("i1");
  await store.loadArchivedSessions("i1");
  expect(await goneEventually("alice", "i1", "s1")).toBe(true); // old incarnation dropped
  // Selecting the recreated session must not seed the deleted predecessor's rows.
  const chat = useChatStore();
  chat.select("i1", "s1");
  await new Promise((r) => setTimeout(r, 20));
  expect(chat.messages).toEqual([]);
});

const sessionsListOf = (transportSession: string) => async (_id: string, type: string) =>
  type === "control.sessions.list"
    ? { sessions: [{ alias: "s1", agent: "a", workspace: "w", transportSession, running: false, archived: false }] }
    : { agents: [] };

test("the debounced write-back carries the session's registered incarnation", async () => {
  rpc.mockImplementation(sessionsListOf("t-A"));
  const store = useInstancesStore();
  await store.loadSessions("i1"); // registry: s1 → t-A
  await store.loadArchivedSessions("i1");
  const chat = useChatStore();
  chat.select("i1", "s1");
  getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
  await chat.loadHistory();
  chat.select("i1", "other"); // flush the pending write-back
  expect(await readEventually("alice", "i1", "s1")).not.toBeNull();
  // Stored tag must be t-A, not the wildcard: a mismatching read misses.
  expect(await read("alice", "i1", "s1", "t-B")).toBeNull();
});

test("select() does not seed a cached tail whose incarnation predates the live session", async () => {
  rpc.mockImplementation(sessionsListOf("t-new"));
  const store = useInstancesStore();
  await store.loadSessions("i1"); // registry: s1 → t-new
  await store.loadArchivedSessions("i1");
  // Entry lands after reconcile ran (e.g. written by a tab with a stale registry).
  await write("alice", "i1", "s1", [row(1, "pre-delete")], "t-old");
  const chat = useChatStore();
  chat.select("i1", "s1");
  await new Promise((r) => setTimeout(r, 20));
  expect(chat.messages).toEqual([]);
});

test("a recreation observed while selected cancels the pending write-back (no re-poisoning)", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    rpc.mockImplementation(sessionsListOf("t-old"));
    const store = useInstancesStore();
    store.instances = [{ id: "i1", name: "pc", online: true, lastSeenAt: null, sessions: [], sessionsLoaded: true, agents: [{ name: "a", driver: "codex" }], workspaces: [], agentCatalog: [] }];
    await store.loadSessions("i1"); // registry: s1 → t-old
    await store.loadArchivedSessions("i1");
    const chat = useChatStore();
    chat.select("i1", "s1");
    getMock.mockResolvedValue({ messages: [row(1, "pre-delete")], hasMore: false });
    await chat.loadHistory(); // schedules the debounced write-back
    // Other client deletes + recreates s1; the refetch stays pending so the only
    // write that COULD land is the poisoned predecessor flush.
    getMock.mockReturnValue(new Promise(() => {}));
    rpc.mockImplementation(sessionsListOf("t-new"));
    await store.loadSessions("i1"); // must cancel the pending flush
    await store.loadArchivedSessions("i1");
    vi.advanceTimersByTime(500); // the cancelled timer must not fire
  } finally {
    vi.useRealTimers();
  }
  await new Promise((r) => setTimeout(r, 30));
  expect(await read("alice", "i1", "s1")).toBeNull();
});

test("first loadSessions after a wildcard seed cancels a live-turn flush (predecessor suspect)", async () => {
  // Fresh page: registry empty, so the seed is a wildcard read of what may be a
  // deleted predecessor's tail.
  await write("alice", "i1", "s1", [row(1, "pre-delete")], "t-old");
  const chat = useChatStore();
  chat.select("i1", "s1");
  await vi.waitFor(() => expect(chat.messages.map((m) => m.text)).toEqual(["pre-delete"]));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    getMock.mockReturnValue(new Promise(() => {})); // convergence refetches stay pending
    // A live turn flushes onto the seeded transcript and schedules a write-back.
    chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-output", chatKey: "c", sessionAlias: "s1", chunk: "live" } });
    chat.applyEvent({ kind: "control-event", instanceId: "i1", event: { type: "turn-finished", chatKey: "c", sessionAlias: "s1", ok: true } });
    // The FIRST loadSessions reveals the session was recreated (t-new).
    rpc.mockImplementation(sessionsListOf("t-new"));
    const store = useInstancesStore();
    await store.loadSessions("i1"); // must cancel the suspect flush
    await store.loadArchivedSessions("i1");
    vi.advanceTimersByTime(500);
  } finally {
    vi.useRealTimers();
  }
  await new Promise((r) => setTimeout(r, 30));
  // reconcile dropped the t-old entry; the cancelled flush must not write the
  // predecessor rows back under t-new.
  expect(await read("alice", "i1", "s1")).toBeNull();
});

test("logout drops every cached transcript (all users) plus legacy localStorage keys", async () => {
  await write("alice", "i1", "s1", [row(1)]);
  await write("bob", "i2", "s9", [row(2)]);
  localStorage.setItem("xacpx.chat.tail.v1.alice.i1.s1", "[]");
  await useAuthStore().logout();
  expect(await read("alice", "i1", "s1")).toBeNull();
  expect(await read("bob", "i2", "s9")).toBeNull();
  expect(localStorage.getItem("xacpx.chat.tail.v1.alice.i1.s1")).toBeNull();
});

test("reselecting a session mid-prompt still fetches history over a cache seed (#199)", async () => {
  const chat = useChatStore();
  chat.select("i1", "s1");
  getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
  await chat.loadHistory();
  // The prompt RPC stays pending for the whole turn (non-queued prompt).
  rpc.mockReturnValue(new Promise(() => {}));
  void chat.send("hello");
  chat.select("i1", "other"); // switch away (flushes s1's tail into the cache)
  await readEventually("alice", "i1", "s1"); // write-back is async — wait for it
  chat.select("i1", "s1"); // reselect: transcript is seeded from the cache
  await vi.waitFor(() => expect(chat.messages.map((m) => m.id)).toEqual([1]));
  // The pending-prompt guard must treat the cache-seeded transcript as empty and
  // fetch anyway — otherwise the just-sent (already persisted) prompt row stays
  // invisible until the RPC settles.
  getMock.mockResolvedValue({ messages: [row(1), row(2, "hello")], hasMore: false });
  await chat.loadHistory();
  expect(chat.messages.map((m) => m.id)).toEqual([1, 2]);
  chat.clearSelection(); // flush the pending write-back so no timer leaks into later tests
});

test("an optimistic send clears the seeded state so a mid-prompt reload defers again", async () => {
  await write("alice", "i1", "s1", [row(1)]);
  const chat = useChatStore();
  chat.select("i1", "s1");
  await vi.waitFor(() => expect(chat.messages.map((m) => m.id)).toEqual([1])); // seeded
  rpc.mockReturnValue(new Promise(() => {}));
  void chat.send("hello"); // pushes an optimistic row → transcript no longer seed-only
  getMock.mockResolvedValue({ messages: [row(1), row(2, "hello")], hasMore: false });
  await chat.loadHistory();
  // Guard defers: the optimistic row (id undefined until the RPC settles) is
  // protected. Asserting on ids distinguishes defer ([1, undefined]) from a
  // full-page replace ([1, 2]) — texts would be identical either way.
  expect(chat.messages.map((m) => m.id)).toEqual([1, undefined]);
});

test("write-back fires on the debounce timer without a session switch", async () => {
  // Fake only the debounce's timer — fake-indexeddb's scheduling must stay real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const chat = useChatStore();
    chat.select("i1", "s1");
    getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
    await chat.loadHistory();
    expect(await read("alice", "i1", "s1")).toBeNull(); // still debounced
    vi.advanceTimersByTime(500);
  } finally {
    vi.useRealTimers();
  }
  expect((await readEventually("alice", "i1", "s1"))!.map((r) => r.id)).toEqual([1]);
});

test("pagehide flushes a pending write-back", async () => {
  const chat = useChatStore();
  chat.select("i1", "s1");
  getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
  await chat.loadHistory();
  window.dispatchEvent(new Event("pagehide"));
  expect((await readEventually("alice", "i1", "s1"))!.map((r) => r.id)).toEqual([1]);
});

test("removing cancels a pending write-back so it cannot resurrect the purged entry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const chat = useChatStore();
    chat.select("i1", "s1");
    getMock.mockResolvedValue({ messages: [row(1)], hasMore: false });
    await chat.loadHistory(); // schedules the debounced write-back
    rpc.mockResolvedValue({ sessions: [], agents: [] });
    await useInstancesStore().removeSession("i1", "s1"); // purge + cancel
    vi.advanceTimersByTime(500); // the cancelled timer must not fire
  } finally {
    vi.useRealTimers();
  }
  await new Promise((r) => setTimeout(r, 20));
  expect(await read("alice", "i1", "s1")).toBeNull();
});

// ── Full-transcript retention (history-retirement): the client IndexedDB copy ──
// These tests pin the cap/merge/paging contract without touching the hub.

test("writeTranscript unions windows by id; incoming wins", async () => {
  await writeTranscript("alice", "i1", "s1", [row(1), row(2), row(3)]);
  await writeTranscript("alice", "i1", "s1", [row(3, "m3-new"), row(4)]);
  const page = await readTranscript("alice", "i1", "s1", "", 100);
  expect(page?.rows.map((r) => r.text)).toEqual(["m1", "m2", "m3-new", "m4"]);
  expect(page?.droppedTotal).toBe(0);
});

test("legacy tail writes feed the transcript (no migration needed)", async () => {
  await write("alice", "i1", "s1", [row(1), row(2)]);
  expect((await readTranscript("alice", "i1", "s1", "", 100))?.rows).toHaveLength(2);
  expect(await read("alice", "i1", "s1")).toHaveLength(2);
});

test("per-session row cap keeps newest and counts evicted rows", async () => {
  const many = Array.from({ length: TRANSCRIPT_MAX_ROWS + 200 }, (_, i) => row(i + 1));
  const result = await writeTranscript("alice", "i1", "s1", many);
  expect(result.dropped).toBe(200);
  const page = await readTranscript("alice", "i1", "s1", "", TRANSCRIPT_MAX_ROWS + 50);
  expect(page?.rows).toHaveLength(TRANSCRIPT_MAX_ROWS);
  expect(page?.rows[0]?.id).toBe(201);
  expect(page?.rows.at(-1)?.id).toBe(TRANSCRIPT_MAX_ROWS + 200);
  expect(page?.droppedTotal).toBe(200);
});

test("attachment file size metadata does not count toward the byte budget", async () => {
  // `size` is the ORIGINAL file size (up to 10MB per attached file); the cache
  // only persists metadata + a capped preview, so fifty photo-rows must all
  // survive the 8MB session budget instead of evicting each other.
  const photo = (id: number): MessageRecordDto => ({
    ...row(id),
    attachments: [{ id: `a${id}`, filename: "photo.jpg", mimeType: "image/jpeg", size: 10 * 1024 * 1024, kind: "image" }],
  });
  const many = Array.from({ length: 50 }, (_, i) => photo(i + 1));
  const result = await writeTranscript("alice", "i1", "s1", many);
  expect(result.dropped).toBe(0);
  expect((await readTranscript("alice", "i1", "s1", "", 100))?.rows).toHaveLength(50);
});

test("oversized previews are stripped but attachment metadata survives", async () => {
  const big = "data:image/jpeg;base64," + "x".repeat(300 * 1024);
  const withBigPreview: MessageRecordDto = {
    ...row(1),
    attachments: [{ id: "a1", filename: "big.jpg", mimeType: "image/jpeg", size: 5 * 1024 * 1024, kind: "image", previewUrl: big }],
  };
  const result = await writeTranscript("alice", "i1", "s1", [withBigPreview]);
  expect(result.dropped).toBe(0);
  const kept = (await readTranscript("alice", "i1", "s1", "", 100))?.rows;
  expect(kept).toHaveLength(1);
  expect(kept![0]!.attachments![0]!.previewUrl).toBeUndefined();
  expect(kept![0]!.attachments![0]).toMatchObject({ filename: "big.jpg", size: 5 * 1024 * 1024 });
});

test("readOlder pages backwards with hasMore", async () => {
  const many = Array.from({ length: 30 }, (_, i) => row(i + 1));
  await writeTranscript("alice", "i1", "s1", many);
  const newest = await readOlder("alice", "i1", "s1", 31, 10);
  expect(newest?.rows.map((r) => r.id)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
  expect(newest?.hasMore).toBe(true);
  const oldest = await readOlder("alice", "i1", "s1", 11, 10);
  expect(oldest?.rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(oldest?.hasMore).toBe(false);
  expect(oldest?.droppedTotal).toBe(0);
});

test("readRow finds one row by id", async () => {
  await writeTranscript("alice", "i1", "s1", [row(1), row(2)]);
  expect((await readRow("alice", "i1", "s1", 2))?.text).toBe("m2");
  expect(await readRow("alice", "i1", "s1", 999)).toBeNull();
});

test("an empty window never wipes the transcript", async () => {
  await writeTranscript("alice", "i1", "s1", [row(1)]);
  await writeTranscript("alice", "i1", "s1", []);
  expect((await readTranscript("alice", "i1", "s1", "", 100))?.rows).toHaveLength(1);
});

test("incarnation mismatch starts a fresh transcript", async () => {
  await writeTranscript("alice", "i1", "s1", [row(1), row(2)], "session-A");
  await writeTranscript("alice", "i1", "s1", [row(9)], "session-B");
  const page = await readTranscript("alice", "i1", "s1", "session-B", 100);
  expect(page?.rows.map((r) => r.id)).toEqual([9]);
  // The predecessor entry no longer resurrects under its old incarnation.
  expect(await readTranscript("alice", "i1", "s1", "session-A", 100)).toBeNull();
});
