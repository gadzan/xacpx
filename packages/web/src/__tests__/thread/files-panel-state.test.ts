import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import FilesPanel from "../../components/FilesPanel.vue";
import GitChangesPanel from "../../components/GitChangesPanel.vue";
import { createThreadEngine } from "../../thread/store";
import {
  PERSISTED_EXPANDED_LIMIT,
  loadFilesPanelState,
  loadGitChangesPanelState,
  parseFilesPanelTabState,
  resetFilesPanelState,
  saveFilesPanelState,
} from "../../lib/files-panel-state";
import { deferred, fakeClient, makeThread, makeWorkspace } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const secondScope = { instanceId: "i1", threadId: "t2" };
const WORKSPACE_KEY = "i1::repo::/repo";

function manifest(id = "plugin-files-explorer") {
  return { id, name: id, version: "1.0.0", enabled: true, revision: 1, rpcs: [] };
}

function entry(name: string, relativePath: string, isDir = false) {
  return {
    name,
    relativePath,
    isDir,
    size: isDir ? 0 : 12,
    mtime: "2026-01-01T00:00:00.000Z",
  };
}

function treeFor(path: string, label = "refresh") {
  const trees: Record<string, ReturnType<typeof entry>[]> = {
    "": [entry("src", "src", true), entry("README.md", "README.md"), entry(`${label}.txt`, `${label}.txt`)],
    src: [entry("deep", "src/deep", true), entry("a.ts", "src/a.ts")],
    "src/deep": [entry("nested.ts", "src/deep/nested.ts")],
  };
  return {
    workspaceId: "repo",
    root: "/repo",
    path,
    depth: 1,
    entries: trees[path] ?? [],
    skipped: [],
    truncated: false,
  };
}

function setupStore(options: {
  namespace?: string;
  tree?: (input: unknown) => unknown;
  search?: (input: unknown) => unknown;
  threads?: string[];
} = {}) {
  const threads = options.threads ?? ["t1", "t2"];
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest(), manifest("plugin-git")] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.files.tree": options.tree ?? ((input) => treeFor((input as { path?: string }).path ?? "")),
    "plugin.files.search": options.search ?? (() => ({
      workspaceId: "repo",
      query: "needle",
      mode: "filename",
      matches: ["src/a.ts"],
      hits: [],
      truncated: false,
    })),
    "plugin.git.status": () => ({
      workspaceId: "repo",
      branch: "main",
      detached: false,
      ahead: 0,
      behind: 0,
      staged: ["README.md"],
      unstaged: ["src/a.ts"],
      untracked: [],
      conflicted: [],
      files: [
        { path: "README.md", index: "M", worktree: " ", conflicted: false },
        { path: "src/a.ts", index: " ", worktree: "M", conflicted: false },
      ],
      truncated: false,
    }),
  });
  const store = createThreadEngine(fake.client);
  if (options.namespace) store.setRecentNamespace(options.namespace);
  for (const id of threads) {
    store.ensurePane({ instanceId: "i1", threadId: id }).thread = makeThread({ id, workspaceId: "w1" });
  }
  return { fake, store };
}

function treeCalls(fake: ReturnType<typeof setupStore>["fake"], path?: string) {
  return fake.calls.filter((call) => call.name === "plugin.files.tree"
    && (path === undefined || (call.input as { path?: string }).path === path));
}

function searchCalls(fake: ReturnType<typeof setupStore>["fake"]) {
  return fake.calls.filter((call) => call.name === "plugin.files.search");
}

const scrollDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
let scrollValues = new WeakMap<object, number>();

beforeEach(() => {
  resetFilesPanelState();
  localStorage.clear();
  scrollValues = new WeakMap<object, number>();
  Object.defineProperty(Element.prototype, "scrollTop", {
    configurable: true,
    get(this: object) {
      return scrollValues.get(this) ?? 0;
    },
    set(this: object, value: number) {
      scrollValues.set(this, value);
    },
  });
});

