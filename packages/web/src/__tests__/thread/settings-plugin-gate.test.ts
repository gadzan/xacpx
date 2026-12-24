import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import SettingsView from "../../views/SettingsView.vue";
import { ensureSharedPluginUIHost, PLUGIN_UI_HOST_KEY, resetSharedPluginUIHostForTests } from "../../thread/plugin-ui";
import { isPluginCapabilityEnabled, PLUGIN_ID } from "../../thread/plugin-gate";
import { createThreadEngine } from "../../thread/store";
import { machineSettingsActivations } from "../../settings/machine-settings";
import { i18n } from "../../i18n";
import { fakeClient } from "./helpers";

const routerPush = vi.fn(async () => undefined);
vi.mock("vue-router", async () => {
  const actual = await vi.importActual<typeof import("vue-router")>("vue-router");
  return { ...actual, useRouter: () => ({ push: routerPush, replace: vi.fn() }) };
});

/** SettingsView reads the app-wide store; hand it the engine under test so the
 *  probe calls land on this suite's fake transport. */
let activeStore: ReturnType<typeof createThreadEngine> | null = null;
vi.mock("../../thread/store", async () => {
  const actual = await vi.importActual<typeof import("../../thread/store")>("../../thread/store");
  return { ...actual, useThreadStore: () => activeStore };
});

/** A daemon whose three machine-card blocks can each be on or off. */
function setup(enabled: Record<string, boolean>, listGate?: Promise<void>) {
  const probed: string[] = [];
  const enabledByPlugin: Record<string, boolean> = {};
  const rows = () => ({
    plugins: [
      { id: PLUGIN_ID.agentNet, name: "Agent Net", version: "1.0.0", enabled: enabledByPlugin[PLUGIN_ID.agentNet] ?? enabled.agentNet !== false, revision: 1, rpcs: [] },
      { id: PLUGIN_ID.remoteControl, name: "Remote control", version: "1.0.0", enabled: enabledByPlugin[PLUGIN_ID.remoteControl] ?? enabled.remoteControl !== false, revision: 1, rpcs: [] },
      { id: PLUGIN_ID.usage, name: "Usage", version: "1.0.0", enabled: enabledByPlugin[PLUGIN_ID.usage] ?? enabled.usage !== false, revision: 1, rpcs: [] },
    ],
  });
  const fake = fakeClient({
    "plugins.list": async () => {
      if (listGate) await listGate;
      return rows();
    },
    "plugins.set": (input) => {
      const { pluginId, enabled } = input as { pluginId: string; enabled: boolean };
      enabledByPlugin[pluginId] = enabled;
      return { plugin: { id: pluginId, name: pluginId, version: "1.0.0", enabled, revision: 2, rpcs: [] } };
    },
    "plugin.agent_net.status": () => { probed.push("plugin.agent_net.status"); return { instanceId: "local", peers: 0 }; },
    "plugin.agent_net.peers.list": () => { probed.push("plugin.agent_net.peers.list"); return { peers: [] }; },
    "plugin.remote_ctrl.capabilities": () => { probed.push("plugin.remote_ctrl.capabilities"); return { webrtcSignalingReady: true, rfbAvailable: false }; },
    "plugin.usage.history": () => { probed.push("plugin.usage.history"); return { entries: [], totals: {} }; },
    "/api/version": () => ({ current: "1.0.0", latest: null, updateAvailable: false }),
    "/api/instances": () => ({ instances: [] }),
    "/api/relay/auto-update": () => ({ enabled: false, window: null, quietPeriodSeconds: 0, runtime: "supported", blockReason: null, currentVersion: "1.0.0" }),
  }, {
    config: async () => ({ hostMode: "local", defaultInstanceId: "local" }),
    instances: async () => ({ instances: [] }),
  });
  const store = createThreadEngine(fake.client);
  activeStore = store;
  return { fake, store, probed };
}

async function mountSettings(enabled: Record<string, boolean>, options: { listFirst?: boolean; listGate?: Promise<void> } = {}) {
  const { fake, store, probed } = setup(enabled, options.listGate);
  const host = ensureSharedPluginUIHost({ store, local: true });
  host.setBuiltInActivations(machineSettingsActivations());
  if (options.listFirst !== false) await store.listPlugins();
  await host.resyncBuiltInPlugins((pluginId) => isPluginCapabilityEnabled(store.pluginRegistryFor(), pluginId));
  await flushPromises();
  const wrapper = mount(SettingsView, {
    global: { plugins: [i18n], provide: { [PLUGIN_UI_HOST_KEY as symbol]: host } },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, probed, wrapper, host };
}

beforeEach(() => {
  setActivePinia(createPinia());
  resetSharedPluginUIHostForTests();
});

afterEach(() => {
  resetSharedPluginUIHostForTests();
  routerPush.mockClear();
});

describe("W7/W10: a disabled machine block is never probed", () => {
  it("probes only the enabled cards", async () => {
    const { wrapper, probed } = await mountSettings({ agentNet: false });
    expect(probed.some((name) => name.startsWith("plugin.agent_net."))).toBe(false);
    expect(probed).toContain("plugin.remote_ctrl.capabilities");
    expect(probed).toContain("plugin.usage.history");
    wrapper.unmount();
  });

  it("probes nothing when all three blocks are off", async () => {
    const { wrapper, probed } = await mountSettings({ agentNet: false, remoteControl: false, usage: false });
    expect(probed).toEqual([]);
    wrapper.unmount();
  });


  it("probes nothing on the first frame, before the catalogue has answered", async () => {
    // The directory has not landed, so which blocks run is unknown: firing now
    // would be a probe for a disabled block on every frame. The page asks for
    // the catalogue itself (a fresh /settings load has no workbench to fetch
    // it), then probes only what the answer says is on.
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { fake, wrapper, store, probed, host } = await mountSettings({ agentNet: false }, { listFirst: false, listGate: gate });
    expect(probed).toEqual([]);
    expect(fake.calls.filter((call) => call.name === "plugins.list")).toHaveLength(1);

    release();
    await flushPromises();
    await flushPromises();
    await nextTick();
    await flushPromises();

    // Only the enabled cards probed; the disabled one never touched its domain.
    expect(probed.some((name) => name.startsWith("plugin.agent_net."))).toBe(false);
    expect(probed).toContain("plugin.remote_ctrl.capabilities");
    expect(probed).toContain("plugin.usage.history");
    expect(host).toBeTruthy();
    expect(store).toBeTruthy();
    wrapper.unmount();
  });

  it("stops probing a card the moment its plugin is disabled", async () => {
    const { wrapper, store, probed } = await mountSettings({});
    expect(probed).toContain("plugin.remote_ctrl.capabilities");
    probed.length = 0;
    await store.setPlugin(PLUGIN_ID.remoteControl, false);
    await flushPromises();
    await flushPromises();
    // Nothing re-probes the card that no longer exists.
    expect(probed).not.toContain("plugin.remote_ctrl.capabilities");
    wrapper.unmount();
  });
});
