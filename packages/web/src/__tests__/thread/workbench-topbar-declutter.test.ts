import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { compileStyle, parse } from "@vue/compiler-sfc";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { createThreadEngine } from "../../thread/store";
import { modalLayers } from "../../lib/mobile-back";
import { i18n } from "../../i18n";
import {
  fakeClient,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: () => ({
    ready: async () => {},
    write: async () => {},
    resize: () => {},
    resetAndReplay: async () => {},
    dispose: () => {},
    focus: () => {},
    getSelection: () => "",
    setTheme: () => {},
    scrollLines: () => {},
    fit: () => ({ cols: 80, rows: 24 }),
    localGeometry: () => null,
    cols: () => 80,
    rows: () => 24,
  }),
}));
vi.mock("../../lib/pwa-update", async () => {
  const { ref } = await import("vue");
  return { pwaUpdateReady: ref(false), applyPwaUpdate: vi.fn() };
});

const SHELL = readFileSync(`${process.cwd()}/src/thread/WorkbenchShell.vue`, "utf8");
const STYLE = readFileSync(`${process.cwd()}/src/style.css`, "utf8");

function setup(interactions: unknown[] = []) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    // Desktop entry is gated on the shared stream probe; answer available.
    "plugin.desktop_stream.status": () => ({
      available: true,
      platform: "linux",
      capture: { supported: true, backend: "x11grab" },
      encoder: { present: true, version: "6.1.1" },
      codec: "image/jpeg",
      mode: "encoded",
      profile: { quality: "relay", maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280, jpegQuality: 7 },
      frameBudgetBytes: 12_500,
      wireBudgetBytes: 12_500,
      wireBytesPerSecond: 187_500,
      transports: ["direct", "relay", "screenshots"],
      leaseRequired: true,
      screenshotIntervalMs: 1_000,
    }),
    "interactions.list": (input) => ({
      interactions: (input as { instanceId?: string }).instanceId === "i1" ? interactions : [],
    }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell(options: {
  interactions?: unknown[];
  slots?: Record<string, string>;
  attachTo?: HTMLElement;
  panes?: boolean;
} = {}) {
  const { fake, store } = setup(options.interactions);
  const wrapper = mount(WorkbenchShell, {
    props: {
      store,
      ...(options.panes === false ? {} : { initialPanes: [{ instanceId: "i1", threadId: "t1" }] }),
      autoLoad: false,
    },
    slots: options.slots,
    attachTo: options.attachTo,
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

async function openMore(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"]): Promise<void> {
  await wrapper.get('[data-test="workbench-more-toggle"]').trigger("click");
  await flushPromises();
  expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(true);
}

afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.removeItem("relay-locale");
  document.documentElement.lang = "en";
  document.body.style.overflow = "";
  modalLayers.value = [];
  vi.unstubAllGlobals();
});

describe("topbar declutter", () => {
  it("iconifies every clear-action topbar control with a hover title and aria-label", async () => {
    const { wrapper } = await mountShell();
    const actions = wrapper.get(".workbench-toolbar-actions");

    const command = wrapper.get('[data-test="workbench-command-open"]');
    expect(command.text()).toBe("");
    expect(command.find(".workbench-kbd").exists()).toBe(false);
    expect(command.attributes("title")).toMatch(/^Search and quick jump \((⌘K|Ctrl\+K)\)$/);
    expect(command.attributes("aria-label")).toBe(command.attributes("title"));
    expect(command.find(".lucide-search").exists()).toBe(true);

    for (const [testId, label] of [
      ["workbench-files-toggle", "Show files and Git"],
      ["workbench-tool-terminal", "Toggle terminal"],
      ["workbench-right-sidebar-toggle", "Expand right sidebar"],
      ["workbench-new", "New thread"],
    ] as const) {
      const control = wrapper.get(`[data-test="${testId}"]`);
      expect(control.text()).toBe("");
      expect(control.attributes("title")).toBe(label);
      expect(control.attributes("aria-label")).toBe(label);
    }

    const toggle = wrapper.get('[data-test="workbench-more-toggle"]');
    expect(toggle.text()).toBe("");
    expect(toggle.attributes("title")).toBe("More tools & preferences");
    expect(toggle.attributes("aria-label")).toBe("More tools & preferences");
    expect(toggle.attributes("aria-haspopup")).toBe("menu");
    expect(toggle.attributes("aria-expanded")).toBe("false");

    // Every pure-icon control must explain itself on hover and to assistive tech.
    for (const control of actions.findAll("button, a")) {
      const text = control.text().trim();
      if (text.length === 0) {
        expect((control.attributes("title") ?? "").length, control.html()).toBeGreaterThan(0);
        expect((control.attributes("aria-label") ?? "").length, control.html()).toBeGreaterThan(0);
      }
    }

    // Desktop stays in the menu until it is open; no duplicate control exists.
    expect(wrapper.findAll('[data-test="workbench-tool-desktop"]')).toHaveLength(0);
    expect(wrapper.findAll('[data-test="workbench-inbox-open"]')).toHaveLength(0);
  });

  it("keeps Needs you in the menu at zero and pins it with a live badge when work arrives", async () => {
    const zero = await mountShell();
    expect(zero.wrapper.find('[data-test="workbench-inbox-open"]').exists()).toBe(false);
    await openMore(zero.wrapper);
    expect(zero.wrapper.get('[data-test="workbench-more-menu"] [data-test="workbench-inbox-open"]').text()).toContain("Needs you");
    await zero.wrapper.get('[data-test="workbench-inbox-open"]').trigger("click");
    expect(zero.wrapper.find('[data-test="needs-you-inbox"]').exists()).toBe(true);
    expect(zero.wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    // Open counts as needed: it stays pinned until the reader closes it.
    expect(zero.wrapper.find('[data-test="workbench-inbox-open"]').exists()).toBe(true);
    await zero.wrapper.get('[data-test="needs-you-close"]').trigger("click");
    await flushPromises();
    expect(zero.wrapper.find('[data-test="workbench-inbox-open"]').exists()).toBe(false);

    const busy = await mountShell({ interactions: [makeInteraction("t1")] });
    const pill = busy.wrapper.get('[data-test="workbench-inbox-open"]');
    expect(pill.text()).toBe("1");
    expect(pill.attributes("title")).toBe("Needs you");
    expect(pill.attributes("aria-label")).toBe("Needs you");
    expect(pill.get('[data-test="workbench-inbox-count"]').text()).toBe("1");
    await openMore(busy.wrapper);
    // The menu never repeats the pinned control.
    expect(busy.wrapper.findAll('[data-test="workbench-inbox-open"]')).toHaveLength(1);
    expect(busy.wrapper.find('[data-test="workbench-more-menu"] [data-test="workbench-inbox-open"]').exists()).toBe(false);
  });

  it("uses Monitor for the desktop tool, not Blocks, and collapses it from the topbar", async () => {
    const { wrapper } = await mountShell();
    await openMore(wrapper);
    const menuDesktop = wrapper.get('[data-test="workbench-more-menu"] [data-test="workbench-tool-desktop"]');
    expect(menuDesktop.find(".lucide-monitor").exists()).toBe(true);
    expect(menuDesktop.find(".lucide-blocks").exists()).toBe(false);
    expect(wrapper.get('[data-test="workbench-plugins-toggle"]').find(".lucide-blocks").exists()).toBe(true);

    await menuDesktop.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-tool-panel-desktop"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="workbench-tool-desktop"]')).toHaveLength(1);
    const pill = wrapper.get('[data-test="workbench-tool-desktop"]');
    expect(pill.text()).toBe("");
    expect(pill.attributes("title")).toBe("Toggle desktop");
    expect(pill.attributes("aria-label")).toBe("Toggle desktop");
    expect(pill.classes()).toContain("active");
    expect(pill.find(".lucide-monitor").exists()).toBe(true);

    // One more press takes it back down, and the menu offers it again.
    await pill.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-tool-panel-desktop"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-tool-desktop"]').exists()).toBe(false);
    await openMore(wrapper);
    expect(wrapper.find('[data-test="workbench-more-menu"] [data-test="workbench-tool-desktop"]').exists()).toBe(true);
  });

  it("toggles, outside-clicks and Escape-closes the menu, and hands off to the cheat sheet", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    const toggle = wrapper.get('[data-test="workbench-more-toggle"]');

    await toggle.trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="workbench-more-toggle"]').attributes("aria-expanded")).toBe("true");
    expect(toggle.classes()).toContain("active");
    // The menu owns the layer stack, so Escape has one owner and Cmd+K is not blocked by a strict modal.
    expect(modalLayers.value.at(-1)?.id).toBe("workbench-more");
    expect(document.activeElement).toBe(wrapper.get('[data-test="workbench-more-menu"]').element);

    await toggle.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    expect(toggle.classes()).not.toContain("active");
    expect(document.activeElement).toBe(toggle.element);
    expect(modalLayers.value.some((layer) => layer.id === "workbench-more")).toBe(false);

    await toggle.trigger("click");
    await flushPromises();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);

    await toggle.trigger("click");
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(toggle.element);

    await toggle.trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-shortcuts-open"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);
    expect(document.activeElement).toBe(wrapper.get('[data-test="shortcut-cheatsheet-close"]').element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    expect(document.activeElement).toBe(toggle.element);
  });

  it("opens the cheat sheet from Ctrl+/ while the menu is open, and returns focus to ···", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    const toggle = wrapper.get('[data-test="workbench-more-toggle"]');
    await toggle.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(true);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", ctrlKey: true, bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(true);
    expect(document.activeElement).toBe(wrapper.get('[data-test="shortcut-cheatsheet-close"]').element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="shortcut-cheatsheet-dialog"]').exists()).toBe(false);
    expect(document.activeElement).toBe(toggle.element);
  });

  it("hands focus to ··· before opening the palette, so Escape from the palette lands there", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    const toggle = wrapper.get('[data-test="workbench-more-toggle"]');
    await toggle.trigger("click");
    await flushPromises();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    expect(document.activeElement).toBe(toggle.element);
  });

  it("groups the menu, shows state in place and keeps the shortcut keycaps honest", async () => {
    const { wrapper } = await mountShell();
    await openMore(wrapper);
    const menu = wrapper.get('[data-test="workbench-more-menu"]');
    expect(menu.attributes("role")).toBe("menu");
    expect(menu.get(".workbench-more-section").text()).toBe("Workspace");
    expect(menu.findAll(".workbench-more-section")).toHaveLength(2);
    expect(menu.findAll('[role="menuitem"]').length).toBeGreaterThanOrEqual(7);
    expect(menu.get('[data-test="workbench-shortcuts-open"]').get(".workbench-kbd").text()).toMatch(/⌘\/|Ctrl\+\//);

    // Theme and language switch in place: the menu stays open and the state text follows.
    const theme = wrapper.get('[data-test="workbench-theme-toggle"]');
    expect(theme.text()).toContain("Light");
    await theme.trigger("click");
    await flushPromises();
    expect(theme.text()).toContain("Dark");
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(true);

    const language = wrapper.get('[data-test="workbench-language-toggle"]');
    expect(language.text()).toContain("English");
    await language.trigger("click");
    await flushPromises();
    expect(language.text()).toContain("中文");
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(true);
  });

  it("opens the workspace, preference and help destinations from the menu", async () => {
    const { wrapper } = await mountShell();
    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-tasks-open"]').trigger("click");
    expect(wrapper.find('[data-test="scheduled-tasks-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    await wrapper.get('[data-test="scheduled-tasks-close"]').trigger("click");

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-manage-instance"]').trigger("click");
    expect(wrapper.find('[data-test="manage-instance-dialog"]').exists()).toBe(true);
    await wrapper.get('[data-test="manage-instance-close"]').trigger("click");
    await flushPromises();
    await flushPromises();

    await openMore(wrapper);
    await wrapper.get('[data-test="workbench-plugins-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="workbench-plugins"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-more-menu"]').exists()).toBe(false);
    // Reopening the menu over the open drawer offers the same control, now lit.
    await openMore(wrapper);
    expect(wrapper.get('[data-test="workbench-plugins-toggle"]').classes()).toContain("active");
    await wrapper.get('[data-test="workbench-plugins-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="workbench-plugins"]').exists()).toBe(false);
    await openMore(wrapper);
    expect(wrapper.get('[data-test="workbench-settings"]').attributes("href")).toBe("/settings");
  });
});