afterEach(() => {
  resetFilesPanelState();
  vi.restoreAllMocks();
  if (scrollDescriptor) Object.defineProperty(Element.prototype, "scrollTop", scrollDescriptor);
  else Reflect.deleteProperty(Element.prototype, "scrollTop");
});

describe("files panel state cache (LRU)", () => {
  it("keeps the newest 24 sessions and drops the oldest", () => {
    const snapshot = {
      workspaceKey: WORKSPACE_KEY,
      showHidden: false,
      subTab: "files" as const,
      expanded: [],
      tree: {},
      root: "/repo",
      truncated: false,
      skipped: [],
      gitStatuses: {},
      searchInput: "",
      query: "",
      mode: "filename" as const,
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
    };
    for (let index = 0; index < 25; index += 1) {
      saveFilesPanelState("local", `i1:t${index}`, { ...snapshot, root: `/repo/${index}` });
    }
    expect(loadFilesPanelState("local", "i1:t0")).toBeUndefined();
    expect(loadFilesPanelState("local", "i1:t24")?.root).toBe("/repo/24");
    // Reading t1 touches it, so t2 becomes the oldest and is evicted next.
    expect(loadFilesPanelState("local", "i1:t1")?.root).toBe("/repo/1");
    saveFilesPanelState("local", "i1:extra", snapshot);
    expect(loadFilesPanelState("local", "i1:t1")?.root).toBe("/repo/1");
    expect(loadFilesPanelState("local", "i1:t2")).toBeUndefined();
  });

  it("separates accounts and falls back to its own anonymous namespace", () => {
    const snapshot = { root: "/a" } as never;
    saveFilesPanelState("acct-a", "i1:t1", snapshot);
    saveFilesPanelState(null, "i1:t1", { root: "/anon" } as never);
    expect(loadFilesPanelState("acct-a", "i1:t1")).toEqual({ root: "/a" });
    expect(loadFilesPanelState("acct-b", "i1:t1")).toBeUndefined();
    expect(loadFilesPanelState("", "i1:t1")).toEqual({ root: "/anon" });
    expect(loadFilesPanelState("__anonymous__", "i1:t1")).toEqual({ root: "/anon" });
  });

  it("parses persisted tab state defensively", () => {
    const parsed = parseFilesPanelTabState({
      workspaceKey: WORKSPACE_KEY,
      subTab: "changes",
      expanded: ["src", "src", 42, "", ...Array.from({ length: 130 }, (_, index) => `d${index}`)],
      searchMode: "content",
      regex: true,
      caseSensitive: false,
      selectedFolder: "src/docs",
      searchQuery: "needle",
      treeScrollTop: -12,
    });
    expect(parsed.workspaceKey).toBe(WORKSPACE_KEY);
    expect(parsed.subTab).toBe("changes");
    expect(parsed.expanded).toHaveLength(PERSISTED_EXPANDED_LIMIT);
    expect(parsed.expanded?.slice(0, 2)).toEqual(["src", "d0"]);
    expect(parsed.searchMode).toBe("content");
    expect(parsed.regex).toBe(true);
    expect(parsed.selectedFolder).toBe("src/docs");
    expect(parsed.searchQuery).toBe("needle");
    expect(parsed.treeScrollTop).toBe(0);
    expect(parseFilesPanelTabState(null)).toEqual({});
    expect(parseFilesPanelTabState({ subTab: "bogus", expanded: "src", treeScrollTop: "9" })).toEqual({});
  });
});

