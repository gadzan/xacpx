import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import EngineSettingsSection from "../components/settings/EngineSettingsSection.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient } from "./thread/helpers";

/**
 * UI-078 engine card grid (UI-076 spec): the engines list renders as a
 * compact auto-fill card grid, one surface step below the settings card,
 * with the six data-test contracts and the long-name/status guards intact.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(HERE, "..", "components/settings/EngineSettingsSection.vue"), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return source.match(new RegExp(`${escaped} \\{([^}]*)\\}`))?.[1] ?? "";
}

beforeEach(() => { setActivePinia(createPinia()); });

function engineStore(agents: Array<Record<string, unknown>>) {
  const fake = fakeClient({
    "remote.agents.list": () => ({ agents }),
  });
  const store = createThreadEngine(fake.client);
  store.data.remoteInstances = [{ instanceId: "i1", name: "Machine", online: true, capabilities: [] } as never];
  return store;
}

const SAMPLE = [
  { name: "claude", driver: "claude", installed: "builtin", configured: true },
  { name: "codex", driver: "codex-acp", installed: "yes", configured: true },
  { name: "a-very-long-custom-engine-name", driver: "a-very-long-custom-driver-name", installed: "unknown", configured: true },
  { name: "missing", driver: "missing", installed: "no", configured: false },
];

describe("UI-078 engine card grid styles", () => {
  it("grid container uses auto-fill 210px tracks, 10px gap and the spec padding", () => {
    const grid = rule(".settings-list.engine-grid");
    expect(grid).toContain("display: grid;");
    expect(grid).toContain("grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));");
    expect(grid).toContain("gap: 10px;");
    expect(grid).toContain("padding: 12px 16px 16px;");
    expect(grid).toContain("border-top: 1px solid var(--hairline);");
  });

  it("cards use the one-step surface with hairline frame, 10px radius and zero shadow", () => {
    const card = rule(".settings-list.engine-grid .settings-row");
    expect(card).toContain("border: 1px solid var(--hairline);");
    expect(card).toContain("border-radius: 10px;");
    expect(card).toContain("background: var(--surface);");
    expect(card).toContain("box-shadow: none;");
    expect(card).toContain("padding: 10px 12px;");
    expect(card).not.toContain("cursor: pointer");
    expect(card).not.toContain("--surface-2");
    expect(card).not.toContain("--fill-hover");
    expect(card).not.toContain("--fill-strong");
  });

  it("collapses to a single column at or below 640px", () => {
    expect(source).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.settings-list\.engine-grid \{[^}]*grid-template-columns: 1fr;/);
    expect(source).toContain("gap: 8px;");
    expect(source).toContain("padding: 10px 12px 12px;");
  });

  it("cards stay static: no hover repaint rule and no pointer cursor anywhere", () => {
    expect(source).not.toMatch(/\.engine-grid[^}]*:hover/);
    expect(source).not.toContain("cursor: pointer");
    expect(source).not.toContain("cursor-pointer");
  });

  it("status tail never wraps and name/driver rows keep their long-name guards", () => {
    expect(source).toContain("flex shrink-0 whitespace-nowrap items-center");
    expect(source).toContain(':title="agent.name"');
    expect(source).toContain("block truncate text-sm text-fg");
    expect(source).toContain("block truncate text-[11px] text-fg-muted");
    expect(source).toContain("{{ copy.driver }} · {{ agent.driver || agent.name }}");
  });

  it("keeps the six data-test contracts in source", () => {
    for (const testId of ["engines-setting", "engine-row-", "engines-loading", "engines-error", "engines-empty", "engines-manage"]) {
      expect(source).toContain(testId);
    }
    expect(source).toContain('class="settings-list engine-grid"');
    expect(source).toContain('class="settings-row"');
  });
});

describe("UI-078 engine card grid rendering", () => {
  it("renders engines as grid cards with driver subtitle and three-state text", async () => {
    const wrapper = mount(EngineSettingsSection, { props: { store: engineStore(SAMPLE) } });
    await flushPromises();
    await flushPromises();
    const list = wrapper.get(".settings-list.engine-grid");
    expect(list.classes()).toContain("settings-list");
    for (const agent of SAMPLE) {
      expect(wrapper.get(`[data-test="engine-row-${agent.name}"]`).classes()).toContain("settings-row");
    }
    expect(wrapper.get('[data-test="engine-row-codex"]').text()).toContain("Driver · codex-acp");
    expect(wrapper.get('[data-test="engine-row-claude"]').text()).toContain("Available");
    expect(wrapper.get('[data-test="engine-row-a-very-long-custom-engine-name"]').text()).toContain("Availability unknown");
    expect(wrapper.get('[data-test="engine-row-missing"]').text()).toContain("Not installed");
    const longName = wrapper.get('[data-test="engine-row-a-very-long-custom-engine-name"] span.block.truncate');
    expect(longName.attributes("title")).toBe("a-very-long-custom-engine-name");
    expect(wrapper.find('[data-test="engines-loading"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="engines-empty"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps empty and error states outside the grid", async () => {
    const empty = mount(EngineSettingsSection, { props: { store: engineStore([]) } });
    await flushPromises();
    await flushPromises();
    expect(empty.find('[data-test="engines-empty"]').exists()).toBe(true);
    expect(empty.find(".engine-grid").exists()).toBe(false);
    empty.unmount();

    const fake = fakeClient({
      "remote.agents.list": () => { throw new Error("boom"); },
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [{ instanceId: "i1", name: "Machine", online: true, capabilities: [] } as never];
    const failed = mount(EngineSettingsSection, { props: { store } });
    await flushPromises();
    await flushPromises();
    expect(failed.find('[data-test="engines-error"]').exists()).toBe(true);
    expect(failed.find('[data-test="engines-retry"]').exists()).toBe(true);
    expect(failed.find(".engine-grid").exists()).toBe(false);
    failed.unmount();
  });

  it("manage button still emits open-agents with the shown instance", async () => {
    const wrapper = mount(EngineSettingsSection, { props: { store: engineStore(SAMPLE) } });
    await flushPromises();
    await wrapper.get('[data-test="engines-manage"]').trigger("click");
    expect(wrapper.emitted("open-agents")).toEqual([["i1"]]);
    wrapper.unmount();
  });
});
