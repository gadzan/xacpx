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
  deleteRightSidebarSession,
  patchRightSidebarTabState,
  reorderRightSidebarTabs,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarMaximized,
  setRightSidebarOpen,
  setRightSidebarAccount,
  setRightSidebarViewport,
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
function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

beforeEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
});

afterEach(() => {
  Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
  clearSidebarStorage();
  resetRightSidebarStore();
  clearAllCenterTabs();
  i18n.global.locale.value = "en";
  vi.restoreAllMocks();
});

describe("right sidebar registry", () => {
  it("registers the five tool kinds in menu order and retires legacy kinds", () => {
    const kinds = listTabKinds();
    expect(kinds.map((meta) => meta.kind)).toEqual([
      "file-browser",
      "review",
      "terminal",
      "background-tasks",
      "side-chat",
    ]);
    expect(kinds.map((meta) => meta.order)).toEqual([10, 20, 30, 40, 50]);
    expect(kinds.filter((meta) => meta.singleton).map((meta) => meta.kind)).toEqual([
      "file-browser",
      "review",
      "background-tasks",
    ]);
    for (const meta of kinds) {
      expect(meta.labelEn.length).toBeGreaterThan(0);
      expect(meta.labelZh.length).toBeGreaterThan(0);
      expect(meta.icon).toBeTruthy();
      expect(meta.enabled).toBe(true);
      expect(meta.category).toBe("tool");
    }
    expect(getTabKind("review")?.labelEn).toBe("Review");
    expect(getTabKind("background-tasks")?.labelEn).toBe("Tasks");
    expect(getTabKind("side-chat")?.labelEn).toBe("Side chat");
    expect(getTabKind("collab" as never)).toBeUndefined();
    expect(getTabKind("team")).toBeUndefined();
    expect(getTabKind("split-thread")).toBeUndefined();
    const member = getTabKind("team-member");
    expect(member).toMatchObject({
      labelEn: "Member",
      labelZh: "成员",
      enabled: false,
      category: "member",
      singleton: false,
      requiresScope: true,
    });
    expect(member?.icon).toBeTruthy();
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
    const terminal = addRightSidebarTab("i1:t1", "terminal", {
      title: "Ship",
      state: { scopeKey: "i1:t1", instanceId: "i1", threadId: "t1" },
    });
    activateRightSidebarTab("i1:t1", terminal.id);
    setRightSidebarWidth("i1:t1", 512, 1440);
    setRightSidebarMaximized("i1:t1", true);

    // Forget memory only: the next read must come back from localStorage.
    resetRightSidebarStore();
    const restored = rightSidebarSession("i1:t1");
    expect(restored.width).toBe(512);
    expect(restored.maximized).toBe(true);
    expect(restored.open).toBe(true);
    expect(restored.tabs.map((tab) => tab.kind)).toEqual(["file-browser", "terminal"]);
    expect(restored.activeTabId).toBe(terminal.id);
    expect(restored.tabs[1]?.state).toEqual({ scopeKey: "i1:t1", instanceId: "i1", threadId: "t1" });

    // Another conversation starts from the last chosen width, not the default.
    expect(rightSidebarSession("i1:t2").width).toBe(512);
    expect(rightSidebarSession("i1:t2").tabs).toEqual([]);
    expect(rightSidebarSession("i1:t2").open).toBe(false);
  });

  it("deletes one conversation's sidebar from memory and storage without touching others", () => {
    resetRightSidebarStore();
    addRightSidebarTab("i1:t1", "file-browser");
    addRightSidebarTab("i1:t1", "terminal", {
      state: { scopeKey: "i1:t1", instanceId: "i1", threadId: "t1" },
    });
    setRightSidebarOpen("i1:t1", true);
    addRightSidebarTab("i1:t2", "terminal", {
      title: "Keep",
      state: { scopeKey: "i1:t2", instanceId: "i1", threadId: "t2" },
    });
    setRightSidebarOpen("i1:t2", true);

    deleteRightSidebarSession("i1:t1");
    const fresh = rightSidebarSession("i1:t1");
    expect(fresh.tabs).toEqual([]);
    expect(fresh.activeTabId).toBeNull();
    expect(fresh.open).toBe(false);
    expect(rightSidebarSession("i1:t2").tabs.map((tab) => tab.title)).toEqual(["Keep"]);
    expect(rightSidebarSession("i1:t2").open).toBe(true);

    const stored = JSON.parse(localStorage.getItem(`${STORAGE_KEY}.v2.local`)!) as {
      sessions: Record<string, { tabs: unknown[] }>;
    };
    expect(stored.sessions["i1:t1"]).toBeUndefined();
    expect(stored.sessions["i1:t2"]?.tabs).toHaveLength(1);

    resetRightSidebarStore();
    const hydrated = rightSidebarSession("i1:t1");
    expect(hydrated.tabs).toEqual([]);
    expect(hydrated.open).toBe(false);
    expect(rightSidebarSession("i1:t2").tabs).toHaveLength(1);
  });

  it("drops persisted terminal tabs without valid conversation ownership and rewrites storage", () => {
    localStorage.setItem(`${STORAGE_KEY}.v2.local`, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t1": {
          tabs: [
            { id: "bad-self", kind: "terminal", state: { scopeKey: "i1:t1", instanceId: "i1", threadId: "t2" } },
            { id: "bad-shape", kind: "terminal", state: { scopeKey: "i1:t1" } },
            { id: "bad-owner", kind: "terminal", state: { scopeKey: "i1:t2", instanceId: "i1", threadId: "t2" } },
          ],
          activeTabId: "bad-self",
          open: true,
          width: 420,
          maximized: false,
        },
      },
    }));
    resetRightSidebarStore();
    const restored = rightSidebarSession("i1:t1");
    expect(restored.tabs).toEqual([]);
    expect(restored.activeTabId).toBeNull();
    expect(restored.open).toBe(false);
    const rewritten = JSON.parse(localStorage.getItem(`${STORAGE_KEY}.v2.local`)!);
    expect(rewritten.sessions["i1:t1"].tabs).toEqual([]);
  });

  it("keeps terminal tabs inside each account's own bucket", () => {
    resetRightSidebarStore();
    setRightSidebarAccount("relay:alice");
    const terminal = addRightSidebarTab("i1:t1", "terminal", {
      state: { scopeKey: "i1:t1", instanceId: "i1", threadId: "t1" },
    });

    setRightSidebarAccount("relay:bob");
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);

    setRightSidebarAccount("relay:alice");
    const restored = rightSidebarSession("i1:t1");
    expect(restored.tabs).toHaveLength(1);
    expect(restored.tabs[0]?.id).toBe(terminal.id);
    expect(restored.tabs[0]?.kind).toBe("terminal");
    expect(restored.tabs[0]?.state).toEqual({ scopeKey: "i1:t1", instanceId: "i1", threadId: "t1" });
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

  it("never reads sessions from the legacy key: only its window width carries over", () => {
    const legacy = JSON.stringify({
      version: 1,
      width: 500,
      sessions: {
        "i1:t1": {
          tabs: [{ id: "collab-1", kind: "collab", title: "Alice chat", state: { draft: { scopeKey: "i1::t1", text: "alice secret" } } }],
          activeTabId: "collab-1",
          open: true,
          width: 500,
          maximized: false,
        },
      },
    });
    localStorage.setItem(STORAGE_KEY, legacy);
    resetRightSidebarStore();
    setRightSidebarAccount("relay:alice");

    const session = rightSidebarSession("i1:t1");
    expect(session.width).toBe(500);
    expect(session.tabs).toEqual([]);
    expect(session.open).toBe(false);
    // The unowned key is left exactly as it was, even after this account writes.
    expect(localStorage.getItem(STORAGE_KEY)).toBe(legacy);
    addRightSidebarTab("i1:t1", "file-browser");
    expect(localStorage.getItem(STORAGE_KEY)).toBe(legacy);
  });

  it("reads and writes no session storage while the account is unknown", () => {
    const legacy = JSON.stringify({ version: 1, width: 480, sessions: { "i1:t1": { tabs: [], open: true } } });
    localStorage.setItem(STORAGE_KEY, legacy);
    const aliceKey = `${STORAGE_KEY}.v2.${encodeURIComponent("relay:alice")}`;
    localStorage.setItem(aliceKey, JSON.stringify({
      version: 2,
      width: 600,
      sessions: { "i1:t1": { tabs: [{ id: "collab-2", kind: "collab", state: { draft: { text: "alice" } } }], open: true, width: 600 } },
    }));
    resetRightSidebarStore();
    const writes: string[] = [];
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key: string) => { writes.push(key); });
    setRightSidebarAccount(null);
    const session = rightSidebarSession("i1:t1");
    expect(session.tabs).toEqual([]);
    addRightSidebarTab("i1:t1", "file-browser");
    setItem.mockRestore();

    expect(writes).toEqual([]);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(legacy);
    expect(JSON.parse(localStorage.getItem(aliceKey)!).sessions["i1:t1"].tabs).toHaveLength(1);
  });

  it("keeps each account's tabs in its own key and restores only that account", () => {
    resetRightSidebarStore();
    setRightSidebarAccount("relay:alice");
    addRightSidebarTab("i1:t1", "team-member", {
      title: "Ada",
      state: {
        leadThreadId: "t1",
        memberThreadId: "m1",
        instanceId: "i1",
        kind: "worker",
        label: "Ada",
        draft: { text: "alice" },
      },
    });

    setRightSidebarAccount("relay:bob");
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);
    addRightSidebarTab("i1:t1", "file-browser");

    setRightSidebarAccount("relay:alice");
    const restored = rightSidebarSession("i1:t1");
    expect(restored.tabs.map((tab) => tab.kind)).toEqual(["team-member"]);
    expect(restored.tabs[0]!.state).toMatchObject({
      leadThreadId: "t1",
      memberThreadId: "m1",
      instanceId: "i1",
      kind: "worker",
      label: "Ada",
      draft: { text: "alice" },
    });

    // Each account owns its key; the legacy v1 key is not written.
    expect(JSON.parse(localStorage.getItem(`${STORAGE_KEY}.v2.${encodeURIComponent("relay:alice")}`)!)).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(`${STORAGE_KEY}.v2.${encodeURIComponent("relay:bob")}`)!)).toBeTruthy();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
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
  it("closes the tab menu with Escape", async () => {
    const wrapper = mountBar();
    await wrapper.findAll('[data-test="right-sidebar-tab"]')[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("closes the tab menu on an outside pointerdown but keeps it on an inside press", async () => {
    const wrapper = mountBar();
    await wrapper.findAll('[data-test="right-sidebar-tab"]')[0]!.trigger("contextmenu", { clientX: 40, clientY: 12 });
    const menu = wrapper.get('[data-test="right-sidebar-tab-menu"]').element as HTMLElement;
    menu.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(true);

    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-tab-menu"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("clamps the tab menu inside the strip instead of letting it overflow", async () => {
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 200, bottom: 36, width: 200, height: 36, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const wrapper = mountBar();
    await wrapper.findAll('[data-test="right-sidebar-tab"]')[1]!.trigger("contextmenu", { clientX: 900, clientY: 12 });
    rect.mockRestore();
    const menu = wrapper.get('[data-test="right-sidebar-tab-menu"]').element as HTMLElement;
    expect(Number.parseFloat(menu.style.left)).toBeLessThanOrEqual(68);
    expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(4);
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

  it("keeps only the global kinds in add entries while no conversation is open", async () => {
    const wrapper = mount(RightSidebarShell, {
      props: { tabs: [], activeTabId: null, width: 420, maximized: false, locale: "en", hasScope: false },
    });
    expect(wrapper.find('[data-test="right-sidebar-empty-file-browser"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-empty-terminal"]').exists()).toBe(true);
    for (const kind of ["review", "background-tasks", "side-chat", "team-member", "team", "split-thread"]) {
      expect(wrapper.find(`[data-test="right-sidebar-empty-${kind}"]`).exists()).toBe(false);
    }
    expect(wrapper.find('[data-test="right-sidebar-empty-members"]').exists()).toBe(false);
    const tab = { id: "f1", kind: "file-browser" as const, state: {} };
    await wrapper.setProps({ tabs: [tab], activeTabId: "f1" });
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    expect(menu.find('[data-test="right-sidebar-add-terminal"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-review"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-collab"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-team"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-create-worker"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-pick-member"]').exists()).toBe(false);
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
      "plugin.terminal.sessions": () => { throw new Error("unknown-rpc"); },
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

  it("keeps each conversation's sidebar state independent: A keeps files and terminal, B stays collapsed, A restores", async () => {
    const { fake, wrapper } = await mountShell();
    const opensFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId,
    ).length;
    const closesFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.close" && (call.input as { terminalId?: string }).terminalId === `term-i1-${threadId}`,
    ).length;

    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t1").open).toBe(true);
    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.kind)).toEqual(["file-browser", "terminal"]);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(opensFor("t1")).toBe(1);
    const terminalNode = wrapper.get('[data-test="thread-terminal"]').element;

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    // Never-opened B starts collapsed with no tabs and no terminal started on its behalf.
    expect(rightSidebarSession("i1:t2").open).toBe(false);
    expect(rightSidebarSession("i1:t2").tabs).toEqual([]);
    expect(opensFor("t2")).toBe(0);
    expect(closesFor("t1")).toBe(0);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]')).toHaveLength(0);
    // A's terminal stays mounted in the persistent slot, not torn down or moved.
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').element).toBe(terminalNode);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(false);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(rightSidebarSession("i1:t1").open).toBe(true);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("");
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]').map((tab) => tab.attributes("data-kind")))
      .toEqual(["file-browser", "terminal"]);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[data-test="thread-terminal"]').element).toBe(terminalNode);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(opensFor("t1")).toBe(1);
    expect(closesFor("t1")).toBe(0);
    wrapper.unmount();
  });

  it("restores persisted terminal tabs lazily and releases them only on explicit close", async () => {
    localStorage.setItem(`${STORAGE_KEY}.v2.local`, JSON.stringify({
      version: 2,
      width: 420,
      sessions: {
        "i1:t1": {
          tabs: [{ id: "term-t1", kind: "terminal", title: "Ship", state: { scopeKey: "i1:t1", instanceId: "i1", threadId: "t1" } }],
          activeTabId: "term-t1",
          open: true,
          width: 420,
          maximized: false,
        },
        "i1:t2": {
          tabs: [{ id: "term-t2", kind: "terminal", title: "Review", state: { scopeKey: "i1:t2", instanceId: "i1", threadId: "t2" } }],
          activeTabId: "term-t2",
          open: true,
          width: 420,
          maximized: false,
        },
      },
    }));
    resetRightSidebarStore();
    const { fake, wrapper } = await mountShell();
    await flushPromises();
    await flushPromises();
    const opensFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId,
    ).length;
    const closesFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.close" && (call.input as { terminalId?: string }).terminalId === `term-i1-${threadId}`,
    ).length;

    // Only the active conversation's persisted terminal is mounted after reload.
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').text()).toContain("Ship");

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="thread-terminal"]').filter((el) => el.isVisible())).toHaveLength(1);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    expect(opensFor("t2")).toBe(1);
    expect(closesFor("t1")).toBe(0);
    expect(closesFor("t2")).toBe(0);

    // The topbar toggle closes and releases only this conversation's terminal.
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(closesFor("t1")).toBe(1);
    expect(closesFor("t2")).toBe(0);
    expect(rightSidebarSession("i1:t1").tabs).toEqual([]);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="right-sidebar"]').exists()).toBe(true);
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
    expect(wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).toBeTruthy();
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");
    // The tab survives the collapse: reopening returns to the same file tree.
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-files"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("keeps each conversation's tab list separate", async () => {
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

  it("keeps a live terminal running while the panel is collapsed", async () => {
    const { fake, wrapper } = await mountShell();
    const opens = () => fake.calls.filter((call) => call.name === "terminal.open").length;
    const closes = () => fake.calls.filter((call) => call.name === "terminal.close").length;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);

    await wrapper.get('[data-test="right-sidebar-collapse"]').trigger("click");
    await flushPromises();
    // Collapsed means hidden, never torn down: the shell and its terminal stay.
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    expect(closes()).toBe(0);

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("");
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    expect(opens()).toBe(1);
    expect(closes()).toBe(0);
    wrapper.unmount();
  });

  it("stays collapsed when switching conversations after a collapse", async () => {
    const { fake, wrapper } = await mountShell();
    const opensFor = (threadId: string) => fake.calls.filter(
      (call) => call.name === "terminal.open" && (call.input as { threadId?: string }).threadId === threadId,
    ).length;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    expect(opensFor("t1")).toBe(1);
    await wrapper.get('[data-test="right-sidebar-collapse"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    // A collapse is the reader's choice: switching chats must not pop the panel
    // back open, and must not silently start a terminal for the new chat.
    expect(rightSidebarSession("i1:t2").open).toBe(false);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");
    expect(opensFor("t2")).toBe(0);
    wrapper.unmount();
  });

  it("falls back to the terminal tab when the active file tab is closed", async () => {
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="workbench-files"]').isVisible()).toBe(true);

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]')
      .get('[data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();

    // One tab left, so exactly one body is visible and it is the terminal.
    const visiblePanes = wrapper.findAll('[data-test="right-sidebar-pane"]').filter((pane) => {
      let node: HTMLElement | null = pane.element as HTMLElement;
      while (node && node !== (wrapper.element as HTMLElement)) {
        if (node.style?.display === "none") return false;
        node = node.parentElement;
      }
      return true;
    });
    expect(visiblePanes).toHaveLength(1);
    expect(visiblePanes[0]!.attributes("data-kind")).toBe("terminal");
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    wrapper.unmount();
  });

  it("clamps an oversized stored width to the viewport on hydrate and on window resize", async () => {
    localStorage.setItem(`${STORAGE_KEY}.v2.local`, JSON.stringify({
      version: 2,
      width: 1600,
      sessions: {
        "i1:t1": {
          tabs: [{ id: "file-1", kind: "file-browser", state: {} }],
          activeTabId: "file-1",
          open: true,
          width: 1600,
          maximized: false,
        },
      },
    }));
    resetRightSidebarStore();
    Object.defineProperty(window, "innerWidth", { value: 1400, configurable: true });
    setRightSidebarViewport(1400);

    const { wrapper } = await mountShell();
    const wide = Math.round(1400 * 0.72);
    expect(rightSidebarSession("i1:t1").width).toBeLessThanOrEqual(wide);
    const rendered = Number.parseFloat((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.width);
    expect(rendered).toBeLessThanOrEqual(wide);

    // Shrinking the window must re-clamp the rendered panel, not push the chat
    // column to zero.
    Object.defineProperty(window, "innerWidth", { value: 1100, configurable: true });
    window.dispatchEvent(new Event("resize"));
    await flushPromises();
    const narrowed = Number.parseFloat((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.width);
    expect(narrowed).toBeLessThanOrEqual(Math.round(1100 * 0.72));
    expect(narrowed).toBeLessThan(rendered);
    wrapper.unmount();
  });
  it("writes the dragged width to storage once, on pointer up", async () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      right: 1440, left: 1020, top: 0, bottom: 800, width: 420, height: 800, x: 1020, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();

    const writes: string[] = [];
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith(STORAGE_KEY)) writes.push(value);
    });
    const handle = wrapper.get('[data-test="right-sidebar-resize"]');
    await handle.trigger("pointerdown", { clientX: 1020, pointerId: 1 });
    await handle.trigger("pointermove", { clientX: 980, pointerId: 1 });
    await handle.trigger("pointermove", { clientX: 940, pointerId: 1 });
    expect(writes).toHaveLength(0);
    await handle.trigger("pointerup", { pointerId: 1 });
    rect.mockRestore();
    setItem.mockRestore();
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]!).version).toBe(2);
    expect(JSON.parse(writes[0]!).sessions["i1:t1"].width).toBe(500);
    wrapper.unmount();
  });

});
