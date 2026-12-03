import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { readyCapability } from "@ganglion/xacpx-relay-protocol";
import { i18n } from "../i18n";
import { useInstancesStore } from "../stores/instances";
import SeamlessSwitchControl from "../components/SeamlessSwitchControl.vue";
import PendingSwitchStrip from "../components/PendingSwitchStrip.vue";

beforeEach(() => setActivePinia(createPinia()));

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
      props: { instanceId: "i1", agent: "codex", workspace: "repo", model: "gpt-5", effort: "low" },
      global: { plugins: [i18n] },
    });
    await wrapper.get('[data-test="seamless-switch-button"]').trigger("click");
    await flushPromises();
    expect(capabilities).toHaveBeenCalledWith("i1", { agent: "codex", workspace: "repo" });
    await wrapper.get('[data-test="seamless-switch-agent"]').setValue("claude");
    await flushPromises();
    expect(capabilities).toHaveBeenCalledWith("i1", { agent: "claude", workspace: "repo" });
    expect((wrapper.get('[data-test="seamless-switch-model"]').element as HTMLInputElement).value).toBe("sonnet");
    await wrapper.get('[data-test="apply-seamless-switch"]').trigger("click");
    expect(wrapper.emitted("apply")?.[0]).toEqual([{ agent: "claude", model: "sonnet" }]);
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