describe("FilesPanel per-conversation state", () => {
  it("A→B→A keeps each conversation's tab, expanded folders, cached tree and scroll", async () => {
    const { fake, store } = setupStore();
    const wrapper = mount(FilesPanel, { props: { store, scope, tabState: undefined } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("a.ts");

    const tree = wrapper.get('[data-test="files-tree"]');
    (tree.element as HTMLElement).scrollTop = 140;
    await tree.trigger("scroll");
    const aTreeCalls = treeCalls(fake).length;

    // B opens on demand and is left on the Changes tab.
    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("README.md");
    const bTreeCalls = treeCalls(fake).length;
    expect(bTreeCalls).toBeGreaterThan(aTreeCalls);
    await wrapper.get('[data-test="changes-tab"]').trigger("click");
    await flushPromises();

    // Back to A: the tree paints from cache, folders stay open, scroll returns.
    await wrapper.setProps({ scope });
    await flushPromises();
    await flushPromises();
    expect(treeCalls(fake).length).toBe(bTreeCalls);
    expect(wrapper.get('[data-test="files-tab"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.text()).toContain("a.ts");
    expect((wrapper.get('[data-test="files-tree"]').element as HTMLElement).scrollTop).toBe(140);

    // And B remembers it was on Changes.
    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect(treeCalls(fake).length).toBe(bTreeCalls);
    expect(wrapper.get('[data-test="changes-tab"]').attributes("aria-selected")).toBe("true");
  });

  it("keeps search text, mode toggles and results per conversation without re-querying", async () => {
    const { fake, store } = setupStore({
      search: () => ({
        workspaceId: "repo",
        query: "needle",
        mode: "content",
        matches: [],
        hits: [{ path: "src/a.ts", line: 3, text: "const needle = 1" }],
        truncated: false,
      }),
    });
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="files-search-mode"]').trigger("click");
    await wrapper.get('[data-test="files-search-regex"]').trigger("click");
    await wrapper.get('[data-test="files-search-case"]').trigger("click");
    await wrapper.get('[data-test="files-search"]').setValue("needle");
    await new Promise((resolve) => setTimeout(resolve, 280));
    await flushPromises();
    expect(wrapper.findAll('[data-test="files-hit"]')).toHaveLength(1);
    const aSearches = searchCalls(fake).length;

    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="files-search"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.find('[data-test="files-results"]').exists()).toBe(false);

    await wrapper.setProps({ scope });
    await flushPromises();
    await flushPromises();
    expect(searchCalls(fake).length).toBe(aSearches);
    expect((wrapper.get('[data-test="files-search"]').element as HTMLInputElement).value).toBe("needle");
    expect(wrapper.findAll('[data-test="files-hit"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="files-search-mode"]').text()).toBe("Aa");
    expect(wrapper.get('[data-test="files-search-regex"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.get('[data-test="files-search-case"]').attributes("aria-pressed")).toBe("true");
  });

  it("restores after unmount and remount without refetching the tree", async () => {
    const { fake, store } = setupStore();
    const first = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await first.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    first.unmount();
    const callsAfterLeave = treeCalls(fake).length;

    const second = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    expect(treeCalls(fake).length).toBe(callsAfterLeave);
    expect(second.text()).toContain("a.ts");
  });

  it("rebuilds tab, folders, search and scroll from persisted tabState after a page reload", async () => {
    resetFilesPanelState();
    const { fake, store } = setupStore({
      search: () => ({
        workspaceId: "repo",
        query: "needle",
        mode: "content",
        matches: [],
        hits: [{ path: "src/a.ts", line: 3, text: "const needle = 1" }],
        truncated: false,
      }),
    });
    const wrapper = mount(FilesPanel, {
      props: {
        store,
        scope,
        tabState: {
          workspaceKey: WORKSPACE_KEY,
          subTab: "files",
          expanded: ["src", "gone", "src/deep"],
          searchMode: "content",
          regex: true,
          caseSensitive: false,
          selectedFolder: "",
          searchQuery: "needle",
          treeScrollTop: 90,
        },
      },
    });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    // Root plus each open folder that still exists; the stale folder is skipped.
    expect(treeCalls(fake, "").length).toBe(1);
    expect(treeCalls(fake, "src").length).toBe(1);
    expect(treeCalls(fake, "src/deep").length).toBe(1);
    expect(treeCalls(fake, "gone").length).toBe(0);
    expect(wrapper.find('[data-test="files-error"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="files-search"]').element as HTMLInputElement).value).toBe("needle");
    expect(wrapper.get('[data-test="files-search-mode"]').text()).toBe("Aa");
    expect(wrapper.get('[data-test="files-search-regex"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.findAll('[data-test="files-hit"]')).toHaveLength(1);
    const search = searchCalls(fake)[0]?.input as { query?: string; mode?: string; regex?: boolean };
    expect(search).toMatchObject({ query: "needle", mode: "content", regex: true });
    // A folder that disappeared is dropped from the expanded set.
    const patch = wrapper.emitted("patch-state")?.at(-1)?.[0] as { expanded?: string[] };
    expect(patch.expanded).toEqual(["src", "src/deep"]);
  });

  it("restores the saved tree scroll from tabState when no search is active", async () => {
    resetFilesPanelState();
    const { store } = setupStore();
    const wrapper = mount(FilesPanel, {
      props: {
        store,
        scope,
        tabState: {
          workspaceKey: WORKSPACE_KEY,
          expanded: ["src"],
          treeScrollTop: 96,
        },
      },
    });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect((wrapper.get('[data-test="files-tree"]').element as HTMLElement).scrollTop).toBe(96);
    expect(wrapper.text()).toContain("a.ts");
  });

  it("ignores tabState that belongs to another workspace", async () => {
    resetFilesPanelState();
    const { fake, store } = setupStore();
    const wrapper = mount(FilesPanel, {
      props: {
        store,
        scope,
        tabState: {
          workspaceKey: "i1::other::/other",
          expanded: ["src"],
          searchQuery: "needle",
          treeScrollTop: 80,
        },
      },
    });
    await flushPromises();
    await flushPromises();
    expect(treeCalls(fake, "src").length).toBe(0);
    expect(searchCalls(fake).length).toBe(0);
    expect((wrapper.get('[data-test="files-search"]').element as HTMLInputElement).value).toBe("");
  });

  it("never restores another account's cached tree", async () => {
    const first = setupStore({ namespace: "acct-a", tree: (input) => treeFor((input as { path?: string }).path ?? "", "secret-a") });
    const wrapperA = mount(FilesPanel, { props: { store: first.store, scope } });
    await flushPromises();
    await flushPromises();
    expect(wrapperA.text()).toContain("secret-a.txt");
    wrapperA.unmount();
    const callsA = treeCalls(first.fake).length;

    const second = setupStore({ namespace: "acct-b", tree: (input) => treeFor((input as { path?: string }).path ?? "", "public-b") });
    const wrapperB = mount(FilesPanel, { props: { store: second.store, scope } });
    await flushPromises();
    await flushPromises();
    expect(treeCalls(second.fake).length).toBeGreaterThan(0);
    expect(wrapperB.text()).toContain("public-b.txt");
    expect(wrapperB.text()).not.toContain("secret-a.txt");
    wrapperB.unmount();

    const remountA = mount(FilesPanel, { props: { store: first.store, scope } });
    await flushPromises();
    await flushPromises();
    expect(treeCalls(first.fake).length).toBe(callsA);
    expect(remountA.text()).toContain("secret-a.txt");
  });

  it("reloads instead of restoring when the conversation switched workspace", async () => {
    const workspaces = [makeWorkspace("w1"), makeWorkspace("w2", { name: "other", cwd: "/other" })];
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest(), manifest("plugin-git")] }),
      "workspaces.list": () => ({ workspaces }),
      "plugin.files.tree": (input) => {
        const request = input as { workspaceId?: string; path?: string };
        if (request.workspaceId === "other") {
          return {
            workspaceId: "other",
            root: "/other",
            path: request.path ?? "",
            depth: 1,
            entries: request.path ? [] : [entry("other.ts", "other.ts")],
            skipped: [],
            truncated: false,
          };
        }
        return treeFor(request.path ?? "");
      },
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope).thread = makeThread({ id: "t1", workspaceId: "w1" });
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("a.ts");

    store.ensurePane(scope).thread = makeThread({ id: "t1", workspaceId: "w2" });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("other.ts");
    expect(wrapper.text()).not.toContain("a.ts");
    expect(treeCalls(fake, "src").some((call) => (call.input as { workspaceId?: string }).workspaceId === "other")).toBe(false);
  });

  it("drops a slow response from a superseded visit in rapid A→B→A switching", async () => {
    const staleA = deferred<unknown>();
    let aRootCalls = 0;
    const { fake, store, wrapper } = await (async () => {
      const fake = fakeClient({
        "plugins.list": () => ({ plugins: [manifest(), manifest("plugin-git")] }),
        "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
        "plugin.files.tree": (input) => {
          const request = input as { path?: string };
          if (!request.path) {
            aRootCalls += 1;
            if (aRootCalls === 1) return staleA.promise;
            if (aRootCalls === 2) return { ...treeFor(""), entries: [entry("b.ts", "b.ts")] };
            return { ...treeFor(""), entries: [entry("fresh.ts", "fresh.ts")] };
          }
          return treeFor(request.path ?? "");
        },
        "plugin.files.search": () => ({ workspaceId: "repo", query: "", mode: "filename", matches: [], hits: [], truncated: false }),
      });
      const store = createThreadEngine(fake.client);
      store.ensurePane(scope).thread = makeThread({ id: "t1", workspaceId: "w1" });
      store.ensurePane(secondScope).thread = makeThread({ id: "t2", workspaceId: "w1" });
      const wrapper = mount(FilesPanel, { props: { store, scope } });
      return { fake, store, wrapper };
    })();
    // Let A's root request go out, then jump to B before it answers.
    for (let attempt = 0; attempt < 20 && treeCalls(fake, "").length === 0; attempt += 1) await flushPromises();
    expect(treeCalls(fake, "").length).toBe(1);

    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("b.ts");

    await wrapper.setProps({ scope });
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("fresh.ts");

    staleA.resolve({ ...treeFor(""), entries: [entry("stale.ts", "stale.ts")] });
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).not.toContain("stale.ts");
    expect(wrapper.text()).toContain("fresh.ts");
  });

  it("reloads the tree for the new hidden setting but keeps folders, tab and search options", async () => {
    const { fake, store } = setupStore();
    const first = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await first.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    await first.get('[data-test="files-search-regex"]').trigger("click");
    first.unmount();
    const rootCalls = treeCalls(fake, "").length;
    const folderCalls = treeCalls(fake, "src").length;

    // Another panel turned dotfiles on; this conversation's cached tree no
    // longer matches the setting, so the folders are re-listed.
    localStorage.setItem("xacpx.files.showHidden", "1");
    const second = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(treeCalls(fake, "").length).toBe(rootCalls + 1);
    expect(treeCalls(fake, "src").length).toBe(folderCalls + 1);
    const lastRoot = treeCalls(fake, "").at(-1)?.input as { includeHidden?: boolean };
    expect(lastRoot.includeHidden).toBe(true);
    expect(second.text()).toContain("a.ts");
    expect(second.get('[data-test="files-search-regex"]').attributes("aria-pressed")).toBe("true");
  });

  it("reports compact state through patch-state and debounces scroll writes", async () => {
    const { store } = setupStore();
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    const tree = wrapper.get('[data-test="files-tree"]');
    const emitted = () => (wrapper.emitted("patch-state") ?? []).length;
    const base = emitted();
    (tree.element as HTMLElement).scrollTop = 120;
    await tree.trigger("scroll");
    (tree.element as HTMLElement).scrollTop = 240;
    await tree.trigger("scroll");
    expect(emitted()).toBe(base);
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(emitted()).toBe(base + 1);
    const patch = wrapper.emitted("patch-state")?.at(-1)?.[0] as Record<string, unknown>;
    expect(patch).toMatchObject({
      workspaceKey: WORKSPACE_KEY,
      subTab: "files",
      expanded: ["src"],
      searchMode: "filename",
      regex: false,
      caseSensitive: false,
      selectedFolder: "",
      searchQuery: "",
      treeScrollTop: 240,
    });
    expect(JSON.parse(JSON.stringify(patch))).toEqual(patch);
  });

  it("opens a brand-new conversation on the Files tab even after the previous one stayed on Changes", async () => {
    const { store } = setupStore();
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="changes-tab"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="changes-tab"]').attributes("aria-selected")).toBe("true");

    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect(wrapper.get('[data-test="files-tab"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.get('[data-test="changes-tab"]').attributes("aria-selected")).toBe("false");
    const patch = wrapper.emitted("patch-state")?.at(-1)?.[0] as { subTab?: string };
    expect(patch.subTab).toBe("files");
  });

  it("heals a folder expanded right before leaving whose listing had not arrived", async () => {
    const slowSrc = deferred<unknown>();
    let srcRequests = 0;
    const { fake, store } = setupStore({
      tree: (input) => {
        const path = (input as { path?: string }).path ?? "";
        if (path === "src") {
          srcRequests += 1;
          if (srcRequests === 1) return slowSrc.promise;
        }
        return treeFor(path);
      },
    });
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("a.ts");

    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    await wrapper.setProps({ scope });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(srcRequests).toBe(2);
    expect(wrapper.text()).toContain("a.ts");
    expect(wrapper.find('[data-test="files-error"]').exists()).toBe(false);

    // The abandoned first response must not overwrite the healed listing.
    slowSrc.resolve({ ...treeFor("src"), entries: [entry("stale-child.ts", "src/stale-child.ts")] });
    await flushPromises();
    expect(wrapper.text()).not.toContain("stale-child.ts");
    expect(fake.calls.filter((call) => call.name === "plugin.files.tree"
      && (call.input as { path?: string }).path === "src").length).toBe(2);
  });

  it("finishes a search typed inside the debounce window after returning", async () => {
    const { fake, store } = setupStore();
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="files-search"]').setValue("needle");
    // Leave before the 240ms search debounce fires.
    expect(searchCalls(fake).length).toBe(0);
    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    expect(searchCalls(fake).length).toBe(0);

    await wrapper.setProps({ scope });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(searchCalls(fake).length).toBe(1);
    expect(searchCalls(fake)[0]?.input).toMatchObject({ query: "needle" });
    expect((wrapper.get('[data-test="files-search"]').element as HTMLInputElement).value).toBe("needle");
    expect(wrapper.findAll('[data-test="files-result"]')).toHaveLength(1);
    const patch = wrapper.emitted("patch-state")?.at(-1)?.[0] as { searchQuery?: string };
    expect(patch.searchQuery).toBe("needle");
  });

  it("never sends the previous conversation's pending scroll patch to the newly opened one", async () => {
    const { store } = setupStore();
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    const tree = wrapper.get('[data-test="files-tree"]');
    (tree.element as HTMLElement).scrollTop = 240;
    await tree.trigger("scroll");
    const before = (wrapper.emitted("patch-state") ?? []).length;
    // Switch scope within the 200ms scroll-patch window.
    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 260));
    const patches = (wrapper.emitted("patch-state") ?? []).slice(before)
      .map((entry) => (entry as unknown[])[0] as Record<string, unknown>);
    expect(patches.some((patch) => patch.treeScrollTop === 240)).toBe(false);
    expect(loadFilesPanelState("local", "i1:t1")?.treeScrollTop).toBe(240);
  });

  it("reruns a search that was still in flight when leaving", async () => {
    const slowSearch = deferred<unknown>();
    let searchRequests = 0;
    const { store } = setupStore({
      search: () => {
        searchRequests += 1;
        if (searchRequests === 1) return slowSearch.promise;
        return {
          workspaceId: "repo",
          query: "needle",
          mode: "filename",
          matches: ["src/a.ts"],
          hits: [],
          truncated: false,
        };
      },
    });
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="files-search"]').setValue("needle");
    await new Promise((resolve) => setTimeout(resolve, 280));
    await flushPromises();
    expect(searchRequests).toBe(1);
    expect(wrapper.findAll('[data-test="files-result"]')).toHaveLength(0);

    await wrapper.setProps({ scope: secondScope });
    await flushPromises();
    await flushPromises();
    await wrapper.setProps({ scope });
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(searchRequests).toBe(2);
    expect(wrapper.findAll('[data-test="files-result"]')).toHaveLength(1);
    expect(wrapper.text()).toContain("src/a.ts");

    // The abandoned first response must not overwrite the finished search.
    slowSearch.resolve({
      workspaceId: "repo",
      query: "needle",
      mode: "filename",
      matches: ["src/stale.ts"],
      hits: [],
      truncated: false,
    });
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("src/a.ts");
    expect(wrapper.text()).not.toContain("src/stale.ts");
  });

  it("keeps explicit refresh reloading root and every open folder", async () => {
    const { fake, store } = setupStore();
    const wrapper = mount(FilesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    await wrapper.get('[data-test="tree-node-src"] [data-test="tree-row"]').trigger("click");
    await flushPromises();
    const roots = treeCalls(fake, "").length;
    const folders = treeCalls(fake, "src").length;
    await wrapper.get('[data-test="files-refresh"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(treeCalls(fake, "").length).toBe(roots + 1);
    expect(treeCalls(fake, "src").length).toBe(folders + 1);
    expect(wrapper.text()).toContain("a.ts");
  });
});

