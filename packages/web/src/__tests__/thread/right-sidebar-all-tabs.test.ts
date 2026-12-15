import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ReviewTabBody from "../../thread/right-sidebar/tabs/ReviewTabBody.vue";
import BackgroundTasksTabBody from "../../thread/right-sidebar/tabs/BackgroundTasksTabBody.vue";
import SideChatTabBody from "../../thread/right-sidebar/tabs/SideChatTabBody.vue";
import CollabTabBody from "../../thread/right-sidebar/tabs/CollabTabBody.vue";
import SplitThreadTabBody from "../../thread/right-sidebar/tabs/SplitThreadTabBody.vue";
import { listTabKinds, resetRightSidebarStore, rightSidebarSession } from "../../thread/right-sidebar";
import { createThreadEngine } from "../../thread/store";
import { clearAllCenterTabs, centerTabsFor } from "../../lib/center-tabs";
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
const ALL_KINDS = ["file-browser", "review", "terminal", "background-tasks", "side-chat", "collab", "team", "split-thread"];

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
    "threads.list": () => ({
      items: [
        makeThread({ id: "t1", title: "Ship" }),
        makeThread({ id: "t2", title: "Review" }),
        makeThread({ id: "t3", title: "Backlog" }),
        makeThread({ id: "r1", title: "Remote", executionInstanceId: "i1" }),
      ],
    }),
    "threads.get": (input) => {
      const { threadId } = input as { threadId: string };
      return { thread: makeThread({ id: threadId, title: `Thread ${threadId}` }) };
    },
    "threads.timeline": () => ({ events: [], hasMore: false }),
    "interactions.list": () => ({ interactions: [] }),
    "plugin.collab.list": () => ({ envelopes: [] }),
    "plugin.team.goal.list": () => ({ goals: [] }),
    "plugin.team.goal.get": () => ({ goal: null }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({
      plugins: [
        { id: "plugin-files-explorer", name: "Files", version: "1.0.0", enabled: true, revision: 1, rpcs: [] },
        { id: "plugin-team-mode", name: "Team", version: "1.0.0", enabled: true, revision: 1, rpcs: [] },
      ],
    }),
    "plugin.files.tree": () => ({ workspaceId: "repo", root: "/repo", path: "", depth: 1, entries: [], skipped: [], truncated: false }),
    "files.read": (input) => ({ path: (input as { path: string }).path, content: "# hi\n", revision: 4 }),
    "plugin.git.status": () => ({
      workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0,
      staged: [], unstaged: ["changed.ts"], untracked: [], conflicted: [],
      files: [{ path: "changed.ts", index: " ", worktree: "M", conflicted: false }],
      truncated: false,
    }),
    "plugin.git.diff": () => ({ diff: "@@ -1 +1 @@\n-a\n+b\n", path: "changed.ts", staged: false, truncated: false }),
    "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
    "plugin.desktop_stream.status": () => ({ available: false, platform: "linux" }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountShell(options: { attachTo?: HTMLElement; panes?: Array<{ instanceId: string; threadId: string }> } = {}) {
  const { fake, store } = setup();
  store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
  store.ensurePane({ instanceId: "i1", threadId: "t2" }).thread = makeThread({ id: "t2", title: "Review" });
  const wrapper = mount(WorkbenchShell, {
    props: { store, initialPanes: options.panes ?? [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
    attachTo: options.attachTo,
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

async function openPanel(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"]): Promise<void> {
  await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
  await flushPromises();
}

async function openCollabFromAddMenu(
  wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"],
): Promise<void> {
  if (!wrapper.find('[data-test="right-sidebar-add"]').exists()) {
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
  }
  await addViaMenu(wrapper, "collab");
}

async function splitFromSidebar(
  wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"],
  threadId: string,
): Promise<void> {
  const row = wrapper.get(`[data-test="thread-row-${threadId}"]`);
  await row.get('[data-test="thread-row-menu"]').trigger("click");
  await nextTick();
  await row.get('[data-test="thread-split"]').trigger("click");
  await flushPromises();
  await flushPromises();
}

/** Clicks the real header entry (··· menu → 协作中心 / Collaboration hub). */
async function openHeaderCollab(
  wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"],
): Promise<void> {
  await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
  await flushPromises();
  const item = document.querySelector<HTMLElement>('[data-test="thread-collab-open"]');
  expect(item).not.toBeNull();
  item!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await flushPromises();
  await flushPromises();
}

async function addViaMenu(
  wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"],
  kind: string,
): Promise<void> {
  await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
  await wrapper.get(`[data-test="right-sidebar-add-${kind}"]`).trigger("click");
  await flushPromises();
  await flushPromises();
}

beforeEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
  clearAllCenterTabs();
});

afterEach(() => {
  clearSidebarStorage();
  resetRightSidebarStore();
  clearAllCenterTabs();
  i18n.global.locale.value = "en";
  window.innerWidth = 1024;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("right sidebar all-tab wiring", () => {
  it("lists all seven kinds in the + menu and marks a singleton that is already open", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    for (const kind of ALL_KINDS) {
      expect(menu.find(`[data-test="right-sidebar-add-${kind}"]`).exists()).toBe(true);
    }
    expect(menu.text()).toContain("Files");
    expect(menu.text()).toContain("Review");
    expect(menu.text()).toContain("Terminal");
    expect(menu.text()).toContain("Tasks");
    expect(menu.text()).toContain("Side chat");
    expect(menu.text()).toContain("Collab");
    expect(menu.text()).toContain("Split thread");
    // Files is open (the toggle opened it), so its row says so; Review does not.
    const filesRow = menu.get('[data-test="right-sidebar-add-file-browser"]');
    expect(filesRow.text()).toContain("Open");
    expect(menu.get('[data-test="right-sidebar-add-review"]').text()).not.toContain("Open");
    wrapper.unmount();
  });

  it("carries Chinese labels for every kind", () => {
    const zh = new Map(listTabKinds().map((meta) => [meta.kind, meta.labelZh]));
    expect(zh.get("file-browser")).toBe("文件");
    expect(zh.get("review")).toBe("审查");
    expect(zh.get("terminal")).toBe("终端");
    expect(zh.get("background-tasks")).toBe("后台任务");
    expect(zh.get("side-chat")).toBe("侧边追问");
    expect(zh.get("collab")).toBe("协作");
    expect(zh.get("split-thread")).toBe("分栏会话");
  });

  it("mounts each of the five new tab bodies from the menu", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    const expected: Array<[string, string]> = [
      ["review", "right-sidebar-review"],
      ["background-tasks", "right-sidebar-background-tasks"],
      ["side-chat", "right-sidebar-side-chat"],
      ["collab", "right-sidebar-collab"],
      ["split-thread", "right-sidebar-split-thread"],
    ];
    for (const [kind, testId] of expected) {
      await addViaMenu(wrapper, kind);
      expect(wrapper.find(`[data-test="${testId}"]`).exists()).toBe(true);
    }
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]')).toHaveLength(6);
    wrapper.unmount();
  });

  it("keeps every opened body mounted while another tab is active", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await addViaMenu(wrapper, "review");
    await addViaMenu(wrapper, "collab");
    const reviewPane = wrapper.get('[data-test="right-sidebar-review"]').element as HTMLElement;
    const collabPane = wrapper.get('[data-test="right-sidebar-collab"]').element as HTMLElement;
    expect(reviewPane.closest(".rsb-pane")).toBeTruthy();

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-review"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-collab"]').exists()).toBe(true);
    const reviewWrapper = wrapper.get('[data-test="right-sidebar-review"]').element.parentElement as HTMLElement;
    expect(reviewWrapper.style.display).toBe("none");
    wrapper.unmount();
  });

  it("persists patchState and titleChange into the tab record", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await addViaMenu(wrapper, "split-thread");
    const body = wrapper.findComponent(SplitThreadTabBody);
    expect(body.exists()).toBe(true);
    body.vm.$emit("patchState", { instanceId: "i1", threadId: "r1" });
    body.vm.$emit("titleChange", "Remote split");
    await flushPromises();
    const tab = rightSidebarSession("i1:t1").tabs.find((candidate) => candidate.kind === "split-thread");
    expect(tab?.state).toMatchObject({ instanceId: "i1", threadId: "r1" });
    // The bound body owns the title once it loads the real conversation.
    expect(tab?.title).toBe("Thread r1");
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="split-thread"]').text()).toContain("Thread r1");
    wrapper.unmount();
  });

  it("opens the target conversation in the main area from a body's openScope", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await addViaMenu(wrapper, "background-tasks");
    const body = wrapper.findComponent(BackgroundTasksTabBody);
    body.vm.$emit("openScope", { instanceId: "i1", threadId: "t2" });
    await flushPromises();
    await flushPromises();
    const panes = wrapper.findAll(".workbench-pane");
    expect(panes).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toMatchObject({ instanceId: "i1", threadId: "t2" });
    wrapper.unmount();
  });

  it("opens a reviewed file and diff in the workbench centre instead of dropping the intent", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await addViaMenu(wrapper, "review");
    await wrapper.get('[data-test="right-sidebar-maximize"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar"]').classes()).toContain("is-maximized");

    const body = wrapper.findComponent(ReviewTabBody);
    body.vm.$emit("openFile", { path: "changed.ts", line: 3 });
    await flushPromises();
    await flushPromises();
    // The panel steps aside so the file the reader asked for is actually visible.
    expect(wrapper.get('[data-test="right-sidebar"]').classes()).not.toContain("is-maximized");
    expect(wrapper.find('[data-test="file-viewer"]').exists()).toBe(true);
    expect(centerTabsFor("i1::t1").some((tab) => tab.kind === "file" && tab.path === "changed.ts")).toBe(true);

    body.vm.$emit("openDiff", { path: "changed.ts", staged: false });
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('[data-test="file-viewer"]').exists()).toBe(true);
    expect(centerTabsFor("i1::t1").some((tab) => tab.kind === "diff" && tab.path === "changed.ts")).toBe(true);
    wrapper.unmount();
  });

  it("binds a split tab when the conversation pane asks to split", async () => {
    const { wrapper } = await mountShell();
    const pane = wrapper.findComponent(ThreadPane);
    expect(pane.exists()).toBe(true);
    pane.vm.$emit("split", { instanceId: "i1", threadId: "t2" });
    await flushPromises();
    await flushPromises();
    const session = rightSidebarSession("i1:t1");
    const tab = session.tabs.find((candidate) => candidate.kind === "split-thread");
    expect(tab).toBeTruthy();
    expect(tab?.state).toMatchObject({ instanceId: "i1", threadId: "t2" });
    expect(session.open).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-split-thread"]').exists()).toBe(true);
    // The centre keeps its own pane; splitting no longer squeezes a second one in.
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    wrapper.unmount();
  });

  it("reuses an existing split tab for the same conversation instead of stacking another", async () => {
    const { wrapper } = await mountShell();
    const pane = wrapper.findComponent(ThreadPane);
    pane.vm.$emit("split", { instanceId: "i1", threadId: "t2" });
    await flushPromises();
    pane.vm.$emit("split", { instanceId: "i1", threadId: "t2" });
    await flushPromises();
    const splits = rightSidebarSession("i1:t1").tabs.filter((candidate) => candidate.kind === "split-thread");
    expect(splits).toHaveLength(1);
    wrapper.unmount();
  });

  it("opens the sidebar row's split action as a bound split tab and keeps the conversation usable", async () => {
    const { wrapper } = await mountShell();
    await splitFromSidebar(wrapper, "t2");

    const session = rightSidebarSession("i1:t1");
    expect(session.open).toBe(true);
    const splits = session.tabs.filter((candidate) => candidate.kind === "split-thread");
    expect(splits).toHaveLength(1);
    expect(splits[0].state).toMatchObject({ instanceId: "i1", threadId: "t2" });

    // The main pane stays on the conversation the reader was in and still works.
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toMatchObject({ instanceId: "i1", threadId: "t1" });
    expect(wrapper.find('[data-test="workbench-pane-0"] [data-test="thread-composer"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-split-thread"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="split-thread"]').text()).toContain("Thread t2");
    wrapper.unmount();
  });

  it("reuses the split tab for the same conversation and lets a different one coexist", async () => {
    const { wrapper } = await mountShell();
    await splitFromSidebar(wrapper, "t2");
    await splitFromSidebar(wrapper, "t2");
    let splits = rightSidebarSession("i1:t1").tabs.filter((candidate) => candidate.kind === "split-thread");
    expect(splits).toHaveLength(1);
    expect(splits[0].state).toMatchObject({ instanceId: "i1", threadId: "t2" });

    await splitFromSidebar(wrapper, "t3");
    splits = rightSidebarSession("i1:t1").tabs.filter((candidate) => candidate.kind === "split-thread");
    expect(splits).toHaveLength(2);
    expect(splits.map((tab) => [tab.state.instanceId, tab.state.threadId])).toEqual([
      ["i1", "t2"],
      ["i1", "t3"],
    ]);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toMatchObject({ instanceId: "i1", threadId: "t1" });
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    wrapper.unmount();
  });

  it("opens the conversation's collab tab from the thread header instead of the standalone drawer", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await openHeaderCollab(wrapper);

    const session = rightSidebarSession("i1:t1");
    expect(session.open).toBe(true);
    expect(session.tabs.filter((tab) => tab.kind === "collab")).toHaveLength(1);
    expect(wrapper.find('[data-test="right-sidebar-collab"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-tab"][data-kind="collab"]').classes()).toContain("is-active");
    // The old drawer never opens alongside the tab.
    expect(document.querySelector('[data-test="collab-hub-drawer"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-hub-backdrop"]')).toBeNull();
    // The focus the header handed back stays on the visible trigger, never on an unmounted menu row.
    expect(document.activeElement?.getAttribute("data-test")).toBe("thread-more-toggle");
    wrapper.unmount();
  });

  it("keeps the collab draft when the tab is closed and reopened from the header", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await openHeaderCollab(wrapper);
    const textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "Only for Ada";
    await textarea.trigger("input");
    await flushPromises();

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "collab")).toBe(false);

    await openHeaderCollab(wrapper);
    expect(rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "collab")).toHaveLength(1);
    const again = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((again.element as HTMLTextAreaElement).value).toBe("Only for Ada");
    expect(document.querySelector('[data-test="collab-hub-drawer"]')).toBeNull();
    wrapper.unmount();
  });

  it("keeps one collab tab per conversation and never leaks a draft across conversations", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await openHeaderCollab(wrapper);
    const first = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (first.element as HTMLTextAreaElement).value = "t1 draft";
    await first.trigger("input");
    await flushPromises();

    // Asking twice focuses the same tab instead of stacking another.
    await openHeaderCollab(wrapper);
    expect(rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "collab")).toHaveLength(1);

    // Another conversation starts with its own, empty collab compose.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t2").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    await openHeaderCollab(wrapper);
    expect(rightSidebarSession("i1:t2").tabs.filter((tab) => tab.kind === "collab")).toHaveLength(1);
    const second = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((second.element as HTMLTextAreaElement).value).toBe("");

    // Coming back restores the first conversation's own draft.
    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    const back = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((back.element as HTMLTextAreaElement).value).toBe("t1 draft");
    wrapper.unmount();
  });

  it("relays the split tab's embedded pane: scheduled tasks, a nested split and delete release", async () => {
    const { wrapper } = await mountShell();
    await splitFromSidebar(wrapper, "t2");
    const firstBody = wrapper.findComponent(SplitThreadTabBody);
    expect(firstBody.exists()).toBe(true);
    const embedded = firstBody.findComponent(ThreadPane);
    expect(embedded.props("scope")).toMatchObject({ instanceId: "i1", threadId: "t2" });

    embedded.vm.$emit("open-scheduled");
    await flushPromises();
    expect(wrapper.find('[data-test="scheduled-tasks-panel"]').exists()).toBe(true);
    document.querySelector<HTMLElement>('[data-test="scheduled-tasks-close"]')?.click();
    await flushPromises();

    embedded.vm.$emit("split", { instanceId: "i1", threadId: "t3" });
    await flushPromises();
    await flushPromises();
    let splits = rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "split-thread");
    expect(splits.map((tab) => [tab.state.instanceId, tab.state.threadId])).toEqual([["i1", "t2"], ["i1", "t3"]]);

    // Deleting the conversation bound to the first split releases only that
    // split's binding: the other split keeps its own, the main pane is untouched.
    const firstId = splits[0]!.id;
    const t2Body = wrapper.findAllComponents(SplitThreadTabBody).find((candidate) => candidate.props("tabId") === firstId);
    expect(t2Body).toBeTruthy();
    t2Body!.findComponent(ThreadPane).vm.$emit("deleted", { instanceId: "i1", threadId: "t2" });
    await flushPromises();
    splits = rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "split-thread");
    expect(splits).toHaveLength(2);
    expect(splits.find((tab) => tab.id === firstId)!.state).toMatchObject({ instanceId: "", threadId: "" });
    expect(splits.find((tab) => tab.id !== firstId)!.state).toMatchObject({ instanceId: "i1", threadId: "t3" });
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toMatchObject({ instanceId: "i1", threadId: "t1" });
    wrapper.unmount();
  });

  it("opens the conversation chosen inside a split tab in the main pane", async () => {
    const { wrapper } = await mountShell();
    await splitFromSidebar(wrapper, "t2");
    const embedded = wrapper.findComponent(SplitThreadTabBody).findComponent(ThreadPane);
    embedded.vm.$emit("open", { instanceId: "i1", threadId: "t3" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.findAll(".workbench-pane")).toHaveLength(1);
    expect(wrapper.findComponent(ThreadPane).props("scope")).toMatchObject({ instanceId: "i1", threadId: "t3" });
    wrapper.unmount();
  });

  it("keeps collaboration inside a split tab bound to that split's own conversation", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await splitFromSidebar(wrapper, "t2");
    const split = wrapper.findComponent(SplitThreadTabBody);
    await split.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    const item = document.querySelector<HTMLElement>('[data-test="thread-collab-open"]');
    expect(item).not.toBeNull();
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    await flushPromises();

    // The embedded pane keeps its own drawer, scoped to the conversation it shows.
    expect(document.querySelector('[data-test="collab-hub-drawer"]')).not.toBeNull();
    const drawerBody = wrapper.findComponent(CollabTabBody);
    expect(drawerBody.exists()).toBe(true);
    expect(drawerBody.props("scope")).toEqual({ instanceId: "i1", threadId: "t2" });
    // Neither conversation gets a right-sidebar collab tab behind the drawer.
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    expect(rightSidebarSession("i1:t2").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    wrapper.unmount();
  });

  it("lists only the global file and terminal kinds in the + menu when no conversation is open", async () => {
    const { wrapper } = await mountShell({ panes: [] });
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    expect(menu.find('[data-test="right-sidebar-add-file-browser"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-terminal"]').exists()).toBe(true);
    for (const kind of ["review", "background-tasks", "side-chat", "collab", "split-thread"]) {
      expect(menu.find(`[data-test="right-sidebar-add-${kind}"]`).exists()).toBe(false);
    }
    wrapper.unmount();
  });

  it("reuses the same collab path for + and header: draft and recipients survive both ways", async () => {
    const { wrapper, fake } = await mountShell({ attachTo: document.body });
    await openHeaderCollab(wrapper);
    let textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "Only for Ada";
    await textarea.trigger("input");
    await wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').setValue(true);
    await flushPromises();

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await openCollabFromAddMenu(wrapper);
    textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Only for Ada");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(true);

    (textarea.element as HTMLTextAreaElement).value = "Edited for Ada";
    await textarea.trigger("input");
    await wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t3"]').setValue(true);
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();
    await openHeaderCollab(wrapper);
    textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("Edited for Ada");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(true);
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t3"]').element as HTMLInputElement).checked).toBe(true);
    expect(rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "collab")).toHaveLength(1);
    // Reopening restores the compose state but never sends anything.
    const sent = fake.calls.filter((call) => /^plugin\.collab\.(send|delegate|handoff|reviewLoop|cancel)$/.test(call.name));
    expect(sent).toHaveLength(0);
    wrapper.unmount();
  });

  it("keeps A→B→A isolated across both entries with zero mis-sent calls", async () => {
    const { wrapper, fake } = await mountShell({ attachTo: document.body });
    await openCollabFromAddMenu(wrapper);
    let textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "t1 draft";
    await textarea.trigger("input");
    await wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').setValue(true);
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t2").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    await openHeaderCollab(wrapper);
    textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t3"]').element as HTMLInputElement).checked).toBe(false);

    (textarea.element as HTMLTextAreaElement).value = "t2 draft";
    await textarea.trigger("input");
    await wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t3"]').setValue(true);
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    await openCollabFromAddMenu(wrapper);
    textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("t1 draft");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(true);
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t3"]').element as HTMLInputElement).checked).toBe(false);

    // Reopening B too: its own draft and recipient come back, with nothing from A.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    await openHeaderCollab(wrapper);
    textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("t2 draft");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t3"]').element as HTMLInputElement).checked).toBe(true);
    const sent = fake.calls.filter((call) => /^plugin\.collab\.(send|delegate|handoff|reviewLoop|cancel)$/.test(call.name));
    expect(sent).toHaveLength(0);
    wrapper.unmount();
  });

  it("forgets the collab stash on a real namespace switch so another account never restores it", async () => {
    const { store, wrapper } = await mountShell({ attachTo: document.body });
    store.setRecentNamespace("relay:alice");
    store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await openHeaderCollab(wrapper);
    const textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "alice only";
    await textarea.trigger("input");
    await wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').setValue(true);
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await flushPromises();

    store.setRecentNamespace("relay:bob");
    await flushPromises();
    // The account switch resets pane threads; the conversation is reopened under the new account.
    store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await openHeaderCollab(wrapper);
    const again = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((again.element as HTMLTextAreaElement).value).toBe("");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(false);
    wrapper.unmount();
  });

  it("drops an open tab's collab draft and targets when another account signs in", async () => {
    const { store, wrapper } = await mountShell({ attachTo: document.body });
    store.setRecentNamespace("relay:alice");
    store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await openHeaderCollab(wrapper);
    const textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "alice secret";
    await textarea.trigger("input");
    await wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').setValue(true);
    await flushPromises();

    store.setRecentNamespace("relay:bob");
    store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await flushPromises();

    // The same conversation under another account starts without alice's tab.
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar-collab"]').exists()).toBe(false);

    await openHeaderCollab(wrapper);
    const fresh = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((fresh.element as HTMLTextAreaElement).value).toBe("");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(false);
    wrapper.unmount();
  });

  it("never restores another account's persisted collab tab, while the same account still reloads its own", async () => {
    const first = await mountShell({ attachTo: document.body });
    first.store.setRecentNamespace("relay:alice");
    first.store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await openHeaderCollab(first.wrapper);
    const textarea = first.wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "alice only";
    await textarea.trigger("input");
    await first.wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').setValue(true);
    await flushPromises();
    first.wrapper.unmount();

    // Reload under another account: only this account's own sidebar may load.
    resetRightSidebarStore();
    const second = await mountShell({ attachTo: document.body });
    second.store.setRecentNamespace("relay:bob");
    second.store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    await openHeaderCollab(second.wrapper);
    const empty = second.wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((empty.element as HTMLTextAreaElement).value).toBe("");
    expect((second.wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(false);
    second.wrapper.unmount();

    // Same account reloading again gets its own draft back.
    resetRightSidebarStore();
    const third = await mountShell({ attachTo: document.body });
    third.store.setRecentNamespace("relay:alice");
    third.store.ensurePane({ instanceId: "i1", threadId: "t1" }).thread = makeThread({ id: "t1", title: "Ship" });
    await flushPromises();
    await flushPromises();
    await openHeaderCollab(third.wrapper);
    const restored = third.wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    expect((restored.element as HTMLTextAreaElement).value).toBe("alice only");
    expect((third.wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-target-t2"]').element as HTMLInputElement).checked).toBe(true);
    third.wrapper.unmount();
  });

  it("keeps the existing mobile entry: narrow screen opens the drawer, not a right-sidebar tab", async () => {
    window.innerWidth = 390;
    const { wrapper } = await mountShell();
    await wrapper.get('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    const item = document.querySelector<HTMLElement>('[data-test="thread-collab-open"]');
    expect(item).not.toBeNull();
    item!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('[data-test="collab-hub-drawer"]')).not.toBeNull();
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    wrapper.unmount();
  });

  it("keeps one collab, review and tasks tab when asked twice", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    for (const kind of ["collab", "review", "background-tasks"]) {
      await addViaMenu(wrapper, kind);
      await addViaMenu(wrapper, kind);
    }
    const tabs = rightSidebarSession("i1:t1").tabs;
    for (const kind of ["collab", "review", "background-tasks"]) {
      expect(tabs.filter((candidate) => candidate.kind === kind)).toHaveLength(1);
    }
    wrapper.unmount();
  });

  it("reopens the active collab tab with its draft through the panel toggle, not Files", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await openHeaderCollab(wrapper);
    const textarea = wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]');
    (textarea.element as HTMLTextAreaElement).value = "Keep the follow-up draft";
    await textarea.trigger("input");
    await flushPromises();

    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="workbench-right-sidebar-toggle"]').attributes("aria-pressed")).toBe("false");
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();

    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.kind)).toEqual(["collab"]);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"]').attributes("aria-selected")).toBe("true");
    expect((wrapper.get('[data-test="right-sidebar-collab"] [data-test="collab-hub-text"]').element as HTMLTextAreaElement).value).toBe("Keep the follow-up draft");
    wrapper.unmount();
  });

  it("restores the active side-chat tab and keeps drafts and main-composer focus; Files stays explicit", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await openPanel(wrapper);
    await addViaMenu(wrapper, "side-chat");
    const sideInput = wrapper.get('[data-test="sidechat-input"]');
    await sideInput.setValue("Follow-up draft");
    await flushPromises();
    const composer = wrapper.get('[data-test="thread-composer-text"]');
    await composer.setValue("Main draft stays here");
    (composer.element as HTMLTextAreaElement).focus();
    const composerEl = composer.element as HTMLTextAreaElement;
    expect(document.activeElement).toBe(composerEl);

    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="side-chat"]').attributes("aria-selected")).toBe("true");
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("Follow-up draft");
    expect(composerEl.value).toBe("Main draft stays here");
    expect(document.activeElement).toBe(composerEl);

    // Only the explicit Files entry redirects to the file-browser tab.
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]').attributes("aria-selected")).toBe("true");
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("Follow-up draft");
    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="side-chat"]').trigger("click");
    await flushPromises();
    expect((wrapper.get('[data-test="sidechat-input"]').element as HTMLTextAreaElement).value).toBe("Follow-up draft");
    wrapper.unmount();
  });

  it("reopens the active terminal tab without restarting it or replacing it with Files", async () => {
    const { fake, wrapper } = await mountShell();
    const opens = () => fake.calls.filter((call) => call.name === "terminal.open").length;
    const closes = () => fake.calls.filter((call) => call.name === "terminal.close").length;
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(opens()).toBe(1);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");

    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-terminal"]').exists()).toBe(true);
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();

    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "file-browser")).toBe(false);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(opens()).toBe(1);
    expect(closes()).toBe(0);
    wrapper.unmount();
  });

  it("does not carry a collapsed conversation's tab into another conversation or resurrect a closed tab", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await openHeaderCollab(wrapper);
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(rightSidebarSession("i1:t2").tabs.map((tab) => tab.kind)).toEqual(["file-browser"]);
    expect(wrapper.find('[data-test="right-sidebar-collab"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"]').attributes("aria-selected")).toBe("true");

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="collab"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "collab")).toBe(false);
    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.kind)).toEqual(["file-browser"]);
    wrapper.unmount();
  });
});
