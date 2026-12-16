import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { createThreadEngine, type ThreadScope } from "../../thread/store";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import {
  deferred,
  fakeClient,
  makeEvent,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
} from "./helpers";

const scope: ThreadScope = { instanceId: "i1", threadId: "t1" };

beforeEach(() => {
  setActivePinia(createPinia());
});

async function h(receiver: VueWrapper, trigger: string, option: string, value: string): Promise<void> {
  await receiver.get(`[data-test="${trigger}"]`).trigger("click");
  await flushPromises();
  await receiver.get(`[data-test="${option}"][data-value="${value}"]`).trigger("mousedown");
  await flushPromises();
}

function dialogSetup(handlers: Record<string, (input: unknown) => unknown> = {}) {
  let created: Thread = makeThread({ id: "new-thread", kind: "session", revision: 1, workspaceId: "w1", hasConversation: false });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")] }),
    "remote.agents.list": (input) => ({
      agents: (input as { executionInstanceId: string }).executionInstanceId === "i2"
        ? [{ name: "remote-agent", driver: "claude", workspaces: ["rw1"] }]
        : [{ name: "codex", driver: "codex", workspaces: ["w1"] }, { name: "claude", driver: "claude", workspaces: ["w1"] }],
    }),
    "workspaces.list": (input) => ({
      workspaces: (input as { executionInstanceId?: string }).executionInstanceId === "i2"
        ? [makeWorkspace("rw1")]
        : [makeWorkspace("w1")],
    }),
    "threads.list": () => ({ items: [] }),
    "runtime.models.get": () => ({ models: [{ modelId: "m2", name: "Two" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "m2", name: "Two" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    "threads.create": (input) => {
      const threadInput = input as {
        kind: Thread["kind"];
        title?: string;
        target?: NonNullable<Thread["switchTarget"]>;
        executionInstanceId?: string;
        workspace?: string;
      };
      created = makeThread({
        id: "new-thread",
        kind: threadInput.kind,
        title: threadInput.title,
        revision: 1,
        workspaceId: threadInput.workspace ?? "w1",
        hasConversation: false,
        ...(threadInput.target ? { switchTarget: threadInput.target } : {}),
        ...(threadInput.executionInstanceId ? { executionInstanceId: threadInput.executionInstanceId } : {}),
      });
      return { thread: created };
    },
    "threads.switch.set": () => { throw new Error("threads.switch.set must not be used to apply a creation target"); },
    ...handlers,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountDialog(kind: "session" | "direct" = "session", handlers: Record<string, (input: unknown) => unknown> = {}) {
  const { fake, store } = dialogSetup(handlers);
  const wrapper = mount(ThreadDialog, { props: { open: true, kind, instanceId: "i1", store } });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

function paneThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "session",
    workspaceId: "w1",
    revision: 2,
    hasConversation: true,
    ...overrides,
  });
}

async function mountPane(
  thread: Thread,
  events: ReturnType<typeof makeEvent>[],
  handlers: Record<string, (input: unknown) => unknown> = {},
) {
  const fake = fakeClient({
    "plugin.usage.get": () => ({ usage: null }),
    "threads.get": () => ({ thread }),
    "threads.timeline.get": () => ({
      events,
      hasMore: false,
      clearEpoch: thread.clearEpoch,
      revision: thread.revision,
    }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  await store.loadThread({ instanceId: "i1", threadId: thread.id });
  await store.loadTimeline({ instanceId: "i1", threadId: thread.id });
  const wrapper = mount(ThreadPane, { props: { scope: { instanceId: "i1", threadId: thread.id }, store, autoLoad: false } });
  await flushPromises();
  return { fake, store, wrapper };
}

describe("new session initial target", () => {
  it("sends the chosen agent, model and effort in threads.create instead of a follow-up pending switch", async () => {
    const { fake, wrapper } = await mountDialog("session");
    await wrapper.get('[data-test="thread-dialog-title"]').setValue("Fresh session");
    await wrapper.get('[data-test="thread-dialog-model"]').setValue("m2");
    await wrapper.get('[data-test="thread-dialog-effort"]').trigger("click");
    await wrapper.get('[data-test="effort-option"][data-value="high"]').trigger("mousedown");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "session",
      agent: "codex",
      workspace: "w1",
      title: "Fresh session",
      target: { agent: "codex", model: "m2", effort: "high" },
    });
    expect(fake.calls.some((call) => call.name === "threads.switch.set")).toBe(false);
    const emitted = wrapper.emitted("created")?.[0]?.[0] as { thread: Thread };
    expect(emitted.thread.switchTarget).toEqual({ agent: "codex", model: "m2", effort: "high" });
  });

  it("persists an agent-only choice and keeps it in the initial target", async () => {
    const { fake, wrapper } = await mountDialog("session");
    const agentInput = wrapper.get('[data-test="thread-dialog-agent"]');
    await agentInput.trigger("focus");
    await agentInput.setValue("claude");
    await agentInput.trigger("blur");
    await flushPromises();
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "session",
      agent: "claude",
      workspace: "w1",
      target: { agent: "claude" },
    });
    expect(fake.calls.some((call) => call.name === "threads.switch.set")).toBe(false);
    const emitted = wrapper.emitted("created")?.[0]?.[0] as { thread: Thread };
    expect(emitted.thread.switchTarget).toEqual({ agent: "claude" });

    const paneScope = { instanceId: "i1", threadId: emitted.thread.id };
    const paneStore = createThreadEngine(fakeClient({
      "plugin.usage.get": () => ({ usage: null }),
    }).client);
    paneStore.ensurePane(paneScope).thread = emitted.thread;
    const pane = mount(ThreadPane, { props: { scope: paneScope, store: paneStore, autoLoad: false } });
    await flushPromises();
    expect(pane.find('[data-test="thread-switch-trigger"]').exists()).toBe(true);
  });

  it("does not synthesize an initial target for a Bot created from an existing botId profile", async () => {
    const { fake, wrapper } = await mountDialog("direct", {
      "threads.update": () => ({ thread: makeThread({ id: "new-thread", kind: "direct", revision: 2, workspaceId: "w1" }) }),
    });
    (wrapper.vm as unknown as { setDraft: (patch: Record<string, unknown>) => void }).setDraft({
      botId: "existing-bot",
      agent: "beta",
      title: "Existing Bot",
      workspaceMode: "public",
      workspaceId: "w1",
    });
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();
    const create = fake.calls.find((call) => call.name === "threads.create")?.input;
    expect(create).toMatchObject({ instanceId: "i1", kind: "direct", botId: "existing-bot", agent: "beta", workspace: "w1" });
    expect(create).not.toHaveProperty("target");
    expect(fake.calls.some((call) => call.name === "threads.switch.set")).toBe(false);
  });

  it("keeps an explicit model and effort target for a Bot created from an existing botId profile", async () => {
    const { fake, wrapper } = await mountDialog("direct", {
      "threads.update": () => ({ thread: makeThread({ id: "new-thread", kind: "direct", revision: 2, workspaceId: "w1" }) }),
    });
    (wrapper.vm as unknown as { setDraft: (patch: Record<string, unknown>) => void }).setDraft({
      botId: "existing-bot",
      agent: "alpha",
      model: "m2",
      effort: "high",
      title: "Existing Bot",
      workspaceMode: "public",
      workspaceId: "w1",
    });
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
      kind: "direct",
      botId: "existing-bot",
      agent: "alpha",
      target: { agent: "alpha", model: "m2", effort: "high" },
    });
    expect(fake.calls.some((call) => call.name === "threads.switch.set")).toBe(false);
  });

  it("keeps the selected execution machine in the initial target", async () => {
    const { fake, wrapper } = await mountDialog("session");
    await h(wrapper, "thread-dialog-execution", "machine-option", "i2");
    await flushPromises();
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
      instanceId: "i1",
      executionInstanceId: "i2",
      agent: "remote-agent",
      workspace: "rw1",
      target: { agent: "remote-agent", executionInstanceId: "i2" },
    });
    expect(fake.calls.some((call) => call.name === "threads.switch.set")).toBe(false);
  });
});