describe("GitChangesPanel per-conversation state", () => {
  it("keeps the filter text and folded groups when returning to a conversation", async () => {
    const fake = fakeClient({
      "plugins.list": () => ({ plugins: [manifest(), manifest("plugin-git")] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "plugin.git.status": () => ({
        workspaceId: "repo",
        branch: "main",
        detached: false,
        ahead: 0,
        behind: 0,
        staged: ["README.md"],
        unstaged: ["src/a.ts"],
        untracked: [],
        conflicted: [],
        files: [
          { path: "README.md", index: "M", worktree: " ", conflicted: false },
          { path: "src/a.ts", index: " ", worktree: "M", conflicted: false },
        ],
        truncated: false,
      }),
      "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope).thread = makeThread({ id: "t1", workspaceId: "w1" });
    store.ensurePane(secondScope).thread = makeThread({ id: "t2", workspaceId: "w1" });
    await store.loadWorkspaces(scope);

    const first = mount(GitChangesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    // Fold the Unstaged group, then filter.
    const toggles = first.findAll(".git-group-toggle");
    expect(toggles.length).toBeGreaterThan(1);
    await toggles[1]!.trigger("click");
    await first.get('[data-test="git-search"]').setValue("a");
    first.unmount();
    expect(loadGitChangesPanelState("local", "i1:t1")?.query).toBe("a");

    const other = mount(GitChangesPanel, { props: { store, scope: secondScope } });
    await flushPromises();
    await flushPromises();
    expect((other.get('[data-test="git-search"]').element as HTMLInputElement).value).toBe("");
    other.unmount();

    const back = mount(GitChangesPanel, { props: { store, scope } });
    await flushPromises();
    await flushPromises();
    const input = back.get('[data-test="git-search"]');
    expect((input.element as HTMLInputElement).value).toBe("a");
    await input.setValue("");
    await flushPromises();
    const expanded = back.findAll(".git-group-toggle").map((toggle) => toggle.attributes("aria-expanded"));
    expect(expanded).toEqual(["true", "false"]);
  });
});
