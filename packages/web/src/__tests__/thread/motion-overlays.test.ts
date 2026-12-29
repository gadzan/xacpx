import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse, compileStyle } from "@vue/compiler-sfc";

import SelectMenu from "../../components/SelectMenu.vue";
import GroupSettingsDrawer from "../../components/GroupSettingsDrawer.vue";

const HERE = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(HERE, "../../components", name), "utf8");
const readThread = (name: string) => readFileSync(join(HERE, "../../thread", name), "utf8");

const COMPONENTS: Array<{ name: string; source: string }> = [
  { name: "BotSettingsDrawer.vue", source: read("BotSettingsDrawer.vue") },
  { name: "GroupSettingsDrawer.vue", source: read("GroupSettingsDrawer.vue") },
  { name: "ThreadTraceDrawer.vue", source: readThread("ThreadTraceDrawer.vue") },
  { name: "NeedsYouInbox.vue", source: read("NeedsYouInbox.vue") },
  { name: "ScheduledTasksPanel.vue", source: read("ScheduledTasksPanel.vue") },
  { name: "MobileSheet.vue", source: read("MobileSheet.vue") },
  { name: "CommandPalette.vue", source: read("CommandPalette.vue") },
  { name: "ConfirmDialog.vue", source: read("ConfirmDialog.vue") },
  { name: "UsagePopover.vue", source: read("UsagePopover.vue") },
  { name: "SelectMenu.vue", source: read("SelectMenu.vue") },
];

/** The compiled scoped CSS: what actually ships, not the source order. */
function compiledCss(source: string): string {
  const { descriptor } = parse(source);
  const style = descriptor.styles[0];
  if (!style) return "";
  return compileStyle({ source: style.content, filename: "x.vue", id: "data-v-test", scoped: true }).code;
}

beforeEach(() => { setActivePinia(createPinia()); });
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("one motion language across overlays", () => {
  it("keeps no legacy ad-hoc curves in any of the ten components", () => {
    for (const { name, source } of COMPONENTS) {
      expect(source, name).not.toContain("cubic-bezier(0.2, 0.8, 0.2, 1)");
      expect(source, name).not.toContain("ease-out;");
    }
  });

  it("moves every drawer entry onto the shared sheet curve and duration", () => {
    for (const name of ["BotSettingsDrawer.vue", "GroupSettingsDrawer.vue", "ThreadTraceDrawer.vue", "NeedsYouInbox.vue", "ScheduledTasksPanel.vue", "MobileSheet.vue"]) {
      const entry = COMPONENTS.find((component) => component.name === name)!.source;
      expect(entry, name).toContain("var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1))");
      expect(entry, name).toContain("var(--dur-sheet, 260ms)");
    }
  });

  it("pops popovers and dialogs from their trigger with the spring curve", () => {
    for (const name of ["CommandPalette.vue", "ConfirmDialog.vue", "UsagePopover.vue", "SelectMenu.vue"]) {
      const entry = COMPONENTS.find((component) => component.name === name)!.source;
      expect(entry, name).toContain("var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1))");
      expect(entry.includes("scale(var(--scale-pop-in") || entry.includes("scale(0.9"), name).toBe(true);
    }
  });
});