describe("blank session pending switch", () => {
  it("does not show a pending switch for an initial target, even with a legacy switch event", async () => {
    const target = { agent: "omp", model: "zhipu-coding-plan/glm-5.4", effort: "xhigh" };
    const { wrapper } = await mountPane(
      paneThread({ hasConversation: false, switchTarget: target, executionDriver: undefined }),
      [makeEvent("t1", 1, { kind: "switch", payload: { target } })],
    );
    const timeline = wrapper.get('[data-test="thread-timeline"]');
    expect(timeline.find('[data-test="pending-switch"]').exists()).toBe(false);
    expect(timeline.find('[data-test="timeline-agent-switch"]').exists()).toBe(false);
    expect(timeline.find('[data-test="cancel-pending-switch"]').exists()).toBe(false);
  });

  it("keeps idle pending switch semantics with cancel and provides the real idle running state", async () => {
    const target = { agent: "beta", model: "m2", effort: "high" };
    const restored = { agent: "alpha", model: "m1" };
    const thread = paneThread({ switchTarget: target });
    const { fake, store, wrapper } = await mountPane(thread, [
      makeEvent("t1", 1, { payload: { text: "hi", role: "user" } }),
      makeEvent("t1", 2, { kind: "switch", payload: { target } }),
    ], {
      "threads.switch.cancel": () => ({
        thread: makeThread({ ...thread, revision: thread.revision + 1, switchTarget: restored }),
      }),
    });
    const timeline = wrapper.get('[data-test="thread-timeline"]');
    const divider = timeline.get('[data-test="timeline-agent-switch"][data-pending="true"]');
    expect(divider.attributes("role")).toBe("status");
    expect(divider.text()).toContain("Takes effect on the next message");
    expect(divider.attributes("aria-label")).toContain("Takes effect on the next message");
    expect(divider.attributes("aria-label")).toContain("beta");
    expect(divider.attributes("aria-label")).not.toContain("The current reply keeps running.");
    expect(timeline.find('[data-test="pending-switch"]').exists()).toBe(true);
    expect(timeline.find('[data-test="pending-switch-running"]').exists()).toBe(false);
    expect(timeline.find('[data-test="cancel-pending-switch"]').exists()).toBe(true);

    await timeline.get('[data-test="cancel-pending-switch"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.switch.cancel")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      revision: thread.revision,
    });
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="cancel-pending-switch"]').exists()).toBe(false);
    expect(store.pane(scope)?.thread?.switchTarget).toEqual(restored);
    expect(wrapper.get('[data-test="thread-switch-trigger"]').text()).toContain("m1");
  });

  it("provides a real running state while the switched-from reply is still running", async () => {
    const target = { agent: "beta", model: "m2", effort: "high" };
    const { store, wrapper } = await mountPane(
      paneThread({ switchTarget: target }),
      [
        makeEvent("t1", 1, { payload: { text: "hi", role: "user" } }),
        makeEvent("t1", 2, { kind: "lifecycle", turnId: "turn-1", payload: { action: "turn.started" } }),
        makeEvent("t1", 3, { kind: "switch", payload: { target } }),
      ],
    );
    const timeline = wrapper.get('[data-test="thread-timeline"]');
    const divider = timeline.get('[data-test="timeline-agent-switch"][data-pending="true"]');
    expect(divider.find('[data-test="pending-switch-running"]').text()).toContain("The current reply keeps running.");
    expect(divider.attributes("role")).toBe("status");
    expect(divider.attributes("aria-label")).toContain("Takes effect on the next message");
    expect(divider.attributes("aria-label")).toContain("The current reply keeps running.");
    expect(store.activeTurn(scope)).toBeTruthy();
  });
});

