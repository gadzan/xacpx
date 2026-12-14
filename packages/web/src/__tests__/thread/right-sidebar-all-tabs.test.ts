import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
const ALL_KINDS = ["file-browser", "review", "terminal", "background-tasks", "side-chat", "collab", "split-thread"];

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
        makeThread({ id: "r1", title: "Remote", executionInstanceId: "i1" }),
      ],
    }),
    "threads.get": (input) => {
      const { threadId } = input as { threadId: string };
      return { thread: makeThread({ id: threadId, title: `Thread ${threadId}` }) };
    },
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugins.list": () => ({
      plugins: [{ id: "plugin-files-explorer", name: "Files", version: "1.0.0", enabled: true, revision: 1, rpcs: [] }],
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

async function mountShell() {
  const { fake, store } = setup();
  const wrapper = mount(WorkbenchShell, {
    props: { store, initialPanes: [{ instanceId: "i1", threadId: "t1" }], autoLoad: false },
  });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

async function openPanel(wrapper: Awaited<ReturnType<typeof mountShell>>["wrapper"]): Promise<void> {
  await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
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
  localStorage.removeItem(STORAGE_KEY);
  resetRightSidebarStore();
  clearAllCenterTabs();
});

afterEach(() => {
  localStorage.removeItem(STORAGE_KEY);
  resetRightSidebarStore();
  clearAllCenterTabs();
  i18n.global.locale.value = "en";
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
});
