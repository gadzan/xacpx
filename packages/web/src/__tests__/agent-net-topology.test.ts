import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { reactive } from "vue";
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

const FUTURE = new Date(Date.now() + 36 * 3_600_000).toISOString();

/** One local machine, one online peer and one offline peer: the design baseline's default scene. */
function baseHandlers() {
  return {
    "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 2, totalPeers: 3, defaultPathPreference: "auto" } }),
    "plugin.agent_net.peers.list": () => ({
      peers: [
        { instanceId: "i1", name: "Workstation", online: true, platform: "win32", preferredPath: "auto", capabilities: ["team.remote.v1"] },
        { instanceId: "peer-mac", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "webrtc-p2p", activePath: "webrtc-p2p", latencyMs: 18, capabilities: ["desktop", "files"] },
        { instanceId: "peer-off", name: "Old Laptop", online: false, platform: "Windows", preferredPath: "relay" },
      ],
    }),
    "plugin.agent_net.invitations.list": () => ({ invitations: [{ id: "inv-1", code: "JOIN-1234", expiresAt: FUTURE }] }),
  };
}

async function mountSection(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const { fake, store } = makeStore({ ...baseHandlers(), ...handlers });
  const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: state } });
  await flushPromises();
  await flushPromises();
  return { fake, wrapper };
}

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
  const ring = Array.from({ length: 3 }, (_, index) => ({
    instanceId: `peer-${index}`,
    name: `Device ${index}`,
    online: index !== 2,
    platform: "macOS",
    latencyMs: index === 2 ? null : 18 + index,
  }));

  it("draws a neutral, responsive ring and emits select", async () => {
    const wrapper = mount(AgentNetTopology, { props: { peers: ring, localName: "This Mac", localId: "i1", selectedId: "peer-0" } });
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(true);
    // No horizontal scroller, so a 320px phone never pans a canvas.
    expect(wrapper.find(".topo-scroll").exists()).toBe(false);
    const svg = wrapper.get("svg.topo-canvas");
    expect(svg.attributes("preserveAspectRatio")).toBe("xMidYMid meet");
    expect(svg.attributes("style")).toBeUndefined();
    for (const peer of ring) {
      expect(wrapper.find(`[data-test="agent-net-topo-node-${peer.instanceId}"]`).exists()).toBe(true);
    }
    expect(wrapper.get('[data-test="agent-net-topo-node-peer-0"]').attributes("aria-current")).toBe("true");
    expect(wrapper.get('[data-test="agent-net-topo-node-peer-1"]').attributes("aria-current")).toBeUndefined();
    await wrapper.get('[data-test="agent-net-topo-node-peer-1"]').trigger("click");
    expect(wrapper.emitted("select")?.[0]?.[0]).toMatchObject({ instanceId: "peer-1" });
    wrapper.unmount();
  });

  it("never prints a raw UUID or a sub-12px label", async () => {
    const uuid = "8b12bd02-537e-4859-887e-3b69244e05d2";
    const wrapper = mount(AgentNetTopology, { props: { peers: [{ instanceId: uuid, online: true, platform: "win32" }] } });
    await flushPromises();
    const node = wrapper.get(`[data-test="agent-net-topo-node-${uuid}"]`);
    expect(node.text()).not.toContain(uuid);
    expect(node.text()).toContain("8b12bd02");
    expect(node.text()).toContain("—");
    wrapper.unmount();
  });

  it("keeps a lone peer off the hub and draws a real link (CR-013 P1)", async () => {
    const wrapper = mount(AgentNetTopology, {
      props: { peers: [{ instanceId: "peer-only", name: "Peer Only", online: true, platform: "macOS", latencyMs: 12 }] },
      attachTo: document.body,
    });
    await flushPromises();
    expect(wrapper.findAll('[data-test^="agent-net-topo-node-"]')).toHaveLength(1);

    const ring = wrapper.get('[data-test="agent-net-topo-node-peer-only"]').get("circle.topo-node-ring");
    const hub = wrapper.get("circle.topo-hub-ring");
    const nx = Number(ring.attributes("cx"));
    const ny = Number(ring.attributes("cy"));
    const hx = Number(hub.attributes("cx"));
    const hy = Number(hub.attributes("cy"));
    // 18px hub ring + 13px peer ring: anything below ~31px paints one over the other.
    expect(Math.hypot(nx - hx, ny - hy)).toBeGreaterThanOrEqual(35);

    const link = wrapper.get("line.topo-link");
    const length = Math.hypot(
      Number(link.attributes("x2")) - Number(link.attributes("x1")),
      Number(link.attributes("y2")) - Number(link.attributes("y1")),
    );
    expect(length).toBeGreaterThan(0);
    expect(length).toBeCloseTo(Math.hypot(nx - hx, ny - hy), 5);

    // The peer's two label baselines must clear the hub's label block entirely.
    const texts = wrapper.findAll("text.topo-node-name, text.topo-node-latency");
    const hubName = wrapper.get("text.topo-hub-name");
    const peerBottom = Math.max(...texts.map((node) => Number(node.attributes("y"))));
    expect(peerBottom).toBeLessThan(Number(hubName.attributes("y")));
    wrapper.unmount();
  });

  it("caps the ring at six nodes and names the remainder once", async () => {
    const many = Array.from({ length: 15 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers: many } });
    await flushPromises();
    expect(wrapper.findAll('[data-test^="agent-net-topo-node-"]')).toHaveLength(6);
    const note = wrapper.get('[data-test="agent-net-topo-overflow-note"]');
    expect(note.text()).toContain("9");
    wrapper.unmount();
  });

  it("shows the full device name in title and aria-label while the drawn label stays truncated", async () => {
    const longName = "Workstation of the North Wing";
    const wrapper = mount(AgentNetTopology, { props: { peers: [{ instanceId: "peer-long", name: longName, online: true, platform: "win32", latencyMs: 22 }] } });
    await flushPromises();
    const node = wrapper.get('[data-test="agent-net-topo-node-peer-long"]');
    expect(node.get("title").text()).toBe(longName);
    expect(node.attributes("aria-label")).toContain(longName);
    // Rendered text still caps at 12 chars so two long names can never collide.
    expect(node.get("text.topo-node-name").text()).toBe("Workstation…");
    wrapper.unmount();
  });

  it("renders nothing when there are no peers to draw", async () => {
    const wrapper = mount(AgentNetTopology, { props: { peers: [] } });
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("AgentNetSection default state", () => {
  it("shows one status line, one row per online device, and folds everything else", async () => {
    const { wrapper } = await mountSection();

    expect(wrapper.get('[data-test="agent-net-status"]').text()).toContain("Workstation");
    expect(wrapper.get('[data-test="agent-net-status"]').text()).toContain("2 online / 3 total");
    expect(wrapper.get('[data-test="agent-net-status"]').text()).toContain("Global default Auto");

    // One row per device, no inspector, no duplicate list.
    expect(wrapper.findAll('[data-test="agent-net-peer-peer-mac"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').text()).toContain("18 ms");
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').text()).toContain("P2P");
    expect(wrapper.get('[data-test="agent-net-peer-i1"]').text()).toContain("This device");
    // A latency-less device prints an em dash, not four grey fake bars.
    expect(wrapper.get('[data-test="agent-net-peer-i1"]').text()).toContain("—");
    expect(wrapper.find('[data-test="agent-net-signal-i1"]').exists()).toBe(false);

    // Offline group collapsed while a remote device is online.
    const offline = wrapper.get('[data-test="agent-net-offline-toggle"]');
    expect(offline.attributes("aria-expanded")).toBe("false");
    expect(offline.text()).toContain("Offline devices (1)");
    expect(wrapper.find('[data-test="agent-net-peer-peer-off"]').exists()).toBe(false);

    // Nothing heavy is on screen until asked for.
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-invitations"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-default-path"]').exists()).toBe(false);
    expect(wrapper.findAll("input")).toHaveLength(0);
    expect(wrapper.get('[data-test="agent-net-invites-toggle"]').text()).toContain("(1)");
    wrapper.unmount();
  });

  it("expands the offline group into the same single row shape", async () => {
    const { wrapper } = await mountSection();
    await wrapper.get('[data-test="agent-net-offline-toggle"]').trigger("click");
    expect(wrapper.get('[data-test="agent-net-offline-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.findAll('[data-test="agent-net-peer-peer-off"]')).toHaveLength(1);
    const row = wrapper.get('[data-test="agent-net-peer-peer-off"]');
    expect(row.text()).toContain("Relay");
    // Offline rows keep the probe action but never offer a message box.
    expect(wrapper.find('[data-test="agent-net-probe-peer-off"]').exists()).toBe(true);
    await wrapper.get('[data-test="agent-net-peer-peer-off"]').trigger("click");
    expect(wrapper.find('[data-test="agent-net-message-peer-off"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="agent-net-peer-panel-peer-off"]').text()).toContain("Offline devices cannot receive messages.");
    wrapper.unmount();
  });

  it("expands the offline group by default when no remote device is online", async () => {
    const { wrapper } = await mountSection({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 1, totalPeers: 2, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "i1", name: "Workstation", online: true, platform: "win32" },
          { instanceId: "peer-off", name: "Old Laptop", online: false, platform: "Windows" },
        ],
      }),
    });
    expect(wrapper.get('[data-test="agent-net-offline-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.find('[data-test="agent-net-peer-peer-off"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("AgentNetSection row disclosure", () => {
  it("opens the peer panel in place with path, capabilities and quick message", async () => {
    const { wrapper } = await mountSection();
    const row = wrapper.get('[data-test="agent-net-peer-peer-mac"]');
    expect(row.attributes("aria-expanded")).toBe("false");
    await row.trigger("click");
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').attributes("aria-expanded")).toBe("true");

    const panel = wrapper.get('[data-test="agent-net-peer-panel-peer-mac"]');
    expect((panel.get('[data-test="agent-net-path-peer-mac"]').element as HTMLSelectElement).value).toBe("webrtc-p2p");
    expect(panel.get('[data-test="agent-net-caps-peer-mac"]').text()).toContain("files");
    expect(panel.find('[data-test="agent-net-message-text-peer-mac"]').exists()).toBe(true);
    // Saving is offered only after an actual change.
    expect(panel.find('[data-test="agent-net-save-path-peer-mac"]').exists()).toBe(false);

    await panel.get('[data-test="agent-net-path-peer-mac"]').setValue("relay");
    expect(wrapper.find('[data-test="agent-net-save-path-peer-mac"]').exists()).toBe(true);

    // One panel at a time: opening another row closes the first.
    await wrapper.get('[data-test="agent-net-peer-i1"]').trigger("click");
    expect(wrapper.find('[data-test="agent-net-peer-panel-peer-mac"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="agent-net-peer-panel-i1"]').text()).toContain("Instance ID");
    // The local row has no path form and no message box.
    expect(wrapper.find('[data-test="agent-net-path-i1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-message-text-i1"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("requires two clicks to revoke and never shows a red button at rest", async () => {
    const { fake, wrapper } = await mountSection({ "plugin.agent_net.invitations.revoke": () => ({ ok: true }) });
    await wrapper.get('[data-test="agent-net-invites-toggle"]').trigger("click");
    const row = wrapper.get('[data-test="agent-net-invite-inv-1"]');
    expect(row.text()).toContain("JOIN-1234");
    expect(row.find(".agent-net-danger").exists()).toBe(false);

    await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
    expect(wrapper.find('[data-test="agent-net-revoke-confirm-inv-1"]').exists()).toBe(true);
    await wrapper.get('[data-test="agent-net-revoke-cancel-inv-1"]').trigger("click");
    expect(fake.calls.filter((call) => call.name === "plugin.agent_net.invitations.revoke")).toHaveLength(0);

    await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
    await wrapper.get('[data-test="agent-net-revoke-confirm-inv-1"]').trigger("click");
    await flushPromises();
    expect(fake.calls).toContainEqual(expect.objectContaining({
      name: "plugin.agent_net.invitations.revoke",
      input: { instanceId: "i1", invitationId: "inv-1" },
    }));
    wrapper.unmount();
  });
});

describe("AgentNetSection topology linkage", () => {
  it("opens the topology on demand and mirrors a node click into the row list", async () => {
    const { wrapper } = await mountSection();
    const toggle = wrapper.get('[data-test="agent-net-topology-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="agent-net-topology-body"]').exists()).toBe(false);

    await toggle.trigger("click");
    expect(wrapper.get('[data-test="agent-net-topology-toggle"]').attributes("aria-expanded")).toBe("true");
    // The local machine is the hub, so only the other devices get rings.
    expect(wrapper.findAll('[data-test^="agent-net-topo-node-"]')).toHaveLength(2);
    await wrapper.get('[data-test="agent-net-topo-node-peer-mac"]').trigger("click");
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="agent-net-topo-node-peer-mac"]').attributes("aria-current")).toBe("true");
    wrapper.unmount();
  });
});

describe("AgentNetSection busy flags", () => {
  function deferred() {
    let release: ((value: unknown) => void) | undefined;
    const promise = new Promise((resolve) => { release = resolve; });
    return { promise, release: (value: unknown = { ok: true }) => release?.(value) };
  }

  function gatedSection(handlers: Record<string, (input: unknown) => unknown>) {
    const gate = deferred();
    let listCalls = 0;
    return mountSection({
      "plugin.agent_net.peers.list": () => {
        listCalls += 1;
        return listCalls <= 1 ? baseHandlers()["plugin.agent_net.peers.list"]() : gate.promise;
      },
      ...handlers,
    }).then((mounted) => ({ ...mounted, gate }));
  }

  it("invitations.create cannot stack while its follow-up load() is still in flight", async () => {
    const { fake, wrapper, gate } = await gatedSection({
      "plugin.agent_net.invitations.create": () => ({ invitation: { id: "inv2", code: "CODE1" } }),
    });
    const createCalls = () => fake.calls.filter((call) => call.name === "plugin.agent_net.invitations.create").length;
    const first = wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    expect(createCalls()).toBe(1);
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    expect(createCalls()).toBe(1);
    gate.release(baseHandlers()["plugin.agent_net.peers.list"]());
    await first.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement).disabled).toBe(false);
    wrapper.unmount();
  });

  it("resets probingId when a refresh lands mid-probe", async () => {
    let releaseProbe: (() => void) | undefined;
    const { fake, wrapper } = await mountSection({
      "plugin.agent_net.peers.probe": () => new Promise((resolve) => { releaseProbe = () => resolve({ probe: { ok: true, detail: "endpoint-reachable" } }); }),
    });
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
    expect(fake.calls.filter((call) => call.name === "plugin.agent_net.peers.probe")).toHaveLength(1);
    wrapper.unmount();
  });

  it("resets messageSending when a refresh lands mid-send", async () => {
    let releaseSend: (() => void) | undefined;
    const { fake, wrapper } = await mountSection({
      "plugin.agent_net.messages.send": () => new Promise((resolve) => { releaseSend = () => resolve({ ok: true }); }),
    });
    await wrapper.get('[data-test="agent-net-peer-peer-mac"]').trigger("click");
    await wrapper.get('[data-test="agent-net-message-text-peer-mac"]').setValue("hello");
    const pending = wrapper.get('[data-test="agent-net-message-peer-mac"]').trigger("submit");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-message-send-peer-mac"]').element as HTMLButtonElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    await flushPromises();
    releaseSend?.();
    await pending.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-message-send-peer-mac"]').element as HTMLButtonElement).disabled).toBe(false);
    expect(fake.calls.filter((call) => call.name === "plugin.agent_net.messages.send")).toHaveLength(1);
    wrapper.unmount();
  });

  it("resets savingPathId when a refresh lands mid-save", async () => {
    let releaseUpsert: (() => void) | undefined;
    const { fake, wrapper } = await mountSection({
      "plugin.agent_net.peers.upsert": () => new Promise((resolve) => { releaseUpsert = () => resolve({ ok: true }); }),
    });
    await wrapper.get('[data-test="agent-net-peer-peer-mac"]').trigger("click");
    await wrapper.get('[data-test="agent-net-path-peer-mac"]').setValue("relay");
    const pending = wrapper.get('[data-test="agent-net-save-path-peer-mac"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-path-peer-mac"]').element as HTMLSelectElement).disabled).toBe(true);
    await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
    await flushPromises();
    releaseUpsert?.();
    await pending.catch(() => undefined);
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-path-peer-mac"]').element as HTMLSelectElement).disabled).toBe(false);
    expect(fake.calls.filter((call) => call.name === "plugin.agent_net.peers.upsert")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("AgentNetSection machine-switch hygiene (CR-013 P3)", () => {
  it("clears invitation busy state and stale results when the machine switches", async () => {
    let releaseCreate: ((value: unknown) => void) | undefined;
    const switchable = reactive({
      safeMode: false,
      activeScope: { instanceId: "i1", threadId: "t1" },
      activeView: null as null,
      locale: "en",
      theme: "light" as "light" | "dark",
    });
    const { store } = makeStore({
      ...baseHandlers(),
      "plugin.agent_net.invitations.create": () => new Promise((resolve) => { releaseCreate = resolve; }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: switchable } });
    await flushPromises();
    await flushPromises();

    const createButton = () => wrapper.get('[data-test="agent-net-create-invite"]').element as HTMLButtonElement;
    void wrapper.get('[data-test="agent-net-create-invite"]').trigger("click");
    await flushPromises();
    expect(createButton().disabled).toBe(true);

    switchable.activeScope.instanceId = "i2";
    await flushPromises();
    await flushPromises();
    // The new machine's create button must not stay locked behind the old request.
    expect(createButton().disabled).toBe(false);

    releaseCreate?.({ invitation: { id: "inv-late", code: "LATE-1" } });
    await flushPromises();
    await flushPromises();
    // The late answer belongs to the machine we left.
    expect(wrapper.find('[data-test="agent-net-latest-code"]').exists()).toBe(false);
    expect(createButton().disabled).toBe(false);
    wrapper.unmount();
  });

  it("clears a pending revoke when the machine switches", async () => {
    let releaseRevoke: ((value: unknown) => void) | undefined;
    const switchable = reactive({
      safeMode: false,
      activeScope: { instanceId: "i1", threadId: "t1" },
      activeView: null as null,
      locale: "en",
      theme: "light" as "light" | "dark",
    });
    const { store } = makeStore({
      ...baseHandlers(),
      "plugin.agent_net.invitations.revoke": () => new Promise((resolve) => { releaseRevoke = resolve; }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: switchable } });
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="agent-net-invites-toggle"]').trigger("click");
    await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
    void wrapper.get('[data-test="agent-net-revoke-confirm-inv-1"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-revoke-confirm-inv-1"]').element as HTMLButtonElement).disabled).toBe(true);

    switchable.activeScope.instanceId = "i2";
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="agent-net-invites-toggle"]').trigger("click");
    await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
    // A new machine must not inherit the previous revoke's lock.
    expect(wrapper.find('[data-test="agent-net-revoke-confirm-inv-1"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="agent-net-revoke-confirm-inv-1"]').element as HTMLButtonElement).disabled).toBe(false);

    releaseRevoke?.({ ok: true });
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="agent-net-revoke-confirm-inv-1"]').element as HTMLButtonElement).disabled).toBe(false);
    wrapper.unmount();
  });

  it("clears a pending revoke confirmation when the invitation is gone or inactive", async () => {
    let list: Array<{ id: string; code: string; expiresAt: string; revokedAt?: string }> = [
      { id: "inv-1", code: "JOIN-1234", expiresAt: FUTURE },
    ];
    const { wrapper } = await mountSection({ "plugin.agent_net.invitations.list": () => ({ invitations: list }) });
    const openConfirm = async () => {
      if (!wrapper.find('[data-test="agent-net-invitations"]').exists()) {
        await wrapper.get('[data-test="agent-net-invites-toggle"]').trigger("click");
      }
      await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
      expect(wrapper.find('[data-test="agent-net-revoke-confirm-inv-1"]').exists()).toBe(true);
    };
    const refresh = async () => {
      await wrapper.get('[data-test="agent-net-refresh"]').trigger("click");
      await flushPromises();
      await flushPromises();
    };

    // Vanishes from the list entirely.
    await openConfirm();
    list = [];
    await refresh();
    list = [{ id: "inv-1", code: "JOIN-1234", expiresAt: FUTURE }];
    await refresh();
    expect(wrapper.find('[data-test="agent-net-revoke-confirm-inv-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-revoke-inv-1"]').exists()).toBe(true);

    // Still listed, but revoked elsewhere so it is no longer active.
    await openConfirm();
    list = [{ id: "inv-1", code: "JOIN-1234", expiresAt: FUTURE, revokedAt: new Date().toISOString() }];
    await refresh();
    list = [{ id: "inv-1", code: "JOIN-1234", expiresAt: FUTURE }];
    await refresh();
    expect(wrapper.find('[data-test="agent-net-revoke-confirm-inv-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-revoke-inv-1"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("AgentNetSection R3 fixes (UX-015)", () => {
  it("counts only active invitation codes and confirms a revoke inline (F1)", async () => {
    let list = [
      { id: "inv-1", code: "JOIN-1", expiresAt: FUTURE },
      { id: "inv-2", code: "JOIN-2", expiresAt: FUTURE },
      { id: "inv-old", code: "JOIN-OLD", expiresAt: "2026-12-01T00:00:00.000Z" },
      { id: "inv-rev", code: "JOIN-REV", expiresAt: FUTURE, revokedAt: "2026-12-22T00:00:00.000Z" },
    ];
    const { wrapper } = await mountSection({
      "plugin.agent_net.invitations.list": () => ({ invitations: list }),
      "plugin.agent_net.invitations.revoke": () => ({ ok: true }),
    });
    const toggle = () => wrapper.get('[data-test="agent-net-invites-toggle"]');
    // 2 active codes; the expired and revoked rows must not inflate the badge.
    expect(toggle().text()).toContain("(2)");
    await toggle().trigger("click");
    await wrapper.get('[data-test="agent-net-revoke-inv-1"]').trigger("click");
    list = [
      { id: "inv-1", code: "JOIN-1", expiresAt: FUTURE, revokedAt: new Date().toISOString() },
      { id: "inv-2", code: "JOIN-2", expiresAt: FUTURE },
      { id: "inv-old", code: "JOIN-OLD", expiresAt: "2026-12-01T00:00:00.000Z" },
      { id: "inv-rev", code: "JOIN-REV", expiresAt: FUTURE, revokedAt: "2026-12-22T00:00:00.000Z" },
    ];
    await wrapper.get('[data-test="agent-net-revoke-confirm-inv-1"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(toggle().text()).toContain("(1)");
    expect(toggle().text()).not.toContain("(2)");
    const notice = wrapper.get('[data-test="agent-net-invitation-notice"]');
    expect(notice.text()).toBe("Invitation revoked.");
    expect(notice.attributes("role")).toBe("status");
    // The notice stays scoped to the invitation fold, not a peer row.
    expect(wrapper.find('[data-test="agent-net-peer-peer-mac"]').text()).not.toContain("Invitation revoked.");
    wrapper.unmount();
  });

  it("opens a folded row before probing so the result is visible at once (F2)", async () => {
    const { wrapper } = await mountSection({ "plugin.agent_net.peers.probe": () => ({ probe: { ok: true, detail: "endpoint-reachable" } }) });
    const row = wrapper.get('[data-test="agent-net-peer-peer-mac"]');
    expect(row.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="agent-net-probe-result-peer-mac"]').exists()).toBe(false);
    await wrapper.get('[data-test="agent-net-probe-peer-mac"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="agent-net-peer-peer-mac"]').attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="agent-net-probe-result-peer-mac"]').text()).toContain("MacBook Pro");
    wrapper.unmount();
  });

  it("renders no empty state while the first load is still in flight (F3)", async () => {
    let release: ((value: unknown) => void) | undefined;
    const { store } = makeStore({
      ...baseHandlers(),
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 0, totalPeers: 0, defaultPathPreference: "auto" } }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
      "plugin.agent_net.peers.list": () => new Promise((resolve) => { release = resolve; }),
    });
    const wrapper = mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: state } });
    await flushPromises();
    expect(wrapper.get('[data-test="agent-net-status"]').text()).toContain("Loading");
    expect(wrapper.find('[data-test="agent-net-empty"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-empty-create"]').exists()).toBe(false);
    release?.({ peers: [] });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-empty"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("AgentNetSection single-machine topology toggle (UI-066)", () => {
  it("renders no dead topology toggle with only the local machine, then expands once a remote peer joins", async () => {
    const { wrapper } = await mountSection({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 1, totalPeers: 1, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [{ instanceId: "i1", name: "Gadzan-LEGION", online: true, platform: "win32", preferredPath: "auto", capabilities: [] }],
      }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
    });
    // Single machine: the local row exists, but there is no remote peer to
    // draw, so the toggle (whose body shares the same gate) must not render.
    expect(wrapper.get('[data-test="agent-net-status"]').text()).toContain("1 online / 1 total");
    expect(wrapper.find('[data-test="agent-net-topology-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-topology-body"]').exists()).toBe(false);
    wrapper.unmount();

    const joined = await mountSection({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 2, totalPeers: 2, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({
        peers: [
          { instanceId: "i1", name: "Gadzan-LEGION", online: true, platform: "win32", preferredPath: "auto", capabilities: [] },
          { instanceId: "peer-remote", name: "MacBook Pro", online: true, platform: "macOS", preferredPath: "auto", latencyMs: 21, capabilities: [] },
        ],
      }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
    });
    const toggle = joined.wrapper.get('[data-test="agent-net-topology-toggle"]');
    expect(toggle.attributes("aria-expanded")).toBe("false");
    await toggle.trigger("click");
    expect(toggle.attributes("aria-expanded")).toBe("true");
    expect(joined.wrapper.find('[data-test="agent-net-topology-body"]').exists()).toBe(true);
    expect(joined.wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(true);
    expect(joined.wrapper.find('[data-test="agent-net-topo-node-peer-remote"]').exists()).toBe(true);
    joined.wrapper.unmount();
  });
});

describe("AgentNetSection empty and unavailable states", () => {
  it("offers one primary action when no device exists yet", async () => {
    const { wrapper } = await mountSection({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 0, totalPeers: 0, defaultPathPreference: "auto" } }),
      "plugin.agent_net.peers.list": () => ({ peers: [] }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
    });
    expect(wrapper.get('[data-test="agent-net-empty"]').text()).toContain("No peer devices yet");
    expect(wrapper.find('[data-test="agent-net-empty-create"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-create-invite"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-invites-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-topology-toggle"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("degrades quietly when the Agent Net plugin is missing", async () => {
    const { wrapper } = await mountSection({
      "plugin.agent_net.peers.list": () => { throw new Error("unknown-rpc: plugin.agent_net.peers.list"); },
      "plugin.agent_net.status": () => ({ status: {} }),
    });
    expect(wrapper.find('[data-test="agent-net-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="agent-net-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-refresh"]').exists()).toBe(false);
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
