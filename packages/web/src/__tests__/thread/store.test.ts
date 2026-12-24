import { describe, expect, it, vi } from "vitest";
import { computed, nextTick } from "vue";
import type { WorkItem } from "@ganglion/xacpx-relay-protocol";
import {
  createThreadEngine,
  mergeThreadEvent,
  scopeKey,
} from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
import {
  deferred,
  fakeClient,
  makeEvent,
  makeInteraction,
  makeMember,
  makePolicy,
  makeRuntimeStatus,
  makeThread,
  makeTurn,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

const scopeA = { instanceId: "i1", threadId: "t1" };
const scopeB = { instanceId: "i1", threadId: "t2" };
const remoteScope = { instanceId: "i1", threadId: "remote" };

describe("thread store scope isolation", () => {
  it("makes a pane created after render visible to reactive consumers", async () => {
    const store = createThreadEngine(fakeClient({}).client);
    const latePane = computed(() => store.pane(scopeB));
    expect(latePane.value).toBeUndefined();
    store.ensurePane(scopeB);
    await nextTick();
    expect(latePane.value?.key).toBe("i1:t2");
  });

  it("uses one key per instance+thread and never shares state across panes", async () => {
    const fake = fakeClient({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        return { thread: makeThread({ id: threadId, title: threadId }) };
      },
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadThread(scopeB);

    expect(scopeKey(scopeA)).toBe("i1:t1");
    expect(store.pane(scopeA)?.key).toBe("i1:t1");
    expect(store.pane(scopeB)?.key).toBe("i1:t2");
    expect(store.pane(scopeA)).not.toBe(store.pane(scopeB));
    store.ensurePane({ instanceId: "i2", threadId: "t1" });
    expect(store.pane({ instanceId: "i2", threadId: "t1" })?.key).toBe("i2:t1");

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1),
    });
    expect(store.pane(scopeA)?.events).toHaveLength(1);
    expect(store.pane(scopeB)?.events).toHaveLength(0);
    expect(store.pane({ instanceId: "i2", threadId: "t1" })?.events).toHaveLength(0);
  });

  it("subscribes once when the first pane is created", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    expect(fake.subscribed()).toBe(false);
    store.ensurePane(scopeA);
    store.ensurePane(scopeB);
    expect(fake.subscribed()).toBe(true);
  });
});

