import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { FilesTreeEntry } from "../../lib/workspace-files";
import { createWorkspaceFiles } from "../../lib/workspace-files";
import FileTreeNode from "../../components/FileTreeNode.vue";
import FilesPanel from "../../components/FilesPanel.vue";
import LiveTurnRow from "../../components/LiveTurnRow.vue";
import ThreadSidebarRow from "../../components/ThreadSidebarRow.vue";
import { createThreadEngine, scopeKey, type ThreadActiveTurn } from "../../thread/store";
import { fakeClient, makeThread, makeWorkspace } from "./helpers";

const wrappers: VueWrapper[] = [];
const filesScope = { instanceId: "i1", threadId: "t1" };
const rowScope = { instanceId: "i1", threadId: "row-thread" };
const startedAt = "2026-12-04T00:00:05.000Z";

afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

function entry(name: string, relativePath: string, isDir = false): FilesTreeEntry {
  return {
    name,
    relativePath,
    isDir,
    size: isDir ? 0 : 12,
    mtime: "2026-12-04T00:00:00.000Z",
  };
}

function treeFor(path: string) {
  const root = [
    entry("src", "src", true),
    entry("README.md", "README.md"),
    entry("ignored.log", "ignored.log"),
    entry("conflict.ts", "conflict.ts"),
    entry("new.ts", "new.ts"),
  ];
  const tree: Record<string, FilesTreeEntry[]> = {
    "": root,
    src: [entry("deep", "src/deep", true), entry("top.ts", "src/top.ts")],
    "src/deep": [entry("a.ts", "src/deep/a.ts")],
  };
  return {
    workspaceId: "repo",
    root: "/repo",
    path,
    depth: 1,
    entries: tree[path] ?? [],
    skipped: [],
    truncated: false,
  };
}

function gitStatus(modifiedReadme = false) {
  return {
    workspaceId: "repo",
    branch: "main",
    detached: false,
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    staged: ["README.md", "src/top.ts"],
    unstaged: ["src/deep/a.ts"],
    untracked: ["new.ts"],
    conflicted: ["conflict.ts"],
    files: [
      { path: "src/deep/a.ts", index: " ", worktree: "M", conflicted: false },
      { path: "src/top.ts", index: "R", worktree: " ", conflicted: false },
      { path: "README.md", index: modifiedReadme ? "M" : "A", worktree: " ", conflicted: false },
      { path: "ignored.log", index: "!", worktree: "!", conflicted: false },
      { path: "conflict.ts", index: "U", worktree: "U", conflicted: true },
      { path: "new.ts", index: "?", worktree: "?", conflicted: false },
    ],
    truncated: false,
  };
}

function manifest(id: string) {
  return { id, name: id, version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
}

async function mountPanel(status: () => unknown = () => gitStatus()) {
  let statusHandler = status;
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest("plugin-files-explorer"), manifest("plugin-git")] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.files.tree": (input) => treeFor((input as { path: string }).path),
    "plugin.git.status": () => statusHandler(),
  });
  const store = createThreadEngine(fake.client);
  store.ensurePane(filesScope).thread = makeThread({ id: "t1", workspaceId: "w1" });
  const wrapper = mount(FilesPanel, { props: { store, scope: filesScope, locale: "en" } });
  wrappers.push(wrapper);
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return { fake, wrapper, setStatus: (next: () => unknown) => { statusHandler = next; } };
}

describe("file tree live git status", () => {
  it("maps real workspace status onto root and deep tree nodes", async () => {
    const { fake, wrapper } = await mountPanel();

    expect(fake.calls.some((call) => call.name === "plugin.git.status"
      && (call.input as { workspaceId?: string }).workspaceId === "repo")).toBe(true);

    const marker = (path: string) => wrapper.get(`[data-test="tree-node-${path}"] [data-test="tree-git-status"]`);
    expect(marker("README.md").attributes("data-status")).toBe("A");
    expect(marker("conflict.ts").attributes("data-status")).toBe("U");
    expect(marker("conflict.ts").classes()).toContain("is-conflict");
    expect(marker("ignored.log").attributes("data-status")).toBe("!");
    expect(marker("ignored.log").classes()).toContain("is-ignored");
    expect(marker("ignored.log").classes()).not.toContain("is-conflict");
    expect(marker("ignored.log").attributes("aria-label")).toBe("Ignored");
    expect(marker("new.ts").attributes("data-status")).toBe("?");

    await wrapper.get('[data-test="tree-row"][data-path="src"]').trigger("click");
    await flushPromises();
    expect(marker("src/top.ts").attributes("data-status")).toBe("R");

    await wrapper.get('[data-test="tree-row"][data-path="src/deep"]').trigger("click");
    await flushPromises();
    expect(marker("src/deep/a.ts").attributes("data-status")).toBe("M");
  });

  it("refreshes the markers with the file tree refresh action", async () => {
    const { fake, wrapper, setStatus } = await mountPanel();
    expect(wrapper.get('[data-test="tree-node-README.md"] [data-test="tree-git-status"]').attributes("data-status")).toBe("A");

    const before = fake.calls.filter((call) => call.name === "plugin.git.status").length;
    setStatus(() => gitStatus(true));
    await wrapper.get('[data-test="files-refresh"]').trigger("click");
    await flushPromises();
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "plugin.git.status").length).toBeGreaterThan(before);
    expect(wrapper.get('[data-test="tree-node-README.md"] [data-test="tree-git-status"]').attributes("data-status")).toBe("M");
  });

  it("keeps browsing a non-Git workspace when the status RPC fails", async () => {
    const { wrapper } = await mountPanel(() => {
      throw Object.assign(new Error("not a git repository"), { code: "not-a-git-repo" });
    });

    expect(wrapper.find('[data-test="files-error"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tree-node-README.md"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tree-git-status"]').exists()).toBe(false);
  });

  it("keeps a host-supplied single gitStatus ahead of the workspace map", () => {
    const files = createWorkspaceFiles({
      rpc: () => Promise.reject(new Error("unused")),
      target: () => ({ instanceId: "i1", workspace: "repo", cwd: "/repo" }),
      accountEpoch: () => 0,
    });
    const readme = entry("README.md", "README.md");
    files.state.tree = { "": [readme] };

    const wrapper = mount(FileTreeNode, {
      props: {
        files,
        entry: readme,
        depth: 0,
        locale: "en",
        gitStatus: "A",
        gitStatuses: { "README.md": "M" },
      },
    });
    wrappers.push(wrapper);

    expect(wrapper.get('[data-test="tree-git-status"]').attributes("data-status")).toBe("A");
  });
});

