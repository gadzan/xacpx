import { afterEach, describe, expect, it, vi, onTestFinished } from "vitest";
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

import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import WindowTabStrip from "../../components/WindowTabStrip.vue";
import ConfirmDialog from "../../components/ConfirmDialog.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ThreadTerminal from "../../thread/ThreadTerminal.vue";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import { createThreadEngine, type ThreadScope } from "../../thread/store";
import {
  centerDraftFor,
  clearAllCenterTabs,
  closeCenterTab,
  centerTabsFor,
  openCenterFile,
  setCenterDraft,
  setCenterTabDirty,
} from "../../lib/center-tabs";
import {
  loadFilesPanelState,
  loadGitChangesPanelState,
  resetFilesPanelState,
  saveFilesPanelState,
  saveGitChangesPanelState,
  type FilesPanelSnapshot,
  type GitChangesPanelSnapshot,
} from "../../lib/files-panel-state";
import { readWindowTabs, windowTabButtonId, windowTabPanelId } from "../../lib/window-tabs";
import { resetRightSidebarStore, rightSidebarSession } from "../../thread/right-sidebar";
import { settleConfirm } from "../../lib/use-confirm";
import { i18n } from "../../i18n";
import { deferred, fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const WINDOW_STORAGE_PREFIX = "xacpx.windowTabs.v1.";
const sidebarStorageKey = "xacpx.rightSidebar.v1.v2.local";
const filesSnapshot = (workspaceKey: string): FilesPanelSnapshot => ({
  workspaceKey,
  showHidden: false,
  subTab: "files",
  expanded: [],
  tree: {},
  root: "/repo",
  truncated: false,
  skipped: [],
  gitStatuses: {},
  searchInput: "",
  query: "",
  mode: "filename",
  regex: false,
  caseSensitive: false,
  selectedFolder: "",
  searchRoot: "",
  matches: [],
  hits: [],
  searchTruncated: false,
  visibleCount: 20,
  treeScrollTop: 0,
  resultsScrollTop: 0,
});
const gitSnapshot = (workspaceKey: string): GitChangesPanelSnapshot => ({ workspaceKey, query: "", collapsed: {} });

function setup(overrides: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [
        { ...makeRuntimeStatus("i1"), name: "Build Box" },
        { ...makeRuntimeStatus("i2"), name: "Remote Box" },
      ],
    }),
    "plugin.terminal.sessions": () => { throw new Error("unknown-rpc"); },
    "terminal.open": (input) => {
      const { instanceId, threadId } = input as { instanceId: string; threadId: string };
      return { terminalId: `term-${instanceId}-${threadId}`, generation: "g1", cols: 80, rows: 24 };
    },
    "terminal.input": () => ({ ok: true }),
    "terminal.resize": () => ({ ok: true }),
    "terminal.close": () => ({ ok: true }),
    "threads.list": (input) => {
      const instanceId = (input as { instanceId?: string }).instanceId;
      return {
        items: instanceId === "i1"
          ? [
            makeThread({ id: "t1", title: "Ship", workspaceId: "w1" }),
            makeThread({ id: "t2", title: "Review", kind: "group", workspaceId: "w1" }),
            makeThread({ id: "t3", title: "Ops", kind: "direct", workspaceId: "w1" }),
          ]
          : [makeThread({ id: "r1", title: "Remote" })],
      };
    },
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1", { name: "repo" })] }),
    "plugins.list": () => ({ plugins: [] }),
    ...overrides,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell(
  store: ReturnType<typeof createThreadEngine>,
  options: { initialPanes?: ThreadScope[]; flush?: boolean; attachTo?: HTMLElement } = {},
) {
  const wrapper = mount(WorkbenchShell, {
    props: {
      store,
      ...(options.initialPanes ? { initialPanes: options.initialPanes } : {}),
      autoLoad: false,
    },
    ...(options.attachTo ? { attachTo: options.attachTo } : {}),
  });
  if (options.flush !== false) {
    await flushPromises();
    await flushPromises();
  }
  return wrapper;
}

async function openRow(wrapper: Awaited<ReturnType<typeof mountShell>>, threadId: string): Promise<void> {
  await wrapper.get(`[data-test="thread-row-${threadId}"] .thread-row-main`).trigger("click");
  await flushPromises();
}

async function openTerminal(wrapper: Awaited<ReturnType<typeof mountShell>>): Promise<void> {
  await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
  await flushPromises();
  await flushPromises();
}

function closesFor(fake: ReturnType<typeof setup>["fake"], terminalId: string): number {
  return fake.calls.filter((call) => call.name === "terminal.close"
    && (call.input as { terminalId?: string }).terminalId === terminalId).length;
}