describe("thread store sidebar indexes", () => {
  it("drops a late load-more page after refresh and keeps the newest cursor", async () => {
    const latePage = deferred<{ items: ReturnType<typeof makeThread>[]; nextCursor?: string }>();
    let baseCalls = 0;
    const fake = fakeClient({
      "threads.list": (input) => {
        const query = input as { cursor?: string };
        if (query.cursor === "cursor-old") return latePage.promise;
        baseCalls += 1;
        return baseCalls === 1
          ? { items: [makeThread({ id: "old" })], nextCursor: "cursor-old" }
          : { items: [makeThread({ id: "fresh" })], nextCursor: "cursor-fresh" };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    expect(store.threadListCursor("i1", "session")).toBe("cursor-old");

    const more = store.loadThreads({ instanceId: "i1", kind: "session", cursor: "cursor-old" });
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    expect(store.threadsFor("i1").map((thread) => thread.id)).toEqual(["fresh"]);
    expect(store.threadListCursor("i1", "session")).toBe("cursor-fresh");

    latePage.resolve({ items: [makeThread({ id: "stale" })], nextCursor: "cursor-stale" });
    await more;
    expect(store.threadsFor("i1").map((thread) => thread.id)).toEqual(["fresh"]);
    expect(store.threadListCursor("i1", "session")).toBe("cursor-fresh");
  });

  it("clears loaded pages on refresh so removed rows disappear", async () => {
    const fake = fakeClient({
      "threads.list": (input) => {
        const query = input as { cursor?: string };
        if (query.cursor === "page-2") return { items: [makeThread({ id: "page-two" })] };
        if (query.cursor) return { items: [makeThread({ id: "page-one" })], nextCursor: "page-2" };
        return fake.calls.filter((call) => call.name === "threads.list").length === 1
          ? { items: [makeThread({ id: "old" })], nextCursor: "page-1" }
          : { items: [makeThread({ id: "fresh" })] };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    await store.loadThreads({ instanceId: "i1", kind: "session", cursor: "page-1" });
    expect(store.threadsFor("i1").map((thread) => thread.id).sort()).toEqual(["old", "page-one"]);

    await store.loadThreads({ instanceId: "i1", kind: "session" });
    expect(store.threadsFor("i1").map((thread) => thread.id)).toEqual(["fresh"]);
    expect(store.threadListCursor("i1", "session")).toBeUndefined();
  });

  it("tracks channel turns and clears them on terminal or cleared events", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    const started = makeEvent("t1", 4, {
      kind: "lifecycle",
      turnId: "turn-remote",
      payload: { attemptId: "attempt-1" },
      createdAt: "2026-12-04T00:01:00.000Z",
    });
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 4, event: started });
    expect(store.activeTurn(scopeA)).toMatchObject({
      turnId: "turn-remote",
      startedAt: "2026-12-04T00:01:00.000Z",
      state: "running",
    });
    expect(store.pane(scopeA)).toBeUndefined();

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 5,
      event: makeEvent("t1", 5, {
        kind: "lifecycle",
        turnId: "turn-remote",
        payload: { action: "turn.settled", turnTerminal: true, turnStatus: "completed" },
      }),
    });
    expect(store.activeTurn(scopeA)).toBeUndefined();

    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 6, event: started });
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 7,
      event: makeEvent("t1", 7, { kind: "lifecycle", turnId: "turn-remote", payload: { reason: "boom" } }),
    });
    expect(store.activeTurn(scopeA)).toBeUndefined();

    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 8, event: started });
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 9,
      event: makeEvent("t1", 9, { kind: "lifecycle", payload: { clearEpoch: 1 } }),
    });
    expect(store.activeTurn(scopeA)).toBeUndefined();
  });

  it("waits for every member before ending a multi-member turn", () => {
    const store = createThreadEngine(fakeClient({}).client);
    const start = (seq: number, workItemId: string) => makeEvent("t1", seq, {
      kind: "lifecycle",
      turnId: "turn-group",
      workItemId,
      payload: { attemptId: `attempt-${workItemId}` },
    });
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 1, event: start(1, "wi-1") });
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 2, event: start(2, "wi-2") });
    expect(store.activeTurn(scopeA)?.turnId).toBe("turn-group");

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: makeEvent("t1", 3, {
        kind: "lifecycle",
        turnId: "turn-group",
        workItemId: "wi-1",
        payload: { status: "completed" },
      }),
    });
    expect(store.activeTurn(scopeA)?.turnId).toBe("turn-group");

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 4,
      event: makeEvent("t1", 4, {
        kind: "lifecycle",
        turnId: "turn-group",
        workItemId: "wi-2",
        payload: { status: "completed" },
      }),
    });
    expect(store.activeTurn(scopeA)).toBeUndefined();
  });

  it("keeps a turn active when the protocol explicitly says turnTerminal false", () => {
    const store = createThreadEngine(fakeClient({}).client);
    const start = (seq: number, workItemId: string) => makeEvent("t1", seq, {
      kind: "lifecycle",
      turnId: "turn-mixed",
      workItemId,
      payload: { action: "turn.started", attemptId: `attempt-${workItemId}` },
    });
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 1, event: start(1, "wi-1") });
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 2, event: start(2, "wi-2") });

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: makeEvent("t1", 3, {
        kind: "lifecycle",
        turnId: "turn-mixed",
        workItemId: "wi-1",
        payload: { action: "turn.settled", turnTerminal: false, turnStatus: "running" },
      }),
    });
    expect(store.activeTurn(scopeA)?.turnId).toBe("turn-mixed");

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 4,
      event: makeEvent("t1", 4, {
        kind: "lifecycle",
        turnId: "turn-mixed",
        workItemId: "wi-2",
        payload: { action: "turn.settled", turnTerminal: true, turnStatus: "completed" },
      }),
    });
    expect(store.activeTurn(scopeA)).toBeUndefined();
  });

  it("does not revive a turn when its send reply arrives after the terminal frame", async () => {
    const response = deferred<{ turn: ReturnType<typeof makeTurn>; event: ReturnType<typeof makeEvent> }>();
    const fake = fakeClient({ "turns.send": () => response.promise });
    const store = createThreadEngine(fake.client);
    const sending = store.send(scopeA, { text: "hello" });

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 5,
      event: makeEvent("t1", 5, {
        kind: "lifecycle",
        turnId: "turn-late-send",
        payload: { action: "turn.settled", turnTerminal: true, turnStatus: "completed" },
      }),
    });
    response.resolve({
      turn: makeTurn("t1", { id: "turn-late-send", state: "accepted" }),
      event: makeEvent("t1", 6, { turnId: "turn-late-send", payload: { text: "hello" } }),
    });
    await sending;

    expect(store.activeTurn(scopeA)).toBeUndefined();
    expect(store.pane(scopeA)?.turns.find((turn) => turn.id === "turn-late-send")?.state).toBe("terminal");
  });

  it("only clears the cancelled turn, not another active turn on the same thread", async () => {
    const fake = fakeClient({
      "turns.cancel": () => ({ turn: makeTurn("t1", { id: "turn-old", state: "terminal" }) }),
    });
    const store = createThreadEngine(fake.client);
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1, {
        kind: "lifecycle",
        turnId: "turn-current",
        payload: { action: "turn.started", attemptId: "attempt-current" },
      }),
    });

    await store.cancel(scopeA, { runId: "turn-old" });
    expect(store.activeTurn(scopeA)?.turnId).toBe("turn-current");
  });

  it("clears the sidebar account caches when the account namespace changes", async () => {
    const fake = fakeClient({
      "threads.list": () => ({
        items: [makeThread({ id: "t1" })],
        nextCursor: "page-2",
      }),
      "interactions.list": () => ({
        interactions: [makeInteraction("t1", { id: "open-account" })],
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    await store.loadInstanceInteractions("i1");
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1, {
        kind: "lifecycle",
        turnId: "turn-account",
        payload: { action: "turn.started", attemptId: "attempt-account" },
      }),
    });

    expect(store.activeTurn(scopeA)?.turnId).toBe("turn-account");
    expect(store.pendingApprovalCount(scopeA)).toBe(1);
    expect(Object.keys(store.data.listEpochs)).not.toHaveLength(0);
    expect(Object.keys(store.data.interactionsByInstance)).not.toHaveLength(0);
    expect(Object.keys(store.data.threadSequences)).not.toHaveLength(0);

    store.setRecentNamespace("relay:other");

    expect(store.activeTurn(scopeA)).toBeUndefined();
    expect(store.pendingApprovalCount(scopeA)).toBe(0);
    expect(store.data.listEpochs).toEqual({});
    expect(store.data.listCursors).toEqual({});
    expect(store.data.lists).toEqual({});
    expect(store.data.interactionsByInstance).toEqual({});
    expect(store.data.threadSequences).toEqual({});
  });

  it("drops late create, update and fork replies after an account switch", async () => {
    const created = deferred<{ thread: ReturnType<typeof makeThread> }>();
    const updated = deferred<{ thread: ReturnType<typeof makeThread> }>();
    const forked = deferred<{ thread: ReturnType<typeof makeThread> }>();
    const fake = fakeClient({
      "threads.create": () => created.promise,
      "threads.update": () => updated.promise,
      "threads.fork": () => forked.promise,
    });
    const store = createThreadEngine(fake.client);
    const p = store.ensurePane(scopeA);
    p.thread = makeThread({ id: "t1", title: "Alice only" });

    const pendingCreate = store.createThread({ instanceId: "i1", kind: "session", title: "Alice new" });
    const pendingUpdate = store.updateThread(scopeA, { title: "Alice renamed" });
    const pendingFork = store.forkThread(scopeA, {});
    store.setRecentNamespace("relay:bob");

    created.resolve({ thread: makeThread({ id: "t-alice-new", title: "Alice new" }) });
    updated.resolve({ thread: makeThread({ id: "t1", title: "Alice renamed" }) });
    forked.resolve({ thread: makeThread({ id: "t-alice-fork", title: "Alice fork" }) });
    await Promise.all([pendingCreate, pendingUpdate, pendingFork]);

    expect(store.data.lists).toEqual({});
    expect(p.thread).toBeNull();
  });

  it("clears warm panes and drops late queue/member replies after an account switch", async () => {
    const queue = deferred<{ items: WorkItem[] }>();
    const members = deferred<{ members: ReturnType<typeof makeMember>[] }>();
    const fake = fakeClient({
      "turns.queue.list": () => queue.promise,
      "participants.list": () => members.promise,
    });
    const store = createThreadEngine(fake.client);
    const p = store.ensurePane(scopeA);
    p.thread = makeThread({ id: "t1" });
    p.events = [makeEvent("t1", 1, { payload: { text: "Alice only" } })];
    p.members = [makeMember("t1")];
    p.queue = [{
      id: "queue-alice",
      threadId: "t1",
      turnId: "turn-alice",
      kind: "member-turn",
      state: "queued",
      dependsOn: [],
      attempt: 0,
      revision: 1,
    }];
    const pendingQueue = store.loadQueue(scopeA);
    const pendingMembers = store.loadMembers(scopeA);

    store.setRecentNamespace("relay:bob");
    expect(p.thread).toBeNull();
    expect(p.events).toEqual([]);
    expect(p.members).toEqual([]);
    expect(p.queue).toEqual([]);

    queue.resolve({
      items: [{
        id: "queue-bob",
        threadId: "t1",
        turnId: "turn-bob",
        kind: "member-turn",
        state: "queued",
        dependsOn: [],
        attempt: 0,
        revision: 1,
      }],
    });
    members.resolve({ members: [makeMember("t1", { id: "bob-member" })] });
    await Promise.all([pendingQueue, pendingMembers]);

    expect(p.queue).toEqual([]);
    expect(p.members).toEqual([]);
  });

  it("refreshes queued work for mounted panes after reconnect", async () => {
    const fake = fakeClient({
      "turns.queue.list": () => ({ items: [] }),
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, nextSeq: 0, clearEpoch: 0, revision: 1 }),
    });
    const store = createThreadEngine(fake.client);
    store.openPane(scopeA);
    await store.resync();

    expect(fake.calls.some((call) => call.name === "turns.queue.list")).toBe(true);
  });

  it("reconciles a badge-only active turn against timeline replay after reconnect", async () => {
    const fake = fakeClient({
      "threads.list": () => ({ items: [] }),
      "threads.timeline.get": () => ({
        events: [makeEvent("t1", 5, {
          kind: "lifecycle",
          turnId: "turn-away",
          payload: { action: "turn.settled", turnTerminal: true, turnStatus: "completed" },
        })],
        hasMore: false,
        nextSeq: 5,
        clearEpoch: 0,
        revision: 1,
      }),
      "interactions.list": () => ({ interactions: [] }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 4,
      event: makeEvent("t1", 4, {
        kind: "lifecycle",
        turnId: "turn-away",
        payload: { action: "turn.started", attemptId: "attempt-away" },
      }),
    });
    expect(store.activeTurn(scopeA)?.turnId).toBe("turn-away");

    fake.reconnect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.activeTurn(scopeA)).toBeUndefined();
  });

  it("refreshes interactions once per instance on reconnect without replaying cached panes", async () => {
    const fake = fakeClient({
      "threads.list": () => ({ items: [] }),
      "threads.get": (input) => ({ thread: makeThread({ id: (input as { threadId: string }).threadId }) }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
      "interactions.list": () => ({ interactions: [] }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    store.openPane(scopeA);
    store.openPane(scopeB);
    fake.calls.length = 0;

    fake.reconnect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.calls.filter((call) => call.name === "interactions.list")).toHaveLength(1);
    expect(fake.calls.find((call) => call.name === "interactions.list")?.input).toMatchObject({ instanceId: "i1" });
    expect(fake.calls.filter((call) => call.name === "threads.get")).toHaveLength(2);
    expect(fake.calls.filter((call) => call.name === "threads.timeline.get")).toHaveLength(2);
  });

  it("keeps the previous list page and cursor when a refresh fails", async () => {
    let baseCalls = 0;
    const fake = fakeClient({
      "threads.list": (input) => {
        if ((input as { cursor?: string }).cursor) return { items: [] };
        baseCalls += 1;
        if (baseCalls > 1) throw new Error("offline");
        return { items: [makeThread({ id: "kept" })], nextCursor: "cursor-kept" };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    expect(store.threadListCursor("i1", "session")).toBe("cursor-kept");

    await expect(store.loadThreads({ instanceId: "i1", kind: "session" })).rejects.toThrow("offline");
    expect(store.threadsForKinds("i1", ["session"]).map((thread) => thread.id)).toEqual(["kept"]);
    expect(store.threadListCursor("i1", "session")).toBe("cursor-kept");
  });

  it("keeps the CommandPalette no-kind cache out of the sidebar kind source", async () => {
    const fake = fakeClient({
      "threads.list": (input) => {
        const query = input as { kind?: string };
        if (query.kind === "session") return { items: [makeThread({ id: "authoritative" })] };
        if (!query.kind) return { items: [makeThread({ id: "search-cache" })] };
        return { items: [] };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });
    await store.loadThreads({ instanceId: "i1" });

    expect(store.threadsFor("i1").map((thread) => thread.id).sort()).toEqual(["authoritative", "search-cache"]);
    expect(store.threadsForKinds("i1", ["session"]).map((thread) => thread.id)).toEqual(["authoritative"]);
  });

  it("shares pending approvals per instance without opening a pane", async () => {
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: [
        makeInteraction("t1", { id: "open-1" }),
        makeInteraction("t1", { id: "answered-1", status: "answered" }),
        makeInteraction("t2", { id: "open-2" }),
      ] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadInstanceInteractions("i1");
    expect(store.pendingApprovalCount(scopeA)).toBe(1);
    expect(store.pendingApprovalCount(scopeB)).toBe(1);
    expect(store.pane(scopeA)).toBeUndefined();

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "open-1", status: "answered" }),
    });
    expect(store.pendingApprovalCount(scopeA)).toBe(0);
    expect(store.pendingApprovalCount(scopeB)).toBe(1);
  });

  it("keeps realtime approvals that arrive while a cold snapshot is in flight", async () => {
    const snapshot = deferred<{ interactions: ReturnType<typeof makeInteraction>[] }>();
    const fake = fakeClient({
      "interactions.list": () => snapshot.promise,
    });
    const store = createThreadEngine(fake.client);
    const loading = store.loadInstanceInteractions("i1");
    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t2", { id: "open-live" }),
    });
    snapshot.resolve({ interactions: [makeInteraction("t1", { id: "open-snapshot" })] });
    await loading;

    expect(store.pendingApprovalCount(scopeA)).toBe(1);
    expect(store.pendingApprovalCount(scopeB)).toBe(1);
  });
});

