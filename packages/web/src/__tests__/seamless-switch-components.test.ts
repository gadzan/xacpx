import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { readyCapability } from "@ganglion/xacpx-relay-protocol";
import { i18n } from "../i18n";
import { useInstancesStore } from "../stores/instances";
import SeamlessSwitchControl from "../components/SeamlessSwitchControl.vue";
import PendingSwitchStrip from "../components/PendingSwitchStrip.vue";
import ExecutionMachineSelect from "../components/ExecutionMachineSelect.vue";
import { completeExecutionTarget, executionTargetKey, sameExecutionTarget } from "../lib/execution-target";

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => { document.body.innerHTML = ""; });

function byTest(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-test="${id}"]`);
  if (!element) throw new Error(`missing ${id}`);
  return element;
}

describe("SeamlessSwitchControl", () => {
  it("refreshes the model list when Agent changes and emits a complete target", async () => {
    const instances = useInstancesStore();
    instances.instances = [{
      id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true,
      agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }], workspaces: [], agentCatalog: [], sessions: [],
    }] as never;
    const capabilities = vi.spyOn(instances, "getAgentCapabilities").mockImplementation(async (_id, input) =>
      readyCapability("runtime", input.agent === "claude"
        ? [{ modelId: "sonnet", name: "Sonnet" }]
        : [{ modelId: "gpt-5", name: "GPT-5" }], {
        fetchedAt: "2026-12-03T00:00:00.000Z",
        appliedModelId: input.agent === "claude" ? "sonnet" : "gpt-5",
        efforts: { status: "known", options: [{ id: "high", name: "High", source: "adapter" }] },
      }));
    const wrapper = mount(SeamlessSwitchControl, {
      attachTo: document.body,
      props: { instanceId: "i1", agent: "codex", workspace: "repo", model: "gpt-5", effort: "low" },
      global: { plugins: [i18n] },
    });
    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    expect(capabilities).toHaveBeenCalledWith("i1", { agent: "codex", workspace: "repo" });
    const agent = byTest("seamless-switch-agent") as HTMLSelectElement;
    agent.value = "claude";
    agent.dispatchEvent(new Event("change", { bubbles: true }));
    await flushPromises();
    expect(capabilities).toHaveBeenCalledWith("i1", { agent: "claude", workspace: "repo" });
    expect((byTest("seamless-switch-model") as HTMLInputElement).value).toBe("sonnet");
    byTest("apply-seamless-switch").click();
    expect(wrapper.emitted("apply")?.[0]).toEqual([{ instanceId: "i1", agent: "claude", model: "sonnet" }]);
    wrapper.unmount();
  });

  it("preserves an explicit Default seed instead of refilling the old model", async () => {
    const instances = useInstancesStore();
    instances.instances = [{
      id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true,
      agents: [{ name: "codex", driver: "codex" }], workspaces: [], agentCatalog: [], sessions: [],
    }] as never;
    vi.spyOn(instances, "getAgentCapabilities").mockResolvedValue(readyCapability("runtime", [{ modelId: "gpt-5", name: "GPT-5" }], { fetchedAt: "now", appliedModelId: "gpt-5" }));
    const wrapper = mount(SeamlessSwitchControl, {
      attachTo: document.body,
      props: {
        instanceId: "i1", agent: "codex", workspace: "repo", model: "gpt-5", effort: "high",
        pending: { target: { agent: "codex", model: "", effort: "" }, revision: 4, clearEpoch: 0, createdAt: "now" },
      },
      global: { plugins: [i18n] },
    });
    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    expect((byTest("seamless-switch-model") as HTMLInputElement).value).toBe("");
    expect((byTest("model-picker-effort") as HTMLInputElement).value).toBe("");
    wrapper.unmount();
  });

  it("cancels the pending intent when the form is returned to the effective target", async () => {
    const instances = useInstancesStore();
    instances.instances = [{
      id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true,
      agents: [{ name: "codex", driver: "codex" }, { name: "claude", driver: "claude" }], workspaces: [], agentCatalog: [], sessions: [],
    }] as never;
    vi.spyOn(instances, "getAgentCapabilities").mockResolvedValue(readyCapability("runtime", [{ modelId: "gpt-5", name: "GPT-5" }], { fetchedAt: "now", appliedModelId: "gpt-5" }));
    const wrapper = mount(SeamlessSwitchControl, {
      attachTo: document.body,
      props: {
        instanceId: "i1", agent: "codex", workspace: "repo", model: "gpt-5", effort: "low",
        pending: { target: { agent: "claude", model: "sonnet" }, revision: 7, clearEpoch: 0, createdAt: "now" },
      },
      global: { plugins: [i18n] },
    });
    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    const agent = byTest("seamless-switch-agent") as HTMLSelectElement;
    agent.value = "codex";
    agent.dispatchEvent(new Event("change", { bubbles: true }));
    await flushPromises();
    const model = byTest("seamless-switch-model") as HTMLInputElement;
    model.value = "gpt-5";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    const effort = byTest("model-picker-effort") as HTMLInputElement;
    effort.value = "low";
    effort.dispatchEvent(new Event("input", { bubbles: true }));
    await flushPromises();
    byTest("apply-seamless-switch").click();
    expect(wrapper.emitted("cancel")).toEqual([[7]]);
    expect(wrapper.emitted("apply")).toBeUndefined();
    wrapper.unmount();
  });
  it("switches machine, reloads that machine's open Agents, and sends an explicit owner id when returning home", async () => {
    const instances = useInstancesStore();
    instances.instances = [
      { id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [{ name: "codex", driver: "codex" }], workspaces: [], agentCatalog: [], sessions: [] },
      { id: "i2", name: "mac", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [{ name: "claude", driver: "claude" }], workspaces: [], agentCatalog: [], sessions: [] },
    ] as never;
    vi.spyOn(instances, "loadExecutionAgents").mockImplementation(async (_owner, target) => target === "i2" ? [{ name: "claude", driver: "claude" }] : [{ name: "codex", driver: "codex" }]);
    const capabilities = vi.spyOn(instances, "getAgentCapabilities").mockImplementation(async (_id, input) => readyCapability("runtime",
      input.agent === "claude" ? [{ modelId: "sonnet", name: "Sonnet" }] : [{ modelId: "gpt-5", name: "GPT-5" }], {
        fetchedAt: "now", appliedModelId: input.agent === "claude" ? "sonnet" : "gpt-5",
      }));
    const wrapper = mount(SeamlessSwitchControl, {
      attachTo: document.body,
      props: {
        instanceId: "i1", agent: "codex", workspace: "repo", model: "gpt-5",
        effectiveTarget: { instanceId: "i1", agent: "codex", model: "gpt-5" },
      },
      global: { plugins: [i18n] },
    });
    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    const machine = byTest("seamless-switch-machine") as HTMLSelectElement;
    machine.value = "i2";
    machine.dispatchEvent(new Event("change", { bubbles: true }));
    await flushPromises();
    expect(capabilities).toHaveBeenCalledWith("i1", { agent: "claude", workspace: "repo", instanceId: "i2" });
    expect((byTest("seamless-switch-agent") as HTMLSelectElement).value).toBe("claude");
    byTest("apply-seamless-switch").click();
    expect(wrapper.emitted("apply")?.[0]).toEqual([{ instanceId: "i2", agent: "claude", model: "sonnet" }]);

    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    const back = byTest("seamless-switch-machine") as HTMLSelectElement;
    back.value = "i1";
    back.dispatchEvent(new Event("change", { bubbles: true }));
    await flushPromises();
    expect((byTest("seamless-switch-agent") as HTMLSelectElement).value).toBe("codex");
    wrapper.unmount();
  });
  it("restores the effective model and effort when switching back to the current machine and Agent", async () => {
    const instances = useInstancesStore();
    instances.instances = [
      { id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [{ name: "codex", driver: "codex" }], workspaces: [], agentCatalog: [], sessions: [] },
      { id: "i2", name: "mac", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [{ name: "claude", driver: "claude" }], workspaces: [], agentCatalog: [], sessions: [] },
    ] as never;
    vi.spyOn(instances, "loadExecutionAgents").mockImplementation(async (_owner, target) => target === "i2" ? [{ name: "claude", driver: "claude" }] : [{ name: "codex", driver: "codex" }]);
    vi.spyOn(instances, "getAgentCapabilities").mockResolvedValue(readyCapability("runtime", [{ modelId: "catalog-default" }], { fetchedAt: "now", appliedModelId: "catalog-default" }));
    const wrapper = mount(SeamlessSwitchControl, {
      attachTo: document.body,
      props: {
        instanceId: "i1", agent: "codex", workspace: "repo",
        effectiveTarget: { instanceId: "i1", agent: "codex", model: "gpt-5", effort: "high" },
        pending: { target: { instanceId: "i2", agent: "claude", model: "sonnet" }, revision: 7, clearEpoch: 0, createdAt: "now" },
      },
      global: { plugins: [i18n] },
    });
    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    const machine = byTest("seamless-switch-machine") as HTMLSelectElement;
    machine.value = "";
    machine.dispatchEvent(new Event("change", { bubbles: true }));
    await flushPromises();
    expect((byTest("seamless-switch-model") as HTMLInputElement).value).toBe("gpt-5");
    expect((byTest("model-picker-effort") as HTMLInputElement).value).toBe("high");
    byTest("apply-seamless-switch").click();
    expect(wrapper.emitted("cancel")).toEqual([[7]]);
    expect(wrapper.emitted("apply")).toBeUndefined();
    wrapper.unmount();
  });
});

describe("execution identity", () => {
  it("compares instance, agent, model and effort and keeps distinct cache keys", () => {
    const current = { instanceId: "i1", agent: "codex", model: "gpt-5", effort: "high" };
    expect(sameExecutionTarget(current, { ...current })).toBe(true);
    expect(sameExecutionTarget(current, { ...current, instanceId: "i2" })).toBe(false);
    expect(sameExecutionTarget(current, { ...current, model: "gpt-5-mini" })).toBe(false);
    expect(executionTargetKey(current)).not.toBe(executionTargetKey({ ...current, instanceId: "i2" }));
    expect(completeExecutionTarget({ instanceId: "i2", agent: "codex" }, current))
      .toEqual({ instanceId: "i2", agent: "codex", resetModel: true, resetEffort: true });
  });
});

describe("ExecutionMachineSelect", () => {
  it("renders one canonical owner option and binds the select id", () => {
    useInstancesStore().instances = [
      { id: "i1", name: "pc", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [], workspaces: [], agentCatalog: [], sessions: [] },
      { id: "i2", name: "mac", online: true, lastSeenAt: null, capabilities: [], sessionsLoaded: true, agents: [], workspaces: [], agentCatalog: [], sessions: [] },
    ] as never;
    const wrapper = mount(ExecutionMachineSelect, {
      props: { modelValue: "i1", ownerInstanceId: "i1", id: "machine-select", testId: "machine-select" },
      global: { plugins: [i18n] },
    });
    expect(wrapper.findAll("option").map((option) => option.attributes("value"))).toEqual(["", "i2"]);
    expect(wrapper.get("select").attributes("id")).toBe("machine-select");
    expect((wrapper.get("select").element as HTMLSelectElement).value).toBe("");
  });
});

describe("PendingSwitchStrip", () => {
  it("shows the next-send target and cancels the exact observed revision", async () => {
    const wrapper = mount(PendingSwitchStrip, {
      props: { pending: { target: { agent: "claude", model: "sonnet", effort: "high" }, revision: 7, clearEpoch: 0, createdAt: "now" } },
      global: { plugins: [i18n] },
    });
    expect(wrapper.get('[data-test="pending-switch"]').text()).toContain("claude · sonnet · high");
    expect(wrapper.text()).toContain("next message");
    await wrapper.get('[data-test="cancel-pending-switch"]').trigger("click");
    expect(wrapper.emitted("cancel")).toEqual([[7]]);
  });
});
