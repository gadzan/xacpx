import { createPinia, setActivePinia } from "pinia";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import UsageDashboardSection from "../settings/UsageDashboardSection.vue";
import { machineSettingsActivations } from "../settings/machine-settings";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";
import { PluginUIHost } from "../thread/plugin-ui";

beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks(); });
afterEach(() => { document.body.innerHTML = ""; });

function makeStore(handlers: Record<string, (input: unknown) => unknown>) {
  const fake = fakeClient(handlers);
  return { fake, store: createThreadEngine(fake.client) };
}

function historyFixture() {
  return {
    todayKey: "2026-12-10",
    range: "all",
    summary: {
      totalTokens: 125000, inputTokens: 80000, outputTokens: 30000, cachedReadTokens: 12000,
      cachedWriteTokens: 1000, thoughtTokens: 3000, cacheHitRate: 42, totalCostUsd: 3.25,
      currencies: { USD: 3.25 }, turnCount: 120, threadCount: 9, todayTokens: 4200, todayCostUsd: 0.12,
    },
    daily: [
      { day: "2026-12-08", totalTokens: 10000, inputTokens: 6000, outputTokens: 2500, cachedReadTokens: 1000, cachedWriteTokens: 100, thoughtTokens: 400, costUsd: 0.5, turnCount: 12 },
      { day: "2026-12-09", totalTokens: 20000, inputTokens: 12000, outputTokens: 5000, cachedReadTokens: 2000, cachedWriteTokens: 200, thoughtTokens: 800, costUsd: 1, turnCount: 24 },
      { day: "2026-12-10", totalTokens: 4200, inputTokens: 2600, outputTokens: 1100, cachedReadTokens: 300, cachedWriteTokens: 50, thoughtTokens: 150, costUsd: 0.12, turnCount: 5 },
    ],
    byAgent: [
      { driver: "codex", totalTokens: 70000, inputTokens: 45000, outputTokens: 17000, cachedReadTokens: 6000, costUsd: 1.9, turnCount: 70, todayTokens: 2000 },
      { driver: "claude", totalTokens: 55000, inputTokens: 35000, outputTokens: 13000, cachedReadTokens: 6000, costUsd: 1.35, turnCount: 50, todayTokens: 2200 },
    ],
    byModel: [
      { driver: "codex", model: "gpt-5", totalTokens: 70000, inputTokens: 45000, outputTokens: 17000, cachedReadTokens: 6000, costUsd: 1.9, turnCount: 70 },
    ],
    byThread: [
      { threadId: "t1", title: "Ship the release", kind: "session", driver: "codex", model: "gpt-5", totalTokens: 42000, inputTokens: 27000, outputTokens: 10000, cachedReadTokens: 3000, costUsd: 1.1, turnCount: 40, lastAt: "2026-12-10T08:00:00Z" },
    ],
  };
}

function mountUsage(handlers: Record<string, (input: unknown) => unknown>) {
  const { fake, store } = makeStore(handlers);
  const wrapper = mount(UsageDashboardSection, {
    props: { rpc: store.rpc, store, workbenchState: { safeMode: false, activeScope: { instanceId: "i1", threadId: "t1" }, activeView: null, locale: "en", theme: "light" } },
  });
  return { fake, store, wrapper };
}