describe("thread store timeline", () => {
  it("merges live streaming updates by event id and keeps seq order", () => {
    const events = mergeThreadEvent([makeEvent("t1", 1), makeEvent("t1", 3)], makeEvent("t1", 2));
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3]);
    const updated = mergeThreadEvent(events, makeEvent("t1", 2, { payload: { text: "updated" } }));
    expect(updated).toHaveLength(3);
    expect(updated[1]?.payload).toEqual({ text: "updated" });
  });

  it("loads a cold page, prepends older events and keeps the live buffer", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": (input) => {
        const before = (input as { beforeSeq?: number }).beforeSeq;
        // The cold page already carries three rounds, so the round pager stops
        // after one request and leaves the older page for loadOlder.
        return before === undefined
          ? {
            events: [
              makeEvent("t1", 4),
              makeEvent("t1", 6, { kind: "trace" }),
              makeEvent("t1", 8),
              makeEvent("t1", 10, { kind: "trace" }),
              makeEvent("t1", 11),
              makeEvent("t1", 12, { kind: "trace" }),
            ],
            hasMore: true,
            nextSeq: 12,
            clearEpoch: 0,
            revision: 1,
          }
          : {
            events: [makeEvent("t1", 1), makeEvent("t1", 2, { kind: "trace" }), makeEvent("t1", 3, { kind: "trace" })],
            hasMore: false,
            nextSeq: 12,
            clearEpoch: 0,
            revision: 1,
          };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scopeA);
    expect(store.pane(scopeA)?.events.map((event) => event.seq)).toEqual([4, 6, 8, 10, 11, 12]);

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 13,
      event: makeEvent("t1", 13),
    });
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 10,
      event: makeEvent("t1", 10, { payload: { text: "stream update" } }),
    });

    const page = await store.loadOlder(scopeA);
    expect(page?.hasMore).toBe(false);
    expect(fake.calls.at(-1)?.input).toMatchObject({ beforeSeq: 4, limit: 200 });
    expect(store.pane(scopeA)?.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 6, 8, 10, 11, 12, 13]);
    expect(store.pane(scopeA)?.events[6]?.payload).toEqual({ text: "stream update" });
  });

  it("ignores a stale timeline response that resolves after a newer one", async () => {
    const first = deferred<Record<string, unknown>>();
    let call = 0;
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": () => {
        call += 1;
        return call === 1
          ? first.promise
          : { events: [makeEvent("t1", 20)], hasMore: false, nextSeq: 20, clearEpoch: 0, revision: 2 };
      },
    });
    const store = createThreadEngine(fake.client);
    const older = store.loadTimeline(scopeA);
    await store.loadTimeline(scopeA);
    expect(store.pane(scopeA)?.events.map((event) => event.seq)).toEqual([20]);
    first.resolve({ events: [makeEvent("t1", 1)], hasMore: true, nextSeq: 1, clearEpoch: 0, revision: 1 });
    await older;
    expect(store.pane(scopeA)?.events.map((event) => event.seq)).toEqual([20]);
    expect(store.pane(scopeA)?.revision).toBe(2);
  });
});

