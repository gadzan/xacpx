import { describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import ModelPicker from "../../components/ModelPicker.vue";
import AgentPicker from "../../components/AgentPicker.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";
import {
  deferred,
  fakeClient,
  makeMember,
  makePolicy,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
} from "./helpers";

/** Open a `<SelectMenu>` and activate one of its rows, the way a reader does. */
async function chooseOption(wrapper: VueWrapper, trigger: string, option: string, value: string): Promise<void> {
  await wrapper.get(`[data-test="${trigger}"]`).trigger("click");
  await flushPromises();
  await wrapper.get(`[data-test="${option}"][data-value="${value}"]`).trigger("mousedown");
  await flushPromises();
}

function setup(options: { group?: boolean } = {}) {
  const agentsByMachine: Record<string, Array<{ name: string; driver: string; workspaces?: string[] }>> = {
    i1: [{ name: "codex", driver: "codex", workspaces: ["w1"] }],
    i2: [{ name: "remote-agent", driver: "claude", workspaces: ["rw1"] }],
  };
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")],
    }),
    "remote.agents.list": (input) => ({
      agents: agentsByMachine[(input as { executionInstanceId: string }).executionInstanceId] ?? [],
    }),
    "workspaces.list": (input) => ({
      workspaces: (input as { executionInstanceId?: string }).executionInstanceId === "i2"
        ? [makeWorkspace("rw1")]
        : [makeWorkspace("w1")],
    }),
    "threads.list": () => ({
      items: [
        makeThread({ id: "bot-a", kind: "direct", title: "Alpha", profileId: "bot-a" }),
        makeThread({ id: "bot-b", kind: "direct", title: "Beta", profileId: "bot-b" }),
      ],
    }),
    "runtime.models.get": () => ({
      models: [{ modelId: "m1", name: "One" }, { modelId: "m2", name: "Two" }],
    }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "m1", name: "One" }, { modelId: "m2", name: "Two" }],
      efforts: {
        available: ["low", "medium", "high", "xhigh", "max", "ultra"],
        current: "low",
        known: true,
      },
      commands: {},
    }),
    "threads.create": (input) => ({
      thread: makeThread({
        id: "new-thread",
        kind: (input as { kind: "session" | "direct" | "group" }).kind,
        title: (input as { title?: string }).title,
        executionInstanceId: (input as { executionInstanceId?: string }).executionInstanceId,
      }),
    }),
    "threads.get": () => ({ thread: makeThread({ id: "new-thread", kind: "direct", revision: 3, workspaceId: "w-bot" }) }),
    "plugin.bots.allocateWorkspace": () => ({
      workspace: { id: "w-bot", name: "bot-new-thread", cwd: "/plugins/plugin-bot-lifecycle/workspaces/new-thread" },
      bot: { revision: 2, workspaceId: "w-bot" },
    }),
    "threads.switch.set": () => ({ thread: makeThread({ id: "new-thread", revision: 2 }) }),
    "threads.update": () => ({ thread: makeThread({ id: "new-thread", revision: 3 }) }),
    "participants.mutate": (input) => ({
      member: makeMember("new-thread", { id: `member-${(input as { botId: string }).botId}` }),
    }),
    "policies.update": () => ({ policy: makePolicy({ isolation: "worktree" }), revision: 1 }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountDialog(kind: "session" | "direct" | "group", options: { instanceId?: string } = {}) {
  const { fake, store } = setup({ group: kind === "group" });
  const wrapper = mount(ThreadDialog, {
    props: { open: true, kind, store, ...(options.instanceId ? { instanceId: options.instanceId } : {}) },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

describe("ThreadDialog", () => {
  it("creates a session on the chosen execution machine and applies the model switch", async () => {
    const { fake, wrapper } = await mountDialog("session");

    expect((wrapper.get('[data-test="thread-dialog-agent"]').element as HTMLInputElement).value).toBe("codex");
    expect(wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("w1");

    await wrapper.get('[data-test="thread-dialog-title"]').setValue("Fresh session");
    await wrapper.get('[data-test="thread-dialog-model"]').setValue("m2");
    await wrapper.get('[data-test="thread-dialog-effort"]').trigger("click");
    expect(wrapper.findAll('[data-test="effort-option"]').map((option) => option.attributes("data-value"))).toEqual([
      "low", "medium", "high", "xhigh", "max", "ultra",
    ]);
    await wrapper.get('[data-test="effort-option"][data-value="high"]').trigger("mousedown");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "session",
      agent: "codex",
      workspace: "w1",
      title: "Fresh session",
    });
    expect(fake.calls.find((call) => call.name === "threads.switch.set")?.input).toEqual({
      instanceId: "i1",
      threadId: "new-thread",
      target: { agent: "codex", model: "m2", effort: "high" },
      expectedRevision: 1,
    });
    expect(wrapper.emitted("created")?.[0]?.[0]).toMatchObject({
      thread: { id: "new-thread" },
      scope: { instanceId: "i1", threadId: "new-thread" },
    });
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("discards a slow agent's model probe and clears model and effort when the agent changes", async () => {
    const slowModels = deferred<{ models: Array<{ modelId: string; name: string }> }>();
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => ({ agents: [
        { name: "codex", driver: "codex", workspaces: ["w1"] },
        { name: "claude", driver: "claude", workspaces: ["w1"] },
      ] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "runtime.models.get": (input) => {
        const agent = (input as { agent: string }).agent;
        return agent === "codex"
          ? slowModels.promise
          : { models: [{ modelId: "claude-fast", name: "Claude fast" }] };
      },
      "runtime.capabilities.get": () => ({
        models: [{ modelId: "claude-fast", name: "Claude fast" }],
        efforts: { available: ["high"], current: "high", known: true },
        commands: {},
      }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDialog, { props: { open: true, kind: "session", instanceId: "i1", store } });
    await flushPromises();

    await wrapper.get('[data-test="thread-dialog-model"]').setValue("codex-picked");
    const agentInput = wrapper.get('[data-test="thread-dialog-agent"]');
    await agentInput.trigger("focus");
    await agentInput.setValue("claude");
    await agentInput.trigger("blur");
    await flushPromises();

    expect(wrapper.findComponent(ModelPicker).props("modelValue")).toBe("");
    expect(wrapper.get('[data-test="thread-dialog-effort"]').attributes("data-selected")).toBe("");
    expect(wrapper.findComponent(ModelPicker).props("models")).toEqual([{ modelId: "claude-fast", name: "Claude fast" }]);

    slowModels.resolve({ models: [{ modelId: "codex-slow", name: "Codex slow" }] });
    await flushPromises();
    expect(wrapper.findComponent(ModelPicker).props("models")).toEqual([{ modelId: "claude-fast", name: "Claude fast" }]);
  });

  it("keeps remote agent and workspace selection isolated to the execution machine", async () => {
    const { fake, wrapper } = await mountDialog("session");

    await chooseOption(wrapper, "thread-dialog-execution", "machine-option", "i2");
    await flushPromises();
    await flushPromises();

    expect((wrapper.get('[data-test="thread-dialog-agent"]').element as HTMLInputElement).value).toBe("remote-agent");
    expect(wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("rw1");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toMatchObject({
      instanceId: "i1",
      executionInstanceId: "i2",
      agent: "remote-agent",
      workspace: "rw1",
    });
    expect(fake.calls.filter((call) => call.name === "remote.agents.list").at(-1)?.input).toEqual({
      executionInstanceId: "i2",
    });
  });

  it("stores direct persona fields through the settings seam", async () => {
    const { fake, wrapper } = await mountDialog("direct");

    await wrapper.get('[data-test="thread-dialog-persona"]').setValue("Reviewer");
    await wrapper.get('[data-test="thread-dialog-avatar-edit"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="avatar-preset-curious"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-avatar-done"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-instructions"]').setValue("Be precise.");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    // A Bot never borrows an existing workspace; it gets its own.
    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "direct",
      agent: "codex",
    });
    expect(fake.calls.find((call) => call.name === "plugin.bots.allocateWorkspace")?.input).toEqual({
      instanceId: "i1",
      threadId: "new-thread",
    });
    expect(fake.calls.find((call) => call.name === "threads.update")?.input).toEqual({
      instanceId: "i1",
      threadId: "new-thread",
      settings: {
        persona: "Reviewer",
        avatar: { version: 1, kind: "character", shape: "galet", color: "turquoise", expression: "curieux", motion: "auto" },
        instructions: "Be precise.",
      },
    });
    expect((wrapper.emitted("created")?.[0]?.[0] as { thread: { revision: number; workspaceId?: string } }).thread)
      .toMatchObject({ revision: 3, workspaceId: "w-bot" });
  });

  it("adds group members and applies the collaboration policy", async () => {
    const { fake, wrapper } = await mountDialog("group");

    await wrapper.get('[data-test="thread-dialog-member-bot-a"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-member-bot-b"]').trigger("click");
    await chooseOption(wrapper, "thread-dialog-routing", "routing-option", "automatic");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "threads.create")?.input).toEqual({
      instanceId: "i1",
      kind: "group",
      agent: "codex",
      workspace: "w1",
    });
    const additions = fake.calls.filter((call) => call.name === "participants.mutate");
    expect(additions.map((call) => call.input)).toEqual([
      { instanceId: "i1", threadId: "new-thread", action: "add", botId: "bot-a" },
      { instanceId: "i1", threadId: "new-thread", action: "add", botId: "bot-b" },
    ]);
    expect(fake.calls.find((call) => call.name === "policies.update")?.input).toMatchObject({
      routing: "automatic",
      collaboration: "dispatch",
      memory: "on",
      isolation: "shared",
    });
  });

  it("ignores cold runtime-probe-unavailable when loading optional models and keeps create enabled", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("local-uuid")] }),
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", workspaces: ["w1"] }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "runtime.models.get": () => {
        throw new ThreadRpcError("runtime-probe-unavailable", 200, "the runtime engine has no cold capability probe");
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDialog, {
      props: { open: true, kind: "session", instanceId: "local-uuid", store },
    });
    await flushPromises();
    await flushPromises();

    expect((wrapper.get('[data-test="thread-dialog-agent"]').element as HTMLInputElement).value).toBe("codex");
    expect(wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("w1");
    expect(wrapper.find('[data-test="thread-dialog-error"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="thread-dialog-submit"]').element as HTMLButtonElement).disabled).toBe(false);
  });

  it("retains loaded workspaces even if remote agent discovery fails", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "remote.agents.list": () => {
        throw new ThreadRpcError("remote-unavailable", 200, "remote agent discovery is unavailable");
      },
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadDialog, {
      props: { open: true, kind: "session", instanceId: "i1", store },
    });
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="thread-dialog-workspace"]').attributes("data-selected")).toBe("w1");
    expect(wrapper.text()).toContain("remote agent discovery is unavailable");
  });

  it("model refresh re-probes with refresh: true; agent switch does not accidentally refresh", async () => {
    const { fake, wrapper } = await mountDialog("session");

    // Baseline probes (open / agent switch) never force refresh.
    const agentPicker = wrapper.findComponent(AgentPicker);
    agentPicker.vm.$emit("select", "codex");
    await flushPromises();
    const baseline = fake.calls.filter((call) => call.name === "runtime.models.get");
    expect(baseline.length).toBeGreaterThan(0);
    for (const call of baseline) expect((call.input as { refresh?: boolean }).refresh).not.toBe(true);

    const before = baseline.length;
    await wrapper.get('[data-test="model-picker-refresh"]').trigger("click");
    await flushPromises();
    await flushPromises();

    const refreshed = fake.calls.filter((call) => call.name === "runtime.models.get").slice(before);
    expect(refreshed.at(-1)?.input).toMatchObject({ refresh: true });
  });
});