function createSharedTerminalServer(options: { existing?: string; otherViewer?: string } = {}) {
  const alive = new Set<string>(options.existing ? [options.existing] : []);
  const viewers = new Map<string, Set<string>>();
  if (options.existing) viewers.set(options.existing, new Set(options.otherViewer ? [options.otherViewer] : []));
  const opened: string[] = [];
  let next = 0;
  const viewerSet = (sessionId: string): Set<string> => {
    let set = viewers.get(sessionId);
    if (!set) {
      set = new Set<string>();
      viewers.set(sessionId, set);
    }
    return set;
  };
  const attachCalls: Array<{
    sessionId: string;
    viewerId: string;
    response: ReturnType<typeof deferred<Record<string, unknown>>>;
  }> = [];
  const closeCalls: Array<Record<string, unknown>> = [];
  const detachCalls: Array<Record<string, unknown>> = [];
  const rawCloseCalls: Array<Record<string, unknown>> = [];
  const takeoverCalls: Array<Record<string, unknown>> = [];
  const handlers: Record<string, (input: unknown) => unknown> = {
    "plugin.terminal.sessions": () => ({
      sessions: [...alive].map((id) => ({
        id,
        sessionId: id,
        terminalId: id,
        cwd: "/repo",
        alive: true,
        viewerCount: viewerSet(id).size,
        bufferBytes: 0,
        threadId: "t1",
      })),
    }),
    "terminal.open": () => {
      const id = `shared-${++next}`;
      opened.push(id);
      alive.add(id);
      viewers.set(id, new Set());
      return { terminalId: id, generation: `g${next}`, cols: 80, rows: 24 };
    },
    "plugin.terminal.attach": (input) => {
      const request = input as { sessionId?: string; terminalId?: string; viewerId: string };
      const sessionId = String(request.sessionId ?? request.terminalId ?? "");
      if (!alive.has(sessionId)) return Promise.reject(new Error("unknown-session"));
      viewerSet(sessionId).add(request.viewerId);
      const response = deferred<Record<string, unknown>>();
      attachCalls.push({ sessionId, viewerId: request.viewerId, response });
      return response.promise;
    },
    "plugin.terminal.closeIfUnwatched": (input) => {
      const request = input as { sessionId?: string; terminalId?: string; viewerId?: string };
      const sessionId = String(request.sessionId ?? request.terminalId ?? "");
      closeCalls.push(request as Record<string, unknown>);
      const set = viewers.get(sessionId);
      let detached = false;
      if (request.viewerId !== undefined && set) detached = set.delete(request.viewerId);
      const remaining = [...(set ?? [])].sort();
      const base = {
        sessionId,
        ...(request.viewerId !== undefined ? { viewerId: request.viewerId } : {}),
        detached,
        viewers: remaining,
        viewerCount: remaining.length,
      };
      if (!alive.has(sessionId)) return { ...base, closed: false, outcome: "absent" };
      if (remaining.length > 0) return { ...base, closed: false, outcome: "still-watched" };
      alive.delete(sessionId);
      viewers.delete(sessionId);
      return { ...base, closed: true, outcome: "closed" };
    },
    "plugin.terminal.takeover": (input) => {
      takeoverCalls.push(input as Record<string, unknown>);
      const request = input as { sessionId?: string; terminalId?: string; viewerId: string };
      const sessionId = String(request.sessionId ?? request.terminalId ?? "");
      viewerSet(sessionId).add(request.viewerId);
      return {
        sessionId,
        viewerId: request.viewerId,
        controllerId: request.viewerId,
        viewers: [...viewerSet(sessionId)].sort(),
        viewerCount: viewerSet(sessionId).size,
        canWrite: true,
      };
    },
    "plugin.terminal.detach": (input) => {
      const request = input as { sessionId?: string; terminalId?: string; viewerId: string };
      const sessionId = String(request.sessionId ?? request.terminalId ?? "");
      detachCalls.push(request as Record<string, unknown>);
      const detached = viewerSet(sessionId).delete(request.viewerId);
      const remaining = [...viewerSet(sessionId)].sort();
      return { sessionId, viewerId: request.viewerId, detached, viewers: remaining, viewerCount: remaining.length };
    },
    "terminal.close": (input) => {
      const request = input as { terminalId?: string };
      rawCloseCalls.push(request as Record<string, unknown>);
      if (request.terminalId) {
        alive.delete(request.terminalId);
        viewers.delete(request.terminalId);
      }
      return { ok: true };
    },
  };
  return {
    handlers,
    alive,
    viewers,
    opened,
    attachCalls,
    closeCalls,
    detachCalls,
    rawCloseCalls,
    takeoverCalls,
    viewerSet,
  };
}

function deferredAttachPayload(call: { sessionId: string; viewerId: string }): Record<string, unknown> {
  return {
    sessionId: call.sessionId,
    terminalId: call.sessionId,
    buffer: "",
    replay: "",
    lastSeq: 0,
    truncated: false,
    viewerId: call.viewerId,
    viewers: [call.viewerId],
    viewerCount: 1,
    canWrite: true,
  };
}

afterEach(() => {
  i18n.global.locale.value = "en";
  localStorage.clear();
  resetRightSidebarStore();
  resetFilesPanelState();
  clearAllCenterTabs();
  window.innerWidth = 1280;
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
});