describe("thread store actions", () => {
  it("covers list/create/update/archive/fork/clear/delete", async () => {
    const fake = fakeClient({
      "threads.list": () => ({ items: [makeThread({ id: "t1", title: "one" })] }),
      "threads.create": () => ({ thread: makeThread({ id: "t2", title: "two" }) }),
      "threads.update": (input) => {
        const payload = input as { title?: string; settings?: { clear?: boolean } };
        return {
          thread: makeThread({
            id: "t1",
            title: payload.title ?? "one",
            ...(payload.settings?.clear ? { clearEpoch: 2 } : {}),
          }),
        };
      },
      "threads.archive": () => ({ thread: makeThread({ id: "t1", title: "one", status: "archived" }) }),
      "threads.fork": () => ({ thread: makeThread({ id: "t3", title: "fork" }) }),
      "threads.delete": () => ({ ok: true }),
      "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 1 }),
    });
    const store = createThreadEngine(fake.client);
    const page = await store.loadThreads({ instanceId: "i1" });
    expect(page.items).toHaveLength(1);
    expect(store.pane(scopeA)).toBeUndefined();

    await store.createThread({ instanceId: "i1", kind: "session", agent: "codex" });
    expect(store.data.lists[Object.keys(store.data.lists)[0]!]?.items.map((thread) => thread.id)).toEqual(["t2", "t1"]);

    expect((await store.updateThread(scopeA, { title: "renamed" })).title).toBe("renamed");
    expect((await store.archiveThread(scopeA, true)).status).toBe("archived");
    const forked = await store.forkThread(scopeA);
    expect(forked.id).toBe("t3");

    await store.loadTimeline(scopeA);
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 1, event: makeEvent("t1", 1) });
    const cleared = await store.clearThread(scopeA);
    expect(cleared.clearEpoch).toBe(2);
    expect(store.pane(scopeA)?.events).toEqual([]);
    expect(fake.calls.at(-1)?.input).toMatchObject({ settings: { clear: true } });

    await store.deleteThread(scopeA, "detach");
    expect(store.pane(scopeA)).toBeUndefined();
  });

  it("applies switch CAS and ignores a stale switch failure", async () => {
    const first = deferred<Record<string, unknown>>();
    let call = 0;
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", revision: 1 }) }),
      "threads.switch.set": () => {
        call += 1;
        return call === 1
          ? first.promise
          : { thread: makeThread({ id: "t1", revision: 3, switchTarget: { agent: "claude" } }) };
      },
      "threads.switch.cancel": () => ({ thread: makeThread({ id: "t1", revision: 4 }) }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);

    const stale = store.switchSet(scopeA, { agent: "old" }, 1);
    await store.switchSet(scopeA, { agent: "claude" }, 1);
    expect(fake.calls.filter((entry) => entry.name === "threads.switch.set").every((entry) => (entry.input as { expectedRevision?: number }).expectedRevision === 1)).toBe(true);
    expect(store.pane(scopeA)?.switchPending).toBeNull();
    first.reject(new Error("late failure"));
    await expect(stale).rejects.toThrow("late failure");
    expect(store.pane(scopeA)?.switchError).toBeNull();

    await store.switchCancel(scopeA, 4);
    expect(store.pane(scopeA)?.thread?.revision).toBe(4);
  });

  it("sends turns, cancels them and loads queue/run/trace state", async () => {
    const turn = makeTurn("t1");
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "turns.send": () => ({ turn, event: makeEvent("t1", 5, { payload: { text: "hello" } }) }),
      "turns.cancel": () => ({ turn: makeTurn("t1", { state: "terminal" }) }),
      "turns.queue.list": () => ({ items: [] }),
      "turns.queue.cancel": () => ({ ok: true }),
      "turns.runs.list": () => ({ items: [turn] }),
      "turns.runs.get": () => ({ turn, workItems: [], attempts: [] }),
      "turns.trace.get": () => ({ events: [], hasMore: false, recordingState: "complete" }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.send(scopeA, { text: "hello" });
    expect(store.pane(scopeA)?.turns).toHaveLength(1);
    expect(store.pane(scopeA)?.events.map((event) => event.seq)).toEqual([5]);
    expect((fake.calls.find((entry) => entry.name === "turns.send")?.input as { requestId: string }).requestId).toMatch(/.+/);

    await store.cancel(scopeA, { runId: turn.id });
    expect(store.pane(scopeA)?.turns[0]?.state).toBe("terminal");
    await store.loadQueue(scopeA);
    await store.loadRuns(scopeA);
    expect(store.pane(scopeA)?.runs).toHaveLength(1);
    await store.loadRun(scopeA, turn.id);
    expect(store.pane(scopeA)?.runDetail?.turn.id).toBe(turn.id);
    await store.loadTrace(scopeA, turn.id);
    expect(store.pane(scopeA)?.trace?.recordingState).toBe("complete");
  });

  it("keeps remote runtime caches under the execution instance only", async () => {
    const fake = fakeClient({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        return {
          thread: threadId === "remote"
            ? makeThread({
              id: threadId,
              executionInstanceId: "i2",
              executionDriver: "claude",
              workspaceId: "w1",
              switchTarget: { agent: "claude", executionInstanceId: "i2" },
            })
            : makeThread({ id: threadId, workspaceId: "w1", switchTarget: { agent: "codex" } }),
        };
      },
      "runtime.models.get": (input) => {
        const payload = input as { instanceId: string; executionInstanceId?: string };
        return { models: [{ modelId: payload.executionInstanceId === "i2" ? "remote-model" : "owner-model" }] };
      },
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "remote.agents.list": () => ({ agents: [{
        name: "claude",
        driver: "claude",
        configured: true,
        installed: "builtin",
        modelCandidates: ["sonnet", "opus"],
      }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace()] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(remoteScope);
    store.data.runtimes.i1 = {
      executionInstanceId: "i1",
      models: [{ modelId: "owner-cache" }],
      modelsLoading: false,
      capabilitiesLoading: false,
      healthLoading: false,
      error: null,
      modelsEpoch: 0,
      capabilitiesEpoch: 0,
      healthEpoch: 0,
    };

    const models = await store.loadModels(remoteScope);
    expect(models.map((model) => model.modelId)).toEqual(["remote-model"]);
    expect(fake.calls.find((entry) => entry.name === "runtime.models.get")?.input).toEqual({
      instanceId: "i1",
      executionInstanceId: "i2",
      agent: "claude",
      workspace: "w1",
    });
    expect(store.driverFor(remoteScope)).toBe("claude");
    expect(store.modelsFor(remoteScope).map((model) => model.modelId)).toEqual(["remote-model"]);

    await store.loadWorkspaces(remoteScope);
    expect(store.workspacesFor(remoteScope)).toHaveLength(1);
    expect(fake.calls.find((entry) => entry.name === "workspaces.list")?.input).toEqual({
      instanceId: "i2",
    });
    await store.loadRemoteAgents("i2");
    expect(store.remoteAgentsFor("i2")).toEqual([{
      name: "claude",
      driver: "claude",
      configured: true,
      installed: "builtin",
      modelCandidates: ["sonnet", "opus"],
    }]);
  });

  it("does not call runtime models without a resolved agent/workspace", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    const models = await store.loadModels(scopeA);
    expect(models).toEqual([]);
    expect(fake.calls.some((entry) => entry.name === "runtime.models.get")).toBe(false);
  });

  it("routes interaction responses to the asking thread", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "interactions.list": () => ({
        interactions: [
          makeInteraction("t1", { id: "open-1" }),
          makeInteraction("t2", { id: "foreign" }),
        ],
      }),
      "interactions.respond": () => ({
        interaction: makeInteraction("t1", { id: "open-1", status: "answered", answer: "yes" }),
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    const list = await store.loadInteractions(scopeA);
    expect(list.map((interaction) => interaction.id)).toEqual(["open-1"]);
    const answered = await store.respondInteraction(scopeA, "open-1", "yes");
    expect(answered.status).toBe("answered");
    expect(store.pane(scopeA)?.interactions[0]?.status).toBe("answered");
  });

  it("responds to an instance interaction without creating an unrelated pane", async () => {
    const fake = fakeClient({
      "interactions.respond": () => ({ interaction: makeInteraction("t1", { id: "open-1", status: "answered", answer: "yes" }) }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scopeA);
    store.pane(scopeA)!.interactions = [makeInteraction("t1", { id: "open-1" })];

    await store.respondInteractionOnInstance("i1", "open-1", "yes");
    expect(store.pane(scopeA)?.interactions[0]?.status).toBe("answered");
    expect(store.pane(scopeB)).toBeUndefined();
  });

  it("loads and mutates participants and policy", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "participants.list": () => ({ members: [makeMember("t1")] }),
      "participants.mutate": (input) => {
        const payload = input as { action: "add" | "update"; participantId?: string };
        return { member: makeMember("t1", { id: payload.participantId ?? "member-new", role: "lead" }) };
      },
      "participants.remove": () => ({ ok: true }),
      "policies.get": () => ({ policy: makePolicy() }),
      "policies.update": () => ({ policy: makePolicy({ memory: "off" }), revision: 2 }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadMembers(scopeA);
    expect(store.pane(scopeA)?.members).toHaveLength(1);
    const added = await store.mutateParticipant(scopeA, { action: "add", botId: "b1" });
    expect(added.id).toBe("member-new");
    await store.mutateParticipant(scopeA, { action: "update", participantId: "member-new", role: "lead" });
    await store.removeParticipant(scopeA, "member-new");
    expect(store.pane(scopeA)?.members.map((member) => member.id)).not.toContain("member-new");

    expect((await store.loadPolicy(scopeA)).memory).toBe("on");
    expect((await store.updatePolicy(scopeA, { memory: "off" })).memory).toBe("off");
  });

  it("merges runtime status and plugin events into global caches", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.ingest({ type: "runtime.status", status: makeRuntimeStatus("i1", { driver: "codex" }) });
    expect(store.data.remoteInstances).toEqual([makeRuntimeStatus("i1", { driver: "codex" })]);
    expect(store.data.runtimes.i1?.health?.driver).toBe("codex");

    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 3 });
    expect(store.data.pluginStates.acme).toEqual({ pluginId: "acme", enabled: true, revision: 3 });
    store.ingest({
      type: "terminal.output",
      instanceId: "i1",
      terminalId: "term-1",
      generation: "g1",
      epoch: 2,
      sequence: 4,
      dataBase64: "aGk=",
    });
    expect(store.data.terminals["term-1"]).toEqual({ generation: "g1", epoch: 2, sequence: 4, dataBase64: "aGk=" });
  });

  it("loads remote instances, workspaces, health and plugin manifests", async () => {
    const plugin = {
      id: "acme",
      name: "Acme",
      version: "1.0.0",
      enabled: true,
      revision: 1,
      rpcs: [],
    };
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i2")] }),
      "runtime.health.get": () => ({ status: makeRuntimeStatus("i1", { driver: "codex" }) }),
      "workspaces.mutate": () => ({ workspace: makeWorkspace("w2") }),
      "plugins.list": () => ({ plugins: [plugin] }),
      "plugins.set": () => ({ plugin: { ...plugin, enabled: false, revision: 2 } }),
    });
    const store = createThreadEngine(fake.client);
    expect(await store.loadRemoteInstances()).toEqual([makeRuntimeStatus("i2")]);
    expect((await store.loadHealth(scopeA)).driver).toBe("codex");

    const workspace = await store.mutateWorkspace(scopeA, {
      action: "rename",
      workspaceId: "w2",
      name: "renamed",
      executionInstanceId: "i2",
    });
    expect(workspace.id).toBe("w2");
    expect(fake.calls.find((entry) => entry.name === "workspaces.mutate")?.input).toMatchObject({
      instanceId: "i1",
      executionInstanceId: "i2",
      action: "rename",
    });

    expect((await store.listPlugins())[0]?.id).toBe("acme");
    expect((await store.setPlugin("acme", false)).enabled).toBe(false);
    expect(store.data.plugins[0]?.enabled).toBe(false);
  });

  it("seeds the local instance from host metadata when no remote connector reports it", async () => {
    const fake = fakeClient(
      { "remote.instances.list": () => ({ instances: [] }) },
      { config: async () => ({ hostMode: "local", defaultInstanceId: "d47b4c36-local" }) },
    );
    const store = createThreadEngine(fake.client);

    expect(await store.loadRemoteInstances()).toEqual([
      { instanceId: "d47b4c36-local", online: true, capabilities: [] },
    ]);
    expect(store.data.remoteInstances).toHaveLength(1);
  });

  it("uses /api/instances to complete a local default that remote discovery omitted", async () => {
    const fake = fakeClient(
      {
        "remote.instances.list": () => ({ instances: [makeRuntimeStatus("remote")] }),
      },
      {
        config: async () => ({ hostMode: "local", defaultInstanceId: "local" }),
        instances: async () => ({ instances: [{ id: "local", name: "This machine", online: true }] }),
      },
    );
    const store = createThreadEngine(fake.client);

    expect(await store.loadRemoteInstances()).toEqual([
      { instanceId: "local", online: true, capabilities: [] },
      makeRuntimeStatus("remote"),
    ]);
    expect(store.instanceNameFor("local")).toBe("This machine");
  });

  it("merges Relay instance names with host names and falls back to the instance id", async () => {
    const uuid = "d47b4c36-14a2-43b4-a611-7eda04a8fdf3";
    const fake = fakeClient(
      {
        "remote.instances.list": () => ({
          instances: [
            { instanceId: uuid, online: true, capabilities: [], name: "Gadzan-LEGION" },
            { instanceId: "remote-2", online: true, capabilities: [] },
          ],
        }),
      },
      {
        config: async () => ({ hostMode: "relay" }),
        instances: async () => ({
          instances: [
            { id: uuid, name: "Host copy", online: true },
            { id: "remote-2", name: "Office-Runner", online: true },
          ],
        }),
      },
    );
    const store = createThreadEngine(fake.client);

    await store.loadRemoteInstances();
    expect(store.instanceNameFor(uuid)).toBe("Gadzan-LEGION");
    expect(store.instanceNameFor("remote-2")).toBe("Office-Runner");
    expect(store.instanceNameFor("missing")).toBe("missing");
  });

  it("keeps a remote local entry and does not duplicate it", async () => {
    const local = makeRuntimeStatus("local", { online: false });
    const fake = fakeClient(
      { "remote.instances.list": () => ({ instances: [local, makeRuntimeStatus("remote")] }) },
      { config: async () => ({ hostMode: "local", defaultInstanceId: "local" }) },
    );
    const store = createThreadEngine(fake.client);

    expect(await store.loadRemoteInstances()).toEqual([local, makeRuntimeStatus("remote")]);
  });

  it("uses /api/instances when the local config carries no default instance", async () => {
    const fake = fakeClient(
      { "remote.instances.list": () => ({ instances: [] }) },
      {
        config: async () => ({ hostMode: "local" }),
        instances: async () => ({ instances: [{ id: "local", name: "This machine", online: false }] }),
      },
    );
    const store = createThreadEngine(fake.client);

    expect(await store.loadRemoteInstances()).toEqual([
      { instanceId: "local", online: false, capabilities: [] },
    ]);
  });

  it("does not fabricate a local instance on a Relay host", async () => {
    const fake = fakeClient(
      { "remote.instances.list": () => ({ instances: [] }) },
      { config: async () => ({ hostMode: "relay" }) },
    );
    const store = createThreadEngine(fake.client);

    expect(await store.loadRemoteInstances()).toEqual([]);
  });

  it("mutates an instance workspace cache without requiring a thread scope", async () => {
    const fake = fakeClient({
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "workspaces.mutate": (input) => {
        const mutation = input as { action: string; name?: string; cwd?: string; workspaceId?: string };
        if (mutation.action === "create") return { workspace: { ...makeWorkspace("w2"), name: mutation.name!, cwd: mutation.cwd! } };
        if (mutation.action === "rename") return { workspace: { ...makeWorkspace(mutation.workspaceId!), name: mutation.name! } };
        return { workspace: makeWorkspace(mutation.workspaceId!) };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadInstanceWorkspaces("i1");
    await store.mutateInstanceWorkspace("i1", { action: "create", name: "two", cwd: "/two" });
    await store.mutateInstanceWorkspace("i1", { action: "rename", workspaceId: "w1", name: "one" });
    expect(store.data.workspaces.i1?.map((workspace) => workspace.name)).toEqual(["one", "two"]);
    await store.mutateInstanceWorkspace("i1", { action: "remove", workspaceId: "w1" });
    expect(store.data.workspaces.i1?.map((workspace) => workspace.id)).toEqual(["w2"]);
  });

  it("keeps a dedicated workspace out of the public cache but resolves it for its owning Bot", async () => {
    const dedicated = makeWorkspace("bot-private", { name: "bot-private", cwd: "/private", kind: "dedicated" });
    const fake = fakeClient({
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1"), dedicated] }),
    });
    const store = createThreadEngine(fake.client);
    expect(await store.loadInstanceWorkspaces("i1")).toEqual([makeWorkspace("w1")]);
    expect(store.data.workspaces.i1?.map((workspace) => workspace.id)).toEqual(["w1"]);

    const scope = { instanceId: "i1", threadId: "bot" };
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({
      id: "bot",
      kind: "direct",
      settings: { botWorkspace: { managed: true, workspaceId: "bot-private", name: "bot-private", path: "/private" } },
    });
    expect(store.workspacesFor(scope)).toEqual([makeWorkspace("w1"), dedicated]);
  });

  it("unsubscribes and clears every pane on dispose", () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.ensurePane(scopeA);
    store.dispose();
    expect(fake.subscribed()).toBe(false);
    expect(store.pane(scopeA)).toBeUndefined();
  });

  it("refreshes open panes after the realtime socket returns without replacing them", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Scoped" }) }),
      "threads.timeline.get": () => ({
        events: [makeEvent("t1", 1)],
        hasMore: false,
        clearEpoch: 0,
        revision: 1,
      }),
      "interactions.list": () => ({ interactions: [] }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
    });
    const store = createThreadEngine(fake.client);
    store.openPane(scopeA);
    await store.loadThread(scopeA);
    await store.loadTimeline(scopeA);
    const paneBefore = store.pane(scopeA);
    fake.calls.length = 0;

    fake.reconnect();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.calls.map((entry) => entry.name)).toEqual(expect.arrayContaining([
      "threads.get",
      "threads.timeline.get",
      "interactions.list",
      "remote.instances.list",
      "plugins.list",
    ]));
    expect(store.pane(scopeA)).toBe(paneBefore);
    expect(store.pane(scopeA)?.events.map((event) => event.id)).toEqual(["event-t1-1"]);

    fake.unauthorized();
    expect(store.data.authRequired).toBe(true);
    store.setAuthToken("relay-token");
    expect(fake.tokens).toEqual(["relay-token"]);
    expect(store.data.authRequired).toBe(false);
  });
});

