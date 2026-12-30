import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { reactive, h } from "vue";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import UsageDashboardSection from "../settings/UsageDashboardSection.vue";
import AgentNetTopology from "../settings/AgentNetTopology.vue";
import AgentNetSection from "../settings/AgentNetSection.vue";
import { TOPOLOGY_MAX_NODES } from "../settings/agent-net-view-model";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
});
afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const srcDir = join(process.cwd(), "src");

function readSrc(relative: string): string {
  return readFileSync(join(srcDir, relative), "utf8");
}

function mockRpc(result: unknown) {
  const fake = fakeClient({ "plugin.usage.history": () => result });
  return createThreadEngine(fake.client);
}

function quietDayFixture() {
  return {
    todayKey: "2026-12-10",
    range: "all",
    summary: {
      totalTokens: 50000, inputTokens: 32000, outputTokens: 12000, cachedReadTokens: 4000,
      cachedWriteTokens: 0, thoughtTokens: 0, cacheHitRate: 30, totalCostUsd: 1.5,
      currencies: { USD: 1.5 }, turnCount: 40, threadCount: 2, todayTokens: 0, todayCostUsd: 0,
    },
    daily: [
      { day: "2026-12-08", totalTokens: 10000, inputTokens: 6000, outputTokens: 2500, cachedReadTokens: 1000, costUsd: 0.5, turnCount: 12 },
      { day: "2026-12-09", totalTokens: 20000, inputTokens: 12000, outputTokens: 5000, cachedReadTokens: 2000, costUsd: 1, turnCount: 24 },
    ],
    byAgent: [{ driver: "codex", totalTokens: 50000, inputTokens: 32000, outputTokens: 12000, cachedReadTokens: 4000, costUsd: 1.5, turnCount: 40 }],
    byModel: [],
    byThread: [],
  };
}

