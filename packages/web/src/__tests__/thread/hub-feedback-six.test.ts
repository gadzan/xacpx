import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ModelPicker from "../../components/ModelPicker.vue";
import SelectMenu from "../../components/SelectMenu.vue";
import LiveTurnRow from "../../components/LiveTurnRow.vue";
import ThreadSwitchControl from "../../thread/ThreadSwitchControl.vue";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread } from "./helpers";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = join(here, "../../..");
const read = (relativePath: string) => readFileSync(join(webRoot, relativePath), "utf8");
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  while (wrappers.length) wrappers.pop()?.unmount();
  document.body.replaceChildren();
  window.innerWidth = 1280;
  vi.useRealTimers();
});

describe("picker filter boxes stay outside the scrolling options", () => {
  it("renders ModelPicker's inline filter in its own bordered field above a separate list", async () => {
    const wrapper = track(mount(ModelPicker, {
      props: {
        modelValue: "",
        models: Array.from({ length: 40 }, (_, index) => ({ modelId: `model-${index}`, name: `Model ${index}` })),
        locale: "en",
      },
      attachTo: document.body,
    }));
    await wrapper.get('[data-test="model-picker-toggle"]').trigger("click");
    await flushPromises();

    const panel = wrapper.get('[data-dd-panel]');
    const filter = panel.get('[data-test="model-picker-filter"]');
    const list = panel.get('[data-test="model-picker-list"]');
    expect(panel.classes()).toEqual(expect.arrayContaining(["flex", "flex-col", "overflow-hidden", "max-h-80"]));
    expect(panel.classes()).not.toContain("overflow-y-auto");
    expect(filter.element.parentElement).toBe(panel.element);
    expect(list.element.parentElement).toBe(panel.element);
    expect(filter.classes()).toEqual(expect.arrayContaining(["shrink-0", "border-b"]));
    expect(filter.classes()).not.toContain("sticky");
    expect(list.classes()).toEqual(expect.arrayContaining(["min-h-0", "overflow-y-auto", "overscroll-contain"]));
    expect(filter.find('[data-test="model-option"]').exists()).toBe(false);
    expect(list.find('[data-test="model-option"]').exists()).toBe(true);
    expect(list.get('[data-test="model-option"]').attributes("data-model-id")).toBe("model-0");
    expect(list.find('[data-test="model-option"][data-model-id="model-39"]').exists()).toBe(true);

    const search = filter.get('[data-test="model-picker-search"]');
    const field = search.element.parentElement as HTMLElement;
    expect(field.classList.contains("border")).toBe(true);
    expect(field.classList.contains("rounded-input")).toBe(true);
    expect(field.classList.contains("px-2.5")).toBe(true);
    expect(field.classList.contains("bg-bg")).toBe(true);
    expect(search.classes()).toEqual(expect.arrayContaining(["h-full", "min-w-0", "flex-1", "p-0"]));
    expect(search.element.closest('[data-test="model-picker-list"]')).toBeNull();
  });

  it("renders SelectMenu's filter in the same separate header and scroll body", async () => {
    const wrapper = track(mount(SelectMenu, {
      props: {
        modelValue: "",
        locale: "en",
        ariaLabel: "Effort",
        groups: [{
          label: "Efforts",
          options: Array.from({ length: 12 }, (_, index) => ({ value: `e${index}`, label: `Effort ${index}`, testId: "effort-option" })),
        }],
      },
      attachTo: document.body,
    }));
    await wrapper.get("button").trigger("click");
    await flushPromises();

    const panel = wrapper.get('[data-dd-panel]');
    const filter = panel.get('[data-test="select-menu-filter"]');
    const list = panel.get('[data-test="select-menu-list"]');
    expect(panel.classes()).toEqual(expect.arrayContaining(["flex", "flex-col", "overflow-hidden"]));
    expect(panel.classes()).not.toContain("overflow-y-auto");
    expect(filter.element.parentElement).toBe(panel.element);
    expect(list.element.parentElement).toBe(panel.element);
    expect(filter.classes()).toEqual(expect.arrayContaining(["shrink-0", "border-b"]));
    expect(list.classes()).toEqual(expect.arrayContaining(["min-h-0", "overflow-y-auto", "overscroll-contain"]));
    const search = filter.get('[data-test="select-menu-search"]');
    const field = search.element.parentElement as HTMLElement;
    expect(field.classList.contains("border")).toBe(true);
    expect(search.element.closest('[data-test="select-menu-list"]')).toBeNull();
    expect(filter.find('[data-test="effort-option"]').exists()).toBe(false);
    expect(list.find('[data-test="effort-option"]').exists()).toBe(true);
  });

  it("uses an opaque sticky header and a bordered field for the mobile switch search", () => {
    const source = read("src/thread/ThreadSwitchControl.vue");
    const block = source.match(/\.thread-switch-mobile-search \{([^}]*)\}/)?.[1] ?? "";
    expect(block).toContain("background: var(--surface)");
    expect(block).toContain("border-bottom: 1px solid var(--hairline)");
    expect(block).not.toContain("linear-gradient");
    expect(source).toContain(".thread-switch-mobile-search-field {");
    expect(source).toMatch(/\.thread-switch-mobile-search-field \{[^}]*border: 1px solid var\(--hairline\)/);
    expect(source).toMatch(/\.thread-switch-mobile-search-field \{[^}]*padding: 0 0\.625rem/);
    expect(source).toMatch(/\.thread-switch-mobile-search input \{[^}]*border: 0/);
  });
});

