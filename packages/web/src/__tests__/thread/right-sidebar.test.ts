import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import TabBar from "../../thread/right-sidebar/TabBar.vue";
import AddTabDropdown from "../../thread/right-sidebar/AddTabDropdown.vue";
import EmptyState from "../../thread/right-sidebar/EmptyState.vue";
import RightSidebarShell from "../../thread/right-sidebar/RightSidebarShell.vue";
import { getTabKind, listTabKinds } from "../../thread/right-sidebar/registry";
import {
  EMPTY_SCOPE_KEY,
  RIGHT_SIDEBAR_DEFAULT_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
  activateRightSidebarTab,
  addOrFocusSingletonTab,
  addRightSidebarTab,
  clampRightSidebarWidth,
  closeAllRightSidebarTabs,
  closeOtherRightSidebarTabs,
  closeRightSidebarTab,
  patchRightSidebarTabState,
  reorderRightSidebarTabs,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarMaximized,
  setRightSidebarOpen,
  setRightSidebarWidth,
} from "../../thread/right-sidebar";
import type { RightSidebarTabState } from "../../thread/right-sidebar";
import { createThreadEngine } from "../../thread/store";
import { clearAllCenterTabs } from "../../lib/center-tabs";
import { i18n } from "../../i18n";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

vi.mock("../../lib/terminal-adapter", () => ({
  createTerminalAdapter: () => ({
    ready: async () => {}, write: async () => {}, resize: () => {}, resetAndReplay: async () => {},
    dispose: () => {}, focus: () => {}, getSelection: () => "", setTheme: () => {},
    scrollLines: () => {}, fit: () => ({ cols: 80, rows: 24 }), localGeometry: () => null,
    cols: () => 80, rows: () => 24,
  }),
}));

const STORAGE_KEY = "xacpx.rightSidebar.v1";

beforeEach(() => {
  localStorage.removeItem(STORAGE_KEY);
  resetRightSidebarStore();
});

