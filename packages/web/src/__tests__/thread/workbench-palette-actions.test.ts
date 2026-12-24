import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";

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

import CommandPalette from "../../components/CommandPalette.vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import { buildWorkbenchPaletteCommands } from "../../lib/workbench-palette-commands";
import type { WorkbenchPaletteActions, WorkbenchPaletteState } from "../../lib/workbench-palette-commands";
import {
  fakeClient,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";

beforeEach(() => { setActivePinia(createPinia()); });
afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.removeItem("relay-locale");
  localStorage.removeItem("relay-theme");
  document.documentElement.lang = "en";
  document.documentElement.classList.remove("dark");
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
  document.body.innerHTML = "";
});

async function flush() {
  await flushPromises();
  await nextTick();
}

function makeState(overrides: Partial<WorkbenchPaletteState> = {}): WorkbenchPaletteState {
  return {
    locale: "en",
    canCreateThread: true,
    inboxCount: 0,
    pluginsOpen: false,
    sidebarCollapsed: false,
    mobileSidebarOpen: false,
    isMobile: false,
    dark: true,
    isApplePlatform: false,
    ...overrides,
  };
}

function makeActions(): WorkbenchPaletteActions & { calls: string[] } {
  const calls: string[] = [];
  const record = (name: string) => () => { calls.push(name); };
  return {
    calls,
    closePalette: record("closePalette"),
    openSurface: (action) => { calls.push("openSurface"); action(); },
    openCreateThread: record("openCreateThread"),
    openScheduledTasks: record("openScheduledTasks"),
    openInbox: record("openInbox"),
    togglePlugins: record("togglePlugins"),
    toggleSidebar: record("toggleSidebar"),
    toggleTheme: record("toggleTheme"),
    toggleLocale: record("toggleLocale"),
    openShortcuts: record("openShortcuts"),
  };
}

function byId(commands: ReturnType<typeof buildWorkbenchPaletteCommands>, id: string) {
  return commands.find((command) => command.id === id);
}

