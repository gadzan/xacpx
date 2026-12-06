import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { RouterView } from "vue-router";

const pluginCalls = vi.hoisted(() => [] as string[]);

vi.mock("../../views/WorkbenchView.vue", async () => {
  const { defineComponent, h } = await import("vue");
  const { default: WorkbenchShell } = await import("../../thread/WorkbenchShell.vue");
  const { createThreadEngine } = await import("../../thread/store");
  const { fakeClient } = await import("./helpers");
  const fake = fakeClient({
    "plugins.list": () => {
      pluginCalls.push("plugins.list");
      return { plugins: [] };
    },
    "remote.instances.list": () => ({ instances: [] }),
    "threads.list": () => ({ items: [] }),
    "workspaces.list": () => ({ workspaces: [] }),
  });
  const store = createThreadEngine(fake.client);
  return {
    default: defineComponent({
      name: "WorkbenchViewRouteProbe",
      setup: () => () => h(WorkbenchShell, { store, autoLoad: false }),
    }),
  };
});

import { router } from "../../router";

function localConfig(): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      hostMode: "local",
      auth: { required: false, mode: "none" },
      capabilities: {},
      defaultInstanceId: "local",
    }),
  } as Response;
}

async function mountAt(path: string) {
  await router.push(path);
  await router.isReady();
  const wrapper = mount(RouterView, { global: { plugins: [router] } });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  pluginCalls.length = 0;
  setActivePinia(createPinia());
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/config") return localConfig();
    return { ok: true, status: 200, json: async () => ({}) } as Response;
  }));
});

describe("rescue route", () => {
  it("renders the workbench and its safe-mode banner at /__rescue", async () => {
    const wrapper = await mountAt("/__rescue");

    expect(wrapper.find('[data-test="workbench-shell"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-safe-mode"]').exists()).toBe(true);
    expect(pluginCalls).not.toContain("plugins.list");
  });

  it("renders the same safe-mode workbench for nested rescue paths", async () => {
    const wrapper = await mountAt("/__rescue/plugins/plugin-web");

    expect(wrapper.find('[data-test="workbench-shell"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-safe-mode"]').exists()).toBe(true);
    expect(pluginCalls).not.toContain("plugins.list");
  });
});