describe("thread store slash commands", () => {
  it("loads commands once and tolerates a kernel without CommandsPlugin", async () => {
    const fake = fakeClient({
      "plugin.commands.list": () => ({ commands: [
        { name: "/help", aliases: [], description: "List commands" },
        { name: "/status", aliases: [], description: "Show status" },
      ] }),
    });
    const store = createThreadEngine(fake.client);
    expect(store.commandsFor("i1")).toEqual([]);
    const commands = await store.loadCommands("i1");
    expect(commands.map((command) => command.name)).toEqual(["/help", "/status"]);
    expect(store.commandsFor("i1")).toHaveLength(2);
    await store.loadCommands("i1");
    expect(fake.calls.filter((call) => call.name === "plugin.commands.list")).toHaveLength(1);

    const missing = createThreadEngine(fakeClient({}).client);
    expect(await missing.loadCommands("i1")).toEqual([]);
  });

  it("refreshes a hot command catalog when an installed plugin toggles", async () => {
    let withAcme = false;
    const fake = fakeClient({
      "plugin.commands.list": () => ({ commands: [
        { name: "/help", aliases: [], description: "List commands" },
        ...(withAcme ? [{ name: "/acme", aliases: [], description: "Acme command" }] : []),
      ] }),
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    const names = () => store.commandsFor("i1").map((c) => c.name);
    const listCalls = () => fake.calls.filter((c) => c.name === "plugin.commands.list").length;

    await store.loadCommands("i1");
    expect(names()).toEqual(["/help"]);
    expect(listCalls()).toBe(1);

    // Enable the plugin (kernel publishes after the toggle completes);
    // the already-mounted session's menu must pick up /acme.
    withAcme = true;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    await vi.waitFor(() => expect(names()).toContain("/acme"));
    expect(listCalls()).toBe(2);

    // Disable again: /acme disappears without any reload.
    withAcme = false;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 3 });
    await vi.waitFor(() => expect(names()).not.toContain("/acme"));
    expect(listCalls()).toBe(3);
  });

  it("keeps a cold command catalog cold on plugin.changed (no prefetch)", async () => {
    const fake = fakeClient({
      "plugin.commands.list": () => ({ commands: [] }),
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    await nextTick();
    expect(fake.calls.filter((c) => c.name === "plugin.commands.list")).toHaveLength(0);
    expect(store.commandsFor("i1")).toEqual([]);
  });

  it("keeps lawful sourcePluginId values, strips invalid ones, and drops the row when the source plugin toggles off", async () => {
    let acmeOn = true;
    const fake = fakeClient({
      "plugin.commands.list": () => ({ commands: [
        { name: "/help", aliases: [], description: "List commands" },
        ...(acmeOn ? [{ name: "/acme-now", aliases: [], description: "Acme", sourcePluginId: "acme" }] : []),
        { name: "/blank", aliases: [], description: "Blank", sourcePluginId: "  " },
        { name: "/num", aliases: [], description: "Num", sourcePluginId: 42 },
      ] }),
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    await store.loadCommands("i1");
    const byName = () => new Map(store.commandsFor("i1").map((c) => [c.name, c]));
    expect(byName().get("/acme-now")?.sourcePluginId).toBe("acme");
    expect(byName().get("/help")).not.toHaveProperty("sourcePluginId");
    expect(byName().get("/blank")).not.toHaveProperty("sourcePluginId");
    expect(byName().get("/num")).not.toHaveProperty("sourcePluginId");

    acmeOn = false;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 3 });
    await vi.waitFor(() => expect(store.commandsFor("i1").map((c) => c.name)).not.toContain("/acme-now"));
  });

  it("refreshes hot catalogs on reconnect so toggles missed while disconnected land", async () => {
    // A read the catalog, the socket dropped, the backend catalog changed
    // while away (plugin replaced/disabled; an old Hub may never deliver
    // the attributed frame), then the socket reconnects: the mounted
    // session's menu must recover without a reload. Only hot catalogs of
    // online scopes refresh (once per instance); a cold catalog stays cold.
    let acmeOn = false;
    const fake = fakeClient({
      "plugin.commands.list": (input) => ({
        commands: [
          { name: "/help", aliases: [], description: "List commands" },
          ...((input as { instanceId?: string }).instanceId === "i1" && acmeOn
            ? [{ name: "/acme", aliases: [], description: "Acme on i1" }] : []),
        ],
      }),
      "remote.instances.list": () => ({ instances: [
        { instanceId: "i1", name: "one", online: true },
        { instanceId: "i2", name: "two", online: false },
      ] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
      "interactions.list": () => ({ interactions: [] }),
      "threads.list": () => ({ threads: [], nextCursor: null }),
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "relay" });
    const store = createThreadEngine(fake.client);
    const names = (id: string) => store.commandsFor(id).map((c) => c.name);
    const listCallsFor = (id: string) => fake.calls.filter(
      (c) => c.name === "plugin.commands.list" && (c.input as { instanceId?: string }).instanceId === id,
    ).length;

    await store.loadCommands("i1");
    // The realtime subscription (and with it the reconnect listener) is
    // created lazily by ensurePane in the real workbench; mirror that here
    // by opening a pane on i1 so reconnect() reaches resync().
    const scope = { instanceId: "i1", threadId: "t1" };
    store.ensurePane(scope);
    expect(names("i1")).toEqual(["/help"]);
    expect(listCallsFor("i1")).toBe(1);
    // i2 stays cold: no catalog read yet.
    expect(listCallsFor("i2")).toBe(0);

    // While disconnected the backend gains /acme on i1; no event reaches us.
    acmeOn = true;
    fake.reconnect();
    await vi.waitFor(() => expect(names("i1")).toContain("/acme"));
    expect(listCallsFor("i1")).toBe(2);
    // Cold catalog is not warmed by resync.
    expect(listCallsFor("i2")).toBe(0);
    expect(names("i2")).toEqual([]);

    // A warm catalog key with no pane, no turn and no online-list entry
    // (i3 is deliberately absent from remote.instances.list) must still
    // refresh its catalog on reconnect, but restoring the catalog is the
    // only job: the cached-command key alone must not widen the inbox
    // scope (no interactions.list for i3).
    await store.loadCommands("i3");
    const interactionsFor = (id: string) => fake.calls.filter(
      (c) => c.name === "interactions.list"
        && (c.input as { instanceId?: string }).instanceId === id,
    ).length;
    expect(listCallsFor("i3")).toBe(1);
    expect(interactionsFor("i3")).toBe(0);
    acmeOn = false;
    fake.reconnect();
    await vi.waitFor(() => expect(listCallsFor("i3")).toBe(2));
    expect(interactionsFor("i3")).toBe(0);
    expect(listCallsFor("i2")).toBe(0);
  });

  it("scopes catalog refresh to the attributed instance in relay mode", async () => {
    let acmeOn = false;
    const fake = fakeClient({
      "plugin.commands.list": (input) => ({
        commands: [
          { name: "/help", aliases: [], description: "List commands" },
          ...((input as { instanceId?: string }).instanceId === "i2" && acmeOn
            ? [{ name: "/acme", aliases: [], description: "Acme on i2" }] : []),
        ],
      }),
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "relay" });
    const store = createThreadEngine(fake.client);
    await store.ensureHostMode();
    await store.loadCommands("i1");
    await store.loadCommands("i2");
    const listCallsFor = (id: string) => fake.calls.filter(
      (c) => c.name === "plugin.commands.list" && (c.input as { instanceId?: string }).instanceId === id,
    ).length;
    expect(listCallsFor("i1")).toBe(1);
    expect(listCallsFor("i2")).toBe(1);

    // Attributed toggle for i2 refreshes only i2's catalog.
    acmeOn = true;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 5 }, "i2");
    await vi.waitFor(() => expect(store.commandsFor("i2").map((c) => c.name)).toContain("/acme"));
    expect(listCallsFor("i2")).toBe(2);
    expect(listCallsFor("i1")).toBe(1);
    expect(store.commandsFor("i1").map((c) => c.name)).toEqual(["/help"]);

    // A sourceless frame in relay mode is not any instance's fact: no refresh.
    acmeOn = false;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: false, revision: 6 });
    await nextTick();
    expect(listCallsFor("i1") + listCallsFor("i2")).toBe(3);
    expect(store.commandsFor("i2").map((c) => c.name)).toContain("/acme");
  });

  it("does not let a stale in-flight catalog overwrite the post-toggle refresh", async () => {
    let acmeOn = false;
    const first = deferred<{ commands: Array<{ name: string; aliases: string[]; description: string }> }>();
    let calls = 0;
    const fake = fakeClient({
      "plugin.commands.list": () => {
        calls += 1;
        if (calls === 1) return first.promise;
        return { commands: [
          { name: "/help", aliases: [], description: "List commands" },
          ...(acmeOn ? [{ name: "/acme", aliases: [], description: "Acme command" }] : []),
        ] };
      },
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);

    // A catalog fetch dispatched before the toggle is in flight.
    const initial = store.loadCommands("i1");
    await vi.waitFor(() => expect(calls).toBe(1));
    // Kernel completes the toggle and publishes; the refresh must not be
    // swallowed by coalescing onto the stale in-flight fetch.
    acmeOn = true;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    first.resolve({ commands: [{ name: "/help", aliases: [], description: "List commands" }] });
    await initial;
    await vi.waitFor(() => expect(store.commandsFor("i1").map((c) => c.name)).toContain("/acme"));
    expect(calls).toBe(2);
  });

  it("drops a late catalog refresh after an account switch", async () => {
    const refresh = deferred<{ commands: Array<{ name: string; aliases: string[]; description: string }> }>();
    let calls = 0;
    const fake = fakeClient({
      "plugin.commands.list": () => {
        calls += 1;
        if (calls === 1) return { commands: [{ name: "/help", aliases: [], description: "List commands" }] };
        return refresh.promise;
      },
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    await store.loadCommands("i1");
    expect(store.commandsFor("i1").map((c) => c.name)).toEqual(["/help"]);

    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    await vi.waitFor(() => expect(calls).toBe(2));
    store.setRecentNamespace("relay:bob");
    refresh.resolve({ commands: [
      { name: "/help", aliases: [], description: "List commands" },
      { name: "/acme", aliases: [], description: "Acme command" },
    ] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The previous account's late response must not land, and no new
    // fetch may be issued for the switched-away catalog.
    expect(store.commandsFor("i1")).toEqual([]);
    expect(calls).toBe(2);
  });

  it("never lets account A's settle delete or chain onto account B's in-flight fetch", async () => {
    const aFetch = deferred<{ commands: Array<{ name: string; aliases: string[]; description: string }> }>();
    const bFetch = deferred<{ commands: Array<{ name: string; aliases: string[]; description: string }> }>();
    let calls = 0;
    const fake = fakeClient({
      "plugin.commands.list": () => {
        calls += 1;
        if (calls === 1) return { commands: [{ name: "/help", aliases: [], description: "List commands" }] };
        if (calls === 2) return aFetch.promise;
        if (calls === 3) return bFetch.promise;
        return { commands: [{ name: "/help", aliases: [], description: "List commands" }] };
      },
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    await store.loadCommands("i1");
    expect(store.commandsFor("i1").map((c) => c.name)).toEqual(["/help"]);

    // A: toggle queues a post-settle refresh behind A's in-flight fetch.
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    await vi.waitFor(() => expect(calls).toBe(2));
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 3 });

    // Switch to B (same instance key) and start B's own fetch.
    store.setRecentNamespace("relay:bob");
    const bLoad = store.loadCommands("i1");
    await vi.waitFor(() => expect(calls).toBe(3));
    // B's fetch is still the in-flight one: a further load coalesces
    // onto it instead of issuing a fourth fetch.
    void store.loadCommands("i1");
    expect(calls).toBe(3);

    // A settles first: it must neither delete B's in-flight entry nor
    // chain a further fetch from A's queued refresh.
    aFetch.resolve({ commands: [
      { name: "/help", aliases: [], description: "List commands" },
      { name: "/acme", aliases: [], description: "Acme command" },
    ] });
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toBe(3);
    expect(store.commandsFor("i1")).toEqual([]);
    void store.loadCommands("i1");
    expect(calls).toBe(3);

    // B settles: only B's catalog lands, and A's queued refresh must not
    // fire afterwards either (its continuation belongs to account A).
    bFetch.resolve({ commands: [{ name: "/help", aliases: [], description: "B help" }] });
    const bCommands = await bLoad;
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bCommands.map((c) => c.name)).toEqual(["/help"]);
    expect(store.commandsFor("i1")).toEqual([
      { name: "/help", aliases: [], description: "B help" },
    ]);
    expect(calls).toBe(3);
  });

  it("coalesces repeated toggles during one in-flight fetch into a single refetch", async () => {
    const first = deferred<{ commands: Array<{ name: string; aliases: string[]; description: string }> }>();
    let acmeOn = false;
    let calls = 0;
    const fake = fakeClient({
      "plugin.commands.list": () => {
        calls += 1;
        if (calls === 1) return first.promise;
        return { commands: [
          { name: "/help", aliases: [], description: "List commands" },
          ...(acmeOn ? [{ name: "/acme", aliases: [], description: "Acme command" }] : []),
        ] };
      },
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    const initial = store.loadCommands("i1");
    await vi.waitFor(() => expect(calls).toBe(1));

    acmeOn = true;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 3 });
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 4 });
    first.resolve({ commands: [{ name: "/help", aliases: [], description: "List commands" }] });
    await initial;
    await vi.waitFor(() => expect(store.commandsFor("i1").map((c) => c.name)).toContain("/acme"));
    expect(calls).toBe(2);
  });

  it("keeps a mounted consumer reactive to catalog fills after an account switch", async () => {
    let acmeOn = false;
    const serverCommands = () => [
      ...Array.from({ length: 11 }, (_, i) => ({
        name: i === 0 ? "/status" : `/cmd${i}`,
        aliases: [],
        description: `Command ${i}`,
      })),
      ...(acmeOn ? [{ name: "/acme", aliases: [], description: "Acme command" }] : []),
    ];
    const fake = fakeClient({
      "plugin.commands.list": () => ({ commands: serverCommands() }),
    });
    (fake.client as unknown as { config?: () => Promise<{ hostMode?: string }> }).config = async () => ({ hostMode: "local" });
    const store = createThreadEngine(fake.client);
    // The pane's menu source: a computed over the catalog table, created
    // before any account activity (as a mounted ThreadPane would).
    const menuCommands = computed(() => store.commandsFor("i1"));
    expect(menuCommands.value).toEqual([]);

    // Login/account initialization replaces the catalog generation.
    store.setRecentNamespace("relay:alice");
    await store.loadCommands("i1");
    expect(store.commandsFor("i1")).toHaveLength(11);
    await nextTick();
    expect(menuCommands.value.map((c) => c.name)).toContain("/status");
    expect(menuCommands.value).toHaveLength(11);

    // A post-toggle hot refresh after the switch re-renders too.
    acmeOn = true;
    store.ingest({ type: "plugin.changed", pluginId: "acme", enabled: true, revision: 2 });
    await vi.waitFor(() => expect(store.commandsFor("i1").map((c) => c.name)).toContain("/acme"));
    await nextTick();
    expect(menuCommands.value.map((c) => c.name)).toContain("/acme");
  });

  it("records a handled reply and leaves an unhandled command to turns.send", async () => {
    const fake = fakeClient({
      "plugin.commands.exec": (input) => String((input as { text: string }).text) === "/help"
        ? { handled: true, reply: "Available commands" }
        : { handled: false },
    });
    const store = createThreadEngine(fake.client);
    const result = await store.execCommand(scopeA, "/help");
    expect(result).toEqual({ handled: true, reply: "Available commands" });
    expect(store.pane(scopeA)?.commandReplies[0]?.text).toBe("Available commands");

    expect(await store.execCommand(scopeA, "/etc/hosts")).toEqual({ handled: false });
  });

  it("treats a missing command RPC as unavailable instead of failing the send", async () => {
    const fake = fakeClient({
      "plugin.commands.exec": () => { throw new ThreadRpcError("unknown-rpc", 404, "unknown RPC plugin.commands.exec"); },
    });
    const store = createThreadEngine(fake.client);
    expect(await store.execCommand(scopeA, "/help")).toEqual({ handled: false });
  });

  it("runtime model caches are per (executionInstanceId, agent); refresh flag only sent when requested", async () => {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", workspaceId: "w1" }) }),
      "runtime.models.get": (input) => ({ models: [{ modelId: `${(input as { agent: string }).agent}-m` }] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);

    await store.loadModels(scopeA, { agent: "codex", workspace: "w1" });
    const normal = fake.calls.filter((entry) => entry.name === "runtime.models.get").at(-1);
    expect(normal?.input).not.toHaveProperty("refresh");
    expect(store.cachedModelsFor("i1", "codex", "w1")?.[0]?.modelId).toBe("codex-m");
    expect(store.cachedModelsFor("i1", "claude", "w1")).toBeUndefined();
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")).toBeUndefined();

    await store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")).toMatchObject({ commands: {} });
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get").at(-1)?.input).not.toHaveProperty("refresh");

    await store.loadModels(scopeA, { agent: "codex", workspace: "w1", refresh: true });
    expect(fake.calls.filter((entry) => entry.name === "runtime.models.get").at(-1)?.input).toMatchObject({ refresh: true });
    await store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1", refresh: true });
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({ refresh: true });
  });

  it("a refreshing loadCapabilities does not first blank runtime.capabilities", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", workspaceId: "w1" }) }),
      "runtime.capabilities.get": () => {
        calls += 1;
        return calls === 1 ? { models: [{ modelId: "m1" }], efforts: {}, commands: {} } : gate.then(() => ({ models: [], efforts: {}, commands: {} }));
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    const runtime = store.data.runtimes.i1!;
    const before = runtime.capabilities;

    const pending = store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1", refresh: true });
    expect(runtime.capabilities).toEqual(before); // never reset to undefined on refresh
    release();
    await pending;
  });

  it("keeps per-agent capabilities and loading state isolated on one execution instance", async () => {
    const gate = deferred<{ models: []; efforts: {}; commands: Record<string, unknown> }>();
    let calls = 0;
    const fake = fakeClient({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        return {
          thread: makeThread({
            id: threadId,
            executionDriver: threadId === "t1" ? "codex" : "claude",
            workspaceId: "w1",
          }),
        };
      },
      "runtime.capabilities.get": (input) => {
        const agent = (input as { agent: string }).agent;
        if (agent === "codex" && !calls++) return gate.promise;
        return {
          models: [],
          efforts: {},
          commands: { items: [{ name: `${agent}-cmd`, description: agent }] },
        };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadThread(scopeB);
    const pending = store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    expect(store.capabilitiesLoadingFor(scopeA)).toBe(true);
    expect(store.capabilitiesLoadingFor(scopeB)).toBe(false);
    expect(store.capabilitiesFor(scopeA)).toBeUndefined();
    gate.resolve({ models: [], efforts: {}, commands: { items: [{ name: "codex-cmd", description: "codex" }] } });
    await pending;
    expect(store.capabilitiesLoadingFor(scopeA)).toBe(false);

    await store.loadCapabilities(scopeB, { agent: "claude", workspace: "w1" });
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "codex-cmd" }] });
    expect(store.capabilitiesFor(scopeB)?.commands).toMatchObject({ items: [{ name: "claude-cmd" }] });
  });

  it("loads Agent commands for a dialog-created session that only carries profileId", async () => {
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", kind: "session", profileId: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": (input) => ({
        models: [],
        efforts: {},
        commands: { items: [{ name: `${(input as { agent: string }).agent}-cmd` }] },
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    expect(store.pane(scopeA)?.thread?.switchTarget).toBeUndefined();
    expect(store.pane(scopeA)?.thread?.executionDriver).toBeUndefined();
    expect(store.agentForThread(scopeA)).toBe("codex");

    await store.loadCapabilities(scopeA);
    const calls = fake.calls.filter((entry) => entry.name === "runtime.capabilities.get");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toMatchObject({ agent: "codex", workspace: "w1" });
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "codex-cmd" }] });

    // A live advertisement from the same profile-only Thread still lands.
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1, {
        kind: "trace",
        payload: { stream: { type: "prompt.commands", commands: [{ name: "live", description: "live" }] } },
      }),
    });
    await nextTick();
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "live" }] });
  });

  it("never treats a group or an unknown profile id as the Thread's single Agent", async () => {
    const fake = fakeClient({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        return {
          thread: makeThread({
            id: threadId,
            kind: threadId === "t1" ? "group" : "session",
            profileId: threadId === "t1" ? "reviewer-bot" : "opaque-bot-profile",
            workspaceId: "w1",
          }),
        };
      },
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadThread(scopeB);
    await store.loadRemoteAgents("i1");
    expect(store.agentForThread(scopeA)).toBeUndefined();
    expect(store.agentForThread(scopeB)).toBeUndefined();

    await store.loadCapabilities(scopeA);
    await store.loadCapabilities(scopeB);
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get")).toHaveLength(0);
  });


  it("never probes a profile-only Thread before the machine's Agent list is known", async () => {
    const fake = fakeClient({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        return {
          thread: makeThread({
            id: threadId,
            kind: "session",
            profileId: threadId === "t1" ? "pf_bot_1a2b" : "channel:wx:42",
            workspaceId: "w1",
          }),
        };
      },
      // No `remote.agents.list` fixture: the roster has not been fetched yet.
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: { items: [{ name: "nope" }] } }),
      "runtime.models.get": () => ({ models: [{ modelId: "nope", name: "nope" }] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadThread(scopeB);
    expect(store.agentForThread(scopeA)).toBeUndefined();

    await store.loadCapabilities(scopeA);
    await store.loadModels(scopeA);
    expect(store.agentForThread(scopeB)).toBeUndefined();
    await store.loadCapabilities(scopeB);
    await store.loadModels(scopeB);
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get")).toHaveLength(0);
    expect(fake.calls.filter((entry) => entry.name === "runtime.models.get")).toHaveLength(0);
  });

  it("never probes a profile-only Thread when the Agent list is empty", async () => {
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", kind: "session", profileId: "codex", workspaceId: "w1" }),
      }),
      "remote.agents.list": () => ({ agents: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: { items: [{ name: "nope" }] } }),
      "runtime.models.get": () => ({ models: [{ modelId: "nope", name: "nope" }] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadRemoteAgents("i1");
    // An empty roster is authoritative: this machine runs no such Agent.
    expect(store.agentForThread(scopeA)).toBeUndefined();

    await store.loadCapabilities(scopeA);
    await store.loadModels(scopeA);
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get")).toHaveLength(0);
    expect(fake.calls.filter((entry) => entry.name === "runtime.models.get")).toHaveLength(0);
  });

  it("fetches the Agent list first so a custom Agent name resolves on first open", async () => {
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", kind: "session", profileId: "alpha", workspaceId: "w1" }),
      }),
      "remote.agents.list": () => ({ agents: [{ name: "alpha", driver: "codex" }] }),
      "runtime.capabilities.get": (input) => ({
        models: [],
        efforts: {},
        commands: { items: [{ name: `${(input as { agent: string }).agent}-cmd` }] },
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    // Cold start: no roster yet, and the name is not obviously opaque.
    expect(fake.calls.filter((entry) => entry.name === "remote.agents.list")).toHaveLength(0);

    await store.loadCapabilities(scopeA);
    const names = fake.calls.map((entry) => entry.name);
    expect(names.indexOf("remote.agents.list")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("remote.agents.list")).toBeLessThan(names.indexOf("runtime.capabilities.get"));
    const calls = fake.calls.filter((entry) => entry.name === "runtime.capabilities.get");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toMatchObject({ agent: "alpha", workspace: "w1" });
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "alpha-cmd" }] });
  });

  it("applies live prompt.commands traces directly to cached capabilities without re-probing models/efforts", async () => {
    let calls = 0;
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => {
        calls += 1;
        return {
          models: [{ modelId: "m1", name: "Model one" }],
          efforts: { available: ["low"], current: "low", known: true },
          commands: { items: [{ name: "old", description: "old" }] },
        };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "old" }] });

    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1, {
        kind: "trace",
        payload: { stream: { type: "prompt.commands", commands: [
          { name: "fresh", description: "cmd", hasInput: true, kind: "skill" },
          { name: "FRESH", description: "cmd", hasInput: true, kind: "skill" },
          null,
        ] } },
      }),
    });
    await nextTick();
    const updated = store.capabilitiesFor(scopeA);
    expect(calls).toBe(1);
    expect(updated?.models).toMatchObject([{ modelId: "m1" }]);
    expect(updated?.efforts).toMatchObject({ available: ["low"], current: "low" });
    const items = (updated?.commands as { items: unknown[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: "fresh", description: "cmd", hasInput: true, kind: "skill" });

    // Same content again is a no-op: no cache identity churn, no RPC.
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 2,
      event: makeEvent("t1", 2, {
        kind: "trace",
        payload: { stream: { type: "prompt.commands", commands: [{ name: "fresh", description: "cmd", hasInput: true, kind: "skill" }] } },
      }),
    });
    await nextTick();
    expect(store.capabilitiesFor(scopeA)).toBe(updated);
    expect(calls).toBe(1);
    expect(fake.calls.filter((entry) => entry.name === "runtime.capabilities.get")).toHaveLength(1);
  });

  it("falls back to a normal capabilities load when prompt.commands arrives before the cache exists", async () => {
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => ({
        models: [],
        efforts: {},
        commands: { items: [{ name: "fresh", description: "cmd" }] },
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    store.ingest({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 1,
      event: makeEvent("t1", 1, {
        kind: "trace",
        payload: { stream: { type: "prompt.commands", commands: [{ name: "fresh", description: "cmd" }] } },
      }),
    });
    await vi.waitFor(() => expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "fresh" }] }));
    const calls = fake.calls.filter((entry) => entry.name === "runtime.capabilities.get");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).not.toHaveProperty("refresh");
  });

  it("ignores an older out-of-order capabilities response for the same cache key", async () => {
    const stale = deferred<{ models: Array<{ modelId: string }>; efforts: {}; commands: Record<string, unknown> }>();
    let calls = 0;
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => {
        calls += 1;
        return calls === 1
          ? stale.promise
          : { models: [{ modelId: "new" }], efforts: {}, commands: { items: [{ name: "new" }] } };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    const oldLoad = store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    const newLoad = store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1", refresh: true });
    await newLoad;
    stale.resolve({ models: [{ modelId: "old" }], efforts: {}, commands: { items: [{ name: "old" }] } });
    await oldLoad;

    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")?.models).toMatchObject([{ modelId: "new" }]);
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")?.commands).toMatchObject({ items: [{ name: "new" }] });
    expect(store.capabilitiesFor(scopeA)?.models).toMatchObject([{ modelId: "new" }]);
  });

  it("never lets a previous account's late capabilities response overwrite the new account cache", async () => {
    const previous = deferred<{ models: Array<{ modelId: string }>; efforts: {}; commands: Record<string, unknown> }>();
    let calls = 0;
    const fake = fakeClient({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => {
        calls += 1;
        return calls === 1
          ? previous.promise
          : { models: [{ modelId: "current" }], efforts: {}, commands: { items: [{ name: "current" }] } };
      },
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    await store.loadThread(scopeA);
    const oldLoad = store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    store.setRecentNamespace("relay:bob");
    await store.loadThread(scopeA);
    await store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    previous.resolve({ models: [{ modelId: "stale" }], efforts: {}, commands: { items: [{ name: "stale" }] } });
    await oldLoad;

    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")?.models).toMatchObject([{ modelId: "current" }]);
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")?.commands).toMatchObject({ items: [{ name: "current" }] });
    expect(store.capabilitiesFor(scopeA)?.models).toMatchObject([{ modelId: "current" }]);
  });

  it("isolates same-agent capabilities by workspace and supports an explicit agent override", async () => {
    const fake = fakeClient({
      "threads.get": (input) => {
        const { threadId } = input as { threadId: string };
        return {
          thread: makeThread({
            id: threadId,
            executionDriver: "codex",
            workspaceId: threadId === "t1" ? "w1" : "w2",
          }),
        };
      },
      "runtime.capabilities.get": (input) => {
        const { agent, workspace } = input as { agent: string; workspace: string };
        return {
          models: [{ modelId: `${workspace}-model` }],
          efforts: {},
          commands: { items: [{ name: `${agent}-${workspace}-cmd` }] },
        };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scopeA);
    await store.loadThread(scopeB);
    await store.loadCapabilities(scopeA, { agent: "codex", workspace: "w1" });
    await store.loadCapabilities(scopeB, { agent: "codex", workspace: "w2" });
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "codex-w1-cmd" }] });
    expect(store.capabilitiesFor(scopeB)?.commands).toMatchObject({ items: [{ name: "codex-w2-cmd" }] });
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")?.models).toMatchObject([{ modelId: "w1-model" }]);
    expect(store.cachedCapabilitiesFor("i1", "codex", "w2")?.models).toMatchObject([{ modelId: "w2-model" }]);

    await store.loadCapabilities(scopeA, { agent: "claude", workspace: "w1" });
    expect(store.capabilitiesFor(scopeA)?.commands).toMatchObject({ items: [{ name: "codex-w1-cmd" }] });
    expect(store.capabilitiesFor(scopeA, "claude")?.commands).toMatchObject({ items: [{ name: "claude-w1-cmd" }] });
  });
});