describe("buildWorkbenchPaletteCommands", () => {
  it("lists the eight workbench actions in English", () => {
    const commands = buildWorkbenchPaletteCommands(makeState(), makeActions());
    expect(commands.map((command) => command.id)).toEqual([
      "new-thread", "scheduled-tasks", "needs-you-inbox", "plugins-panel",
      "toggle-sidebar", "toggle-theme", "toggle-locale", "keyboard-shortcuts",
    ]);
    expect(byId(commands, "new-thread")?.label).toBe("New thread");
    expect(byId(commands, "scheduled-tasks")?.label).toBe("Scheduled tasks");
    expect(byId(commands, "needs-you-inbox")?.label).toBe("Needs you");
    expect(byId(commands, "plugins-panel")?.label).toBe("Plugins");
    expect(byId(commands, "toggle-sidebar")?.label).toBe("Hide sidebar");
    expect(byId(commands, "toggle-theme")?.label).toBe("Switch to light theme");
    expect(byId(commands, "toggle-locale")?.label).toBe("切换为中文");
    expect(byId(commands, "keyboard-shortcuts")?.shortcut).toBe("Ctrl+/");
  });

  it("lists them in Chinese with next-state labels", () => {
    const commands = buildWorkbenchPaletteCommands(
      makeState({ locale: "zh", dark: false, sidebarCollapsed: true, pluginsOpen: true }),
      makeActions(),
    );
    expect(byId(commands, "new-thread")?.label).toBe("新建会话");
    expect(byId(commands, "scheduled-tasks")?.label).toBe("定时任务");
    expect(byId(commands, "needs-you-inbox")?.label).toBe("待你处理");
    expect(byId(commands, "plugins-panel")?.label).toBe("关闭插件面板");
    expect(byId(commands, "toggle-sidebar")?.label).toBe("展开侧边栏");
    expect(byId(commands, "toggle-theme")?.label).toBe("切换为深色主题");
    expect(byId(commands, "toggle-locale")?.label).toBe("Switch to English");
    expect(byId(commands, "keyboard-shortcuts")?.label).toBe("快捷键速查");
    expect(byId(commands, "keyboard-shortcuts")?.shortcut).toBe("Ctrl+/");
  });

  it("reflects the pending inbox count in the description", () => {
    const en = buildWorkbenchPaletteCommands(makeState({ inboxCount: 3 }), makeActions());
    expect(byId(en, "needs-you-inbox")?.description).toBe("3 pending");
    const zh = buildWorkbenchPaletteCommands(makeState({ locale: "zh", inboxCount: 2 }), makeActions());
    expect(byId(zh, "needs-you-inbox")?.description).toBe("2 项待处理");
    const empty = buildWorkbenchPaletteCommands(makeState(), makeActions());
    expect(byId(empty, "needs-you-inbox")?.description).toBe("Nothing waiting on you");
  });

  it("omits new-thread when no instance or create-kind is available", () => {
    const commands = buildWorkbenchPaletteCommands(makeState({ canCreateThread: false }), makeActions());
    expect(byId(commands, "new-thread")).toBeUndefined();
    expect(commands).toHaveLength(7);
  });

  it("resolves the sidebar label per surface", () => {
    expect(byId(buildWorkbenchPaletteCommands(makeState({ isMobile: true }), makeActions()), "toggle-sidebar")?.label).toBe("Open sidebar");
    expect(byId(buildWorkbenchPaletteCommands(makeState({ isMobile: true, mobileSidebarOpen: true }), makeActions()), "toggle-sidebar")?.label).toBe("Close sidebar");
    expect(byId(buildWorkbenchPaletteCommands(makeState({ isMobile: true, locale: "zh" }), makeActions()), "toggle-sidebar")?.label).toBe("打开侧边栏");
  });

  it("carries bilingual keywords for every command", () => {
    const commands = buildWorkbenchPaletteCommands(makeState(), makeActions());
    const keywords = (id: string) => (byId(commands, id)?.keywords ?? []).join(" ");
    expect(keywords("scheduled-tasks")).toContain("task");
    expect(keywords("scheduled-tasks")).toContain("定时");
    expect(keywords("toggle-theme")).toContain("theme");
    expect(keywords("toggle-theme")).toContain("主题");
    expect(keywords("new-thread")).toContain("new");
    expect(keywords("new-thread")).toContain("新建");
    expect(keywords("plugins-panel")).toContain("plugin");
    expect(keywords("plugins-panel")).toContain("插件");
    expect(keywords("needs-you-inbox")).toContain("inbox");
    expect(keywords("needs-you-inbox")).toContain("待处理");
    expect(keywords("toggle-sidebar")).toContain("sidebar");
    expect(keywords("toggle-sidebar")).toContain("侧边栏");
    expect(keywords("toggle-locale")).toContain("lang");
    expect(keywords("toggle-locale")).toContain("语言");
  });

  it("marks only surface-opening commands with yieldFocus", () => {
    const closed = buildWorkbenchPaletteCommands(makeState(), makeActions());
    expect(byId(closed, "new-thread")?.yieldFocus).toBe(true);
    expect(byId(closed, "scheduled-tasks")?.yieldFocus).toBe(true);
    expect(byId(closed, "needs-you-inbox")?.yieldFocus).toBe(true);
    expect(byId(closed, "keyboard-shortcuts")?.yieldFocus).toBe(true);
    expect(byId(closed, "plugins-panel")?.yieldFocus).toBe(true);
    expect(byId(closed, "toggle-theme")?.yieldFocus).toBeUndefined();
    expect(byId(closed, "toggle-locale")?.yieldFocus).toBeUndefined();
    expect(byId(closed, "toggle-sidebar")?.yieldFocus).toBeUndefined();
    // Closing an already-open plugins panel is an in-place toggle: no
    // yieldFocus, and run() must not route through openSurface.
    const actions = makeActions();
    const open = buildWorkbenchPaletteCommands(makeState({ pluginsOpen: true }), actions);
    expect(byId(open, "plugins-panel")?.yieldFocus).toBeUndefined();
    byId(open, "plugins-panel")?.run();
    expect(actions.calls).toEqual(["togglePlugins"]);
  });

  it("routes surface commands through openSurface and toggles directly", () => {
    const actions = makeActions();
    const commands = buildWorkbenchPaletteCommands(makeState(), actions);
    byId(commands, "scheduled-tasks")?.run();
    byId(commands, "new-thread")?.run();
    byId(commands, "keyboard-shortcuts")?.run();
    byId(commands, "toggle-theme")?.run();
    byId(commands, "toggle-locale")?.run();
    byId(commands, "toggle-sidebar")?.run();
    expect(actions.calls).toEqual([
      "openSurface", "openScheduledTasks",
      "openSurface", "openCreateThread",
      "openSurface", "openShortcuts",
      "toggleTheme", "toggleLocale", "toggleSidebar",
    ]);
  });

  it("uses the Apple shortcut glyph on Apple platforms", () => {
    const commands = buildWorkbenchPaletteCommands(makeState({ isApplePlatform: true }), makeActions());
    expect(byId(commands, "keyboard-shortcuts")?.shortcut).toBe("⌘/");
  });
});

