import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import WorkbenchShell from "../../thread/WorkbenchShell.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import ReviewTabBody from "../../thread/right-sidebar/tabs/ReviewTabBody.vue";
import BackgroundTasksTabBody from "../../thread/right-sidebar/tabs/BackgroundTasksTabBody.vue";
import SplitThreadTabBody from "../../thread/right-sidebar/tabs/SplitThreadTabBody.vue";
import { addRightSidebarTab, getTabKind, listTabKinds, resetRightSidebarStore, rightSidebarSession } from "../../thread/right-sidebar";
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
const ALL_KINDS = ["file-browser", "review", "terminal", "background-tasks", "side-chat"];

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
    "plugin.team.templates.list": () => ({ templates: [], presets: [], roles: [], formations: [] }),
    "plugin.team.goal.list": () => ({ goals: [] }),
    "plugin.team.goal.get": () => ({ goal: null }),
    "plugin.team.flow.list": () => ({ flows: [] }),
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
  it("lists the five tool kinds in the + menu and offers the member group, never Team, Split thread or Collab", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    for (const kind of ALL_KINDS) {
      expect(menu.find(`[data-test="right-sidebar-add-${kind}"]`).exists()).toBe(true);
    }
    expect(menu.find('[data-test="right-sidebar-add-collab"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-team"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-split-thread"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-group-members"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-create-worker"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-pick-member"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-group-tools"]').exists()).toBe(true);
    expect(menu.text()).toContain("Members");
    expect(menu.text()).toContain("Tools");
    expect(menu.text()).toContain("Files");
    expect(menu.text()).toContain("Review");
    expect(menu.text()).toContain("Terminal");
    expect(menu.text()).toContain("Tasks");
    expect(menu.text()).toContain("Side chat");
    expect(menu.text()).not.toContain("Collab");
    expect(menu.text()).not.toContain("Split thread");
    // Files is open (the toggle opened it), so its row says so; Review does not.
    const filesRow = menu.get('[data-test="right-sidebar-add-file-browser"]');
    expect(filesRow.text()).toContain("Open");
    expect(menu.get('[data-test="right-sidebar-add-review"]').text()).not.toContain("Open");
    wrapper.unmount();
  });

  it("carries Chinese labels for every tool kind and the member metadata", () => {
    const zh = new Map(listTabKinds().map((meta) => [meta.kind, meta.labelZh]));
    expect(zh.get("file-browser")).toBe("文件");
    expect(zh.get("review")).toBe("审查");
    expect(zh.get("terminal")).toBe("终端");
    expect(zh.get("background-tasks")).toBe("后台任务");
    expect(zh.get("side-chat")).toBe("侧边追问");
    expect(zh.has("team" as never)).toBe(false);
    expect(zh.has("split-thread" as never)).toBe(false);
    expect(zh.has("collab" as never)).toBe(false);
    expect(getTabKind("team-member")?.labelZh).toBe("成员");
  });

  it("mounts each remaining tool body from the menu", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    const expected: Array<[string, string]> = [
      ["review", "right-sidebar-review"],
      ["background-tasks", "right-sidebar-background-tasks"],
      ["side-chat", "right-sidebar-side-chat"],
    ];
    for (const [kind, testId] of expected) {
      await addViaMenu(wrapper, kind);
      expect(wrapper.find(`[data-test="${testId}"]`).exists()).toBe(true);
    }
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]')).toHaveLength(4);
    expect(wrapper.find('[data-test="right-sidebar-collab"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps every opened body mounted while another tab is active", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    await addViaMenu(wrapper, "review");
    await addViaMenu(wrapper, "side-chat");
    const reviewPane = wrapper.get('[data-test="right-sidebar-review"]').element as HTMLElement;
    const sidePane = wrapper.get('[data-test="right-sidebar-side-chat"]').element as HTMLElement;
    expect(reviewPane.closest(".rsb-pane")).toBeTruthy();
    expect(sidePane.closest(".rsb-pane")).toBeTruthy();

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="file-browser"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="right-sidebar-review"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="right-sidebar-side-chat"]').exists()).toBe(true);
    const reviewWrapper = wrapper.get('[data-test="right-sidebar-review"]').element.parentElement as HTMLElement;
    expect(reviewWrapper.style.display).toBe("none");
    wrapper.unmount();
  });

  it("persists patchState and titleChange into the tab record", async () => {
    const { wrapper } = await mountShell();
    await openPanel(wrapper);
    // Legacy split-thread stays renderable for the untouched workbench runtime;
    // the add menu no longer offers it.
    addRightSidebarTab("i1:t1", "split-thread", { title: "Split" });
    await flushPromises();
    await flushPromises();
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

  it("lists only the global file and terminal kinds in the + menu when no conversation is open", async () => {
    const { wrapper } = await mountShell({ panes: [] });
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="right-sidebar-add"]').trigger("click");
    const menu = wrapper.get('[data-test="right-sidebar-add-menu"]');
    expect(menu.find('[data-test="right-sidebar-add-file-browser"]').exists()).toBe(true);
    expect(menu.find('[data-test="right-sidebar-add-terminal"]').exists()).toBe(true);
    for (const kind of ["review", "background-tasks", "side-chat", "team-member", "collab", "team", "split-thread"]) {
      expect(menu.find(`[data-test="right-sidebar-add-${kind}"]`).exists()).toBe(false);
    }
    expect(menu.find('[data-test="right-sidebar-add-create-worker"]').exists()).toBe(false);
    expect(menu.find('[data-test="right-sidebar-add-pick-member"]').exists()).toBe(false);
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
    expect(wrapper.find('[data-test="thread-terminal"]').isVisible()).toBe(true);
    expect(opens()).toBe(1);
    expect(closes()).toBe(0);
    wrapper.unmount();
  });

  it("keeps A, B and C each on their own tabs and open state across switches", async () => {
    const { wrapper } = await mountShell();
    // C was used before: it has its own Team tab and was left open.
    addRightSidebarTab("i1:t3", "team");
    await flushPromises();

    // A: opens Files and a terminal of its own.
    await wrapper.get('[data-test="workbench-files-toggle"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-tool-terminal"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t1").tabs.map((tab) => tab.kind)).toEqual(["file-browser", "terminal"]);

    // B: never opened before, so it stays collapsed with no tabs and no terminal.
    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t2").open).toBe(false);
    expect(rightSidebarSession("i1:t2").tabs).toEqual([]);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("none");
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]')).toHaveLength(0);
    expect(wrapper.findAll('[data-test="thread-terminal"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(false);

    // C: restores its own Team tab without inheriting A's Files or terminal.
    await wrapper.get('[data-test="thread-row-t3"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t3").open).toBe(true);
    expect(rightSidebarSession("i1:t3").tabs.map((tab) => tab.kind)).toEqual(["team"]);
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("");
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]').map((tab) => tab.attributes("data-kind"))).toEqual(["team"]);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="team"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="right-sidebar-team"]').exists()).toBe(true);

    // Back to A: its Files and terminal tabs are intact, and its terminal is visible again.
    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="right-sidebar"]').element as HTMLElement).style.display).toBe("");
    expect(wrapper.findAll('[data-test="right-sidebar-tab"]').map((tab) => tab.attributes("data-kind")))
      .toEqual(["file-browser", "terminal"]);
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="terminal"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[data-test="thread-terminal"]').isVisible()).toBe(true);
    wrapper.unmount();
  });

  it("does not carry a collapsed conversation's Team tab into another conversation or resurrect a closed tab", async () => {
    const { wrapper } = await mountShell({ attachTo: document.body });
    await wrapper.get('[data-test="thread-team-toggle"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(rightSidebarSession("i1:t1").tabs.filter((tab) => tab.kind === "team")).toHaveLength(1);
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();

    await wrapper.get('[data-test="thread-row-t2"] .thread-row-main').trigger("click");
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(rightSidebarSession("i1:t2").tabs.map((tab) => tab.kind)).toEqual(["file-browser"]);
    expect(rightSidebarSession("i1:t2").tabs.some((tab) => tab.kind === "team")).toBe(false);

    await wrapper.get('[data-test="thread-row-t1"] .thread-row-main').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="right-sidebar-tab"][data-kind="team"]').attributes("aria-selected")).toBe("true");

    await wrapper.get('[data-test="right-sidebar-tab"][data-kind="team"] [data-test="right-sidebar-tab-close"]').trigger("click");
    await flushPromises();
    await wrapper.get('[data-test="workbench-right-sidebar-toggle"]').trigger("click");
    await flushPromises();
    expect(rightSidebarSession("i1:t1").tabs.some((tab) => tab.kind === "team")).toBe(false);
    wrapper.unmount();
  });
});
