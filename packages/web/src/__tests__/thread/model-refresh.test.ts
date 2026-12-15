import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import BotEditPanel from "../../components/BotEditPanel.vue";
import { createThreadEngine, type ThreadScope } from "../../thread/store";
import AgentPicker from "../../components/AgentPicker.vue";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const wrappers: VueWrapper[] = [];
afterEach(() => { for (const wrapper of wrappers.splice(0)) wrapper.unmount(); });
function track(wrapper: VueWrapper): VueWrapper { wrappers.push(wrapper); return wrapper; }
async function settle(): Promise<void> { await flushPromises(); await flushPromises(); }

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

type ModelsResult = { models: Array<{ modelId: string; name?: string }> };
type CapabilitiesResult = { models: ModelsResult["models"]; efforts: unknown; commands: Record<string, unknown> };

const emptyCapabilities: CapabilitiesResult = { models: [], efforts: {}, commands: {} };

// ---------- store ----------

describe("store runtime model cache + refresh", () => {
  const scope: ThreadScope = { instanceId: "i1", threadId: "t1" };

  function runtimeStore(handlers: Record<string, (input: unknown) => unknown>) {
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1", workspaceId: "w1", kind: "session" }) }),
      ...handlers,
    });
    const store = createThreadEngine(fake.client);
    return { fake, store };
  }

  it("omits refresh unless asked; sends refresh: true only on explicit refresh", async () => {
    const { fake, store } = runtimeStore({
      "runtime.models.get": (input) => ({ models: [{ modelId: `${(input as { agent: string }).agent}-model` }] }),
      "runtime.capabilities.get": () => emptyCapabilities,
    });
    await store.loadThread(scope);

    await store.loadModels(scope, { agent: "codex", workspace: "w1" });
    const normalModels = fake.calls.filter((c) => c.name === "runtime.models.get").at(-1);
    expect(normalModels?.input).toEqual({ instanceId: "i1", agent: "codex", workspace: "w1" });
    expect(normalModels?.input).not.toHaveProperty("refresh");

    await store.loadCapabilities(scope, { agent: "codex", workspace: "w1" });
    const normalCaps = fake.calls.filter((c) => c.name === "runtime.capabilities.get").at(-1);
    expect(normalCaps?.input).not.toHaveProperty("refresh");

    await store.loadModels(scope, { agent: "codex", workspace: "w1", refresh: true });
    expect(fake.calls.filter((c) => c.name === "runtime.models.get").at(-1)?.input).toMatchObject({ refresh: true });

    await store.loadCapabilities(scope, { agent: "codex", workspace: "w1", refresh: true });
    expect(fake.calls.filter((c) => c.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({ refresh: true });
  });

  it("caches models + capabilities per (executionInstanceId, agent) on success", async () => {
    const { store } = runtimeStore({
      "runtime.models.get": (input) => ({ models: [{ modelId: `${(input as { agent: string }).agent}-m` }] }),
      "runtime.capabilities.get": (input) => ({ ...emptyCapabilities, models: [{ modelId: `${(input as { agent: string }).agent}-m` }] }),
    });
    await store.loadThread(scope);

    expect(store.cachedModelsFor("i1", "codex", "w1")).toBeUndefined();
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")).toBeUndefined();

    await store.loadModels(scope, { agent: "codex", workspace: "w1" });
    await store.loadCapabilities(scope, { agent: "codex", workspace: "w1" });
    await store.loadModels(scope, { agent: "claude", workspace: "w1" });

    expect(store.cachedModelsFor("i1", "codex", "w1")?.[0]?.modelId).toBe("codex-m");
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")?.models[0]?.modelId).toBe("codex-m");
    expect(store.cachedModelsFor("i1", "claude", "w1")?.[0]?.modelId).toBe("claude-m");
    expect(store.cachedModelsFor("i1", "claude", "w1")?.[0]?.modelId).not.toBe(store.cachedModelsFor("i1", "codex", "w1")?.[0]?.modelId);
    expect(store.cachedModelsFor("i1", "kimi", "w1")).toBeUndefined();
    expect(store.cachedCapabilitiesFor("i1", "claude", "w1")).toBeUndefined();
    expect(store.cachedModelsFor("i2", "codex", "w1")).toBeUndefined();
  });

  it("keeps existing capabilities on screen while a `refresh` re-probe runs, then swaps in fresh results", async () => {
    const gate = deferred<CapabilitiesResult>();
    let capabilityCalls = 0;
    const { store } = runtimeStore({
      "runtime.capabilities.get": () => {
        capabilityCalls += 1;
        return capabilityCalls === 1
          ? { models: [{ modelId: "old" }], efforts: { available: ["low"], current: "low", known: true }, commands: { keep: true } }
          : gate.promise;
      },
    });
    await store.loadThread(scope);
    await store.loadCapabilities(scope, { agent: "codex", workspace: "w1" });
    const runtime = store.data.runtimes["i1"]!;
    const before = runtime.capabilities;
    expect(before).toBeTruthy();

    const pending = store.loadCapabilities(scope, { agent: "codex", workspace: "w1", refresh: true });
    expect(runtime.capabilities).toEqual(before); // not blanked while refreshing
    gate.resolve({ models: [{ modelId: "fresh" }], efforts: {}, commands: {} });
    await pending;
    expect((runtime.capabilities?.models ?? []).map((m) => m.modelId)).toEqual(["fresh"]);
  });

  it("applies `refresh` to the explicit execution-machine probes too, without passing it otherwise", async () => {
    const { fake, store } = runtimeStore({
      "runtime.models.get": () => ({ models: [{ modelId: "m" }] }),
      "runtime.capabilities.get": () => emptyCapabilities,
    });

    await store.loadExecutionModels("i1", "i1", "codex", "w1");
    expect(fake.calls.filter((c) => c.name === "runtime.models.get").at(-1)?.input).not.toHaveProperty("refresh");
    await store.loadExecutionModels("i1", "i1", "codex", "w1", { refresh: true });
    expect(fake.calls.filter((c) => c.name === "runtime.models.get").at(-1)?.input).toMatchObject({ refresh: true });
    expect(store.cachedModelsFor("i1", "codex", "w1")?.[0]?.modelId).toBe("m");

    await store.loadExecutionCapabilities("i1", "i1", "codex", "w1");
    expect(fake.calls.filter((c) => c.name === "runtime.capabilities.get").at(-1)?.input).not.toHaveProperty("refresh");
    await store.loadExecutionCapabilities("i1", "i1", "codex", "w1", undefined, { refresh: true });
    expect(fake.calls.filter((c) => c.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({ refresh: true });
    expect(store.cachedCapabilitiesFor("i1", "codex", "w1")).toBeTruthy();
  });
});

// ---------- ThreadDialog ----------

describe("ThreadDialog model refresh", () => {
  function dialogWith(kind: "session" | "direct" | "group", handlers: Record<string, (input: unknown) => unknown>) {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "threads.list": () => ({ items: [] }),
      "runtime.models.get": () => ({ models: [] }),
      "runtime.capabilities.get": () => emptyCapabilities,
      ...handlers,
    });
    const store = createThreadEngine(fake.client);
    const wrapper = track(mount(ThreadDialog, {
      props: { open: true, kind, store, instanceId: "i1", locale: "en" },
    }));
    return { fake, store, wrapper };
  }

  it("reuses cached models for the machine + agent and never clears options while refreshing", async () => {
    const second = deferred<ModelsResult>();
    let modelCalls = 0;
    let effortCalls = 0;
    const { wrapper } = dialogWith("session", {
      "runtime.models.get": () => {
        modelCalls += 1;
        return modelCalls === 1 ? { models: [{ modelId: "m1", name: "One" }] } : second.promise;
      },
      "runtime.capabilities.get": () => {
        effortCalls += 1;
        return effortCalls === 1
          ? { ...emptyCapabilities, efforts: { available: ["low", "high"], current: "low", known: true } }
          : emptyCapabilities;
      },
    });
    await settle();

    // Opening already shows what was cached; nothing flashes empty.
    await wrapper.get('[data-test="thread-dialog-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true);

    // Known cache prefill happens before the sync request returns, too.
    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true); // still there
    const refreshButton = wrapper.get('[data-test="model-picker-refresh"]');
    expect(refreshButton.attributes("aria-busy")).toBe("true"); // spinning

    second.resolve({ models: [{ modelId: "m2", name: "Two" }] });
    await settle();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="model-option"][data-model-id="m2"]').exists()).toBe(true);
  });

  it("shows cached models immediately for a known machine + agent while syncing", async () => {
    const gate = deferred<ModelsResult>();
    let modelHandler: (input: unknown) => unknown = () => ({ models: [{ modelId: "m1", name: "One" }] });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "threads.list": () => ({ items: [] }),
      "runtime.models.get": (input) => modelHandler(input),
      "runtime.capabilities.get": () => emptyCapabilities,
    });
    const store = createThreadEngine(fake.client);

    // Seed in-memory cache for (machine i1, agent codex) from an earlier probe.
    await store.loadExecutionModels("i1", "i1", "codex", "w1");
    expect(store.cachedModelsFor("i1", "codex", "w1")?.[0]?.modelId).toBe("m1");

    // Next probe for the same machine + agent blocks on the server.
    modelHandler = () => gate.promise;
    const wrapper = track(mount(ThreadDialog, { props: { open: true, kind: "session", store, instanceId: "i1", locale: "en" } }));
    await flushPromises(); // let refreshTarget get through to loadModels
    await flushPromises();
    // Even though the sync request hasn't returned, what we knew is on screen.
    await wrapper.get('[data-test="thread-dialog-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true);
    gate.resolve({ models: [{ modelId: "m1", name: "One" }] });
    await settle();
  });

  it("does not treat agent names from select/commit as a refresh request", async () => {
    const { fake, wrapper } = dialogWith("session", { "runtime.models.get": () => ({ models: [{ modelId: "m1" }] }) });
    await settle();

    const before = fake.calls.filter((c) => c.name === "runtime.models.get").length;
    const agentPicker = wrapper.findComponent(AgentPicker);
    agentPicker.vm.$emit("select", "codex");
    await settle();
    agentPicker.vm.$emit("commit", "codex");
    await settle();

    const probeCalls = fake.calls.filter((c) => c.name === "runtime.models.get").slice(before);
    expect(probeCalls.length).toBeGreaterThan(0); // agent (re)select re-probes
    for (const call of probeCalls) expect(call.input).not.toHaveProperty("refresh", true); // no truthy accident
    for (const call of probeCalls) expect(call.input).not.toHaveProperty("refresh"); // no `refresh` key at all
    const capsCalls = fake.calls.filter((c) => c.name === "runtime.capabilities.get");
    for (const call of capsCalls) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);
  });

  it("clicking refresh in a Session dialog sends refresh: true to model + effort probes", async () => {
    const { fake, wrapper } = dialogWith("session", {
      "runtime.models.get": () => ({ models: [{ modelId: "m1" }] }),
      "runtime.capabilities.get": () => ({ ...emptyCapabilities, efforts: { available: ["low"], current: "low", known: true } }),
    });
    await settle();

    const earlierModels = fake.calls.filter((c) => c.name === "runtime.models.get");
    for (const call of earlierModels) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);

    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await settle();

    expect(fake.calls.filter((c) => c.name === "runtime.models.get").at(-1)?.input).toMatchObject({ refresh: true });
    expect(fake.calls.filter((c) => c.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({ refresh: true });
  });
});