describe("parked engines compact hierarchy", () => {
  it("renders rows with the icon aligned to the engine name and keeps model + sync state readable", async () => {
    const longModel = "google/gemini-2.5-pro-preview-06-05";
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true })] }),
      "remote.agents.list": () => ({ agents: [{ name: "pi", driver: "pi" }, { name: "claude", driver: "claude" }, { name: "codex", driver: "codex" }] }),
      "runtime.capabilities.get": () => ({ models: [{ modelId: longModel, name: "Gemini 2.5 Pro" }], efforts: { available: ["high"], current: "high", known: true }, commands: {} }),
      "plugin.seamless_switch.status": () => ({
        threadId: "t1",
        activeEngine: null,
        parkedSessions: [
          { threadId: "t1", memberId: "m1", agentKey: "pi", agent: "pi", driver: "pi", model: longModel, executionInstanceId: "i1", watermarkSeq: 42 },
          { threadId: "t1", memberId: "m2", agentKey: "claude", agent: "claude", driver: "claude", model: "claude-sonnet-4-5-20250929", executionInstanceId: "i1", watermarkSeq: 7 },
        ],
        recentHandoffs: [],
      }),
    });
    const wrapper = track(mount(ThreadSwitchControl, {
      attachTo: document.body,
      props: {
        store: createThreadEngine(fake.client),
        scope: { instanceId: "i1", threadId: "t1" },
        thread: makeThread({ id: "t1", workspaceId: "w1", executionDriver: "codex" }),
        agent: "codex",
        executionInstanceId: "i1",
        model: "gpt-5.1-codex-max",
        effort: "high",
        locale: "en",
      },
    }));
    await wrapper.get('[data-test="thread-switch-trigger"]').trigger("click");
    await flushPromises();
    await nextTick();

    const parked = wrapper.get('[data-test="thread-switch-parked"]');
    expect(parked.find(".thread-switch-parked-chips").exists()).toBe(false);
    const rows = parked.findAll(".thread-switch-parked-list > .thread-switch-parked-chip");
    expect(rows).toHaveLength(2);
    const pi = parked.get('[data-test="thread-switch-parked-pi"]');
    const primary = pi.get(".thread-switch-parked-primary");
    const icon = primary.get('[data-test="agent-icon"]');
    expect(icon.attributes("data-driver")).toBe("pi");
    expect(primary.get("strong").text()).toBe("pi");
    expect(primary.get("strong").element.parentElement).toBe(primary.element);
    expect(icon.element.nextElementSibling).toBe(primary.get("strong").element);
    expect(primary.get(".thread-switch-parked-sync").text()).toBe("Synced to message 42");
    const model = pi.get(".thread-switch-parked-model");
    expect(model.text()).toBe(longModel);
    expect(model.attributes("title")).toBe(longModel);
    expect(parked.get('[data-test="thread-switch-parked-claude"] .thread-switch-parked-sync').text()).toBe("Synced to message 7");

    const source = read("src/thread/ThreadSwitchControl.vue");
    expect(source).not.toContain("thread-switch-parked-chips");
    const listBlock = source.match(/\.thread-switch-parked-list \{([^}]*)\}/)?.[1] ?? "";
    expect(listBlock).toContain("display: grid");
    expect(listBlock).not.toContain("overflow-x: auto");
    const chipBlock = source.match(/\.thread-switch-parked-chip \{([^}]*)\}/)?.[1] ?? "";
    expect(chipBlock).toContain("width: 100%");
    expect(chipBlock).not.toContain("border-radius: 999px");
    const primaryBlock = source.match(/\.thread-switch-parked-primary \{([^}]*)\}/)?.[1] ?? "";
    expect(primaryBlock).toContain("align-items: center");
  });
});