describe("store switch pending state", () => {
  it("does not mark an in-flight blank initial target update as pending, while existing conversations still do", async () => {
    const blank = paneThread({ hasConversation: false, switchTarget: { agent: "alpha" } });
    const blankRequest = deferred<{ thread: Thread }>();
    const blankFake = fakeClient({
      "threads.get": () => ({ thread: blank }),
      "threads.switch.set": () => blankRequest.promise,
    });
    const blankStore = createThreadEngine(blankFake.client);
    await blankStore.loadThread(scope);
    const blankUpdate = blankStore.switchSet(scope, { agent: "beta", model: "m2" }, blank.revision);
    expect(blankStore.pane(scope)?.switchPending).toBeNull();
    blankRequest.resolve({ thread: makeThread({ ...blank, revision: blank.revision + 1, switchTarget: { agent: "beta", model: "m2" } }) });
    await blankUpdate;

    const existing = paneThread({ hasConversation: true, switchTarget: { agent: "alpha" } });
    const existingRequest = deferred<{ thread: Thread }>();
    const existingFake = fakeClient({
      "threads.get": () => ({ thread: existing }),
      "threads.switch.set": () => existingRequest.promise,
    });
    const existingStore = createThreadEngine(existingFake.client);
    await existingStore.loadThread(scope);
    const existingUpdate = existingStore.switchSet(scope, { agent: "beta", model: "m2" }, existing.revision);
    expect(existingStore.pane(scope)?.switchPending).toEqual({ agent: "beta", model: "m2" });
    existingRequest.resolve({ thread: makeThread({ ...existing, revision: existing.revision + 1, switchTarget: { agent: "beta", model: "m2" } }) });
    await existingUpdate;
  });

  it("marks a session as having a conversation when its first send is accepted", async () => {
    const blank = paneThread({ hasConversation: false, switchTarget: { agent: "codex" } });
    const fake = fakeClient({
      "threads.get": () => ({ thread: blank }),
      "turns.send": () => ({
        turn: { id: "turn-1", threadId: "t1", state: "accepted", source: "prompt", requestId: "r1", createdAt: blank.createdAt, updatedAt: blank.updatedAt, routingGeneration: 0 },
        event: makeEvent("t1", 2, { payload: { text: "hi", role: "user" } }),
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scope);
    await store.send(scope, { text: "hi", requestId: "r1" });
    expect(store.pane(scope)?.thread?.hasConversation).toBe(true);
  });
});


describe("cancelled pending switches and authoritative conversation state", () => {
  it("does not revive pending or dividers from a same-name historical target after cancel", async () => {
    const target = { agent: "gemini", model: "m-gemini", effort: "low" };
    const pending = { agent: "beta", model: "m-beta", effort: "high" };
    const thread = paneThread({ hasConversation: true, switchTarget: target });
    const events = [
      makeEvent("t1", 1, { payload: { text: "hello", role: "user" } }),
      makeEvent("t1", 2, { kind: "switch", payload: { target: pending } }),
      makeEvent("t1", 3, { kind: "switch", payload: { target } }),
      makeEvent("t1", 4, { kind: "switch", payload: {} }),
    ];
    const fake = fakeClient({
      "plugin.usage.get": () => ({ usage: null }),
      "threads.get": () => ({ thread }),
      "threads.timeline.get": () => ({ events, hasMore: false, clearEpoch: 0, revision: thread.revision }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scope);
    await store.loadTimeline(scope);
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
    expect(wrapper.findComponent(ThreadTimeline).findAll('[data-test="timeline-agent-switch"]')).toHaveLength(0);
  });

  it("keeps applied switch dividers while removing only the cancelled pending switch", async () => {
    const effective = { agent: "beta", model: "m-beta" };
    const pending = { agent: "gamma", model: "m-gamma" };
    const thread = paneThread({ hasConversation: true, switchTarget: effective });
    const events = [
      makeEvent("t1", 1, { payload: { text: "one", role: "user" } }),
      makeEvent("t1", 2, { kind: "switch", payload: { target: effective } }),
      makeEvent("t1", 3, { payload: { text: "two", role: "user" } }),
      makeEvent("t1", 4, { kind: "switch", payload: { target: pending } }),
      makeEvent("t1", 5, { kind: "switch", payload: {} }),
    ];
    const wrapper = mount(ThreadTimeline, {
      props: { events, kind: "session" },
    });
    const dividers = wrapper.findAll('[data-test="timeline-agent-switch"]');
    expect(dividers).toHaveLength(1);
    expect(dividers[0]!.text()).toContain("beta");
  });

  it("refreshes hasConversation from thread detail when timeline clearEpoch jumps after disconnect", async () => {
    let detail = paneThread({ hasConversation: true, clearEpoch: 0, revision: 2 });
    const fake = fakeClient({
      "plugin.usage.get": () => ({ usage: null }),
      "threads.get": () => ({ thread: detail }),
      "threads.timeline.get": () => ({
        events: [makeEvent("t1", 1, { payload: { text: "old message", role: "user" } })],
        hasMore: false,
        clearEpoch: 1,
        revision: 3,
      }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scope);
    expect(store.pane(scope)?.thread?.hasConversation).toBe(true);
    detail = makeThread({ ...detail, clearEpoch: 1, revision: 3, hasConversation: false, switchTarget: undefined });
    await store.loadTimeline(scope);
    for (let index = 0; index < 20 && store.pane(scope)?.thread?.hasConversation !== false; index += 1) {
      await Promise.resolve();
    }
    expect(fake.calls.filter((call) => call.name === "threads.get")).toHaveLength(2);
    expect(store.pane(scope)?.thread?.hasConversation).toBe(false);
  });

  it("keeps cached conversation state when a thread response omits the field", async () => {
    const existing = paneThread({ hasConversation: true, switchTarget: { agent: "alpha" } });
    const cancelled = makeThread({ ...existing, revision: existing.revision + 1, switchTarget: undefined });
    delete cancelled.hasConversation;
    const fake = fakeClient({
      "plugin.usage.get": () => ({ usage: null }),
      "threads.get": () => ({ thread: existing }),
      "threads.switch.cancel": () => ({ thread: cancelled }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThread(scope);
    expect(store.pane(scope)?.thread?.hasConversation).toBe(true);
    await store.switchCancel(scope, existing.revision);
    expect(store.pane(scope)?.thread?.hasConversation).toBe(true);
  });
});