// ---------- ThreadSwitchControl ----------

describe("ThreadSwitchControl model refresh", () => {
  it("opens on cached capabilities without `refresh`; refresh button forces re-probe and keeps lists", async () => {
    let capabilityCalls = 0;
    const gate = deferred<CapabilitiesResult>();
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "runtime.capabilities.get": () => {
        capabilityCalls += 1;
        return capabilityCalls === 1
          ? { models: [{ modelId: "m1", name: "One" }], efforts: { available: ["low", "high"], current: "low", known: true }, commands: {} }
          : gate.promise;
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = track(mount(ThreadSwitchControl, {
      props: {
        store,
        scope: { instanceId: "i1", threadId: "t1" },
        thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
        agent: "codex",
        executionInstanceId: "i1",
      },
    }));

    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await settle();

    // Normal open/agent-switch probes never force refresh.
    const normalCalls = fake.calls.filter((c) => c.name === "runtime.capabilities.get");
    expect(normalCalls.length).toBeGreaterThan(0);
    for (const call of normalCalls) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);

    // Lists are populated from cache.
    await wrapper.get('[data-test="thread-switch-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true);

    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true); // kept
    expect(wrapper.find('[data-test="thread-switch-effort"]').exists() || wrapper.find('input[data-test="thread-switch-effort"]').exists()).toBe(true); // effort not blanked
    expect(fake.calls.filter((c) => c.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({ refresh: true });

    gate.resolve({ models: [{ modelId: "m2", name: "Two" }], efforts: { available: ["low", "high", "max"], current: "low", known: true }, commands: {} });
    await settle();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m2"]').exists()).toBe(true);
  });

  it("switching agent triggers a normal probe, not a refresh", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }] }),
      "runtime.capabilities.get": () => emptyCapabilities,
    });
    const store = createThreadEngine(fake.client);
    const wrapper = track(mount(ThreadSwitchControl, {
      props: {
        store,
        scope: { instanceId: "i1", threadId: "t1" },
        thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
        agent: "codex",
        executionInstanceId: "i1",
      },
    }));
    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await settle();
    const before = fake.calls.filter((c) => c.name === "runtime.capabilities.get").length;
    const picker = wrapper.findComponent(AgentPicker);
    picker.vm.$emit("select", "claude");
    await settle();
    const after = fake.calls.filter((c) => c.name === "runtime.capabilities.get").slice(before);
    expect(after.length).toBeGreaterThan(0);
    for (const call of after) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);
    expect(after.at(-1)?.input).toMatchObject({ agent: "claude" });
  });
});

