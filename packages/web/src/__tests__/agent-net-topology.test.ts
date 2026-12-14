import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AgentNetTopology from "../settings/AgentNetTopology.vue";
import { signalBars } from "../settings/signal-meter";
import AgentNetSection from "../settings/AgentNetSection.vue";
import RemoteControlSection from "../settings/RemoteControlSection.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks(); });
afterEach(() => { document.body.innerHTML = ""; });

function makeStore(handlers: Record<string, (input: unknown) => unknown>) {
  const fake = fakeClient(handlers);
  return { fake, store: createThreadEngine(fake.client) };
}

const scope = { instanceId: "i1", threadId: "t1" };
const state = { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" as const };

describe("SignalMeter thresholds", () => {
  it("maps RTT to the Cindy 4-bar scale", () => {
    expect(signalBars({ instanceId: "a", latencyMs: 12 })).toBe(4);
    expect(signalBars({ instanceId: "a", latencyMs: 40 })).toBe(4);
    expect(signalBars({ instanceId: "a", latencyMs: 41 })).toBe(3);
    expect(signalBars({ instanceId: "a", latencyMs: 180 })).toBe(3);
    expect(signalBars({ instanceId: "a", latencyMs: 181 })).toBe(2);
    expect(signalBars({ instanceId: "a", latencyMs: 400 })).toBe(2);
    expect(signalBars({ instanceId: "a", latencyMs: 401 })).toBe(1);
    expect(signalBars({ instanceId: "a" })).toBe(0);
  });
});

describe("AgentNetTopology", () => {
  it("renders hub, nodes and inspector actions, and emits select/probe/message/savePath", async () => {
    const peers = [
      { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop", "files"] },
      { instanceId: "peer-win", name: "Windows PC", online: false, platform: "Windows", preferredPath: "relay", activePath: "relay", latencyMs: null },
    ];
    const wrapper = mount(AgentNetTopology, { props: { peers, selectedId: "peer-mac", localName: "This Mac" } });
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-topo-node-peer-mac"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-topo-node-peer-win"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="agent-net-peer-inspector"]').text()).toContain("MacBook Pro");
    expect(wrapper.find('[data-test="agent-net-signal-peer-mac"]').exists()).toBe(true);

    await wrapper.get('[data-test="agent-net-inspector-probe-peer-mac"]').trigger("click");
    expect(wrapper.emitted("probe")?.[0]?.[0]).toMatchObject({ instanceId: "peer-mac" });
    await wrapper.get('[data-test="agent-net-inspector-message-peer-mac"]').trigger("click");
    expect(wrapper.emitted("message")?.[0]?.[0]).toMatchObject({ instanceId: "peer-mac" });
    await wrapper.get('[data-test="agent-net-inspector-path-peer-mac"]').setValue("relay");
    expect(wrapper.emitted("savePath")?.[0]?.slice(0, 2)).toEqual([expect.objectContaining({ instanceId: "peer-mac" }), "relay"]);
    await wrapper.get('[data-test="agent-net-topo-node-peer-win"]').trigger("click");
    expect(wrapper.emitted("select")?.at(-1)?.[0]).toMatchObject({ instanceId: "peer-win" });
    wrapper.unmount();
  });

  it("draws every peer instead of silently capping at twelve", async () => {
    const peers = Array.from({ length: 15 }, (_, index) => ({
      instanceId: `peer-${index}`,
      name: `Device ${index}`,
      online: true,
      platform: "macOS",
      latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers } });
    await flushPromises();
    for (const peer of peers) {
      expect(wrapper.find(`[data-test="agent-net-topo-node-${peer.instanceId}"]`).exists()).toBe(true);
    }
    // Every peer is drawn; in jsdom (no layout) nothing is claimed hidden —
    // exact viewport counts are covered by the followups suite.
    expect(wrapper.find('[data-test="agent-net-topo-overflow-note"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("locks the path selector while that peer is saving", async () => {
    const peers = [
      { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", latencyMs: 18 },
      { instanceId: "peer-win", name: "Windows PC", online: true, platform: "Windows", preferredPath: "relay", latencyMs: 22 },
    ];
    const saving = mount(AgentNetTopology, { props: { peers, selectedId: "peer-mac", savingPathId: "peer-mac" } });
    await flushPromises();
    expect((saving.get('[data-test="agent-net-inspector-path-peer-mac"]').element as HTMLSelectElement).disabled).toBe(true);
    saving.unmount();
    // A different peer saving does not lock this peer's selector.
    const other = mount(AgentNetTopology, { props: { peers, selectedId: "peer-mac", savingPathId: "peer-win" } });
    await flushPromises();
    expect((other.get('[data-test="agent-net-inspector-path-peer-mac"]').element as HTMLSelectElement).disabled).toBe(false);
    other.unmount();
  });
});

describe("AgentNetSection device cards", () => {
  it("shows online device cards, folds offline peers, and keeps legacy selectors", async () => {
    const { fake, store } = makeStore({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 1, totalPeers: 3, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] },
          { instanceId: "peer-off1", name: "Old Laptop", online: false, platform: "Windows", latencyMs: null },
          { instanceId: "peer-off2", name: "Server", online: false, platform: "Linux", latencyMs: null },
        ],
      }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
      "plugin.agent_net.peers.probe": () => ({ ok: true }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: state } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').text()).toContain("18 ms");
    // An online device needs no green dot: only the offline fold keeps a marker.
    expect(wrapper.find('[data-test="agent-net-peer-peer-mac"] .agent-net-dot').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-peer-peer-mac"] .agent-net-dot.online').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-peer-peer-off1"] .agent-net-dot').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-card-signal-peer-mac"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-peer-peer-off1"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="agent-net-offline-toggle"]').text()).toContain("Offline");

    await wrapper.get('[data-test="agent-net-offline-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="agent-net-peer-peer-off1"]').exists()).toBe(false);

    await wrapper.get('[data-test="agent-net-topo-node-peer-mac"]').trigger("click");
    await wrapper.get('[data-test="agent-net-inspector-message-peer-mac"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-message-peer"]').element as HTMLSelectElement).value).toBe("peer-mac");
    expect(fake.calls.some((c) => c.name === "plugin.agent_net.peers.list")).toBe(true);
    wrapper.unmount();
  });
});

