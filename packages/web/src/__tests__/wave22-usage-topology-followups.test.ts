import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import UsageDashboardSection from "../settings/UsageDashboardSection.vue";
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

  it("coarse pointers get 44px heat cells and thread actions without page overflow", () => {
    const css = readSrc("settings/UsageDashboardSection.vue");
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*\.usage-heat-week button \{ width: 44px; height: 44px;/);
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*\.usage-open-thread \{[^}]*44px/);
    expect(css).toContain(".usage-heat { display: flex;");
    expect(css).toContain("overflow-x: auto");
  });
});