describe("thread store driver resolution", () => {
  it("prefers executionDriver, then the chosen switch target or profile", () => {
    const store = createThreadEngine(fakeClient({}).client);

    expect(store.driverForThread(makeThread({
      id: "t1",
      executionDriver: "claude",
      switchTarget: { agent: "codex" },
    }))).toBe("claude");
    expect(store.driverForThread(makeThread({ id: "t2", switchTarget: { agent: "omp" } }))).toBe("omp");
    expect(store.driverForThread(makeThread({ id: "t3", profileId: "antigravity" }))).toBe("antigravity");
    expect(store.driverForThread(null)).toBeUndefined();
  });

  it("maps a custom switch target through the remote agent's driver", async () => {
    const fake = fakeClient({
      "remote.agents.list": () => ({ agents: [{
        name: "release-crew",
        driver: "claude",
        configured: true,
        installed: "yes" as const,
      }] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadRemoteAgents("i2");

    const thread = makeThread({
      id: "t1",
      executionInstanceId: "i2",
      switchTarget: { agent: "release-crew", executionInstanceId: "i2" },
    });
    expect(store.driverForThread(thread)).toBe("claude");
    expect(store.driverForThread(thread, "i1")).toBe("claude");
  });

  it("driverFor reads a cached sidebar thread while its pane is closed", async () => {
    const fake = fakeClient({
      "threads.list": () => ({ items: [makeThread({ id: "t1", switchTarget: { agent: "codex" } })] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1", kind: "session" });

    expect(store.pane(scopeA)).toBeUndefined();
    expect(store.driverFor(scopeA)).toBe("codex");
  });
});
