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

/** A relay hub with two machines, each answering its own directory. */
function setupRelay(
  byInstance: Record<string, Record<string, boolean>>,
  options: { listGate?: Record<string, Promise<void>> } = {},
) {
  const probed: Array<{ name: string; instanceId: string }> = [];
  const enabled: Record<string, Record<string, boolean>> = {};
  const rows = (instanceId: string) => [
    { id: PLUGIN_ID.agentNet, name: "Agent Net", version: "1.0.0", enabled: enabled[instanceId]?.[PLUGIN_ID.agentNet] ?? byInstance[instanceId]?.agentNet !== false, revision: 1, rpcs: [] },
    { id: PLUGIN_ID.remoteControl, name: "Remote control", version: "1.0.0", enabled: enabled[instanceId]?.[PLUGIN_ID.remoteControl] ?? byInstance[instanceId]?.remoteControl !== false, revision: 1, rpcs: [] },
    { id: PLUGIN_ID.usage, name: "Usage", version: "1.0.0", enabled: enabled[instanceId]?.[PLUGIN_ID.usage] ?? byInstance[instanceId]?.usage !== false, revision: 1, rpcs: [] },
  ];
  const instanceOf = (input: unknown): string => String((input as { instanceId?: string } | undefined)?.instanceId ?? "");
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [
        { instanceId: "i1", name: "Machine 1", online: true, capabilities: [] },
        { instanceId: "i2", name: "Machine 2", online: true, capabilities: [] },
      ],
    }),
    "plugins.list": async (_input, routing) => {
      const instanceId = String(routing?.instanceId ?? "");
      const gate = options.listGate?.[instanceId];
      if (gate) await gate;
      return { plugins: rows(instanceId) };
    },
    "plugins.set": (input, routing) => {
      const { pluginId, enabled: next } = input as { pluginId: string; enabled: boolean };
      const instanceId = String(routing?.instanceId ?? "");
      (enabled[instanceId] ??= {})[pluginId] = next;
      return { plugin: { id: pluginId, name: pluginId, version: "1.0.0", enabled: next, revision: 2, rpcs: [] } };
    },
    "plugin.agent_net.status": (input) => { probed.push({ name: "plugin.agent_net.status", instanceId: instanceOf(input) }); return { instanceId: instanceOf(input), peers: 0 }; },
    "plugin.agent_net.peers.list": (input) => { probed.push({ name: "plugin.agent_net.peers.list", instanceId: instanceOf(input) }); return { peers: [] }; },
    "plugin.remote_ctrl.capabilities": (input) => { probed.push({ name: "plugin.remote_ctrl.capabilities", instanceId: instanceOf(input) }); return { webrtcSignalingReady: true, rfbAvailable: false }; },
    "plugin.usage.history": (input) => { probed.push({ name: "plugin.usage.history", instanceId: instanceOf(input) }); return { entries: [], totals: {} }; },
  }, {
    config: async () => ({ hostMode: "relay", defaultInstanceId: "i1" }),
    instances: async () => ({ instances: [] }),
  });
  const store = createThreadEngine(fake.client);
  activeStore = store;
  return { fake, store, probed };
}

async function pickMachine(wrapper: Awaited<ReturnType<typeof mount>>, instanceId: string): Promise<void> {
  await wrapper.get('[data-test="settings-nav-plugins"]').trigger("click");
  await flushPromises();
  await wrapper.get('[data-test="plugins-machine-select"]').trigger("click");
  await flushPromises();
  await wrapper.get(`[data-value="${instanceId}"]`).trigger("mousedown");
  await flushPromises();
  await flushPromises();
}