describe("sidebar live turn stage", () => {
  function mountRow(options: {
    activeState?: ThreadActiveTurn["state"];
    running?: boolean;
    needsYou?: number;
    locale?: string;
    kind?: "session" | "direct";
  } = {}) {
    const store = createThreadEngine(fakeClient({}).client);
    if (options.activeState) {
      store.data.activeTurns[scopeKey(rowScope)] = {
        scope: rowScope,
        turnId: "turn-row",
        state: options.activeState,
        startedAt,
      };
    }
    const thread = makeThread({
      id: "row-thread",
      title: "Row thread",
      kind: options.kind ?? "session",
      workspaceId: "w1",
      profileId: "codex",
    });
    const wrapper = mount(ThreadSidebarRow, {
      props: {
        instanceId: "i1",
        thread,
        store,
        active: false,
        pinned: false,
        kindLabel: "Session",
        unread: 0,
        needsYou: options.needsYou ?? 0,
        running: options.running ?? Boolean(options.activeState),
        startedAt,
        renaming: false,
        renameDraft: "",
        deleteConfirm: false,
        locale: options.locale ?? "en",
      },
    });
    wrappers.push(wrapper);
    return wrapper;
  }

  it("shows waiting when an open interaction blocks the live turn", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));
    const byInteraction = mountRow({ activeState: "running", needsYou: 1 });
    expect(byInteraction.get('[data-test="live-turn-row"]').attributes("data-status")).toBe("waiting");

    const wrapper = mountRow({ activeState: "waiting-human", needsYou: 1 });
    const live = wrapper.get('[data-test="live-turn-row"]');

    expect(live.attributes("data-status")).toBe("waiting");
    expect(live.text()).toBe("5s");
    expect(live.attributes("aria-label")).toBe("Waiting for approval, 5s elapsed");
    expect(live.attributes("title")).toBe("Waiting for approval · 5s");
    expect(wrapper.find('[data-test="thread-status-running"]').exists()).toBe(true);
  });

  it("shows thinking before the attempt starts and executing while it runs", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));
    const thinking = mountRow({ activeState: "accepted" });
    expect(thinking.get('[data-test="live-turn-row"]').attributes("data-status")).toBe("thinking");
    expect(thinking.get('[data-test="live-turn-row"]').attributes("aria-label")).toBe("Thinking, 5s elapsed");

    const executing = mountRow({ activeState: "running" });
    expect(executing.get('[data-test="live-turn-row"]').attributes("data-status")).toBe("executing");
    expect(executing.get('[data-test="live-turn-row"]').attributes("aria-label")).toBe("Executing, 5s elapsed");
  });

  it("uses the real stage for a Bot subtitle in Chinese while elapsed stays compact", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));
    const wrapper = mountRow({ activeState: "running", kind: "direct", locale: "zh" });
    const subtitle = wrapper.get('[data-test="thread-subtitle-running"]');

    expect(subtitle.text()).toContain("运行中");
    expect(subtitle.text()).toContain("5s");
    const live = subtitle.get('[data-test="live-turn-row"]');
    expect(live.attributes("data-status")).toBe("executing");
    expect(live.attributes("aria-label")).toBe("执行中，已用时 5s");
  });
});

describe("LiveTurnRow accessible time", () => {
  it("names both phase and elapsed time, including in compact mode", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));

    const full = mount(LiveTurnRow, {
      props: { status: "thinking", locale: "en", startedAt },
    });
    wrappers.push(full);
    expect(full.get('[data-test="live-turn-row"]').attributes("aria-label")).toBe("Thinking, 5s elapsed");

    const compact = mount(LiveTurnRow, {
      props: { status: "waiting", locale: "zh", startedAt, compact: true },
    });
    wrappers.push(compact);
    expect(compact.get('[data-test="live-turn-row"]').text()).toBe("5s");
    expect(compact.get('[data-test="live-turn-row"]').attributes("aria-label")).toBe("等待审批，已用时 5s");
  });
});