describe("sidebar timer readout", () => {
  it("formats 9s, 59s and over-a-minute values as pure content-width elapsed text", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:05:00.000Z"));
    const wrapper = track(mount(LiveTurnRow, {
      props: { label: "Running", status: "running", compact: true, startedAt: "2026-12-04T00:04:51.000Z" },
    }));
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("9s");
    await wrapper.setProps({ startedAt: "2026-12-04T00:04:01.000Z" });
    await nextTick();
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("59s");
    await wrapper.setProps({ startedAt: "2026-12-04T00:03:59.000Z" });
    await nextTick();
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("1m 01s");
  });

  it("removes the hidden indicator placeholder from the row badge and keeps symmetric padding", () => {
    const rowSource = read("src/components/ThreadSidebarRow.vue");
    expect(rowSource).toContain(".thread-row-badges :deep(.live-turn-indicator) { display: none; }");
    expect(rowSource).toContain(".thread-row-badges");
    const liveSource = read("src/components/LiveTurnRow.vue");
    expect(liveSource).toContain('class="live-turn-row inline-flex max-w-full min-w-0 shrink-0 items-center rounded-full px-1.5 py-0.5');
    const base = liveSource.match(/\.live-turn-row \{([^}]*)\}/)?.[1] ?? "";
    expect(base).toContain("gap: 0.3125rem");
    expect(base).not.toContain("min-width:");
    expect(rowSource).toMatch(/\.thread-row-badges \{[^}]*gap: 0\.125rem/);
    expect(liveSource).toMatch(/@media \(pointer: coarse\) \{\s*\.live-turn-row \{\s*min-height: 1\.75rem;\s*padding-inline: 0\.5rem;/);
  });
});

describe("light surface tokens and low-key switch divider", () => {
  it("lifts light canvas, side columns and selected rows through shared semantic tokens", () => {
    const styleCss = read("src/style.css");
    expect(styleCss).toContain("--c-bg: 250 250 251;");
    expect(styleCss).toContain("--c-surface: 246 247 249;");
    expect(styleCss).toContain("--c-surface-2: 236 238 242;");
    expect(styleCss).toContain("--c-raised: 255 255 255;");
    // Dark tokens stay untouched.
    expect(styleCss).toContain("--c-bg: 14 15 18;");
    expect(styleCss).toContain("--c-surface: 22 23 27;");
    expect(styleCss).toContain("--c-raised: 31 33 38;");
    const shell = read("src/thread/WorkbenchShell.vue");
    const sidebar = shell.match(/\.workbench-sidebar \{([^}]*)\}/)?.[1] ?? "";
    expect(sidebar).toContain("background: var(--surface);");
    const tabbar = read("src/thread/right-sidebar/TabBar.vue");
    const activeTab = tabbar.match(/\.rsb-tab\.is-active \{([^}]*)\}/)?.[1] ?? "";
    expect(activeTab).toContain("background: var(--raised);");
    const row = read("src/components/ThreadSidebarRow.vue");
    const selected = row.match(/\.thread-row\.active \{([^}]*)\}/)?.[1] ?? "";
    expect(selected).toContain("background: var(--raised);");
    expect(selected).toContain("box-shadow: var(--shadow-select);");
  });

  it("renders the pending/history switch boundary as low-key text with a small × and no blue capsule", () => {
    const source = read("src/components/AgentSwitchDivider.vue");
    expect(source).not.toContain("accent-soft");
    expect(source).not.toContain("agent-switch-pill");
    expect(source).not.toContain("border-radius: 999px");
    expect(source).toContain('data-test="cancel-pending-switch"');
    expect(source).toContain("pending.running");
    expect(source).toContain("switch.pendingHint");
    expect(source).toContain("width: 1.5rem;");
    expect(source).toContain("height: 1.5rem;");
  });
});