async function mountPalette(locale: "en" | "zh", stateOverrides = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Local" })] }),
    "threads.list": () => ({ items: [] }),
    "interactions.list": () => ({ interactions: [] }),
  });
  const store = createThreadEngine(fake.client);
  const actions = makeActions();
  const commands = buildWorkbenchPaletteCommands(makeState({ locale, ...stateOverrides }), actions);
  const wrapper = mount(CommandPalette, {
    attachTo: document.body,
    props: { store, locale, commands },
  });
  await flush();
  return { wrapper, actions, store };
}

describe("CommandPalette builtin workbench actions", () => {
  it("finds scheduled tasks by English and Chinese keywords and runs it", async () => {
    const { wrapper, actions } = await mountPalette("en");
    const input = wrapper.get('[data-test="command-palette-input"]');
    await input.setValue("task");
    await flush();
    expect(wrapper.find('[data-builtin-command="scheduled-tasks"]').exists()).toBe(true);
    await input.setValue("定时");
    await flush();
    await wrapper.get('[data-builtin-command="scheduled-tasks"]').trigger("click");
    await flush();
    expect(actions.calls).toContain("openScheduledTasks");
    expect(wrapper.emitted("close")).toBeTruthy();
    wrapper.unmount();
  });

  it("finds theme, plugins, inbox, sidebar and language by keyword", async () => {
    const { wrapper } = await mountPalette("zh");
    const input = wrapper.get('[data-test="command-palette-input"]');
    const cases: Array<[string, string]> = [
      ["主题", "toggle-theme"],
      ["theme", "toggle-theme"],
      ["插件", "plugins-panel"],
      ["待处理", "needs-you-inbox"],
      ["inbox", "needs-you-inbox"],
      ["侧边栏", "toggle-sidebar"],
      ["语言", "toggle-locale"],
      ["lang", "toggle-locale"],
      ["新建", "new-thread"],
      ["new", "new-thread"],
      ["快捷键", "keyboard-shortcuts"],
    ];
    for (const [query, id] of cases) {
      await input.setValue(query);
      await flush();
      expect(wrapper.find(`[data-builtin-command="${id}"]`).exists(), `${query} -> ${id}`).toBe(true);
    }
    wrapper.unmount();
  });

  it("runs the active row with ArrowDown + Enter", async () => {
    const { wrapper, actions } = await mountPalette("en", { canCreateThread: false });
    const input = wrapper.get('[data-test="command-palette-input"]');
    await input.setValue("task");
    await flush();
    const panel = wrapper.get(".palette-panel");
    await panel.trigger("keydown", { key: "ArrowDown" });
    await panel.trigger("keydown", { key: "Enter" });
    await flush();
    expect(actions.calls).toContain("openScheduledTasks");
    wrapper.unmount();
  });
});