describe("UsageDashboardSection", () => {
  it("loads history, renders KPIs, heatmap, bars and tables, and drills into a day", async () => {
    let dayCalls = 0;
    const { fake, wrapper } = mountUsage({
      "plugin.usage.history": (input) => {
        const payload = input as { day?: string; range?: string };
        if (payload.day) {
          dayCalls += 1;
          return { ...historyFixture(), range: "day", selectedDay: payload.day, daily: historyFixture().daily.filter((d) => d.day === payload.day) };
        }
        return historyFixture();
      },
    });
    await flushPromises();
    await flushPromises();

    expect(fake.calls).toContainEqual(expect.objectContaining({ name: "plugin.usage.history", input: expect.objectContaining({ instanceId: "i1" }) }));
    expect(wrapper.get('[data-test="usage-kpis"]').text()).toContain("125,000");
    expect(wrapper.get('[data-test="usage-kpis"]').text()).toContain("42.0%");
    expect(wrapper.find('[data-test="usage-heatmap"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test^="usage-heat-"]')).not.toHaveLength(0);
    expect(wrapper.find('[data-test="usage-bar-2026-12-09"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="usage-by-agent"]').text()).toContain("codex");
    expect(wrapper.get('[data-test="usage-by-model"]').text()).toContain("gpt-5");
    expect(wrapper.get('[data-test="usage-by-thread"]').text()).toContain("Ship the release");

    await wrapper.get('[data-test="usage-heat-2026-12-09"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(dayCalls).toBeGreaterThan(0);
    expect(fake.calls.filter((c) => c.name === "plugin.usage.history").at(-1)?.input).toMatchObject({ day: "2026-12-09" });
    expect(wrapper.find('[data-test="usage-selected-day"]').exists()).toBe(true);

    await wrapper.get('[data-test="usage-clear-day"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="usage-selected-day"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps today's cell when there is no usage today", async () => {
    const fixture = historyFixture();
    const quiet = {
      ...fixture,
      summary: { ...fixture.summary, todayTokens: 0, todayCostUsd: 0 },
      daily: fixture.daily.filter((d) => d.day !== fixture.todayKey),
    };
    const { wrapper } = mountUsage({ "plugin.usage.history": () => quiet });
    await flushPromises();
    await flushPromises();
    const todayCell = wrapper.find(`[data-test="usage-heat-${fixture.todayKey}"]`);
    expect(todayCell.exists()).toBe(true);
    expect(todayCell.attributes("data-level")).toBe("0");
    // Today stays drillable even with zero usage.
    await todayCell.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="usage-selected-day"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("ends usable heat cells on a Wednesday today, with later days future-only", async () => {
    const base = historyFixture();
    const wednesday = {
      ...base,
      todayKey: "2026-12-09",
      daily: base.daily.filter((d) => d.day <= "2026-12-09"),
    };
    const { fake, wrapper } = mountUsage({ "plugin.usage.history": () => wednesday });
    await flushPromises();
    await flushPromises();

    const cells = wrapper.findAll('[data-test^="usage-heat-"]');
    expect(cells.length).toBeGreaterThan(0);
    const usable = cells.filter((cell) => cell.attributes("data-future") !== "true");
    expect(usable.at(-1)?.attributes("data-test")).toBe("usage-heat-2026-12-09");
    for (const futureDay of ["2026-12-10", "2026-12-11", "2026-12-12"]) {
      const cell = wrapper.find(`[data-test="usage-heat-${futureDay}"]`);
      expect(cell.exists()).toBe(true);
      expect(cell.attributes("data-future")).toBe("true");
      expect(cell.attributes("disabled")).toBeDefined();
    }

    const callsBefore = fake.calls.filter((c) => c.name === "plugin.usage.history").length;
    await wrapper.get('[data-test="usage-heat-2026-12-12"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "plugin.usage.history")).toHaveLength(callsBefore);
    expect(wrapper.find('[data-test="usage-selected-day"]').exists()).toBe(false);

    const today = wrapper.get('[data-test="usage-heat-2026-12-09"]');
    expect(today.attributes("data-future")).toBeUndefined();
    expect(today.attributes("disabled")).toBeUndefined();
    await today.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="usage-selected-day"]').exists()).toBe(true);

    const source = readFileSync(join(process.cwd(), "src/settings/UsageDashboardSection.vue"), "utf8");
    expect(source.match(/dayKey\(Date\.now\(\)\)/g)).toHaveLength(1);
    expect(source).toContain("dayNumber(todayKey.value)");
    wrapper.unmount();
  });

  it("switches ranges with exact RPC input", async () => {
    const { fake, wrapper } = mountUsage({
      "plugin.usage.history": () => historyFixture(),
    });
    await flushPromises();
    await wrapper.get('[data-test="usage-range-7d"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "plugin.usage.history").at(-1)?.input).toMatchObject({ range: "7d" });
    wrapper.unmount();
  });

  it("degrades silently when plugin.usage.history is unavailable", async () => {
    const { wrapper } = mountUsage({
      "plugin.usage.history": () => { throw new Error("unknown rpc: plugin.usage.history"); },
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="usage-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="usage-kpis"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("registers into the usage settings group between engines and plugins", async () => {
    const { store } = makeStore({});
    setActivePinia(createPinia());
    const host = new PluginUIHost({ store, safeMode: false, getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" }) });
    await host.syncBuiltInPlugins(machineSettingsActivations());
    const sections = host.visibleSettingsSections("usage", { safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" });
    expect(sections.map((s) => s.id)).toContain("usage-dashboard");
    expect(sections[0]?.pluginId).toBe("xacpx.usage-dashboard-ui");
    host.dispose();
  });
});
