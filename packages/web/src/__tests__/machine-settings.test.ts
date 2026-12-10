import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AgentNetSection from "../settings/AgentNetSection.vue";
import RemoteControlSection from "../settings/RemoteControlSection.vue";
import { machineSettingsActivations } from "../settings/machine-settings";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";
import { PluginUIHost, ensureSharedPluginUIHost, resetSharedPluginUIHostForTests } from "../thread/plugin-ui";

const scope = { instanceId: "i1", threadId: "t1" };

function makeStore(handlers: Record<string, (input: unknown) => unknown>) {
  const fake = fakeClient(handlers);
  return { fake, store: createThreadEngine(fake.client) };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
});

afterEach(() => {
  resetSharedPluginUIHostForTests();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("AgentNetSection", () => {
  function baseHandlers() {
    return {
      "plugin.agent_net.status": () => ({
        status: {
          instanceId: "i1",
          onlinePeers: 1,
          totalPeers: 2,
          defaultPathPreference: "auto",
        },
      }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18 },
          { instanceId: "peer-win", name: "Windows PC", online: false, platform: "Windows", preferredPath: "relay", activePath: "relay", latencyMs: null },
        ],
      }),
      "plugin.agent_net.invitations.list": () => ({
        invitations: [{ id: "inv-1", code: "JOIN-1234", createdAt: "2026-12-10T00:00:00.000Z" }],
      }),
    };
  }

  it("renders peers, path badges and latency, then probes one peer", async () => {
    const { fake, store } = makeStore({
      ...baseHandlers(),
      "plugin.agent_net.peers.probe": () => ({ ok: true }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="agent-net-peer-peer-mac"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').text()).toContain("P2P");
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').text()).toContain("18 ms");
    expect(wrapper.get('[data-test="agent-net-peer-peer-win"]').text()).toContain("Relay");

    await wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.peers.list",
      input: { instanceId: "i1", includeOffline: true },
    }));
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.peers.probe",
      input: { instanceId: "i1", peerInstanceId: "peer-mac" },
    }));
    expect((wrapper.get('[data-test="agent-net-probe-peer-mac"]').element as HTMLButtonElement).disabled).toBe(false);
    await wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_net.peers.probe")).toHaveLength(2);

    await wrapper.get('[data-test="agent-net-path-preference"]').setValue("relay");
    await wrapper.get('[data-test="agent-net-save-path"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.peers.upsert",
      input: { instanceId: "i1", peerInstanceId: "peer-mac", preferredPath: "relay" },
    }));
    expect((wrapper.get('[data-test="agent-net-save-path"]').element as HTMLButtonElement).disabled).toBe(false);
    expect((wrapper.get('[data-test="agent-net-path-preference"]').element as HTMLSelectElement).disabled).toBe(false);
    await wrapper.get('[data-test="agent-net-save-path"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_net.peers.upsert")).toHaveLength(2);
    wrapper.unmount();
  });

  it("refreshes the editable path when the selected peer changes", async () => {
    const { fake, store } = makeStore({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 2, totalPeers: 3, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "peer-a", name: "Peer A", online: true, platform: "macOS", preferredPath: "relay", activePath: "relay", latencyMs: 10 },
          { instanceId: "peer-b", name: "Peer B", online: true, platform: "Linux", preferredPath: "direct-lan", activePath: "direct-lan", latencyMs: 4 },
          { instanceId: "peer-c", name: "Peer C", online: false, platform: "Windows", activePath: "auto", latencyMs: null },
        ],
      }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
      "plugin.agent_net.peers.upsert": () => ({ ok: true }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    const peerSelect = wrapper.get('[data-test="agent-net-path-peer"]');
    const pathSelect = wrapper.get('[data-test="agent-net-path-preference"]');
    const choosePeer = async (id: string) => {
      const select = peerSelect.element as HTMLSelectElement;
      select.value = id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await flushPromises();
    };
    await choosePeer("peer-a");
    expect((pathSelect.element as HTMLSelectElement).value).toBe("relay");

    await choosePeer("peer-b");
    expect((pathSelect.element as HTMLSelectElement).value).toBe("direct-lan");
    await wrapper.get('[data-test="agent-net-save-path"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.peers.upsert",
      input: { instanceId: "i1", peerInstanceId: "peer-b", preferredPath: "direct-lan" },
    }));

    await choosePeer("peer-c");
    expect((pathSelect.element as HTMLSelectElement).value).toBe("auto");
    wrapper.unmount();
  });

  it("creates, copies and revokes invitations and sends a quick message", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    const { fake, store } = makeStore({
      ...baseHandlers(),
      "plugin.agent_net.invitations.create": () => ({ invitation: { id: "inv-2", code: "JOIN-9999" } }),
      "plugin.agent_net.invitations.revoke": () => ({ ok: true }),
      "plugin.agent_net.messages.send": () => ({ ok: true }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="agent-net-latest-code"]').text()).toContain("JOIN-9999");
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.invitations.create",
      input: { instanceId: "i1", scope: "message" },
    }));
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(false);
    await wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((entry) => entry.name === "plugin.agent_net.invitations.create")).toHaveLength(2);

    await wrapper.get('[data-test="agent-net-copy-latest"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("JOIN-9999");

    await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.invitations.revoke",
      input: { instanceId: "i1", invitationId: "inv-1" },
    }));
    expect((wrapper.findAll('[data-test^="agent-net-revoke-"]')[0]!.element as HTMLButtonElement).disabled).toBe(false);

    await wrapper.get('[data-test="agent-net-message-text"]').setValue("Hello from settings");
    await wrapper.get('[data-test="agent-net-message-form"]').trigger("submit");
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.messages.send",
      input: { instanceId: "i1", toInstanceId: "peer-mac", payload: { text: "Hello from settings" } },
    }));
    wrapper.unmount();
  });

  it("degrades quietly when the Agent Net plugin is missing", async () => {
    const { store } = makeStore({
      "plugin.agent_net.peers.list": () => { throw new Error("unknown-rpc: plugin.agent_net.peers.list"); },
      "plugin.agent_net.status": () => ({ status: {} }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="agent-net-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-error"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("RemoteControlSection", () => {
  function baseHandlers() {
    return {
      "plugin.remote_ctrl.capabilities": () => ({
        capabilities: {
          instanceId: "i1",
          transports: ["webrtc", "rfb"],
          preferredTransport: "auto",
          rfbAvailable: true,
          webrtcSignalingReady: true,
          displays: [{ id: "d1", name: "Built-in" }, { id: "d2", name: "External" }],
          policy: {
            idleTimeoutMinutes: 5,
            clipboardSyncEnabled: true,
            privacyScreenEnabled: false,
            awayGuardEnabled: true,
            allowTakeover: false,
            preferredTransport: "auto",
            iceRouteOverride: "auto",
          },
        },
      }),
      "plugin.remote_ctrl.policy.get": () => ({
        policy: {
          idleTimeoutMinutes: 5,
          clipboardSyncEnabled: true,
          privacyScreenEnabled: false,
          awayGuardEnabled: true,
          allowTakeover: false,
          preferredTransport: "auto",
          iceRouteOverride: "auto",
        },
      }),
    };
  }

  it("saves transport and policy switches through policy.set", async () => {
    const { fake, store } = makeStore({
      ...baseHandlers(),
      "plugin.remote_ctrl.policy.set": (input) => ({ policy: input }),
    });
    const wrapper = mount(RemoteControlSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="remote-control-transport"]').setValue("webrtc");
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.remote_ctrl.policy.set",
      input: expect.objectContaining({ instanceId: "i1", preferredTransport: "webrtc", idleTimeoutMinutes: 5 }),
    }));

    await wrapper.get('[data-test="remote-control-takeover"]').trigger("click");
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.remote_ctrl.policy.set",
      input: expect.objectContaining({ allowTakeover: true }),
    }));
    wrapper.unmount();
  });

  it("keeps audit collapsed until opened and wakes the machine on demand", async () => {
    const { fake, store } = makeStore({
      ...baseHandlers(),
      "plugin.remote_ctrl.audit.list": () => ({
        entries: [{ id: "a1", at: "2026-12-10T00:00:00.000Z", action: "lease.acquire", detail: "holder=web-test" }],
      }),
      "plugin.remote_ctrl.wol.wake": () => ({ ok: true }),
    });
    const wrapper = mount(RemoteControlSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="remote-control-audit-body"]').exists()).toBe(false);
    await wrapper.get('[data-test="remote-control-audit-toggle"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="remote-control-audit-body"]').text()).toContain("lease.acquire");

    await wrapper.get('[data-test="remote-control-wol-mac"]').setValue("AA:BB:CC:DD:EE:FF");
    await wrapper.get('[data-test="remote-control-wake"]').trigger("click");
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.remote_ctrl.wol.wake",
      input: { instanceId: "i1", mac: "AA:BB:CC:DD:EE:FF" },
    }));
    expect(localStorage.getItem("xacpx.remoteControl.wolMac")).toBe("AA:BB:CC:DD:EE:FF");
    wrapper.unmount();

    const reopened = mount(RemoteControlSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();
    expect((reopened.get('[data-test="remote-control-wol-mac"]').element as HTMLInputElement).value).toBe("AA:BB:CC:DD:EE:FF");
    reopened.unmount();
  });

  it("reuses the shared plugin host instance with and without an injected store", async () => {
    const first = makeStore({});
    const appHost = ensureSharedPluginUIHost({ store: first.store });
    const shellStore = makeStore({}).store;
    const bound = ensureSharedPluginUIHost({ store: shellStore, getState: () => ({ safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" }) });
    expect(bound).toBe(appHost);
    expect(appHost.getState().activeScope).toEqual(scope);
    appHost.dispose();
  });

  it("degrades quietly when the remote control plugin is missing", async () => {
    const { store } = makeStore({
      "plugin.remote_ctrl.capabilities": () => { throw new Error("unknown-rpc: plugin.remote_ctrl.capabilities"); },
      "plugin.remote_ctrl.policy.get": () => { throw new Error("not found"); },
    });
    const wrapper = mount(RemoteControlSection, { props: { rpc: store.rpc, workbenchState: { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" } } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="remote-control-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="remote-control-error"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("machine settings registration", () => {
  it("registers both official cards into the machines group through the plugin host", async () => {
    const { store } = makeStore({});
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" }),
    });
    await host.syncBuiltInPlugins(machineSettingsActivations());
    const visible = host.visibleSettingsSections("machines", { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" });
    expect(visible.map((section) => section.id)).toEqual(["agent-net", "remote-control"]);
    expect(visible.every((section) => section.pluginId.startsWith("xacpx."))).toBe(true);
    host.dispose();
  });
});
