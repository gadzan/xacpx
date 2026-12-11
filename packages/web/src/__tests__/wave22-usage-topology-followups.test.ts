import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import UsageDashboardSection from "../settings/UsageDashboardSection.vue";
import AgentNetTopology from "../settings/AgentNetTopology.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks(); });
afterEach(() => { document.body.innerHTML = ""; });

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
    const expected = xs.filter((x) => x > 300).length;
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

  it("coarse pointers get 44px heat cells and thread actions without page overflow", () => {
    const css = readSrc("settings/UsageDashboardSection.vue");
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*\.usage-heat-week button \{ width: 44px; height: 44px;/);
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*\.usage-open-thread \{[^}]*44px/);
    expect(css).toContain(".usage-heat { display: flex;");
    expect(css).toContain("overflow-x: auto");
  });
});