describe("motion language foundation", () => {
  it("declares the shared curves and durations on :root", () => {
    for (const line of [
      "--ease-spring: cubic-bezier(0.22, 1, 0.36, 1);",
      "--ease: cubic-bezier(0.25, 1, 0.5, 1);",
      "--ease-exit: cubic-bezier(0.4, 0, 1, 1);",
      "--ease-sheet: cubic-bezier(0.32, 0.72, 0, 1);",
      "--dur-micro: 100ms;",
      "--dur-fast: 140ms;",
      "--dur-base: 180ms;",
      "--dur-sheet: 260ms;",
      "--dur-overlay-in: 180ms;",
      "--dur-overlay-out: 130ms;",
    ]) {
      expect(STYLE).toContain(line);
    }
    expect(STYLE).toContain(".ui-popover-enter-from, .ui-popover-leave-to { opacity: 0; transform: scale(.96) translateY(-4px); }");
    expect(STYLE).toContain("transform-origin: var(--ui-popover-origin, top right);");
  });

  it("keeps the topbar usable at narrow desktop widths with both side panels open", () => {
    expect(SHELL).toContain("@media (max-width: 1439px) and (min-width: 1024px)");
    // Docked below the topbar, plus the measured remote-control notice height
    // when a lease is held (0px otherwise, so the plain 3.25rem dock remains).
    expect(SHELL).toContain("top: calc(3.25rem + var(--remote-control-notice-height, 0px))");
    // The right sidebar's docked copy is already in flow and must not be pinned
    // to the window edge here (it would cover the panel's own tab bar).
    expect(SHELL).toContain(".workbench-shell.sidebar-collapsed .workbench-files:not(.is-docked) { left: 0; }");
  });

  it("ends both files on a reduced-motion block that covers every transition they declare", () => {
    const reduced = STYLE.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(reduced).toBeGreaterThan(-1);
    expect(STYLE.lastIndexOf("@media (")).toBe(reduced);
    const tail = STYLE.slice(reduced);
    const transitions = new Set([...STYLE.matchAll(/\.ui-[a-z-]+-(?:enter|leave)-active/g)].map((match) => match[0]));
    for (const selector of transitions) expect(tail, selector).toContain(selector);
    for (const animation of [".pulse-dot", ".shimmer-text", ".sk-bar", ".cm-flash-line"]) {
      expect(tail, animation).toContain(animation);
    }

    const { descriptor } = parse(SHELL);
    const scoped = descriptor.styles.find((style) => style.scoped);
    expect(scoped).toBeDefined();
    const compiled = compileStyle({
      source: scoped!.content,
      filename: "WorkbenchShell.vue",
      id: "data-v-topbar",
      scoped: true,
    });
    expect(compiled.errors).toEqual([]);
    expect(compiled.code).toContain(".workbench-toolbar-actions button[data-v-topbar]:active:not(:disabled)");
    const shellReduced = compiled.code.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(shellReduced).toBeGreaterThan(-1);
    expect(compiled.code.lastIndexOf("@media (")).toBe(shellReduced);
    const shellTail = compiled.code.slice(shellReduced);
    for (const selector of [".workbench-sidebar[data-v-topbar]", ".workbench-capsule[data-v-topbar]", ".workbench-more-item[data-v-topbar]", ".workbench-more-menu[data-v-topbar]", ".workbench-backdrop[data-v-topbar]", ".workbench-toolbar-actions button[data-v-topbar]:active:not(:disabled)"]) {
      expect(shellTail, selector).toContain(selector);
    }
    expect(SHELL).toContain(".workbench-toolbar-actions button:active:not(:disabled)");
    expect(shellTail).toContain("transition: none");
    expect(shellTail).toContain("transform: none");
  });
});