describe("WorkbenchShell window tabs integration", () => {
  it("replaces the static title/pane tabs with the strip, opens and dedupes windows without tiling panes", async () => {
    const { store } = setup();
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());

    expect(wrapper.find(".workbench-toolbar .window-tab-strip").exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-title"]').exists()).toBe(false);
    expect(wrapper.find(".workbench-pane-tabs").exists()).toBe(false);
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);

    const tabs = () => wrapper.findAll('[data-test="workbench-window-tab"]');
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]!.text()).toContain("Ship");
    expect(tabs()[0]!.attributes("data-kind")).toBe("session");
    expect(tabs()[0]!.get(".window-tab-label").attributes("title")).toContain("Build Box");
    expect(tabs()[0]!.get(".window-tab-label").attributes("title")).toContain("repo");
    const firstTabButton = tabs()[0]!.get('.window-tab-main');
    expect(firstTabButton.attributes("aria-controls")).toBe(windowTabPanelId("i1:t1"));
    const firstPanel = wrapper.get(`[id="${windowTabPanelId("i1:t1")}"]`);
    expect(firstPanel.attributes("role")).toBe("tabpanel");
    expect(firstPanel.attributes("aria-labelledby")).toBe(windowTabButtonId("i1:t1"));

    await openRow(wrapper, "t2");
    expect(tabs()).toHaveLength(2);
    expect(tabs()[1]!.text()).toContain("Review");
    expect(tabs()[1]!.attributes("data-kind")).toBe("group");
    expect(tabs()[1]!.attributes("data-active")).toBe("true");
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toEqual({ instanceId: "i1", threadId: "t2" });
    expect(wrapper.get('[id="' + windowTabPanelId("i1:t2") + '"]').attributes("aria-labelledby")).toBe(windowTabButtonId("i1:t2"));

    await openRow(wrapper, "t2");
    expect(tabs()).toHaveLength(2);

    await tabs()[1]!.get(".window-tab-main").trigger("click");
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] .window-tab-main').trigger("click");
    await flushPromises();
    expect(tabs()).toHaveLength(2);
    expect(tabs()[0]!.attributes("data-active")).toBe("true");
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toEqual({ instanceId: "i1", threadId: "t1" });

    await openRow(wrapper, "t3");
    expect(tabs()).toHaveLength(3);
    expect(tabs()[2]!.attributes("data-kind")).toBe("direct");
    await wrapper.unmount();
  });

  it("persists order and active item per account and restores them before thread lists resolve", async () => {
    const first = setup();
    let wrapper = await mountShell(first.store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    await openRow(wrapper, "t2");
    const strip = wrapper.findComponent(WindowTabStrip);
    strip.vm.$emit("reorder", { from: 1, to: 0 });
    await flushPromises();
    expect(readWindowTabs("local")).toEqual({
      tabs: [{ instanceId: "i1", threadId: "t2" }, { instanceId: "i1", threadId: "t1" }],
      activeKey: "i1:t2",
    });
    wrapper.unmount();
    await flushPromises();

    const pendingThreads = deferred<{ items: ReturnType<typeof makeThread>[] }>();
    const second = setup({
      "threads.list": () => pendingThreads.promise,
    });
    wrapper = await mountShell(second.store, { flush: false });
    await nextTick();
    await nextTick();
    const restoredTabs = wrapper.findAll('[data-test="workbench-window-tab"]');
    expect(restoredTabs).toHaveLength(2);
    expect(restoredTabs[0]!.attributes("data-scope-key")).toBe("i1:t2");
    expect(restoredTabs[0]!.attributes("data-active")).toBe("true");
    expect(restoredTabs[1]!.attributes("data-scope-key")).toBe("i1:t1");
    expect(restoredTabs[0]!.text()).toContain("t2");

    pendingThreads.resolve({
      items: [
        makeThread({ id: "t1", title: "Ship", workspaceId: "w1" }),
        makeThread({ id: "t2", title: "Review", kind: "group", workspaceId: "w1" }),
      ],
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')[0]!.text()).toContain("Review");
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')[1]!.text()).toContain("Ship");

    second.store.setRecentNamespace("relay:alice");
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);

    wrapper.findComponent(ThreadSidebar).vm.$emit("open", { scope: { instanceId: "i1", threadId: "t1" }, split: false });
    await flushPromises();
    expect(readWindowTabs("relay:alice").tabs).toEqual([{ instanceId: "i1", threadId: "t1" }]);
    expect(readWindowTabs("local").tabs.map((scope) => scope.threadId)).toEqual(["t2", "t1"]);

    second.store.setRecentNamespace(null);
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
    expect(localStorage.getItem(`${WINDOW_STORAGE_PREFIX}null`)).toBeNull();
    expect(localStorage.getItem(`${WINDOW_STORAGE_PREFIX}%20`)).toBeNull();

    second.store.setRecentNamespace("local");
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]').map((tab) => tab.attributes("data-scope-key")))
      .toEqual(["i1:t2", "i1:t1"]);
    wrapper.unmount();
  });

  it("confirms dirty windows, cancels with no side effects, and reclaims only the closed window", async () => {
    const { fake, store } = setup();
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());

    await openTerminal(wrapper);
    await openRow(wrapper, "t2");
    await openTerminal(wrapper);
    expect(fake.calls.filter((call) => call.name === "terminal.open")).toHaveLength(2);
    await openRow(wrapper, "t1");
    expect(wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]').attributes("data-active")).toBe("true");

    // Dirty file in the inactive t2 window.
    openCenterFile("i1::t2", "src/a.ts");
    setCenterTabDirty("i1::t2", "file:src/a.ts", true);
    saveFilesPanelState("local", "i1:t2", filesSnapshot("w1"));
    saveGitChangesPanelState("local", "i1:t2", gitSnapshot("w1"));
    saveFilesPanelState("local", "i1:t1", filesSnapshot("w1"));
    expect(rightSidebarSession("i1:t2").tabs.some((tab) => tab.kind === "terminal")).toBe(true);

    const closeT2 = () => wrapper
      .get('[data-test="workbench-window-tab"][data-scope-key="i1:t2"] [data-test="workbench-window-tab-close"]')
      .trigger("click");

    await closeT2();
    await flushPromises();
    // Confirmation is open: nothing changed yet.
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(2);
    expect(centerTabsFor("i1::t2").some((tab) => tab.id === "file:src/a.ts")).toBe(true);
    expect(closesFor(fake, "term-i1-t2")).toBe(0);
    expect(fake.calls.some((call) => call.name === "plugin.terminal.detach")).toBe(false);

    settleConfirm(false);
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(2);
    expect(wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]').attributes("data-active")).toBe("true");
    expect(centerTabsFor("i1::t2").some((tab) => tab.id === "file:src/a.ts")).toBe(true);
    expect(loadFilesPanelState("local", "i1:t2")).toBeDefined();
    expect(loadGitChangesPanelState("local", "i1:t2")).toBeDefined();
    expect(rightSidebarSession("i1:t2").tabs.length).toBeGreaterThan(0);
    expect(closesFor(fake, "term-i1-t2")).toBe(0);

    await closeT2();
    await flushPromises();
    settleConfirm(true);
    await flushPromises();
    await flushPromises();
    await flushPromises();

    // Closing an inactive window removes only it and leaves the active one alone.
    expect(wrapper.findAll('[data-test="workbench-window-tab"]').map((tab) => tab.attributes("data-scope-key")))
      .toEqual(["i1:t1"]);
    expect(wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]').attributes("data-active")).toBe("true");
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toEqual({ instanceId: "i1", threadId: "t1" });
    expect(centerTabsFor("i1::t2")).toHaveLength(0);
    expect(loadFilesPanelState("local", "i1:t2")).toBeUndefined();
    expect(loadGitChangesPanelState("local", "i1:t2")).toBeUndefined();
    expect(loadFilesPanelState("local", "i1:t1")).toBeDefined();
    expect(rightSidebarSession("i1:t2").tabs).toHaveLength(0);
    const persistedSidebar = JSON.parse(localStorage.getItem(sidebarStorageKey) ?? "{}") as { sessions?: Record<string, unknown> };
    expect(persistedSidebar.sessions ?? {}).not.toHaveProperty("i1:t2");
    expect(closesFor(fake, "term-i1-t2")).toBe(1);
    expect(closesFor(fake, "term-i1-t1")).toBe(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    const opensForT1 = fake.calls.filter((call) => call.name === "terminal.open"
      && (call.input as { threadId?: string }).threadId === "t1").length;
    expect(opensForT1).toBe(1);

    // Closing the active (last) window returns to the empty workbench.
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(0);
    expect(loadFilesPanelState("local", "i1:t1")).toBeUndefined();
    expect(closesFor(fake, "term-i1-t1")).toBe(1);
    expect(readWindowTabs("local")).toEqual({ tabs: [], activeKey: null });

    // Session record survives; reopening the conversation is a clean window.
    await openRow(wrapper, "t2");
    expect(centerTabsFor("i1::t2")).toHaveLength(0);
    expect(rightSidebarSession("i1:t2").tabs).toHaveLength(0);
    expect(rightSidebarSession("i1:t2").open).toBe(false);
    expect(loadFilesPanelState("local", "i1:t2")).toBeUndefined();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(false);
    closeCenterTab("i1::t1", "file:src/a.ts");
  });

  it("closing the active window selects its right-hand neighbor", async () => {
    const { store } = setup();
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await openRow(wrapper, "t2");
    await openRow(wrapper, "t3");
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t2"] .window-tab-main').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t2"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]').map((tab) => tab.attributes("data-scope-key")))
      .toEqual(["i1:t1", "i1:t3"]);
    expect(wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t3"]').attributes("data-active")).toBe("true");
    expect(wrapper.findComponent(ThreadPane).props("scope")).toEqual({ instanceId: "i1", threadId: "t3" });
  });

  it("closes unattached PTYs through server conditional close and preserves other viewers on live close", async () => {
    const orphan = setup({
      "plugin.terminal.sessions": (input) => {
        const threadId = (input as { threadId?: string }).threadId;
        return {
          sessions: threadId === "t1"
            ? [{
              id: "pty-orphan",
              sessionId: "pty-orphan",
              terminalId: "pty-orphan",
              cwd: "/repo",
              alive: true,
              viewerCount: 0,
              bufferBytes: 10,
              threadId: "t1",
            }]
            : [],
        };
      },
      "plugin.terminal.closeIfUnwatched": () => ({
        sessionId: "pty-orphan",
        detached: false,
        viewers: [],
        viewerCount: 0,
        closed: true,
        outcome: "closed",
      }),
    });
    let wrapper = await mountShell(orphan.store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(orphan.fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched")).toEqual([
      expect.objectContaining({
        name: "plugin.terminal.closeIfUnwatched",
        input: { instanceId: "i1", sessionId: "pty-orphan" },
      }),
    ]);
    expect(orphan.fake.calls.some((call) => call.name === "terminal.close")).toBe(false);
    wrapper.unmount();
    await flushPromises();

    const plugin = setup({
      "plugin.terminal.sessions": (input) => {
        const threadId = (input as { threadId?: string }).threadId;
        return {
          sessions: threadId === "t1"
            ? [{
              id: "term-plugin",
              sessionId: "term-plugin",
              terminalId: "term-plugin",
              cwd: "/repo",
              alive: true,
              viewerCount: 2,
              bufferBytes: 0,
              threadId: "t1",
            }]
            : [],
        };
      },
      "plugin.terminal.attach": (input) => {
        const viewerId = (input as { viewerId?: string }).viewerId;
        return {
          sessionId: "term-plugin",
          terminalId: "term-plugin",
          buffer: "",
          replay: "",
          lastSeq: 0,
          truncated: false,
          viewerId,
          viewers: [String(viewerId), "other"],
          viewerCount: 2,
          controllerId: "other",
          canWrite: false,
        };
      },
      "plugin.terminal.closeIfUnwatched": (input) => ({
        sessionId: "term-plugin",
        viewerId: (input as { viewerId?: string }).viewerId,
        detached: true,
        viewers: ["other"],
        viewerCount: 1,
        controllerId: "other",
        closed: false,
        outcome: "still-watched",
      }),
      "plugin.terminal.detach": () => { throw new Error("terminate must not use plain detach"); },
      "terminal.close": () => { throw new Error("shared PTY must not raw-close"); },
    });
    wrapper = await mountShell(plugin.store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    await openTerminal(wrapper);
    expect(plugin.fake.calls.some((call) => call.name === "plugin.terminal.attach")).toBe(true);
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    const closeCalls = plugin.fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched");
    expect(closeCalls).toHaveLength(1);
    expect(closeCalls[0]!.input).toMatchObject({ instanceId: "i1", sessionId: "term-plugin" });
    expect(typeof (closeCalls[0]!.input as { viewerId?: string }).viewerId).toBe("string");
    expect(plugin.fake.calls.some((call) => call.name === "terminal.close")).toBe(false);
    expect(plugin.fake.calls.some((call) => call.name === "plugin.terminal.detach")).toBe(false);
    wrapper.unmount();
  });

  it("surfaces a retryable toast when terminal release fails and retries the returned handle", async () => {
    let failClose = true;
    const { fake, store } = setup({
      "plugin.terminal.sessions": (input) => ({
        sessions: (input as { threadId?: string }).threadId === "t1"
          ? [{
            id: "term-plugin",
            sessionId: "term-plugin",
            terminalId: "term-plugin",
            cwd: "/repo",
            alive: true,
            viewerCount: 1,
            bufferBytes: 0,
            threadId: "t1",
          }]
          : [],
      }),
      "plugin.terminal.attach": (input) => {
        const viewerId = (input as { viewerId?: string }).viewerId;
        return {
          sessionId: "term-plugin",
          terminalId: "term-plugin",
          buffer: "",
          replay: "",
          lastSeq: 0,
          truncated: false,
          viewerId,
          viewers: [String(viewerId)],
          viewerCount: 1,
          controllerId: viewerId,
          canWrite: true,
        };
      },
      "plugin.terminal.closeIfUnwatched": (input) => {
        const viewerId = (input as { viewerId?: string }).viewerId;
        if (failClose) {
          return {
            sessionId: "term-plugin",
            viewerId,
            detached: true,
            viewers: [],
            viewerCount: 0,
            closed: false,
            outcome: "close-failed",
            error: "PTY busy",
          };
        }
        return {
          sessionId: "term-plugin",
          viewerId,
          detached: false,
          viewers: [],
          viewerCount: 0,
          closed: true,
          outcome: "closed",
        };
      },
      "terminal.close": () => { throw new Error("shared PTY must not raw-close"); },
    });
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await openTerminal(wrapper);
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();

    const toast = document.body.querySelector<HTMLElement>('[data-test="global-toast"]');
    expect(toast).not.toBeNull();
    expect(toast!.textContent).toContain("Could not close the terminal");
    expect(toast!.textContent).toContain("PTY busy");
    // A failed release keeps the window (and its history/caches) intact for a retry.
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="workbench-pane-0"]').text()).toContain("t1");
    const retry = toast!.querySelector<HTMLButtonElement>('[data-test="global-toast-action"]');
    expect(retry).not.toBeNull();
    expect(retry!.textContent).toContain("Retry");
    expect(fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(1);

    failClose = false;
    retry!.click();
    await flushPromises();
    await flushPromises();
    const closeCalls = fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched");
    expect(closeCalls).toHaveLength(2);
    expect(closeCalls[1]!.input).toMatchObject({ instanceId: "i1", sessionId: "term-plugin" });
    expect((closeCalls[1]!.input as { viewerId?: string }).viewerId).toBe(
      (closeCalls[0]!.input as { viewerId?: string }).viewerId,
    );
    expect(fake.calls.some((call) => call.name === "terminal.close")).toBe(false);
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(1);

    // The retried release cleared the terminal's pending handle, so the next
    // window close completes without replaying the stale close RPC.
    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
    expect(fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(2);
  });

  it("keeps the window on unattached PTY cleanup failure and retries the cleanup handle", async () => {
    let failClose = true;
    const { fake, store } = setup({
      "plugin.terminal.sessions": (input) => ({
        sessions: (input as { threadId?: string }).threadId === "t1"
          ? [{
            id: "pty-orphan",
            sessionId: "pty-orphan",
            terminalId: "pty-orphan",
            cwd: "/repo",
            alive: true,
            viewerCount: 0,
            bufferBytes: 10,
            threadId: "t1",
          }]
          : [],
      }),
      "plugin.terminal.closeIfUnwatched": (input) => {
        const request = input as { sessionId?: string; terminalId?: string };
        const sessionId = String(request.sessionId ?? request.terminalId ?? "");
        if (failClose) {
          return { sessionId, detached: false, viewers: [], viewerCount: 0, closed: false, outcome: "close-failed", error: "PTY busy" };
        }
        return { sessionId, detached: false, viewers: [], viewerCount: 0, closed: true, outcome: "closed" };
      },
      "terminal.close": () => { throw new Error("shared PTY must not raw-close"); },
    });
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    const closeT1 = () => wrapper
      .get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]')
      .trigger("click");
    await closeT1();
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(1);
    const toast = document.body.querySelector<HTMLElement>('[data-test="global-toast"]');
    expect(toast).not.toBeNull();
    expect(toast!.textContent).toContain("PTY busy");
    const retry = toast!.querySelector<HTMLButtonElement>('[data-test="global-toast-action"]');
    expect(retry).not.toBeNull();
    expect(fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(1);

    failClose = false;
    retry!.click();
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.terminal.closeIfUnwatched")).toHaveLength(2);
    expect(fake.calls.some((call) => call.name === "terminal.close")).toBe(false);
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(1);

    await closeT1();
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
  });

  it("closes a shared PTY when an explicit window close races its in-flight attach", async () => {
    const server = createSharedTerminalServer();
    const { store } = setup(server.handlers);
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await openTerminal(wrapper);
    for (let index = 0; index < 20 && server.attachCalls.length === 0; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(1);
    const pending = server.attachCalls[0]!;
    expect(server.alive.has(pending.sessionId)).toBe(true);
    expect([...server.viewerSet(pending.sessionId)]).toEqual([pending.viewerId]);

    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);

    pending.response.resolve(deferredAttachPayload(pending));
    await flushPromises();
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(server.rawCloseCalls).toHaveLength(0);
    expect(server.alive.has(pending.sessionId)).toBe(false);
  });

  it("keeps the reopened terminal alive when an old shared PTY attach response arrives late", async () => {
    const server = createSharedTerminalServer();
    const { store } = setup(server.handlers);
    const wrapper = mount(ThreadTerminal, {
      props: { store, scope: { instanceId: "i1", threadId: "t1" }, active: true },
    });
    onTestFinished(() => wrapper.unmount());
    for (let index = 0; index < 20 && server.attachCalls.length === 0; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(1);
    const first = server.attachCalls[0]!;

    await wrapper.setProps({ active: false });
    await flushPromises();
    await wrapper.setProps({ active: true });
    for (let index = 0; index < 20 && server.attachCalls.length < 2; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(2);
    const reopened = server.attachCalls[1]!;
    reopened.response.resolve(deferredAttachPayload(reopened));
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal-status"]').exists()).toBe(false);

    first.response.resolve(deferredAttachPayload(first));
    await flushPromises();
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(server.rawCloseCalls).toHaveLength(0);
    expect(server.alive.has(reopened.sessionId)).toBe(true);
    expect([...server.viewerSet(reopened.sessionId)]).toEqual([reopened.viewerId]);
    expect(wrapper.find('[data-test="thread-terminal-status"]').exists()).toBe(false);
  });


  it("releases an existing shared PTY viewer on explicit close while attach is still in flight", async () => {
    const server = createSharedTerminalServer({ existing: "term-existing" });
    const { store } = setup(server.handlers);
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await openTerminal(wrapper);
    for (let index = 0; index < 20 && server.attachCalls.length === 0; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(1);
    const pending = server.attachCalls[0]!;
    expect(server.alive.has("term-existing")).toBe(true);
    expect([...server.viewerSet("term-existing")]).toEqual([pending.viewerId]);

    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
    expect(server.closeCalls).toContainEqual(expect.objectContaining({
      instanceId: "i1",
      sessionId: "term-existing",
      viewerId: pending.viewerId,
    }));
    expect(server.alive.has("term-existing")).toBe(false);

    pending.response.resolve(deferredAttachPayload(pending));
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(server.alive.has("term-existing")).toBe(false);
    expect(server.rawCloseCalls).toHaveLength(0);
  });

  it("releases only this viewer and preserves another client's control when closing an existing shared PTY mid-attach", async () => {
    const server = createSharedTerminalServer({ existing: "term-existing", otherViewer: "viewer-other" });
    const { store } = setup(server.handlers);
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await openTerminal(wrapper);
    for (let index = 0; index < 20 && server.attachCalls.length === 0; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(1);
    const pending = server.attachCalls[0]!;
    expect([...server.viewerSet("term-existing")].sort()).toEqual(["viewer-other", pending.viewerId].sort());

    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(server.closeCalls).toContainEqual(expect.objectContaining({
      instanceId: "i1",
      sessionId: "term-existing",
      viewerId: pending.viewerId,
    }));
    expect(server.alive.has("term-existing")).toBe(true);
    expect([...server.viewerSet("term-existing")]).toEqual(["viewer-other"]);

    pending.response.resolve(deferredAttachPayload(pending));
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(server.alive.has("term-existing")).toBe(true);
    expect([...server.viewerSet("term-existing")]).toEqual(["viewer-other"]);
    expect(server.rawCloseCalls).toHaveLength(0);
    expect(server.takeoverCalls).toHaveLength(0);
  });

  it("releases the old shared PTY viewer on explicit close before a quick reopen attaches, without stealing the other client", async () => {
    const server = createSharedTerminalServer({ existing: "term-existing", otherViewer: "viewer-other" });
    const { store } = setup(server.handlers);
    const wrapper = mount(ThreadTerminal, {
      props: { store, scope: { instanceId: "i1", threadId: "t1" }, active: true },
    });
    onTestFinished(() => wrapper.unmount());
    for (let index = 0; index < 20 && server.attachCalls.length === 0; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(1);
    const first = server.attachCalls[0]!;
    expect([...server.viewerSet("term-existing")].sort()).toEqual(["viewer-other", first.viewerId].sort());

    const vm = wrapper.vm as unknown as { terminate: () => Promise<Record<string, unknown>> };
    const closed = await vm.terminate();
    await flushPromises();
    expect(closed).toMatchObject({ ok: true, outcome: "still-watched", closed: false });
    expect(server.closeCalls).toContainEqual(expect.objectContaining({
      instanceId: "i1",
      sessionId: "term-existing",
      viewerId: first.viewerId,
    }));
    expect([...server.viewerSet("term-existing")]).toEqual(["viewer-other"]);
    expect(server.alive.has("term-existing")).toBe(true);
    wrapper.unmount();

    const reopened = mount(ThreadTerminal, {
      props: { store, scope: { instanceId: "i1", threadId: "t1" }, active: true },
    });
    onTestFinished(() => reopened.unmount());
    for (let index = 0; index < 20 && server.attachCalls.length < 2; index += 1) await flushPromises();
    expect(server.attachCalls).toHaveLength(2);
    const second = server.attachCalls[1]!;
    expect(second.viewerId).not.toBe(first.viewerId);
    expect([...server.viewerSet("term-existing")].sort()).toEqual(["viewer-other", second.viewerId].sort());

    first.response.resolve(deferredAttachPayload(first));
    await flushPromises();
    await flushPromises();
    expect([...server.viewerSet("term-existing")].sort()).toEqual(["viewer-other", second.viewerId].sort());
    expect(server.alive.has("term-existing")).toBe(true);
    expect(server.takeoverCalls).toHaveLength(0);
    expect(server.rawCloseCalls).toHaveLength(0);
  });

  it("does not steal focus from the composer when middle-click closing a background window", async () => {
    const { store } = setup();
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await openRow(wrapper, "t2");
    await openRow(wrapper, "t1");
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    const background = wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t2"]').element;
    background.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="workbench-window-tab"]').attributes("data-scope-key")).toBe("i1:t1");
    expect(document.activeElement).toBe(input);
    input.remove();
  });


  it("confirms every dirty file across close-others targets in one scope and restores focus on cancel", async () => {
    const { fake, store } = setup();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const confirmWrapper = mount(ConfirmDialog, { attachTo: document.body });
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }], attachTo: host });
    onTestFinished(() => {
      wrapper.unmount();
      confirmWrapper.unmount();
      host.remove();
    });
    await openRow(wrapper, "t2");
    await openRow(wrapper, "t3");
    await openRow(wrapper, "t1");

    openCenterFile("i1::t1", "keep.ts");
    setCenterTabDirty("i1::t1", "file:keep.ts", true);
    setCenterDraft("i1::t1", "file:keep.ts", "keep draft");
    saveFilesPanelState("local", "i1:t1", filesSnapshot("w1"));

    openCenterFile("i1::t2", "src/shared.ts");
    setCenterTabDirty("i1::t2", "file:src/shared.ts", true);
    setCenterDraft("i1::t2", "file:src/shared.ts", "draft review");
    saveFilesPanelState("local", "i1:t2", filesSnapshot("w1"));

    openCenterFile("i1::t3", "src/shared.ts");
    setCenterTabDirty("i1::t3", "file:src/shared.ts", true);
    setCenterDraft("i1::t3", "file:src/shared.ts", "draft ops shared");
    openCenterFile("i1::t3", "lib/other.ts");
    setCenterTabDirty("i1::t3", "file:lib/other.ts", true);
    setCenterDraft("i1::t3", "file:lib/other.ts", "draft ops other");
    saveFilesPanelState("local", "i1:t3", filesSnapshot("w1"));
    saveGitChangesPanelState("local", "i1:t3", gitSnapshot("w1"));

    const triggerTab = wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]');
    await triggerTab.trigger("contextmenu", { clientX: 24, clientY: 24 });
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="workbench-window-menu-close-others"]').trigger("click");
    await flushPromises();
    await nextTick();

    const dialog = document.body.querySelector<HTMLElement>('[data-test="confirm-dialog"]');
    expect(dialog).not.toBeNull();
    const message = dialog!.querySelector<HTMLElement>(".confirm-message")?.textContent ?? "";
    expect(message).toContain("3");
    expect((message.match(/src\/shared\.ts/g) ?? []).length).toBe(2);
    expect(message).toContain("lib/other.ts");
    expect(message).toContain("Review");
    expect(message).toContain("Ops");
    expect(message).not.toContain("keep.ts");

    settleConfirm(false);
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(3);
    expect(document.activeElement).toBe(
      wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] .window-tab-main').element,
    );
    expect(centerDraftFor("i1::t2", "file:src/shared.ts")).toBe("draft review");
    expect(centerDraftFor("i1::t3", "file:src/shared.ts")).toBe("draft ops shared");
    expect(centerDraftFor("i1::t3", "file:lib/other.ts")).toBe("draft ops other");
    expect(centerDraftFor("i1::t1", "file:keep.ts")).toBe("keep draft");
    expect(loadFilesPanelState("local", "i1:t2")).toBeDefined();
    expect(loadFilesPanelState("local", "i1:t3")).toBeDefined();
    expect(fake.calls.some((call) => call.name === "plugin.terminal.closeIfUnwatched")).toBe(false);
    expect(fake.calls.some((call) => call.name === "terminal.close")).toBe(false);

    await triggerTab.trigger("contextmenu", { clientX: 24, clientY: 24 });
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="workbench-window-menu-close-others"]').trigger("click");
    await flushPromises();
    await nextTick();
    settleConfirm(true);
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]').map((tab) => tab.attributes("data-scope-key"))).toEqual(["i1:t1"]);
    expect(centerDraftFor("i1::t1", "file:keep.ts")).toBe("keep draft");
    expect(centerTabsFor("i1::t1").some((tab) => tab.id === "file:keep.ts")).toBe(true);
    expect(loadFilesPanelState("local", "i1:t1")).toBeDefined();
    expect(centerDraftFor("i1::t2", "file:src/shared.ts")).toBeUndefined();
    expect(centerDraftFor("i1::t3", "file:lib/other.ts")).toBeUndefined();
    expect(centerTabsFor("i1::t2")).toHaveLength(0);
    expect(centerTabsFor("i1::t3")).toHaveLength(0);
    expect(loadFilesPanelState("local", "i1:t2")).toBeUndefined();
    expect(loadFilesPanelState("local", "i1:t3")).toBeUndefined();
  });

  it("confirms all dirty files for close-all across windows, and keeps them when cancelled", async () => {
    const { store } = setup();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const confirmWrapper = mount(ConfirmDialog, { attachTo: document.body });
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }], attachTo: host });
    onTestFinished(() => {
      wrapper.unmount();
      confirmWrapper.unmount();
      host.remove();
    });
    await openRow(wrapper, "t2");
    await openRow(wrapper, "t1");
    openCenterFile("i1::t1", "src/first.ts");
    setCenterTabDirty("i1::t1", "file:src/first.ts", true);
    setCenterDraft("i1::t1", "file:src/first.ts", "first draft");
    openCenterFile("i1::t2", "src/second.ts");
    setCenterTabDirty("i1::t2", "file:src/second.ts", true);
    setCenterDraft("i1::t2", "file:src/second.ts", "second draft");

    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]').trigger("contextmenu", { clientX: 24, clientY: 24 });
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="workbench-window-menu-close-all"]').trigger("click");
    await flushPromises();
    await nextTick();
    const dialog = document.body.querySelector<HTMLElement>('[data-test="confirm-dialog"]');
    expect(dialog).not.toBeNull();
    const message = dialog!.querySelector<HTMLElement>(".confirm-message")?.textContent ?? "";
    expect(message).toContain("2");
    expect(message).toContain("src/first.ts");
    expect(message).toContain("src/second.ts");
    expect(message).toContain("Ship");
    expect(message).toContain("Review");

    settleConfirm(false);
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(2);
    expect(document.activeElement).toBe(
      wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] .window-tab-main').element,
    );
    expect(centerDraftFor("i1::t1", "file:src/first.ts")).toBe("first draft");
    expect(centerDraftFor("i1::t2", "file:src/second.ts")).toBe("second draft");

    await wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]').trigger("contextmenu", { clientX: 24, clientY: 24 });
    await flushPromises();
    await nextTick();
    await wrapper.get('[data-test="workbench-window-menu-close-all"]').trigger("click");
    await flushPromises();
    await nextTick();
    settleConfirm(true);
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(0);
    expect(centerDraftFor("i1::t1", "file:src/first.ts")).toBeUndefined();
    expect(centerDraftFor("i1::t2", "file:src/second.ts")).toBeUndefined();
    expect(centerTabsFor("i1::t1")).toHaveLength(0);
    expect(centerTabsFor("i1::t2")).toHaveLength(0);
  });

  it("keeps desktop explicit split usable without tiling ordinary windows", async () => {
    const { store } = setup();
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }] });
    onTestFinished(() => wrapper.unmount());
    await wrapper.get('[data-test="thread-row-t2"] [data-test="thread-row-menu"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="thread-row-t2"] [data-test="thread-split"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="workbench-window-tab"]').map((tab) => tab.attributes("data-scope-key"))).toEqual(["i1:t1"]);
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"]').attributes("data-active")).toBe("true");
    const splits = rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "split-thread");
    expect(splits).toHaveLength(1);
    expect(splits[0]!.state).toMatchObject({ instanceId: "i1", threadId: "t2" });
    expect(wrapper.find('[data-test="right-sidebar-split-thread"]').exists()).toBe(true);
  });

  it("uses the dirty-confirm and terminal close path when closing an explicit mobile split pane", async () => {
    window.innerWidth = 390;
    const { fake, store } = setup();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const confirmWrapper = mount(ConfirmDialog, { attachTo: document.body });
    const wrapper = await mountShell(store, { attachTo: host });
    onTestFinished(() => {
      wrapper.unmount();
      confirmWrapper.unmount();
      host.remove();
    });
    const sidebar = wrapper.findComponent(ThreadSidebar);
    sidebar.vm.$emit("open", { scope: { instanceId: "i1", threadId: "t1" }, split: false });
    await flushPromises();
    sidebar.vm.$emit("open", { scope: { instanceId: "i1", threadId: "t2" }, split: true });
    await flushPromises();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(2);
    expect(wrapper.get('[data-test="workbench-pane-1"]').text()).toContain("t2");
    await wrapper.get('[data-test="workbench-pane-0"]').trigger("click");
    await flushPromises();

    openCenterFile("i1::t2", "src/mobile.ts");
    setCenterTabDirty("i1::t2", "file:src/mobile.ts", true);
    setCenterDraft("i1::t2", "file:src/mobile.ts", "mobile draft");
    saveFilesPanelState("local", "i1:t2", filesSnapshot("w1"));

    const closePane = wrapper.get('[data-test="workbench-pane-close-1"]');
    await closePane.trigger("click");
    await flushPromises();
    await nextTick();
    const dialog = document.body.querySelector<HTMLElement>('[data-test="confirm-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector<HTMLElement>(".confirm-message")?.textContent).toContain("mobile.ts");
    settleConfirm(false);
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(2);
    expect(centerDraftFor("i1::t2", "file:src/mobile.ts")).toBe("mobile draft");
    expect(loadFilesPanelState("local", "i1:t2")).toBeDefined();
    expect(fake.calls.some((call) => call.name === "plugin.terminal.closeIfUnwatched")).toBe(false);

    await closePane.trigger("click");
    await flushPromises();
    await nextTick();
    settleConfirm(true);
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.get(".workbench-pane").text()).toContain("t1");
    expect(centerDraftFor("i1::t2", "file:src/mobile.ts")).toBeUndefined();
    expect(centerTabsFor("i1::t2")).toHaveLength(0);
    expect(loadFilesPanelState("local", "i1:t2")).toBeUndefined();
  });

  it("keeps focus on the tab close control when discarding is cancelled", async () => {
    const { store } = setup();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const confirmWrapper = mount(ConfirmDialog, { attachTo: document.body });
    const wrapper = await mountShell(store, { initialPanes: [{ instanceId: "i1", threadId: "t1" }], attachTo: host });
    onTestFinished(() => {
      wrapper.unmount();
      confirmWrapper.unmount();
      host.remove();
    });
    openCenterFile("i1::t1", "src/a.ts");
    setCenterTabDirty("i1::t1", "file:src/a.ts", true);
    const close = wrapper.get('[data-test="workbench-window-tab"][data-scope-key="i1:t1"] [data-test="workbench-window-tab-close"]');
    (close.element as HTMLElement).focus();
    expect(document.activeElement).toBe(close.element);

    await close.trigger("click");
    await flushPromises();
    await nextTick();
    expect(document.body.querySelector('[data-test="confirm-dialog"]')).not.toBeNull();

    settleConfirm(false);
    await flushPromises();
    await nextTick();
    expect(document.activeElement).toBe(close.element);
    expect(wrapper.findAll('[data-test="workbench-window-tab"]')).toHaveLength(1);
    expect(centerTabsFor("i1::t1").some((tab) => tab.id === "file:src/a.ts")).toBe(true);
  });
});