describe("Wave22 usage & Agent Net follow-ups", () => {
  it("today's cell exists and drills even with zero usage today", async () => {
    const fixture = quietDayFixture();
    const store = mockRpc(fixture);
    const wrapper = mount(UsageDashboardSection, {
      props: {
        rpc: store.rpc, store,
        workbenchState: { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" },
      },
    });
    await flushPromises();
    await flushPromises();
    const today = wrapper.find(`[data-test="usage-heat-${fixture.todayKey}"]`);
    expect(today.exists()).toBe(true);
    expect(today.attributes("data-level")).toBe("0");
    await today.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="usage-selected-day"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("usage dashboard never derives the grid end from the last day with data", () => {
    const source = readSrc("settings/UsageDashboardSection.vue");
    expect(source).not.toContain(".at(-1)?.day");
    expect(source).toContain("history.value?.todayKey");
  });

  it("topology keeps a fixed viewBox and no horizontal scroller (UX-013 V5)", () => {
    const source = readSrc("settings/AgentNetTopology.vue");
    expect(source).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(source).not.toContain("min-width: 440px");
    expect(source).not.toContain("minWidth");
    expect(source).not.toContain("topo-scroll");
    expect(source).not.toContain("overflow-x: auto");
  });

  it("caps the desktop topology canvas and restores the phone canvas (UX-015 F4)", () => {
    const source = readSrc("settings/AgentNetTopology.vue");
    expect(source).toContain("max-width: 340px");
    expect(source).toContain("max-height: 240px");
    expect(source).toMatch(/@media \(max-width: 640px\) \{[\s\S]*\.topo-canvas \{ max-width: 100%; max-height: none; \}/);
  });

  it("topology overflow copy points at the device list above (UX-015 N3)", () => {
    const en = readSrc("i18n/messages/en.ts");
    const zh = readSrc("i18n/messages/zh-CN.ts");
    expect(en).toMatch(/topologyOverflow: ".*device list above\."/);
    expect(en).not.toMatch(/topologyOverflow: ".*list below/);
    expect(zh).toMatch(/topologyOverflow: ".*上方设备列表/);
    expect(zh).not.toMatch(/topologyOverflow: ".*下方列表/);
  });

  it("topology ships no hardcoded colours and no sub-12px text (UX-013 V6, V29)", () => {
    const source = readSrc("settings/AgentNetTopology.vue");
    expect(source.match(/#[0-9a-fA-F]{3,8}/g) ?? []).toHaveLength(0);
    for (const size of ["9px", "10px", "11px"]) {
      expect(source).not.toContain(`font-size: ${size}`);
    }
    expect(source).toContain("stroke: var(--fg-muted)");
    expect(source).toContain("stroke: var(--accent)");
  });

  it("topology draws a neutral hub instead of a filled accent disc (UX-013 V7)", () => {
    const source = readSrc("settings/AgentNetTopology.vue");
    expect(source).toContain(".topo-hub-body { fill: var(--surface); }");
    expect(source).toContain(".topo-hub-ring { fill: none; stroke: var(--hairline-strong);");
    expect(source).not.toContain(".topo-hub-body { fill: var(--accent); }");
  });

  it("Agent Net ships no box-shadow and no new colour literals (UX-013 V10)", () => {
    for (const file of ["settings/AgentNetSection.vue", "settings/AgentNetTopology.vue", "settings/agent-net-view-model.ts"]) {
      const source = readSrc(file);
      // UI-051: the only box-shadow allowed is the explicit none on the
      // converged text-field focus rule; no real shadow may ship.
      for (const line of source.split("\n").filter((l) => l.includes("box-shadow"))) {
        expect(line).toContain("box-shadow: none");
      }
      expect(source.match(/#[0-9a-fA-F]{3,8}/g) ?? []).toHaveLength(0);
      expect(source).not.toContain("opacity: 0.5");
      expect(source).not.toContain("disabled:opacity-50");
    }
  });

  it("Agent Net collapse rows expose aria-expanded (UX-013 V24)", () => {
    const source = readSrc("settings/AgentNetSection.vue");
    for (const id of ["agent-net-invites-toggle", "agent-net-topology-toggle", "agent-net-default-path-toggle", "agent-net-offline-toggle"]) {
      expect(source).toContain(`data-test="${id}"`);
    }
    expect(source.match(/:aria-expanded=/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
  });

  it("topology caps the ring at a readable node count and names the remainder", async () => {
    const peers = Array.from({ length: 15 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers }, attachTo: document.body });
    await flushPromises();
    expect(wrapper.findAll('[data-test^="agent-net-topo-node-"]')).toHaveLength(TOPOLOGY_MAX_NODES);
    const note = wrapper.find('[data-test="agent-net-topo-overflow-note"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain(String(15 - TOPOLOGY_MAX_NODES));
    wrapper.unmount();
  });

  it("peers arriving after mount render without any manual resize", async () => {
    const state = reactive({
      peers: [] as Array<{ instanceId: string; name: string; online: boolean; platform: string }>,
    });
    const wrapper = mount({ render: () => h(AgentNetTopology, { peers: state.peers }) }, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(false);
    state.peers = Array.from({ length: 3 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: index !== 2, platform: "macOS",
    }));
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test^="agent-net-topo-node-"]')).toHaveLength(3);
    wrapper.unmount();
  });

  it("selected/future heat rings do not double up on coarse pointers", () => {
    const css = readSrc("settings/UsageDashboardSection.vue");
    const coarse = css.slice(css.indexOf("@media (pointer: coarse)"));
    expect(coarse).toMatch(/\.usage-heat-week button\.selected \{ outline: none; \}/);
    expect(coarse).toMatch(/\.usage-heat-week button\.selected::after \{ outline: 2px/);
    expect(coarse).toMatch(/\.usage-heat-week button\.future:hover::after \{ outline: none; \}/);
    expect(coarse).toMatch(/\.usage-heat-week button \{ width: 44px; height: 44px;/);
  });

  it("future heat cells are disabled and never request a day drill", async () => {
    const fixture = quietDayFixture();
    const calls: Array<Record<string, unknown>> = [];
    const fake = fakeClient({
      "plugin.usage.history": (input) => {
        calls.push(input as Record<string, unknown>);
        return fixture;
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(UsageDashboardSection, {
      props: {
        rpc: store.rpc, store,
        workbenchState: { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" },
      },
    });
    await flushPromises();
    await flushPromises();
    const future = wrapper.find('[data-test="usage-heat-2026-12-12"]');
    expect(future.exists()).toBe(true);
    expect(future.attributes("disabled")).toBeDefined();
    expect(future.attributes("data-future")).toBe("true");
    const before = calls.length;
    await future.trigger("click");
    await flushPromises();
    expect(calls).toHaveLength(before);
    const today = wrapper.find('[data-test="usage-heat-2026-12-10"]');
    expect(today.attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("heat scrolls to today only on first appearance, not on range/drill/refresh", async () => {
    const fixture = quietDayFixture();
    const calls: Array<{ input: Record<string, unknown> }> = [];
    const fake = fakeClient({
      "plugin.usage.history": (input) => {
        calls.push({ input: input as Record<string, unknown> });
        return fixture;
      },
    });
    const store = createThreadEngine(fake.client);
    const scrollTo = vi.fn();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    const wrapper = mount(UsageDashboardSection, {
      props: {
        rpc: store.rpc, store,
        workbenchState: { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" },
      },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();
    try {
      const heat = wrapper.find('[data-test="usage-heatmap"]').element as HTMLElement;
      Object.defineProperty(heat, "scrollTo", { configurable: true, value: scrollTo });
      Object.defineProperty(heat, "scrollLeft", { configurable: true, writable: true, value: 0 });
      const todayCell = wrapper.find('[data-test="usage-heat-2026-12-10"]').element as HTMLElement;
      const rect = (left: number, width: number) => ({ left, right: left + width, top: 0, bottom: width, width, height: width, x: left, y: 0, toJSON: () => undefined });
      vi.spyOn(heat, "getBoundingClientRect").mockReturnValue(rect(0, 300) as DOMRect);
      vi.spyOn(todayCell, "getBoundingClientRect").mockReturnValue(rect(400, 44) as DOMRect);
      await wrapper.get('[data-test="usage-range-7d"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(scrollTo).not.toHaveBeenCalled();
      await wrapper.get('[data-test="usage-refresh"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
    wrapper.unmount();
  });

  it("heat scrolls to today again after the grid unmounts and remounts", async () => {
    const withData = quietDayFixture();
    const withoutData = {
      ...withData,
      summary: { ...withData.summary, totalTokens: 0, todayTokens: 0 },
      daily: [] as typeof withData.daily,
      byAgent: [] as typeof withData.byAgent,
      byModel: [] as typeof withData.byModel,
      byThread: [] as typeof withData.byThread,
    };
    let current = withData as typeof withData | typeof withoutData;
    const fake = fakeClient({ "plugin.usage.history": () => current });
    const store = createThreadEngine(fake.client);
    const scrollTo = vi.fn();
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const originalScrollTo = proto.scrollTo;
    proto.scrollTo = scrollTo;
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    const wrapper = mount(UsageDashboardSection, {
      props: {
        rpc: store.rpc, store,
        workbenchState: { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" },
      },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();
    try {
      const arm = () => {
        const heat = wrapper.find('[data-test="usage-heatmap"]').element as HTMLElement;
        Object.defineProperty(heat, "scrollLeft", { configurable: true, writable: true, value: 0 });
        const rect = (left: number, width: number) => ({ left, right: left + width, top: 0, bottom: width, width, height: width, x: left, y: 0, toJSON: () => undefined });
        vi.spyOn(heat, "getBoundingClientRect").mockReturnValue(rect(0, 300) as DOMRect);
        const todayCell = wrapper.find('[data-test="usage-heat-2026-12-10"]').element as HTMLElement;
        vi.spyOn(todayCell, "getBoundingClientRect").mockReturnValue(rect(400, 44) as DOMRect);
      };
      arm();
      scrollTo.mockClear();
      await wrapper.get('[data-test="usage-refresh"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(scrollTo).not.toHaveBeenCalled();
      current = withoutData;
      await wrapper.get('[data-test="usage-refresh"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(wrapper.find('[data-test="usage-heatmap"]').exists()).toBe(false);
      current = withData;
      await wrapper.get('[data-test="usage-refresh"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(wrapper.find('[data-test="usage-heatmap"]').exists()).toBe(true);
      arm();
      await flushPromises();
      await wrapper.vm.$nextTick();
      await flushPromises();
      expect(scrollTo.mock.calls.length).toBeGreaterThan(0);
    } finally {
      window.matchMedia = originalMatchMedia;
      proto.scrollTo = originalScrollTo;
    }
    wrapper.unmount();
  });

  it("coarse pointers get 44px heat cells and thread actions without page overflow", () => {
    const css = readSrc("settings/UsageDashboardSection.vue");
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*\.usage-heat-week button \{ width: 44px; height: 44px;/);
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*\.usage-open-thread \{[^}]*44px/);
    expect(css).toContain(".usage-heat { display: flex;");
    expect(css).toContain("overflow-x: auto");
  });
});

describe("Agent Net section on the machines panel", () => {
  const scope = { instanceId: "i1", threadId: "t1" };
  const state = { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "light" as const };

  function mountAgentNet(peers: unknown[]) {
    const fake = fakeClient({
      "plugin.agent_net.status": () => ({ status: { instanceId: "i1", onlinePeers: 1, totalPeers: peers.length, defaultPathPreference: "relay" } }),
      "plugin.agent_net.peers.list": () => ({ peers }),
      "plugin.agent_net.invitations.list": () => ({ invitations: [] }),
    });
    const store = createThreadEngine(fake.client);
    return mount(AgentNetSection, { props: { rpc: store.rpc, store, workbenchState: state } });
  }

  it("keeps the topology collapsed so the default card stays short (UX-013 V2)", async () => {
    const wrapper = mountAgentNet([
      { instanceId: "i1", name: "Workstation", online: true, platform: "win32" },
      { instanceId: "peer-a", name: "Peer A", online: true, platform: "macOS", latencyMs: 12 },
      { instanceId: "peer-b", name: "Peer B", online: false, platform: "Linux" },
    ]);
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-invitations"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-default-path"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-net-message-form"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="agent-net-status"]').text()).toContain("Global default Relay");
    wrapper.unmount();
  });
});