describe("AgentNetSection path saving", () => {
  it("clears pathSaving even when a refresh lands mid-save (epoch moves on)", async () => {
    let releaseUpsert: (() => void) | undefined;
    const { fake, store } = makeStore({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 1, totalPeers: 1, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] },
        ],
      }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
      "plugin.agent_net.peers.upsert": () => new Promise((resolve) => { releaseUpsert = () => resolve({ ok: true }); }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: state } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="agent-net-topo-node-peer-mac"]').trigger("click");
    await flushPromises();
    const select = wrapper.get('[data-test="agent-net-inspector-path-peer-mac"]');
    expect((select.element as HTMLSelectElement).disabled).toBe(false);
    const saving = select.setValue("relay");
    await flushPromises();
    expect((select.element as HTMLSelectElement).disabled).toBe(true);
    // A refresh bumps epoch while the save is in flight — the classic strand.
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click").catch(async () => {
      await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    });
    await flushPromises();
    releaseUpsert?.();
    await saving.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-inspector-path-peer-mac"]').element as HTMLSelectElement).disabled).toBe(false);
    expect(fake.calls.filter((c) => c.name === "plugin.agent_net.peers.upsert")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("AgentNetSection busy flags", () => {
  function deferred() {
    let release: ((value: unknown) => void) | undefined;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value: unknown = { ok: true }) => release?.(value) };
  }

  function mountSection(handlers: Record<string, (input: unknown) => unknown>) {
    const { fake, store } = makeStore({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 1, totalPeers: 1, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] },
        ],
      }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
      ...handlers,
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: state } });
    return { fake, wrapper };
  }

  /**
   * First op returns at once; the follow-up load() hangs on peers.list
   * (deferred). While load() is still in flight a second click must NOT
   * reach the RPC; only after load() finishes may it fire again.
   */
  it("invitations.create cannot stack while its follow-up load() is still in flight", async () => {
    const gate = deferred();
    let listCalls = 0;
    const { fake, wrapper } = mountSection({
      "plugin.agent_net.peers.list": () => {
        listCalls += 1;
        return listCalls <= 1
          ? { peers: [{ instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] }] }
          : gate.promise;
      },
      "plugin.agent_net.invitations.create": () => ({ invitation: { id: "inv1", code: "CODE1" } }),
    });
    const createCalls = () => fake.calls.filter((c) => c.name === "plugin.agent_net.invitations.create").length;
    await flushPromises();
    await flushPromises();
    const first = wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(createCalls()).toBe(1);
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    expect(createCalls()).toBe(1);
    gate.release({ peers: [{ instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] }] });
    await first.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(false);
    await wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    expect(createCalls()).toBe(2);
    wrapper.unmount();
  });

  it("peers.probe cannot stack while its follow-up load() is still in flight", async () => {
    const gate = deferred();
    let listCalls = 0;
    const { fake, wrapper } = mountSection({
      "plugin.agent_net.peers.list": () => {
        listCalls += 1;
        return listCalls <= 1
          ? { peers: [{ instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] }] }
          : gate.promise;
      },
      "plugin.agent_net.peers.probe": () => ({ ok: true }),
    });
    const probeCalls = () => fake.calls.filter((c) => c.name === "plugin.agent_net.peers.probe").length;
    await flushPromises();
    await flushPromises();
    const first = wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(probeCalls()).toBe(1);
    expect((wrapper.get('[data-test="agent-net-probe-peer-mac"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    expect(probeCalls()).toBe(1);
    gate.release({ peers: [{ instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop"] }] });
    await first.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-probe-peer-mac"]').element as HTMLButtonElement).disabled).toBe(false);
    await wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    expect(probeCalls()).toBe(2);
    wrapper.unmount();
  });

  it("resets creatingInvitation when a refresh lands mid-create", async () => {
    let releaseCreate: (() => void) | undefined;
    const { fake, wrapper } = mountSection({
      "plugin.agent_net.invitations.create": () => new Promise((resolve) => { releaseCreate = () => resolve({ invitation: { id: "inv1", code: "CODE1" } }); }),
    });
    await flushPromises();
    await flushPromises();
    const pending = wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    await flushPromises();
    releaseCreate?.();
    await pending.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((c) => c.name === "plugin.agent_net.invitations.create")).toHaveLength(1);
    wrapper.unmount();
  });

  it("resets revokingId when a refresh lands mid-revoke", async () => {
    let releaseRevoke: (() => void) | undefined;
    const { fake, wrapper } = mountSection({
      "plugin.agent_net.invitations.list": () => ({ invitations: [{ id: "inv1", code: "CODE1" }] }),
      "plugin.agent_net.invitations.revoke": () => new Promise((resolve) => { releaseRevoke = () => resolve({ ok: true }); }),
    });
    await flushPromises();
    await flushPromises();
    const pending = wrapper.get('[data-test="agent-net-revoke-inv1"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-revoke-inv1"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    await flushPromises();
    releaseRevoke?.();
    await pending.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-revoke-inv1"]').element as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((c) => c.name === "plugin.agent_net.invitations.revoke")).toHaveLength(1);
    wrapper.unmount();
  });

  it("resets messageSending when a refresh lands mid-send", async () => {
    let releaseSend: (() => void) | undefined;
    const { fake, wrapper } = mountSection({
      "plugin.agent_net.messages.send": () => new Promise((resolve) => { releaseSend = () => resolve({ ok: true }); }),
    });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="agent-net-message-text"]').setValue("hello");
    const pending = wrapper.get('[data-test="agent-net-message-form"]').trigger("submit");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-message-send"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    await flushPromises();
    releaseSend?.();
    await pending.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-message-send"]').element as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((c) => c.name === "plugin.agent_net.messages.send")).toHaveLength(1);
    wrapper.unmount();
  });

  it("resets probingId when a refresh lands mid-probe", async () => {
    let releaseProbe: (() => void) | undefined;
    const { fake, wrapper } = mountSection({
      "plugin.agent_net.peers.probe": () => new Promise((resolve) => { releaseProbe = () => resolve({ ok: true }); }),
    });
    await flushPromises();
    await flushPromises();
    const pending = wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-probe-peer-mac"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    await flushPromises();
    releaseProbe?.();
    await pending.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-probe-peer-mac"]').element as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((c) => c.name === "plugin.agent_net.peers.probe")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("RemoteControlSection readiness", () => {
  it("renders transport readiness, display thumbnails and policy summary", async () => {
    const { store } = makeStore({
      "plugin.remote_ctrl.capabilities": () => ({
        capabilities: {
          instanceId: "i1",
          transports: ["webrtc", "rfb"],
          preferredTransport: "auto",
          rfbAvailable: true,
          webrtcSignalingReady: true,
          displays: [
            { id: "d1", name: "Built-in Display", width: 1920, height: 1080 },
            { id: "d2", name: "External", width: 2560, height: 1440 },
          ],
          policy: { clipboardSyncEnabled: true, allowTakeover: false, preferredTransport: "auto" },
        },
      }),
      "plugin.remote_ctrl.policy.get": () => ({ policy: { clipboardSyncEnabled: true, allowTakeover: false, preferredTransport: "auto", idleTimeoutMinutes: 5 } }),
    });
    const wrapper = mount(RemoteControlSection, { props: { rpc: store.rpc, store, workbenchState: state } });
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="remote-readiness"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="remote-transport-webrtc"]').text()).toContain("WebRTC ready");
    expect(wrapper.get('[data-test="remote-transport-rfb"]').text()).toContain("RFB ready");
    expect(wrapper.get('[data-test="remote-display-d1"]').text()).toContain("1920×1080");
    expect(wrapper.get('[data-test="remote-display-d2"]').text()).toContain("2560×1440");
    expect(wrapper.get('[data-test="remote-policy-summary"]').text()).toContain("Clipboard on");
    // Legacy controls untouched.
    expect(wrapper.find('[data-test="remote-control-capabilities"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="remote-control-transport"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="remote-control-wol"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