afterEach(() => {
  localStorage.removeItem(STORAGE_KEY);
  resetRightSidebarStore();
  clearAllCenterTabs();
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("right sidebar registry", () => {
  it("ships files (singleton) and terminal (many) and leaves the rest for later waves", () => {
    const kinds = listTabKinds();
    expect(kinds.map((meta) => meta.kind)).toEqual(["file-browser", "terminal"]);
    expect(getTabKind("file-browser")?.singleton).toBe(true);
    expect(getTabKind("terminal")?.singleton).toBe(false);
    expect(getTabKind("collab")).toBeUndefined();
    expect(getTabKind("review")).toBeUndefined();
  });
});

describe("right sidebar store", () => {
  it("starts closed at the default width and clamps resizes to the window", () => {
    const session = rightSidebarSession("i1:t1");
    expect(session.open).toBe(false);
    expect(session.width).toBe(RIGHT_SIDEBAR_DEFAULT_WIDTH);
    expect(session.tabs).toEqual([]);

    setRightSidebarWidth("i1:t1", 100, 1440);
    expect(rightSidebarSession("i1:t1").width).toBe(RIGHT_SIDEBAR_MIN_WIDTH);
    setRightSidebarWidth("i1:t1", 5000, 1440);
    expect(rightSidebarSession("i1:t1").width).toBe(Math.round(1440 * 0.72));
    expect(clampRightSidebarWidth(600, 800)).toBe(576);
  });

  it("keeps one tab per singleton kind and activates the existing one", () => {
    const first = addOrFocusSingletonTab("i1:t1", "file-browser");
    const again = addOrFocusSingletonTab("i1:t1", "file-browser");
    expect(again.id).toBe(first.id);
    expect(rightSidebarSession("i1:t1").tabs).toHaveLength(1);
    expect(rightSidebarSession("i1:t1").activeTabId).toBe(first.id);
    expect(rightSidebarSession("i1:t1").open).toBe(true);
  });

  it("closes to the next neighbour, then to null, and closes others/all", () => {
    const a = addRightSidebarTab("i1:t1", "file-browser");
    const b = addRightSidebarTab("i1:t1", "terminal");
    const c = addRightSidebarTab("i1:t1", "terminal");
    activateRightSidebarTab("i1:t1", b.id);

    expect(closeRightSidebarTab("i1:t1", b.id)?.id).toBe(b.id);
    // The closed tab's slot falls through to the tab that took its index.
    expect(rightSidebarSession("i1:t1").activeTabId).toBe(c.id);
    closeRightSidebarTab("i1:t1", c.id);
    expect(rightSidebarSession("i1:t1").activeTabId).toBe(a.id);
    closeRightSidebarTab("i1:t1", a.id);
    expect(rightSidebarSession("i1:t1").activeTabId).toBeNull();
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);

    addRightSidebarTab("i1:t1", "file-browser");
    const keep = addRightSidebarTab("i1:t1", "terminal");
    addRightSidebarTab("i1:t1", "terminal");
    const removed = closeOtherRightSidebarTabs("i1:t1", keep.id);
    expect(removed).toHaveLength(2);
    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.id)).toEqual([keep.id]);

    expect(closeAllRightSidebarTabs("i1:t1")).toHaveLength(1);
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);
    expect(rightSidebarSession("i1:t1").activeTabId).toBeNull();
  });

  it("reorders tabs, patches tab state, and ignores out-of-range moves", () => {
    const a = addRightSidebarTab("i1:t1", "file-browser");
    const b = addRightSidebarTab("i1:t1", "terminal");
    reorderRightSidebarTabs("i1:t1", 1, 0);
    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.id)).toEqual([b.id, a.id]);
    reorderRightSidebarTabs("i1:t1", 0, 9);
    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.id)).toEqual([b.id, a.id]);

    patchRightSidebarTabState("i1:t1", a.id, { scopeKey: "i1:t2" });
    expect(rightSidebarSession("i1:t1").tabs.find((tab) => tab.id === a.id)?.state).toEqual({ scopeKey: "i1:t2" });
  });

  it("persists per conversation and restores tabs, active tab, width and collapse state", () => {
    addOrFocusSingletonTab("i1:t1", "file-browser");
    const terminal = addRightSidebarTab("i1:t1", "terminal");
    activateRightSidebarTab("i1:t1", terminal.id);
    setRightSidebarWidth("i1:t1", 512, 1440);
    setRightSidebarMaximized("i1:t1", true);

    // Forget memory only: the next read must come back from localStorage.
    resetRightSidebarStore();
    const restored = rightSidebarSession("i1:t1");
    expect(restored.width).toBe(512);
    expect(restored.maximized).toBe(true);
    expect(restored.open).toBe(true);
    // Terminals are live processes, never restored from storage.
    expect(restored.tabs.map((tab) => tab.kind)).toEqual(["file-browser"]);
    expect(restored.activeTabId).toBe(restored.tabs[0]?.id);

    // Another conversation starts from the last chosen width, not the default.
    expect(rightSidebarSession("i1:t2").width).toBe(512);
    expect(rightSidebarSession("i1:t2").tabs).toEqual([]);
  });

  it("survives corrupt storage and a throwing localStorage", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    resetRightSidebarStore();
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);

    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => addRightSidebarTab("i1:t1", "file-browser")).not.toThrow();
    setItem.mockRestore();
    expect(rightSidebarSession("i1:t1").tabs).toHaveLength(1);
  });

  it("falls back to the scope-less session when no conversation is open", () => {
    addRightSidebarTab("", "file-browser");
    expect(rightSidebarSession(EMPTY_SCOPE_KEY).tabs).toHaveLength(1);
  });
});

