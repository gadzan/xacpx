import { beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { ThreadEvent, WorkItem } from "@ganglion/xacpx-relay-protocol";
import QueueStrip from "../../components/QueueStrip.vue";
import ThreadComposer from "../../components/ThreadComposer.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function makeQueueItem(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: "wi_queued",
    threadId: "t1",
    turnId: "turn_queued",
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
    ...overrides,
  };
}

function setupStore(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({
      models: [],
      efforts: {},
      commands: {},
    }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

describe("QueueStrip editing affordance", () => {
  it("shows edit only on queued human turns, preserves multiline text, and reflects latest revision", async () => {
    const items = [
      makeQueueItem({ id: "wi_run", turnId: "turn_run", state: "running" }),
      makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" }),
      makeQueueItem({ id: "wi_sched", turnId: "turn_sched", state: "queued" }),
      makeQueueItem({ id: "wi_blk", turnId: "turn_blk", state: "blocked" }),
    ];
    const events: ThreadEvent[] = [
      makeEvent("t1", 1, { turnId: "turn_run", payload: { text: "Running turn", role: "user" } }),
      makeEvent("t1", 2, { turnId: "turn_q1", payload: { text: "Original line 1\nOriginal line 2", role: "user" } }),
      makeEvent("t1", 3, {
        turnId: "turn_q1",
        kind: "lifecycle",
        payload: { action: "message.revised", text: "Revised line 1\nRevised line 2", revision: 1 },
      }),
      makeEvent("t1", 4, {
        turnId: "turn_sched",
        payload: { text: "Scheduled check", metadata: { source: "scheduler" } },
      }),
      makeEvent("t1", 5, { turnId: "turn_blk", payload: { text: "Blocked task", role: "user" } }),
    ];

    const wrapper = mount(QueueStrip, {
      props: { items, events, allowEdit: true, editingId: "wi_q1", locale: "zh" },
    });

    expect(wrapper.find('[data-test="queue-item-wi_run"] [data-test="queue-edit"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="queue-item-wi_sched"] [data-test="queue-edit"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="queue-item-wi_blk"] [data-test="queue-edit"]').exists()).toBe(false);

    const queuedRow = wrapper.get('[data-test="queue-item-wi_q1"]');
    expect(queuedRow.classes()).toContain("is-editing");
    expect(queuedRow.get('[data-test="queue-editing-badge"]').text()).toBe("编辑中");
    expect(queuedRow.text()).toContain("Revised line 1 Revised line 2");

    await queuedRow.get('[data-test="queue-edit"]').trigger("click");
    expect(wrapper.emitted("edit")).toEqual([[{
      queueItemId: "wi_q1",
      turnId: "turn_q1",
      text: "Revised line 1\nRevised line 2",
      hasAttachments: false,
    }]]);
  });
});

describe("ThreadComposer queued message editing", () => {
  it("stashes unsent draft, saves via turns.queue.edit without emitting send, and restores stashed draft", async () => {
    const revisedEvent = makeEvent("t1", 3, {
      turnId: "turn_q1",
      kind: "lifecycle",
      payload: { action: "message.revised", text: "Updated queued prompt", revision: 1 },
    });
    const { fake, store } = setupStore({
      "turns.queue.edit": (input) => {
        const req = input as { queueItemId: string; text: string };
        return {
          ok: true,
          turnId: "turn_q1",
          queueItemId: req.queueItemId,
          text: req.text,
          revision: 1,
          event: revisedEvent,
        };
      },
    });
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1" });
    pane.events = [
      makeEvent("t1", 1, { turnId: "turn_run", payload: { text: "First running", role: "user" } }),
      makeEvent("t1", 2, { turnId: "turn_q1", payload: { text: "Original queued prompt", role: "user" } }),
    ];

    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        thread: pane.thread,
        draftKey: "i1:t1",
        locale: "en",
        queue: [
          makeQueueItem({ id: "wi_run", turnId: "turn_run", state: "running" }),
          makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" }),
        ],
        events: pane.events,
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("My unsent draft");
    await nextTick();

    await wrapper.get('[data-test="queue-item-wi_q1"] [data-test="queue-edit"]').trigger("click");
    await nextTick();

    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Original queued prompt");

    await textarea.setValue("Updated queued prompt");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    const editCalls = fake.calls.filter((call) => call.name === "turns.queue.edit");
    expect(editCalls).toHaveLength(1);
    expect(editCalls[0]!.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      queueItemId: "wi_q1",
      text: "Updated queued prompt",
    });
    expect(typeof (editCalls[0]!.input as { requestId?: string }).requestId).toBe("string");
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("My unsent draft");
    expect(pane.events.some((event) => event.id === revisedEvent.id)).toBe(true);
  });

  it("refuses to save an exact /compact queue edit as a message, keeping the item and editable draft", async () => {
    const { fake, store } = setupStore({
      "turns.queue.edit": () => {
        throw new Error("should not save /compact as a queued message");
      },
      "turns.compact": () => {
        throw new Error("should not run compaction from queue editing");
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" })],
        events: [makeEvent("t1", 1, { turnId: "turn_q1", payload: { text: "Original queued prompt", role: "user" } })],
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("Unsent draft");
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();
    await textarea.setValue("/compact");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "turns.queue.edit")).toHaveLength(0);
    expect(fake.calls.some((call) => call.name === "turns.compact")).toBe(false);
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(true);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/compact");
    expect(wrapper.get('[data-test="queue-item-wi_q1"]').text()).toContain("Original queued prompt");
    expect(wrapper.get('[data-test="composer-queue-error"]').text()).toContain("/compact");
    expect(wrapper.get('[data-test="composer-queue-error"]').text()).toContain("queued message");

    await wrapper.get('[data-test="composer-queue-edit-cancel"]').trigger("click");
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Unsent draft");
  });

  it("allows exact /compact edit for a queued message with attachments and keeps ordinary edit RPC semantics", async () => {
    const revisedEvent = makeEvent("t1", 3, {
      turnId: "turn_q1",
      kind: "lifecycle",
      payload: { action: "message.revised", text: "/compact", revision: 2 },
    });
    const { fake, store } = setupStore({
      "turns.queue.edit": (input) => {
        const req = input as { queueItemId: string; text: string };
        return {
          ok: true,
          turnId: "turn_q1",
          queueItemId: req.queueItemId,
          text: req.text,
          revision: 2,
          event: revisedEvent,
        };
      },
      "turns.compact": () => {
        throw new Error("queue edit must not invoke compaction");
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" })],
        events: [makeEvent("t1", 1, {
          turnId: "turn_q1",
          payload: {
            text: "Queued with an attachment",
            role: "user",
            attachments: [{ id: "att-1", filename: "note.txt", mimeType: "text/plain", size: 4, kind: "file", filePath: "thread/att-1/note.txt" }],
          },
        })],
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("Unsent draft");
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();
    await textarea.setValue("/compact");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    const editCalls = fake.calls.filter((call) => call.name === "turns.queue.edit");
    expect(editCalls).toHaveLength(1);
    expect(editCalls[0]!.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      queueItemId: "wi_q1",
      text: "/compact",
    });
    expect(editCalls[0]!.input).not.toHaveProperty("hasAttachments");
    expect(fake.calls.some((call) => call.name === "turns.compact")).toBe(false);
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Unsent draft");
  });

  it("treats unchanged submit and Escape cancel as no-ops that restore the stashed draft", async () => {
    const { fake, store } = setupStore({
      "turns.queue.edit": () => {
        throw new Error("should not call RPC for unchanged edit");
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" })],
        events: [makeEvent("t1", 1, { turnId: "turn_q1", payload: { text: "Keep exact text", role: "user" } })],
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("Draft before edit");
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();

    // Unchanged submit -> no RPC, restores draft
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "turns.queue.edit")).toHaveLength(0);
    expect(wrapper.emitted("send")).toBeUndefined();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Draft before edit");

    // Re-enter edit mode, modify, then press Escape -> restores draft
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();
    await textarea.setValue("Temporary change");
    await textarea.trigger("keydown", { key: "Escape" });
    await nextTick();
    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Draft before edit");
  });

  it("fails closed on server conflict: keeps edited draft, reports error, and never re-sends", async () => {
    const { store } = setupStore({
      "turns.queue.edit": () => {
        throw new ThreadRpcError("conflict", 409, "work has already started and cannot be edited");
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" })],
        events: [makeEvent("t1", 1, { turnId: "turn_q1", payload: { text: "Queued before start", role: "user" } })],
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();
    await textarea.setValue("Carefully revised prompt");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(wrapper.emitted("send")).toBeUndefined();
    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Carefully revised prompt");
    expect(wrapper.get('[data-test="composer-queue-error"]').text()).toContain("work has already started");
  });

  it("exits edit mode cleanly and restores draft when cancelling the item currently being edited", async () => {
    const { fake, store } = setupStore({
      "turns.queue.cancel": () => ({ ok: true }),
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" })],
        events: [makeEvent("t1", 1, { turnId: "turn_q1", payload: { text: "Queued to cancel", role: "user" } })],
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("Unsent draft");
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();

    await wrapper.get('[data-test="queue-cancel"]').trigger("click");
    await flushPromises();

    expect(fake.calls.some((c) => c.name === "turns.queue.cancel")).toBe(true);
    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="composer-queue-error"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Unsent draft");
  });

  it("keeps draft and alerts user if the queued item starts running mid-edit", async () => {
    const { store } = setupStore();
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "zh",
        queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "queued" })],
        events: [makeEvent("t1", 1, { turnId: "turn_q1", payload: { text: "Original text", role: "user" } })],
      },
    });

    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await wrapper.get('[data-test="queue-edit"]').trigger("click");
    await nextTick();
    await textarea.setValue("Halfway edited text");

    await wrapper.setProps({
      queue: [makeQueueItem({ id: "wi_q1", turnId: "turn_q1", state: "running" })],
    });
    await nextTick();

    expect(wrapper.find('[data-test="composer-queue-edit-banner"]').exists()).toBe(false);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Halfway edited text");
    expect(wrapper.get('[data-test="composer-queue-error"]').text()).toContain("已开始执行");
  });

  it("clears every queued item in order through the two-step confirm", async () => {
    const { fake, store } = setupStore({
      "turns.queue.cancel": () => ({ ok: true }),
      "turns.queue.list": () => ({ items: [], paused: false }),
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [
          makeQueueItem({ id: "wi_run", turnId: "turn_run", state: "running" }),
          makeQueueItem({ id: "wi_a", turnId: "turn_a" }),
          makeQueueItem({ id: "wi_b", turnId: "turn_b" }),
          makeQueueItem({ id: "wi_c", turnId: "turn_c" }),
        ],
        events: [],
      },
    });
    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    expect(fake.calls.filter((c) => c.name === "turns.queue.cancel")).toHaveLength(0);
    await wrapper.get('[data-test="queue-clear-all-confirm"]').trigger("click");
    await flushPromises();
    const cancels = fake.calls.filter((c) => c.name === "turns.queue.cancel");
    expect(cancels.map((c) => (c.input as { queueItemId: string }).queueItemId)).toEqual(["wi_a", "wi_b", "wi_c"]);
    expect(wrapper.find('[data-test="composer-queue-error"]').exists()).toBe(false);
    expect(fake.calls.some((c) => c.name === "turns.queue.list")).toBe(true);
  });

  it("keeps clearing past not-found/conflict races and reports only real failures", async () => {
    const { fake, store } = setupStore({
      "turns.queue.cancel": (input) => {
        const id = (input as { queueItemId: string }).queueItemId;
        if (id === "wi_b") throw new ThreadRpcError("not-found", 404, "queue item not found");
        if (id === "wi_c") throw new ThreadRpcError("conflict", 409, "already running");
        return { ok: true };
      },
      "turns.queue.list": () => ({ items: [], paused: false }),
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [
          makeQueueItem({ id: "wi_a", turnId: "turn_a" }),
          makeQueueItem({ id: "wi_b", turnId: "turn_b" }),
          makeQueueItem({ id: "wi_c", turnId: "turn_c" }),
        ],
        events: [],
      },
    });
    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    await wrapper.get('[data-test="queue-clear-all-confirm"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "turns.queue.cancel").map((c) => (c.input as { queueItemId: string }).queueItemId))
      .toEqual(["wi_a", "wi_b", "wi_c"]);
    expect(wrapper.find('[data-test="composer-queue-error"]').exists()).toBe(false);
  });

  it("does not leak a stale clear lock or error across scopes", async () => {
    let releaseFirst: ((value: { ok: boolean }) => { ok: boolean }) | null = null;
    const gate = new Promise<{ ok: boolean }>((resolve) => {
      releaseFirst = (value) => { resolve(value); return value; };
    });
    let firstCancel = true;
    const { fake, store } = setupStore({
      "turns.queue.cancel": () => {
        if (firstCancel) { firstCancel = false; return gate; }
        throw new ThreadRpcError("rpc-failed", 500, "boom");
      },
      "turns.queue.list": () => ({ items: [], paused: false }),
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        scope,
        draftKey: "i1:t1",
        locale: "en",
        queue: [makeQueueItem({ id: "wi_a", turnId: "turn_a" }), makeQueueItem({ id: "wi_b", turnId: "turn_b" })],
        events: [],
      },
    });
    await wrapper.get('[data-test="queue-clear-all"]').trigger("click");
    await wrapper.get('[data-test="queue-clear-all-confirm"]').trigger("click");
    // First cancel is in flight; switching scope must reset the lock.
    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      draftKey: "i1:t2",
      queue: [makeQueueItem({ id: "wi_x", turnId: "turn_x", threadId: "t2" }), makeQueueItem({ id: "wi_y", turnId: "turn_y", threadId: "t2" })],
    });
    await nextTick();
    const clearButton = wrapper.get('[data-test="queue-clear-all"]');
    expect((clearButton.element as HTMLButtonElement).disabled).toBe(false);
    releaseFirst!({ ok: true });
    await flushPromises();
    // Second item fails (real error) but belongs to the old scope: no leak.
    expect(wrapper.find('[data-test="composer-queue-error"]').exists()).toBe(false);
    const stalled = wrapper.get('[data-test="queue-clear-all"]');
    expect((stalled.element as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((c) => c.name === "turns.queue.cancel")).toHaveLength(2);
  });
});

describe("ThreadTimeline revised user message rendering", () => {
  it("overlays latest message.revised text in place with an Edited badge and no duplicate row", () => {
    const events: ThreadEvent[] = [
      makeEvent("t1", 1, { turnId: "turn_1", payload: { text: "First draft prompt", role: "user" } }),
      makeEvent("t1", 2, {
        turnId: "turn_1",
        kind: "lifecycle",
        payload: { action: "message.revised", text: "Second revision", revision: 1 },
      }),
      makeEvent("t1", 3, {
        turnId: "turn_1",
        kind: "lifecycle",
        payload: { action: "message.revised", text: "Final revised prompt", revision: 2 },
      }),
    ];

    const wrapper = mount(ThreadTimeline, {
      props: {
        kind: "session",
        events,
        locale: "zh",
      },
    });

    const userBubbles = wrapper.findAll('[data-test="timeline-user-bubble"]');
    expect(userBubbles).toHaveLength(1);
    expect(userBubbles[0]!.text()).toContain("Final revised prompt");
    expect(userBubbles[0]!.text()).not.toContain("First draft prompt");
    expect(wrapper.get('[data-test="timeline-message-edited"]').text()).toBe("已修改");
  });
});

describe("store.moveQueuedMessage", () => {
  it("applies the returned queue order to the pane", async () => {
    const reordered = [
      makeQueueItem({ id: "wi_b", turnId: "turn_b" }),
      makeQueueItem({ id: "wi_a", turnId: "turn_a" }),
    ];
    const { fake, store } = setupStore({
      "turns.queue.move": () => ({ items: reordered }),
    });
    await store.openPane(scope);
    await flushPromises();

    const result = await store.moveQueuedMessage(scope, "wi_b", 0);
    expect(result.map((item) => item.id)).toEqual(["wi_b", "wi_a"]);
    expect(store.pane(scope)?.queue.map((item) => item.id)).toEqual(["wi_b", "wi_a"]);
    const moveCall = fake.calls.find((call) => call.name === "turns.queue.move");
    expect(moveCall?.input).toMatchObject({ instanceId: "i1", threadId: "t1", queueItemId: "wi_b", targetIndex: 0 });
  });

  it("resyncs the queue and rethrows on conflict", async () => {
    const fresh = [makeQueueItem({ id: "wi_a", turnId: "turn_a" })];
    const { fake, store } = setupStore({
      "turns.queue.move": () => {
        throw new ThreadRpcError("conflict", 409, "work has already started and cannot be moved");
      },
      "turns.queue.list": () => ({ items: fresh }),
    });
    await store.openPane(scope);
    await flushPromises();

    await expect(store.moveQueuedMessage(scope, "wi_a", 0)).rejects.toMatchObject({ code: "conflict" });
    expect(store.pane(scope)?.queue.map((item) => item.id)).toEqual(["wi_a"]);
    expect(fake.calls.filter((call) => call.name === "turns.queue.list")).toHaveLength(1);
  });

  it("setQueuePaused applies the returned snapshot and paused flag", async () => {
    const remaining = [makeQueueItem({ id: "wi_b", turnId: "turn_b" })];
    const { fake, store } = setupStore({
      "turns.queue.pause": () => ({ paused: true, items: remaining }),
      "turns.queue.list": () => ({ items: remaining, paused: true }),
    });
    await store.openPane(scope);
    await flushPromises();
    const result = await store.setQueuePaused(scope, true);
    expect(result.paused).toBe(true);
    expect(store.pane(scope)?.queuePaused).toBe(true);
    expect(store.pane(scope)?.queue.map((item) => item.id)).toEqual(["wi_b"]);
    const pauseCall = fake.calls.find((call) => call.name === "turns.queue.pause");
    expect(pauseCall?.input).toMatchObject({ instanceId: "i1", threadId: "t1", paused: true });
  });

  it("mergeQueuedMessages applies the returned snapshot and passes ids through", async () => {
    const mergedItems = [makeQueueItem({ id: "wi_a", turnId: "turn_a" })];
    const { fake, store } = setupStore({
      "turns.queue.merge": () => ({
        keptQueueItemId: "wi_a",
        keptTurnId: "turn_a",
        text: "A\n\nB",
        revision: 2,
        items: mergedItems,
      }),
    });
    await store.openPane(scope);
    await flushPromises();

    const result = await store.mergeQueuedMessages(scope, ["wi_a", "wi_b"]);
    expect(result.text).toBe("A\n\nB");
    expect(result.keptQueueItemId).toBe("wi_a");
    expect(store.pane(scope)?.queue.map((item) => item.id)).toEqual(["wi_a"]);
    const mergeCall = fake.calls.find((call) => call.name === "turns.queue.merge");
    expect(mergeCall?.input).toMatchObject({ instanceId: "i1", threadId: "t1", queueItemIds: ["wi_a", "wi_b"] });
  });

  it("mergeQueuedMessages resyncs the queue and rethrows on conflict", async () => {
    const fresh = [makeQueueItem({ id: "wi_a", turnId: "turn_a" })];
    const { fake, store } = setupStore({
      "turns.queue.merge": () => {
        throw new ThreadRpcError("conflict", 409, "queued messages to merge must be adjacent in the queue");
      },
      "turns.queue.list": () => ({ items: fresh }),
    });
    await store.openPane(scope);
    await flushPromises();

    await expect(store.mergeQueuedMessages(scope, ["wi_a", "wi_c"])).rejects.toMatchObject({ code: "conflict" });
    expect(store.pane(scope)?.queue.map((item) => item.id)).toEqual(["wi_a"]);
    expect(fake.calls.filter((call) => call.name === "turns.queue.list")).toHaveLength(1);
  });

  it("loadQueue mirrors the server paused flag", async () => {
    const { store } = setupStore({
      "turns.queue.list": () => ({ items: [makeQueueItem()], paused: true }),
    });
    await store.openPane(scope);
    await flushPromises();
    await store.loadQueue(scope);
    expect(store.pane(scope)?.queuePaused).toBe(true);
  });
});