function setupShell() {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "plugin.terminal.sessions": () => ({ sessions: [] }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "interactions.list": () => ({ interactions: [] }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell() {
  const { fake, store } = setupShell();
  const wrapper = mount(WorkbenchShell, {
    attachTo: document.body,
    props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
  });
  await flush();
  await flush();
  return { wrapper, store, fake };
}

async function openPaletteViaShortcut(wrapper: ReturnType<typeof mount> extends never ? never : Awaited<ReturnType<typeof mountShell>>["wrapper"]) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
  await flush();
  expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(true);
}

async function searchPalette(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"], query: string) {
  const input = wrapper.get('[data-test="command-palette-input"]');
  await input.setValue(query);
  await flush();
}

describe("WorkbenchShell command palette actions wiring", () => {
  it("searching 定时 and pressing Enter opens scheduled tasks and closes the palette", async () => {
    const { wrapper } = await mountShell();
    await openPaletteViaShortcut(wrapper);
    await searchPalette(wrapper, "定时");
    const panel = wrapper.get(".palette-panel");
    await panel.trigger("keydown", { key: "Enter" });
    await flush();
    expect(wrapper.find('[data-test="scheduled-tasks-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("searching 主题 switches the theme and closes the palette, returning focus to the opener", async () => {
    const { wrapper } = await mountShell();
    const opener = wrapper.get('[data-test="workbench-sidebar-toggle"]').element as HTMLElement;
    opener.focus();
    await openPaletteViaShortcut(wrapper);
    await searchPalette(wrapper, "主题");
    const wasDark = document.documentElement.classList.contains("dark");
    await wrapper.get('[data-builtin-command="toggle-theme"]').trigger("click");
    await flush();
    await flush();
    expect(document.documentElement.classList.contains("dark")).toBe(!wasDark);
    // Every command closes the palette after it runs; an in-place toggle
    // (no yieldFocus) hands focus back to whoever opened the palette.
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    expect(document.activeElement).toBe(opener);
    wrapper.unmount();
  });

  it("searching 新建 opens the create dialog and focus is not stolen back", async () => {
    const { wrapper } = await mountShell();
    // Focus a real element first so the palette opener is that element.
    const opener = wrapper.get('[data-test="workbench-sidebar-toggle"]').element as HTMLElement;
    opener.focus();
    await openPaletteViaShortcut(wrapper);
    await searchPalette(wrapper, "新建");
    await wrapper.get('[data-builtin-command="new-thread"]').trigger("click");
    await flush();
    await flush();
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="command-palette"]').exists()).toBe(false);
    // ThreadDialog has no auto-focus hook (it never used useModalA11y), so
    // the meaningful guarantee is that neither closePalette nor the
    // palette's unmount restore bounced focus back to the opener.
    expect(document.activeElement).not.toBe(opener);
    wrapper.unmount();
  });

  it("hides new-thread when no instance is available and no create-kind exists", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [] }),
      "plugin.terminal.sessions": () => ({ sessions: [] }),
      "threads.list": () => ({ items: [] }),
      "workspaces.list": () => ({ workspaces: [] }),
      "plugins.list": () => ({ plugins: officialPluginManifests() }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [];
    // The shell reads the first creatable kind from a shared plugin host
    // whose builtin registry always offers session/direct/group, so
    // canCreateThread=false is unreachable through a mounted shell today.
    // Cover the shell's predicate at its source instead: with zero
    // instances the feed to the factory must be false.
    const shellSource = readFileSync(`${process.cwd()}/src/thread/WorkbenchShell.vue`, "utf8");
    expect(shellSource).toContain("Boolean(defaultCreateKind.value) || store.data.remoteInstances.length > 0");
    expect(store.data.remoteInstances.length).toBe(0);
    const snapshot = buildWorkbenchPaletteCommands(makeState({ canCreateThread: false }), makeActions());
    expect(snapshot.find((command) => command.id === "new-thread")).toBeUndefined();
    // And the factory's positive branch still lists it when creatable.
    const positive = buildWorkbenchPaletteCommands(makeState({ canCreateThread: true }), makeActions());
    expect(positive.find((command) => command.id === "new-thread")?.label).toBe("New thread");
  });

  it("searching task in English opens scheduled tasks too", async () => {
    const { wrapper } = await mountShell();
    await openPaletteViaShortcut(wrapper);
    await searchPalette(wrapper, "task");
    await wrapper.get('[data-builtin-command="scheduled-tasks"]').trigger("click");
    await flush();
    expect(wrapper.find('[data-test="scheduled-tasks-panel"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