describe("right sidebar tab bar", () => {
  const tabs = (): RightSidebarTabState[] => [
    { id: "t-file", kind: "file-browser", title: "Files", state: {} },
    { id: "t-term", kind: "terminal", title: "Ship", state: {} },
  ];

  function mountBar(overrides: Record<string, unknown> = {}) {
    return mount(TabBar, {
      props: { tabs: tabs(), activeTabId: "t-file", locale: "en", maximized: false, ...overrides },
    });
  }

  it("marks the active tab, labels both kinds, and activates on click", async () => {
    const wrapper = mountBar();
    const pills = wrapper.findAll('[data-test="right-sidebar-tab"]');
    expect(pills).toHaveLength(2);
    expect(pills[0]!.attributes("aria-selected")).toBe("true");
    expect(pills[0]!.text()).toContain("Files");
    expect(pills[1]!.text()).toContain("Ship");
    await pills[1]!.trigger("click");
    expect(wrapper.emitted("activate")?.[0]).toEqual(["t-term"]);
    wrapper.unmount();
  });

  it("closes from the pill's own × and reorders on drag", async () => {
    const wrapper = mountBar();
    await wrapper.findAll('[data-test="right-sidebar-tab-close"]')[0]!.trigger("click");
    expect(wrapper.emitted("close")?.[0]).toEqual(["t-file"]);

    const pills = wrapper.findAll('[data-test="right-sidebar-tab"]');
    await pills[0]!.trigger("dragstart", { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
    await pills[1]!.trigger("dragover");
    await pills[1]!.trigger("drop");
    expect(wrapper.emitted("reorder")?.[0]).toEqual([{ from: 0, to: 1 }]);
    wrapper.unmount();
  });

  it("offers close / close others / close all from the tab menu", async () => {
    const wrapper = mountBar();
    const pills = wrapper.findAll('[data-test="right-sidebar-tab"]');
    await pills[1]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(true);
    await wrapper.get('[data-test="right-sidebar-menu-close-others"]').trigger("click");
    expect(wrapper.emitted("close-others")?.[0]).toEqual(["t-term"]);
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(false);

    await pills[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    await wrapper.get('[data-test="right-sidebar-menu-close-all"]').trigger("click");
    expect(wrapper.emitted("close-all")).toHaveLength(1);
    wrapper.unmount();
  });

  it("adds from the + menu and marks singleton kinds that are already open", async () => {
    const wrapper = mountBar();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.findComponent(AddTabDropdown);
    expect(menu.exists()).toBe(true);
    expect(menu.text()).toContain("Files");
    expect(menu.text()).toContain("Open");
    expect(menu.text()).toContain("Terminal");
    await wrapper.get('[data-test="right-sidebar-add-terminal"]').trigger("click");
    expect(wrapper.emitted("add")?.[0]).toEqual(["terminal"]);
    expect(wrapper.find('[data-test="right-sidebar-add-menu"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("toggles maximize/restore and collapses from the bar buttons", async () => {
    const wrapper = mountBar({ maximized: true });
    expect(wrapper.get('[data-test="right-sidebar-maximize"]').attributes("aria-pressed")).toBe("true");
    await wrapper.get('[data-test="right-sidebar-maximize"]').trigger("click");
    expect(wrapper.emitted("toggle-maximize")).toHaveLength(1);
    await wrapper.get('[data-test="right-sidebar-collapse"]').trigger("click");
    expect(wrapper.emitted("collapse")).toHaveLength(1);
    wrapper.unmount();
  });

  it("localizes the menu and the add hint in Chinese", async () => {
    const wrapper = mountBar({ locale: "zh-CN" });
    await wrapper.findAll('[data-test="right-sidebar-tab"]')[0]!.trigger("contextmenu", { clientX: 4, clientY: 4 });
    expect(wrapper.get('[data-test="right-sidebar-menu-close"]').text()).toContain("关闭标签页");
    expect(wrapper.get('[data-test="right-sidebar-menu-close-all"]').text()).toContain("关闭全部");
    wrapper.unmount();
  });
});

describe("right sidebar shell", () => {
  it("keeps every tab body mounted and only hides the inactive ones", async () => {
    const wrapper = mount(RightSidebarShell, {
      props: {
        tabs: [
          { id: "a", kind: "file-browser", state: {} },
          { id: "b", kind: "terminal", state: {} },
        ],
        activeTabId: "a",
        width: 420,
        maximized: false,
        locale: "en",
      },
      slots: { body: `<template #body="{ tab }"><div class="probe" :data-probe="tab.id" /></template>` },
    });
    const panes = wrapper.findAll(".rsb-pane");
    expect(panes).toHaveLength(2);
    expect((panes[0]!.element as HTMLElement).style.display).toBe("");
    expect((panes[1]!.element as HTMLElement).style.display).toBe("none");

    await wrapper.setProps({ activeTabId: "b" });
    expect((wrapper.findAll(".rsb-pane")[0]!.element as HTMLElement).style.display).toBe("none");
    expect((wrapper.findAll(".rsb-pane")[1]!.element as HTMLElement).style.display).toBe("");
    wrapper.unmount();
  });

  it("shows the empty state with the registered kinds when there are no tabs", async () => {
    const wrapper = mount(RightSidebarShell, {
      props: { tabs: [], activeTabId: null, width: 420, maximized: false, locale: "en" },
    });
    const empty = wrapper.findComponent(EmptyState);
    expect(empty.exists()).toBe(true);
    expect(wrapper.get('[data-test="right-sidebar-empty"]').text()).toContain("Files");
    await wrapper.get('[data-test="right-sidebar-empty-terminal"]').trigger("click");
    expect(wrapper.emitted("add")?.[0]).toEqual(["terminal"]);
    wrapper.unmount();
  });

  it("reports a drag on the left edge as a pixel width", async () => {
    const wrapper = mount(RightSidebarShell, {
      attachTo: document.body,
      props: { tabs: [], activeTabId: null, width: 420, maximized: false, locale: "en" },
    });
    const handle = wrapper.get('[data-test="right-sidebar-resize"]');
    await handle.trigger("pointerdown", { clientX: 0, pointerId: 1 });
    await handle.trigger("pointermove", { clientX: -40, pointerId: 1 });
    expect(wrapper.emitted("resize")?.[0]).toEqual([expect.any(Number)]);
    wrapper.unmount();
  });
});

describe("WorkbenchShell right sidebar integration", () => {
  function setup() {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
      "terminal.open": (input) => {
        const { instanceId, threadId } = input as { instanceId: string; threadId: string };
        return { terminalId: `term-${instanceId}-${threadId}`, generation: "g1", cols: 80, rows: 24 };
      },
      "terminal.input": () => ({ ok: true }),
      "terminal.resize": () => ({ ok: true }),
      "terminal.close": () => ({ ok: true }),
      "plugin.terminal.sessions": () => ({ sessions: [] }),
      "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" }), makeThread({ id: "t2", title: "Review" })] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugins.list": () => ({ plugins: [{ id: "plugin-files-explorer", name: "Files", version: "1.0.0", enabled: true, revision: 1, rpcs: [] }] }),
      "plugin.files.tree": () => ({ workspaceId: "repo", root: "/repo", path: "", depth: 1, entries: [], skipped: [], truncated: false }),
      "plugin.git.status": () => ({ workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: [], files: [], truncated: false }),
      "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
      "plugin.desktop_stream.status": () => ({ available: false, platform: "linux" }),
    });
    return { fake, store: createThreadEngine(fake.client) };
  }

  async function mountShell() {
    const { fake, store } = setup();
    const wrapper = mount(WorkbenchShell, {
      props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
    });
    await flushPromises();
    await flushPromises();
    return { fake, store, wrapper };
  }

  it("docks the file tree beside the conversation instead of covering it", async () => {
    const { wrapper } = await mountShell();
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);

    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-files"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="files-panel"]').exists()).toBe(true);
    // The chat stays mounted beside the panel: that is the point of the split.
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="workbench-files-toggle"]').attributes("aria-pressed")).toBe("true");

    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="workbench-files-toggle"]').attributes("aria-pressed")).toBe("false");
    wrapper.unmount();
  });

  it("opens a terminal tab beside the chat and keeps earlier terminals alive across conversations", async () => {
    const { fake, wrapper } = await mountShell();
    const opensFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId,
    ).length;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-pane-0"]').exists()).toBe(true);
    expect(opensFor("t1")).toBe(1);

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t2")).toBe(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="right-sidebar-tab"][data-kind="terminal"]')).toHaveLength(2);

    // Switching back focuses the existing terminal tab: no reopen, no teardown.
    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);
    wrapper.unmount();
  });

  it("persists the dragged width and restores it for the next mount", async () => {
    // jsdom has no layout: pin the panel's right edge so the drag maths are real.
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      right: 1440, left: 1020, top: 0, bottom: 800, width: 420, height: 800, x: 1020, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const first = await mountShell();
    await first.wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await first.wrapper.get('[data-test="right-sidebar-resize"]').trigger("pointerdown", { clientX: 1020, pointerId: 1 });
    await first.wrapper.get('[data-test="right-sidebar-resize"]').trigger("pointermove", { clientX: 940, pointerId: 1 });
    await first.wrapper.get('[data-test="right-sidebar-resize"]').trigger("pointerup", { pointerId: 1 });
    await flushPromises();
    rect.mockRestore();
    const width = rightSidebarSession("i1:t1").width;
    expect(width).toBe(500);
    first.wrapper.unmount();

    resetRightSidebarStore();
    const second = await mountShell();
    expect(rightSidebarSession("i1:t1").width).toBe(width);
    expect(second.wrapper.find('[data-test="right-sidebar"]').exists()).toBe(true);
    second.wrapper.unmount();
  });

  it("maximizes over the chat, restores, and collapses from the bar", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-maximize"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar"]').classes()).toContain("is-maximized");
    const conversation = wrapper.get(".workbench-conversation").element as HTMLElement;
    expect(conversation.style.display).toBe("none");

    await wrapper.get('[data-test="right-sidebar-maximize"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar"]').classes()).not.toContain("is-maximized");
    expect((wrapper.get(".workbench-conversation").element as HTMLElement).style.display).toBe("");

    await wrapper.get('[data-test="right-sidebar-collapse"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(false);
    // The tab survives the collapse: reopening returns to the same file tree.
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-files"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("keeps the tab list per conversation while terminals stay global", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="right-sidebar-tab"][data-kind="file-browser"]')).toHaveLength(1);

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    // t2 has never had a file tab of its own.
    expect(wrapper.findAll('[data-test="right-sidebar-tab"][data-kind="file-browser"]')).toHaveLength(0);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="right-sidebar-tab"][data-kind="file-browser"]')).toHaveLength(1);
    wrapper.unmount();
  });
});
