import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { reactive, h } from "vue";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import UsageDashboardSection from "../settings/UsageDashboardSection.vue";
import AgentNetTopology from "../settings/AgentNetTopology.vue";
import AgentNetSection from "../settings/AgentNetSection.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

/** Capture ResizeObserver instances so tests can fire resizes like a real window. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: () => void;
  targets = new Set<Element>();
  constructor(callback: () => void) { this.callback = callback; FakeResizeObserver.instances.push(this); }
  observe(target: Element): void { this.targets.add(target); }
  unobserve(target: Element): void { this.targets.delete(target); }
  disconnect(): void { this.targets.clear(); }
  fire(): void { this.callback(); }
}
function fireResize(): void {
  for (const ro of FakeResizeObserver.instances) ro.fire();
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  FakeResizeObserver.instances = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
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

  it("topology draws every peer (no hard cap token remains)", () => {
    const source = readSrc("settings/AgentNetTopology.vue");
    expect(source).not.toContain("slice(0, 12)");
    expect(source).toContain("const peers = props.peers;");
    expect(source).toContain("peers.map((peer, index)");
    expect(source).toContain("topo-overflow-note");
    expect(source).toContain("agent-net-topo-overflow-note");
  });

  it("topology path selector locks only for the peer currently saving", () => {
    const section = readSrc("settings/AgentNetSection.vue");
    const topology = readSrc("settings/AgentNetTopology.vue");
    expect(section).toContain(":saving-path-id=");
    expect(section).toContain("pathSaving ? pathPeerId : ''");
    expect(topology).toContain(":disabled=\"savingPathId === selected.instanceId\"");
  });

  it("future heat cells are disabled and never request a day drill", async () => {
    const fixture = quietDayFixture(); // todayKey 2026-12-10 (Thursday) — trailing cells run to Saturday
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
    // Today and past days stay clickable.
    const today = wrapper.find('[data-test="usage-heat-2026-12-10"]');
    expect(today.attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });

  it("overflow count follows the container's real viewport (0 when everything fits)", async () => {
    const peers = Array.from({ length: 15 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers }, attachTo: document.body });
    await flushPromises();
    const scroller = wrapper.find(".topo-scroll");
    expect(scroller.exists()).toBe(true);
    const el = scroller.element as HTMLElement;
    // jsdom reports no layout: a container wider than the canvas means all fits.
    Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 4000 });
    el.dispatchEvent(new Event("scroll"));
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topo-overflow-note"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test^="agent-net-topo-node-"]')).toHaveLength(15);
    wrapper.unmount();
  });

  it("peers arriving after mount measure the viewport without any manual scroll", async () => {
    const state = reactive({
      peers: [] as Array<{ instanceId: string; name: string; online: boolean; platform: string; latencyMs: number | null }>,
    });
    const wrapper = mount({
      render: () => h(AgentNetTopology, { peers: state.peers }),
    }, { attachTo: document.body });
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[data-test="agent-net-topology"]').exists()).toBe(false);
    expect(wrapper.find(".topo-scroll").exists()).toBe(false);
    state.peers = Array.from({ length: 6 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    await flushPromises();
    await wrapper.vm.$nextTick();
    await flushPromises();
    await wrapper.vm.$nextTick();
    const scroller = wrapper.find(".topo-scroll");
    expect(scroller.exists()).toBe(true);
    const el = scroller.element as HTMLElement;
    const xsAfterMount = wrapper.findAll('[data-test^="agent-net-topo-node-"]').map((node) =>
      Number(node.find("circle.topo-node-ring").attributes("cx")));
    expect(xsAfterMount).toHaveLength(6);
    // Viewport the component measures on its own (constructor's nextTick +
    // post-flush watchers) — no scroll event is dispatched anywhere here.
    let width = 0;
    Object.defineProperty(el, "clientWidth", { configurable: true, get: () => width });
    Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => 0 });
    width = Math.max(...xsAfterMount) - 10;
    fireResize();
    await flushPromises();
    const radius = 17;
    const expected = xsAfterMount.filter((x) => x - radius < 0 || x + radius > width).length;
    expect(expected).toBeGreaterThan(0);
    const note = wrapper.find('[data-test="agent-net-topo-overflow-note"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain(String(expected));
    // Window grows: every ring fits now, note disappears without scrolling.
    width = Math.max(...xsAfterMount) + radius + 40;
    fireResize();
    await flushPromises();
    expect(wrapper.find('[data-test="agent-net-topo-overflow-note"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("a half-clipped ring counts as outside the viewport", async () => {
    const peers = Array.from({ length: 6 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers }, attachTo: document.body });
    await flushPromises();
    const el = wrapper.find(".topo-scroll").element as HTMLElement;
    const xs = wrapper.findAll('[data-test^="agent-net-topo-node-"]').map((node) =>
      Number(node.find("circle.topo-node-ring").attributes("cx")));
    let width = 0;
    Object.defineProperty(el, "clientWidth", { configurable: true, get: () => width });
    Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => 0 });
    // Centre exactly 10px inside the edge: centre-only counting would say
    // visible, ring-aware counting must say outside.
    width = Math.max(...xs) + 10;
    fireResize();
    await flushPromises();
    const radius = 17;
    const expected = xs.filter((x) => x - radius < 0 || x + radius > width).length;
    const centreOnly = xs.filter((x) => x < 0 || x > width).length;
    expect(expected).toBeGreaterThan(centreOnly);
    const note = wrapper.find('[data-test="agent-net-topo-overflow-note"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain(String(expected));
    wrapper.unmount();
  });

  it("overflow count equals exactly the nodes outside a narrow viewport", async () => {
    const peers = Array.from({ length: 6 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers }, attachTo: document.body });
    await flushPromises();
    const scroller = wrapper.find(".topo-scroll");
    const el = scroller.element as HTMLElement;
    // Read every node's canvas x from its ring, then narrow the viewport so
    // exactly the nodes right of 300px (scrollLeft 0) fall outside.
    const xs = wrapper.findAll('[data-test^="agent-net-topo-node-"]').map((node) => {
      const ring = node.find("circle.topo-node-ring");
      return Number(ring.attributes("cx"));
    });
    expect(xs).toHaveLength(6);
    const expected = xs.filter((x) => x - 17 < 0 || x + 17 > 300).length;
    expect(expected).toBeGreaterThan(0);
    Object.defineProperty(el, "clientWidth", { configurable: true, get: () => 300 });
    Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => 0 });
    el.dispatchEvent(new Event("scroll"));
    await flushPromises();
    const note = wrapper.find('[data-test="agent-net-topo-overflow-note"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain(String(expected));
    wrapper.unmount();
  });

  it("keeps neighbouring node rings from overlapping at 40 peers", async () => {
    const peers = Array.from({ length: 40 }, (_, index) => ({
      instanceId: `peer-${index}`, name: `Device ${index}`, online: true, platform: "macOS", latencyMs: 20 + index,
    }));
    const wrapper = mount(AgentNetTopology, { props: { peers }, attachTo: document.body });
    await flushPromises();
    const points = wrapper.findAll('[data-test^="agent-net-topo-node-"]').map((node) => {
      const ring = node.find("circle.topo-node-ring");
      return { x: Number(ring.attributes("cx")), y: Number(ring.attributes("cy")) };
    });
    expect(points).toHaveLength(40);
    let min = Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y));
    }
    // Ring diameter is 34 — neighbours must clear it entirely.
    expect(min).toBeGreaterThanOrEqual(34);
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
      // Range switch + refresh must not drag the view back to today.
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
    // jsdom elements have no scrollTo: a spy on the prototype catches every
    // element (initial mount, remount) without arming after the fact.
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
      // Already mounted with data: refresh must NOT re-scroll (previous-fix guard).
      expect(scrollTo).not.toHaveBeenCalled();
      // No data unmounts the grid; data returning must scroll today again.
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
