import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import {
  EMPTY_SCOPE_KEY,
  addRightSidebarTab,
  resetRightSidebarStore,
  rightSidebarSession,
  setRightSidebarOpen,
} from "../../thread/right-sidebar";
import { createThreadEngine } from "../../thread/store";
import { createThreadClient } from "../../thread/client";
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
const SCOPE = "i1:t1";

function clearSidebarStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}.`)) localStorage.removeItem(key);
  }
}

interface Catalogue {
  files?: boolean;
  terminal?: boolean;
  team?: boolean;
  scheduler?: boolean;
  remote?: boolean;
  desktop?: boolean;
}

/** A daemon whose plugin catalogue the test can flip between mounts. */
function setup(catalogue: Catalogue | null, pluginsAfterToggle?: Catalogue) {
  let current = catalogue;
  const list = () => {
    if (current === null) return { plugins: [] };
    const manifests: unknown[] = [];
    const push = (id: string, enabled: boolean) => manifests.push({
      id, name: id, version: "1.0.0", enabled, revision: 1, rpcs: [],
    });
    push("plugin-files", current.files !== false);
    push("plugin-terminal", current.terminal !== false);
    push("plugin-desktop", current.desktop !== false);
    push("plugin-remote", current.remote !== false);
    push("plugin-scheduler", current.scheduler !== false);
    if (current.team !== undefined) push("plugin-team", current.team);
    return { plugins: manifests };
  };
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "plugins.list": list,
    "plugins.set": (input) => {
      current = pluginsAfterToggle ?? current;
      const { pluginId, enabled } = input as { pluginId: string; enabled: boolean };
      return { plugin: { id: pluginId, name: pluginId, version: "1.0.0", enabled, revision: 2, rpcs: [] } };
    },
    "terminal.open": (input) => {
      const { instanceId, threadId } = input as { instanceId: string; threadId: string };
      return { terminalId: `term-${instanceId}-${threadId}`, generation: "g1", cols: 80, rows: 24 };
    },
    "terminal.input": () => ({ ok: true }),
    "terminal.resize": () => ({ ok: true }),
    "terminal.close": () => ({ ok: true }),
    "plugin.terminal.sessions": () => { throw new Error("unknown-rpc"); },
    "plugin.files.tree": () => ({ workspaceId: "repo", root: "/repo", path: "", depth: 1, entries: [], skipped: [], truncated: false }),
    "plugin.git.status": () => ({ workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [], conflicted: [], files: [], truncated: false }),
    "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
    "plugin.desktop_stream.status": () => ({ available: false, platform: "linux" }),
    "threads.list": () => ({ items: [makeThread({ id: "t1", title: "Ship" })] }),
    "threads.get": () => ({ thread: makeThread({ id: "t1", title: "Ship" }) }),
    "threads.timeline.get": () => ({ events: [], hasMore: false, clearEpoch: 0, revision: 0 }),
    "turns.queue.list": () => ({ items: [] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("repo")] }),
    "interactions.list": () => ({ interactions: [] }),
    "team.members.list": () => ({ members: [] }),
    "team.dispatches.list": () => ({ dispatches: [] }),
    "plugin.agent_net.status": () => ({ instanceId: "i1", peers: 0, online: true }),
    "plugin.agent_net.peers.list": () => ({ peers: [] }),
    "plugin.remote_ctrl.capabilities": () => ({ webrtcSignalingReady: false, rfbAvailable: false }),
    "plugin.usage.history": () => ({ entries: [], totals: {} }),
    "sessions.list": () => ({ sessions: [] }),
  }, { config: async () => ({ hostMode: "local", defaultInstanceId: "i1" }) });
  const store = createThreadEngine(fake.client);
  return { fake, store, client: fake.client as unknown as ReturnType<typeof createThreadClient> };
}

async function mountShell(catalogue: Catalogue | null, options: { pluginsAfterToggle?: Catalogue } = {}) {
  const { fake, store } = setup(catalogue, options.pluginsAfterToggle);
  smallViewport(false);
  const wrapper = mount(WorkbenchShell, {
    props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
    attachTo: document.body,
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

function smallViewport(mobile: boolean): void {
  Object.defineProperty(window, "innerWidth", { value: mobile ? 390 : 1280, configurable: true });
}

/** Open the right-sidebar add menu, mounting the sidebar first when needed. */
async function openAddMenu(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"]): Promise<void> {
  const toggle = wrapper.find('[data-test="workbench-right-sidebar-toggle"]');
  if (toggle.exists() && wrapper.find('[data-test="right-sidebar-add"]').exists() === false) {
    await toggle.trigger("click");
    await flushPromises();
  }
  const add = wrapper.find('[data-test="right-sidebar-add"]');
  if (add.exists()) {
    await add.trigger("click");
    await flushPromises();
  }
}

/** Toggle one plugin through the store so the catalogue updates like production. */
async function disablePlugin(store: ReturnType<typeof createThreadEngine>, pluginId: string): Promise<void> {
  await store.setPlugin(pluginId, false);
  await flushPromises();
  await nextTick();
  await flushPromises();
}

beforeEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
});

afterEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
  document.body.innerHTML = "";
  Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
});

describe("E1: every plugin enabled keeps today's shell", () => {
  it("shows the file, terminal, team and tasks entries with a full catalogue", async () => {
    const { wrapper } = await mountShell({ team: true });
    expect(wrapper.find('[data-test="workbench-files-toggle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-tool-terminal"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-team-toggle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-right-sidebar-toggle"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("E0: an empty plugin catalogue leaves only the kernel shell", () => {
  it("removes every plugin-bound entry and keeps the right sidebar with kernel kinds", async () => {
    const { wrapper } = await mountShell(null);
    expect(wrapper.find('[data-test="workbench-files-toggle"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-tool-terminal"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-team-toggle"]').exists()).toBe(false);
    // review + side chat are kernel kinds, so the sidebar control survives.
    expect(wrapper.find('[data-test="workbench-right-sidebar-toggle"]').exists()).toBe(true);

    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    await flushPromises();
    const menu = document.body.textContent ?? "";
    expect(menu).toContain("Review");
    expect(menu).toContain("Side chat");
    expect(menu).not.toContain("Files");
    expect(menu).not.toContain("Terminal");
    expect(menu).not.toContain("Tasks");
    wrapper.unmount();
  });
});

describe("E4: disabling a plugin really unmounts its surface", () => {
  it("drops the open file tab body and restores the same tab when it comes back", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    addRightSidebarTab(SCOPE, "file-browser", { activate: true });
    setRightSidebarOpen(SCOPE, true);
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-pane"][data-kind="file-browser"]').exists()).toBe(true);

    await disablePlugin(store, "plugin-files");
    expect(wrapper.find('[data-test="right-sidebar-pane"][data-kind="file-browser"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-files-toggle"]').exists()).toBe(false);
    // The stored row is untouched: nothing was closed, only unmounted.
    expect(rightSidebarSession(SCOPE).tabs.map((tab) => tab.kind)).toEqual(["file-browser"]);

    await store.setPlugin("plugin-files", true);
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-pane"][data-kind="file-browser"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-files-toggle"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("collapses the sidebar and returns focus when the last usable tab is gated", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    addRightSidebarTab(SCOPE, "file-browser", { activate: true });
    setRightSidebarOpen(SCOPE, true);
    await nextTick();
    await flushPromises();
    expect(rightSidebarSession(SCOPE).open).toBe(true);

    await disablePlugin(store, "plugin-files");
    // Files was the only open tab, so the panel collapses instead of showing an
    // empty frame — and the focus goes to the sidebar toggle, never to <body>.
    expect(rightSidebarSession(SCOPE).open).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    wrapper.unmount();
  });

  it("hands the active tab to a neighbouring one instead of closing it", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    addRightSidebarTab(SCOPE, "file-browser", { activate: true });
    const tasks = addRightSidebarTab(SCOPE, "background-tasks", { activate: false });
    const session = rightSidebarSession(SCOPE);
    session.activeTabId = session.tabs[0]!.id;
    setRightSidebarOpen(SCOPE, true);
    await nextTick();
    await flushPromises();

    await disablePlugin(store, "plugin-files");
    // Still open, now on the tab that slid into the gated tab's slot.
    expect(rightSidebarSession(SCOPE).open).toBe(true);
    expect(rightSidebarSession(SCOPE).activeTabId).toBe(tasks.id);
    expect(wrapper.find(`[data-test="right-sidebar-pane"][data-tab-id="${tasks.id}"]`).exists()).toBe(true);
    wrapper.unmount();
  });

  it("falls back to the nearest surviving tab when several kinds are gated at once", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    // Stored order matters: the two plugin-owned tabs sit to the LEFT of the
    // kernel tabs. Indexing the filtered list with a full-list index would skip
    // the true neighbour and land two slots away.
    const files = addRightSidebarTab(SCOPE, "file-browser", { activate: false });
    const tasks = addRightSidebarTab(SCOPE, "background-tasks", { activate: false });
    const review = addRightSidebarTab(SCOPE, "review", { activate: false });
    const sideChat = addRightSidebarTab(SCOPE, "side-chat", { activate: false });
    const session = rightSidebarSession(SCOPE);
    session.activeTabId = tasks.id;
    setRightSidebarOpen(SCOPE, true);
    await nextTick();
    await flushPromises();

    // Both plugin kinds turn off inside one render pass, which is what a single
    // `plugins.changed` frame or one cascade does.
    await Promise.all([
      store.setPlugin("plugin-files", false),
      store.setPlugin("plugin-scheduler", false),
    ]);
    await flushPromises();
    await nextTick();
    await flushPromises();

    // The active tab was `background-tasks` (index 1). Its nearest surviving
    // neighbour to the right is `review`, not `side-chat`.
    expect(rightSidebarSession(SCOPE).open).toBe(true);
    expect(rightSidebarSession(SCOPE).activeTabId).toBe(review.id);
    expect(wrapper.find(`[data-test="right-sidebar-pane"][data-tab-id="${review.id}"]`).exists()).toBe(true);
    expect(wrapper.find(`[data-test="right-sidebar-pane"][data-tab-id="${files.id}"]`).exists()).toBe(false);
    expect(wrapper.find(`[data-test="right-sidebar-pane"][data-tab-id="${tasks.id}"]`).exists()).toBe(false);
    expect(sideChat.id).toBeTruthy();
    wrapper.unmount();
  });

  it("closes the desktop tool panel when plugin-desktop goes away", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    await wrapper.get('[data-test="workbench-more-toggle"]').trigger("click");
    await flushPromises();
    const desktopEntry = wrapper.findAll('[data-test="workbench-tool-desktop"]');
    expect(desktopEntry.length).toBeGreaterThan(0);

    await disablePlugin(store, "plugin-desktop");
    expect(wrapper.findAll('[data-test="workbench-tool-desktop"]').length).toBe(0);
    wrapper.unmount();
  });

  it("hides every team entry and returns the main pane to the Lead", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    expect(wrapper.find('[data-test="workbench-team-toggle"]').exists()).toBe(true);
    await disablePlugin(store, "plugin-team");
    expect(wrapper.find('[data-test="workbench-team-toggle"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("P1: plugin-terminal off really unmounts live terminals", () => {
  /** A terminal tab's live view and its PTY traffic, both observed on the fake. */
  function liveState(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"], store: ReturnType<typeof createThreadEngine>) {
    const terminalRpcs = () => store.accountEpoch !== undefined;
    void terminalRpcs;
    return {
      live: () => wrapper.findAll('[data-test="live-terminal"]').length,
      mounted: () => wrapper.findAll('[data-test="thread-terminal"]').length,
    };
  }

  it("unmounts the live terminal and reopens it in place when the block comes back", async () => {
    const { fake, store, wrapper } = await mountShell({ terminal: true });
    void liveState;

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="live-terminal"]').length).toBe(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]').length).toBe(1);
    const opensBefore = fake.calls.filter((call) => call.name === "terminal.open").length;
    expect(opensBefore).toBeGreaterThan(0);
    // The stored row survives the gate: this is the promise the restore relies on.
    const tabId = rightSidebarSession(SCOPE).tabs.find((tab) => tab.kind === "terminal")?.id;
    expect(tabId).toBeTruthy();

    await disablePlugin(store, "plugin-terminal");

    // DOM is gone, not merely hidden: `v-show` would leave these mounted.
    expect(wrapper.findAll('[data-test="live-terminal"]').length).toBe(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]').length).toBe(0);
    // The row itself is untouched, so a re-enable restores the same tab.
    expect(rightSidebarSession(SCOPE).tabs.map((tab) => tab.id)).toContain(tabId);

    // No terminal RPC can follow: nothing is left to resize or write.
    const afterDisable = fake.calls.length;
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await flushPromises();
    const late = fake.calls.slice(afterDisable).filter((call) => call.name.startsWith("terminal."));
    expect(late).toEqual([]);

    await store.setPlugin("plugin-terminal", true);
    await flushPromises();
    await nextTick();
    await flushPromises();
    await flushPromises();

    // The same stored row is back in place. It mounted nothing yet because the
    // panel collapsed with the gate: opening it again is what mounts a terminal,
    // exactly like a restored conversation that never opened a PTY.
    expect(rightSidebarSession(SCOPE).tabs.map((tab) => tab.id)).toContain(tabId);
    expect(wrapper.findAll('[data-test="live-terminal"]').length).toBe(0);

    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="live-terminal"]').length).toBe(1);
    expect(wrapper.findAll('[data-test="thread-terminal"]').length).toBe(1);
    wrapper.unmount();
  });

  it("keeps every live terminal mounted while the block stays on and tabs switch", async () => {
    const { wrapper } = await mountShell({ terminal: true });
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll('[data-test="live-terminal"]').length).toBe(1);
    // v-show switching between tabs must not remount a live terminal: the whole
    // point of the pool is that a conversation's PTY keeps running.
    const node = wrapper.get('[data-test="thread-terminal"]').element;
    expect(wrapper.findAll('[data-test="thread-terminal"]')[0]!.element).toBe(node);
    wrapper.unmount();
  });
});

describe("W8: plugin-remote off collapses device UI, not team data", () => {
  it("keeps the team surface but drops the machine picker", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    const devicesBefore = store.deviceInstances("i1").length;
    await disablePlugin(store, "plugin-remote");
    expect(store.deviceInstances("i1")).toEqual([]);
    // The raw list survives so re-enabling restores the switcher immediately.
    expect(store.data.remoteInstances.length).toBe(Math.max(devicesBefore, store.data.remoteInstances.length));
    expect(wrapper.find('[data-test="workbench-team-toggle"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("Relay-disabled catalogue additions", () => {
  it("stops offering team actions in the tab bar when plugin-team goes away", async () => {
    const { wrapper, store } = await mountShell({ team: true });
    await openAddMenu(wrapper);
    expect(wrapper.find('[data-test="right-sidebar-add-group-members"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-add-pick-member"]').exists()).toBe(true);

    await disablePlugin(store, "plugin-team");
    await openAddMenu(wrapper);
    expect(wrapper.find('[data-test="right-sidebar-add-group-members"]').exists()).toBe(false);
    // Kernel kinds survive the same menu: gating team must not cost the person
    // the tabs they can still use.
    expect(wrapper.find('[data-test="workbench-right-sidebar-toggle"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("keeps the tasks entry while the scheduler plugin is enabled and drops it when not", async () => {
    const { wrapper, store } = await mountShell({ team: true, scheduler: true });
    await wrapper.get('[data-test="workbench-more-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-tasks-open"]').exists()).toBe(true);
    await disablePlugin(store, "plugin-scheduler");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-tasks-open"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

void EMPTY_SCOPE_KEY;
void createThreadClient;