describe("reduced motion really wins the cascade", () => {
  it("places the reduce block after every animation and breakpoint rule in the compiled CSS", () => {
    for (const { name, source } of COMPONENTS) {
      const css = compiledCss(source);
      if (!css) throw new Error(`${name} has no scoped style`);
      const reduce = css.lastIndexOf("prefers-reduced-motion: reduce");
      expect(reduce, `${name} must declare a reduce block`).toBeGreaterThan(-1);
      // Nothing that starts a motion may be declared after the guard.
      const tail = css.slice(reduce)
        .replace(/animation:\s*none\s*;/g, "")
        .replace(/transition:\s*none\s*;/g, "");
      expect(tail, `${name} tail`).not.toContain("animation:");
      expect(tail, `${name} tail`).not.toContain("transition:");
      expect(tail, `${name} tail`).not.toContain("@keyframes");

      // Every selector declaring an animation before the guard must also be matched
      // with equal specificity inside the reduce block (guards compound selectors like .is-desktop).
      const beforeReduce = css.slice(0, reduce).replace(/\/\*[\s\S]*?\*\//g, "");
      const reduceBlock = css.slice(reduce).replace(/\/\*[\s\S]*?\*\//g, "");
      const animatedSelectors = [...beforeReduce.matchAll(/([^{}@]+)\{[^}]*animation\s*:\s*(?!none\b)[^}]*\}/g)]
        .flatMap((m) => m[1]!.split(",").map((s) => s.trim()).filter(Boolean));
      for (const selector of animatedSelectors) {
        expect(reduceBlock, `${name} reduce must cover ${selector}`).toContain(selector);
      }
    }
  });

  it("keeps the guard last in the source too, after every max-width block", () => {
    for (const { name, source } of COMPONENTS) {
      const reduce = source.lastIndexOf("prefers-reduced-motion: reduce");
      const breakpoint = source.lastIndexOf("@media (max-width");
      const coarse = source.lastIndexOf("(pointer: coarse)");
      expect(reduce, name).toBeGreaterThan(-1);
      expect(reduce, `${name} vs max-width`).toBeGreaterThan(breakpoint);
      expect(reduce, `${name} vs pointer:coarse`).toBeGreaterThan(coarse);
    }
  });
});

describe("SelectMenu keeps its behaviour while gaining motion", () => {
  const groups = [{ label: "Models", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] }];

  it("opens on click, emits the choice, and closes on Escape", async () => {
    const wrapper = mount(SelectMenu, {
      props: { modelValue: "a", groups, dataTest: "select-menu" },
      attachTo: document.body,
    });
    expect(wrapper.find("[data-dd-panel]").exists()).toBe(false);

    await wrapper.get('[data-test="select-menu"]').trigger("click");
    await flushPromises();
    expect(wrapper.find("[data-dd-panel]").exists()).toBe(true);
    expect(wrapper.get('[data-test="select-menu"]').attributes("aria-expanded")).toBe("true");

    await wrapper.findAll("[data-value]")[1]!.trigger("mousedown");
    await flushPromises();
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["b"]);
    expect(wrapper.find("[data-dd-panel]").exists()).toBe(false);
    wrapper.unmount();
  });

  it("marks the chevron and panel with the shared motion classes", async () => {
    const wrapper = mount(SelectMenu, {
      props: { modelValue: "a", groups, dataTest: "select-menu" },
      attachTo: document.body,
    });
    expect(wrapper.find(".select-chevron").exists()).toBe(true);
    await wrapper.get('[data-test="select-menu"]').trigger("click");
    await flushPromises();
    expect(wrapper.find(".select-panel").exists()).toBe(true);
    expect(wrapper.findAll(".select-option")).toHaveLength(2);
    wrapper.unmount();
  });
});

describe("GroupSettingsDrawer follows the finger while dragging", () => {
  /** jsdom has no PointerEvent, so build a plain event carrying the fields the handlers read. */
  function pointer(type: string, target: Element, init: Record<string, unknown>): void {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { isPrimary: true, pointerType: "touch", pointerId: 1, ...init });
    target.dispatchEvent(event);
  }

  it("switches the panel to dragging and applies the pointer offset 1:1", async () => {
    const wrapper = mount(GroupSettingsDrawer, {
      props: { scope: { instanceId: "i1", threadId: "t1" }, store: {}, thread: { id: "t1" } } as never,
      attachTo: document.body,
      global: { stubs: { teleport: true } },
    });
    const grabber = wrapper.get('[data-test="group-settings-drawer-grabber"]').element;
    const panel = () => document.querySelector<HTMLElement>('[data-test="group-settings-drawer"]')!;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    pointer("pointerdown", grabber, { clientY: 100 });
    await settle();
    expect(panel().classList.contains("dragging")).toBe(true);

    pointer("pointermove", grabber, { clientY: 160 });
    await settle();
    expect(panel().style.transform).toContain("translateY(60px)");

    pointer("pointerup", grabber, { clientY: 160 });
    await settle();
    expect(panel().classList.contains("dragging")).toBe(false);
    wrapper.unmount();
  });
});
