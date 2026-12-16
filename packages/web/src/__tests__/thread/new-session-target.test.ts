import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import PendingSwitchStrip from "../../components/PendingSwitchStrip.vue";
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
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
  });

  it("keeps idle pending switch semantics with cancel and provides the real idle running state", async () => {
    const target = { agent: "beta", model: "m2", effort: "high" };
    const thread = paneThread({ switchTarget: target });
    const { fake, wrapper } = await mountPane(thread, [
      makeEvent("t1", 1, { payload: { text: "hi", role: "user" } }),
      makeEvent("t1", 2, { kind: "switch", payload: { target } }),
    ], {
      "threads.switch.cancel": () => ({
        thread: makeThread({ ...thread, revision: thread.revision + 1, switchTarget: undefined }),
      }),
    });
    const pending = wrapper.findComponent(PendingSwitchStrip);
    expect(pending.exists()).toBe(true);
    expect(pending.props("running")).toBe(false);
    expect(wrapper.find('[data-test="cancel-pending-switch"]').exists()).toBe(true);

    await wrapper.get('[data-test="cancel-pending-switch"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "threads.switch.cancel")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      revision: thread.revision,
    });
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
  });

  it("provides a real running state while the switched-from reply is still running", async () => {
    const target = { agent: "beta", model: "m2", effort: "high" };
    const { wrapper } = await mountPane(
      paneThread({ switchTarget: target }),
      [
        makeEvent("t1", 1, { payload: { text: "hi", role: "user" } }),
        makeEvent("t1", 2, { kind: "lifecycle", turnId: "turn-1", payload: { action: "turn.started" } }),
        makeEvent("t1", 3, { kind: "switch", payload: { target } }),
      ],
    );
    const pending = wrapper.findComponent(PendingSwitchStrip);
    expect(pending.exists()).toBe(true);
    expect(pending.props("running")).toBe(true);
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