async function mountRelaySettings(
  byInstance: Record<string, Record<string, boolean>>,
  options: { listGate?: Record<string, Promise<void>> } = {},
) {
  const { fake, store, probed } = setupRelay(byInstance, options);
  await store.ensureHostMode();
  const host = ensureSharedPluginUIHost({ store, local: true });
  host.setBuiltInActivations(machineSettingsActivations());
  // Boot behaves like today's first frame: every built-in is registered, the
  // gate decides what is drawn and probed.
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

describe("F2: relay machine cards follow the machine the reader picked", () => {
  it("holds every card and probe while no machine is picked", async () => {
    const { wrapper, probed, fake } = await mountRelaySettings({ i1: {}, i2: {} });

    // No plugin call at all: no unscoped list, no unscoped probe, and no guess
    // at "local" (the hub's own machine, which the reader never picked).
    expect(probed).toEqual([]);
    expect(fake.calls.filter((call) => call.name === "plugins.list")).toHaveLength(0);

    await wrapper.get('[data-test="settings-nav-machines"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="settings-section-agent-net"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(false);
    // The relay/machine global settings stay usable in the same tab.
    expect(wrapper.find('[data-test="instance-settings"]').exists()).toBe(true);

    await wrapper.get('[data-test="settings-nav-usage"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="settings-section-usage-dashboard"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("gates and probes only the picked machine's own directory", async () => {
    const { wrapper, probed } = await mountRelaySettings({ i1: { agentNet: false }, i2: {} });
    await pickMachine(wrapper, "i1");

    // The card the picked machine says is off is not drawn and never probed;
    // the two it says are on are probed against that machine.
    expect(wrapper.find('[data-test="settings-section-agent-net"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(true);
    expect(probed.some((call) => call.name.startsWith("plugin.agent_net."))).toBe(false);
    expect(probed.filter((call) => call.name === "plugin.remote_ctrl.capabilities").map((call) => call.instanceId)).toEqual(["i1"]);
    expect(probed.filter((call) => call.name === "plugin.usage.history").map((call) => call.instanceId)).toEqual(["i1"]);
    wrapper.unmount();
  });

  it("drops the card at once when its block goes off and keeps the machine quiet", async () => {
    const { wrapper, store, probed } = await mountRelaySettings({ i1: {} });
    await pickMachine(wrapper, "i1");
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(true);
    expect(probed).toContainEqual({ name: "plugin.remote_ctrl.capabilities", instanceId: "i1" });
    probed.length = 0;

    await store.setPlugin(PLUGIN_ID.remoteControl, false, undefined, { instanceId: "i1" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(false);

    // Three seconds on that machine with the block off: not one target RPC.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await flushPromises();
    expect(probed.filter((call) => call.instanceId === "i1" && call.name.startsWith("plugin.remote_ctrl."))).toEqual([]);

    // Reopening the block brings the card and its probe back.
    await store.setPlugin(PLUGIN_ID.remoteControl, true, undefined, { instanceId: "i1" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(true);
    expect(probed).toContainEqual({ name: "plugin.remote_ctrl.capabilities", instanceId: "i1" });
    wrapper.unmount();
  });

  it("draws and probes nothing on the first frame after switching machines", async () => {
    let releaseI2 = (): void => {};
    const gateI2 = new Promise<void>((resolve) => { releaseI2 = resolve; });
    const { wrapper, probed } = await mountRelaySettings({ i1: {}, i2: {} }, { listGate: { i2: gateI2 } });
    await pickMachine(wrapper, "i1");
    expect(probed.length).toBeGreaterThan(0);
    probed.length = 0;

    // Switch to i2: its directory has not answered yet, so the cards wait
    // instead of showing i1's answers or probing an unknown directory.
    await wrapper.get('[data-test="settings-nav-plugins"]').trigger("click");
    await wrapper.get('[data-test="plugins-machine-select"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-value="i2"]').trigger("mousedown");
    await wrapper.get('[data-test="settings-nav-machines"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(false);
    expect(probed).toEqual([]);

    releaseI2();
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="settings-section-remote-control"]').exists()).toBe(true);
    expect(probed.length).toBeGreaterThan(0);
    expect(probed.every((call) => call.instanceId === "i2")).toBe(true);
    wrapper.unmount();
  });
});