// ---------- BotEditPanel ----------

describe("BotEditPanel model refresh", () => {
  it("wires refresh: re-probes model + capabilities with refresh: true, keeping lists, without clearing", async () => {
    let modelCalls = 0;
    let capabilityCalls = 0;
    const thread = makeThread({ id: "t1", kind: "direct", workspaceId: "w1", executionDriver: "codex", title: "Helper Bot" });
    thread.switchTarget = { ...(thread.switchTarget ?? { agent: "codex" }), agent: "codex" };
    const scope: ThreadScope = { instanceId: "i1", threadId: "t1" };

    const fake = fakeClient({
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "runtime.models.get": () => {
        modelCalls += 1;
        return { models: [{ modelId: "m1", name: "One" }] };
      },
      "runtime.capabilities.get": () => {
        capabilityCalls += 1;
        return { models: [{ modelId: "m1" }], efforts: { available: ["low"], current: "low", known: true }, commands: {} };
      },
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;

    const wrapper = track(mount(BotEditPanel, { props: { scope, store, thread } }));
    await settle();

    const modelsBefore = fake.calls.filter((call) => call.name === "runtime.models.get");
    const capsBefore = fake.calls.filter((call) => call.name === "runtime.capabilities.get");
    expect(modelCalls).toBeGreaterThan(0);
    expect(capabilityCalls).toBeGreaterThan(0);
    for (const call of [...modelsBefore, ...capsBefore]) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);

    await wrapper.get('[data-test="bot-settings-nav-model"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="bot-edit-model"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true);

    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await settle();

    expect(fake.calls.filter((call) => call.name === "runtime.models.get").at(-1)?.input).toMatchObject({
      agent: "codex",
      workspace: "w1",
      refresh: true,
    });
    expect(fake.calls.filter((call) => call.name === "runtime.capabilities.get").at(-1)?.input).toMatchObject({
      agent: "codex",
      workspace: "w1",
      refresh: true,
    });
    expect(wrapper.find('[data-test="model-option"][data-model-id="m1"]').exists()).toBe(true); // kept
  });
});
