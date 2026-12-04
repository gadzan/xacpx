import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {},
  api: { rpc: (instanceId: string, type: string, payload?: unknown) => rpc(instanceId, type, payload) },
}));

import PromptInput from "../components/PromptInput.vue";
import MobileSessionBar from "../components/MobileSessionBar.vue";
import { useChatStore } from "../stores/chat";
import { useInstancesStore } from "../stores/instances";

let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  rpc.mockReset();
});

function seedSession(executionInstanceId?: string, driver?: string) {
  const store = useInstancesStore();
  store.instances = [{
    id: "i1", name: "owner", online: true, lastSeenAt: null,
    agents: [{ name: "shared", driver: "omp" }], workspaces: [], agentCatalog: [], sessionsLoaded: true,
    sessions: [{
      alias: "remote", agent: "shared", ...(driver ? { driver } : {}), workspace: "w",
      transportSession: "t1", running: true, archived: false,
      ...(executionInstanceId ? { executionInstanceId, effectiveTarget: { instanceId: executionInstanceId, agent: "shared" } } : {}),
    }],
  }] as never;
  return store;
}

it("keeps an unconfirmed remote driver unknown instead of drawing the owner OMP icon", () => {
  seedSession("i2", "codex");
  const wrapper = mount(MobileSessionBar, {
    props: { instanceId: "i1", sessionAlias: "remote" },
    global: { plugins: [pinia] },
  });
  expect(wrapper.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("");
});

it("uses the remote execution directory when it confirms a different same-name driver", async () => {
  const store = seedSession("i2", "codex");
  rpc.mockResolvedValueOnce({ agents: [{ name: "shared", driver: "codex" }] });
  await store.loadExecutionAgents("i1", "i2");
  const wrapper = mount(MobileSessionBar, {
    props: { instanceId: "i1", sessionAlias: "remote" },
    global: { plugins: [pinia] },
  });
  expect(wrapper.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("codex");
});

it("still resolves a local session driver from the owner directory", () => {
  seedSession();
  const wrapper = mount(MobileSessionBar, {
    props: { instanceId: "i1", sessionAlias: "remote" },
    global: { plugins: [pinia] },
  });
  expect(wrapper.get('[data-test="agent-icon"]').attributes("data-driver")).toBe("omp");
});

it("does not activate OMP model recovery for an unknown remote driver", async () => {
  seedSession("i2", "codex");
  useChatStore().error = "Could not restore model gpt-5.2[high]: the ACP agent did not advertise that model";
  rpc.mockImplementation(async (_instanceId: string, type: string) => {
    if (type === "control.session.model.get") return { current: "gpt-5.2", available: ["gpt-5.2"] };
    if (type === "control.session.effort.get") return { current: "high", available: ["high"] };
    return {};
  });
  const wrapper = mount(PromptInput, {
    props: { instanceId: "i1", sessionAlias: "remote" },
    global: { plugins: [pinia] },
  });
  await flushPromises();
  expect(wrapper.find('[data-test="model-refresh"]').exists()).toBe(false);
});

it("does not activate OMP model recovery when the remote directory confirms another driver", async () => {
  const store = seedSession("i2", "codex");
  rpc.mockResolvedValueOnce({ agents: [{ name: "shared", driver: "codex" }] });
  await store.loadExecutionAgents("i1", "i2");
  useChatStore().error = "Could not restore model gpt-5.2[high]: the ACP agent did not advertise that model";
  rpc.mockImplementation(async (_instanceId: string, type: string) => {
    if (type === "control.session.model.get") return { current: "gpt-5.2", available: ["gpt-5.2"] };
    if (type === "control.session.effort.get") return { current: "high", available: ["high"] };
    return {};
  });
  const wrapper = mount(PromptInput, {
    props: { instanceId: "i1", sessionAlias: "remote" },
    global: { plugins: [pinia] },
  });
  await flushPromises();
  expect(wrapper.find('[data-test="model-refresh"]').exists()).toBe(false);
});
