import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import ConversationWorktreePanel from "../../components/ConversationWorktreePanel.vue";
import GitChangesPanel from "../../components/GitChangesPanel.vue";
import { createThreadEngine } from "../../thread/store";
import {
  deferred,
  fakeClient,
  makeThread,
  makeWorkspace,
  officialPluginManifests,
} from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const nextScope = { ...scope, threadId: "t2" };
const changed = "src/deeply/nested/project/folder/updated.ts";
const gitStatus = {
  workspaceId: "repo", branch: "main", detached: false, ahead: 0, behind: 0,
  staged: [changed], unstaged: [changed, "removed.ts"], untracked: ["new.ts"], conflicted: [],
  files: [
    { path: changed, index: "A", worktree: "M", conflicted: false },
    { path: "removed.ts", index: " ", worktree: "D", conflicted: false },
  ],
  truncated: false,
};
const worktree = {
  isGit: true, bound: true, path: "/repo/.worktrees/t1", branch: "feat/one",
  baseBranch: "main", dirtyFiles: [], conflicts: [], ahead: 0, behind: 0, merging: false,
};

async function mountGit(handlers: Parameters<typeof fakeClient>[0] = {}) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: officialPluginManifests() }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.git.status": () => gitStatus,
    "plugin.git.branches": () => ({ branches: ["main"] }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  await store.loadWorkspaces(scope);
  const wrapper = mount(GitChangesPanel, { props: { store, scope } });
  await flushPromises();
  return { wrapper, fake };
}

function mountWorktree(handlers: Parameters<typeof fakeClient>[0] = {}) {
  const fake = fakeClient({ "plugin.worktree.status": () => worktree, ...handlers });
  const thread = makeThread({
    id: scope.threadId, kind: "direct", workspaceId: "w1",
    settings: { botWorkspace: { managed: true, workspaceId: "w1", path: "/repo" } },
  });
  const wrapper = mount(ConversationWorktreePanel, {
    props: { store: createThreadEngine(fake.client), scope, thread, locale: "en" },
  });
  return { wrapper, fake };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Git changes filtering and reload", () => {
  it("filters by path, counts matches, and shows separate index/worktree badges", async () => {
    const { wrapper } = await mountGit();
    expect(wrapper.get('[data-test="git-change-count"]').text()).toContain("3 files");
    const search = wrapper.get('[data-test="git-search"]');
    await search.setValue("NESTED/project");
    const rows = wrapper.findAll('[data-test="git-file"]');
    expect(rows.map((row) => row.attributes("data-path"))).toEqual([changed, changed]);
    expect(rows.map((row) => row.get(".git-badge").text())).toEqual(["A", "M"]);
    expect(wrapper.findAll(".git-group-count").map((count) => count.text())).toEqual(["1", "1 / 2"]);
    await rows[0]!.trigger("click");
    expect(wrapper.emitted("open-diff")?.[0]).toEqual([{ path: changed, staged: true }]);
    await search.setValue("missing");
    expect(wrapper.get('[data-test="git-no-matches"]').text()).toContain("No matching files");
    await wrapper.get('[data-test="git-clear-search"]').trigger("click");
    expect(wrapper.findAll('[data-test="git-file"]')).toHaveLength(4);
    wrapper.unmount();
  });

  it("retries a failed status request", async () => {
    let failed = true;
    const { wrapper } = await mountGit({
      "plugin.git.status": () => {
        if (failed) throw new Error("Status unavailable");
        return gitStatus;
      },
    });
    expect(wrapper.get('[data-test="git-error"]').text()).toContain("Status unavailable");
    failed = false;
    await wrapper.get('[data-test="git-retry"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="git-error"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="git-file"]')).toHaveLength(4);
    wrapper.unmount();
  });

  it("ignores a late branch error from another thread in the same workspace", async () => {
    const pending = deferred<{ branches: string[] }>();
    let count = 0;
    const { wrapper } = await mountGit({
      "plugin.git.branches": () => ++count === 1 ? pending.promise : { branches: ["main"] },
    });
    await wrapper.setProps({ scope: nextScope });
    await flushPromises();
    pending.reject(new Error("Old branch request failed"));
    await flushPromises();
    expect(wrapper.find('[data-test="git-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="git-branch"]').element).toHaveProperty("value", "main");
    wrapper.unmount();
  });
});

describe("Worktree status and operations", () => {
  it("labels the associated private workspace and copies the path", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { wrapper } = mountWorktree();
    await flushPromises();
    expect(wrapper.get('[data-test="worktree-private"]').text()).toBe("Private workspace");
    await wrapper.get('[data-test="worktree-copy-path"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(worktree.path);
    expect(wrapper.get('[data-test="worktree-copy-path"]').text()).toBe("Copied");
    wrapper.unmount();
  });

  it("falls back to the selected path when Clipboard API is unavailable", async () => {
    vi.stubGlobal("navigator", {});
    const execCommand = vi.fn(() => {
      expect(document.querySelector("textarea")?.value).toBe(worktree.path);
      return true;
    });
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    try {
      const { wrapper } = mountWorktree();
      await flushPromises();
      await wrapper.get('[data-test="worktree-copy-path"]').trigger("click");
      await flushPromises();
      expect(execCommand).toHaveBeenCalledWith("copy");
      expect(document.querySelector("textarea")).toBeNull();
      wrapper.unmount();
    } finally {
      Reflect.deleteProperty(document, "execCommand");
    }
  });

  it("drops a failed operation's retry when its inputs change", async () => {
    let fail = true;
    const { fake, wrapper } = mountWorktree({
      "plugin.worktree.status": () => ({ ...worktree, bound: true }),
      "plugin.worktree.mergePreview": () => {
        if (fail) throw new Error("Preview failed");
        return { clean: true, targetBranch: "release", changedFiles: [], conflicts: [] };
      },
    });
    await flushPromises();
    await wrapper.get('[data-test="worktree-target"]').setValue("staging");
    await wrapper.get('[data-test="worktree-preview"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="worktree-error"]').text()).toContain("Preview failed");
    expect(wrapper.find('[data-test="worktree-retry"]').exists()).toBe(true);

    await wrapper.get('[data-test="worktree-target"]').setValue("release");
    expect(wrapper.find('[data-test="worktree-retry"]').exists()).toBe(false);
    await wrapper.get('[data-test="worktree-preview"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.worktree.mergePreview").map((call) => call.input))
      .toEqual([{ ...scope, targetBranch: "staging" }, { ...scope, targetBranch: "release" }]);
    wrapper.unmount();
  });

  it("retries a failed merge with the current target branch", async () => {
    let fail = true;
    const { fake, wrapper } = mountWorktree({
      "plugin.worktree.merge": () => {
        if (fail) throw new Error("Merge failed");
        return { merged: false, conflicts: [] };
      },
    });
    await flushPromises();
    await wrapper.get('[data-test="worktree-target"]').setValue("release");
    await wrapper.get('[data-test="worktree-merge"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="worktree-error"]').text()).toContain("Merge failed");
    expect(wrapper.find('[data-test="worktree-retry"]').exists()).toBe(true);

    await wrapper.get('[data-test="worktree-target"]').setValue("stable");
    expect(wrapper.find('[data-test="worktree-retry"]').exists()).toBe(false);

    // No stale retry: editing the target requires clicking Merge again.
    fail = false;
    await wrapper.get('[data-test="worktree-merge"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.worktree.merge").map((call) => call.input))
      .toEqual([{ ...scope, targetBranch: "release" }, { ...scope, targetBranch: "stable" }]);
    wrapper.unmount();
  });
  it("clears a failed cleanup retry when the delete-branch choice changes", async () => {
    let fail = true;
    const { fake, wrapper } = mountWorktree({
      "plugin.worktree.cleanup": () => {
        if (fail) throw new Error("Cleanup failed");
        return { cleaned: true, branchDeleted: false };
      },
    });
    await flushPromises();
    await wrapper.get('[data-test="worktree-delete-branch"]').setValue(true);
    await wrapper.get('[data-test="worktree-cleanup"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="worktree-error"]').text()).toContain("Cleanup failed");
    expect(wrapper.find('[data-test="worktree-retry"]').exists()).toBe(true);

    await wrapper.get('[data-test="worktree-delete-branch"]').setValue(false);
    expect(wrapper.find('[data-test="worktree-retry"]').exists()).toBe(false);
    fail = false;
    await wrapper.get('[data-test="worktree-cleanup"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "plugin.worktree.cleanup").map((call) => call.input))
      .toEqual([{ ...scope, deleteBranch: true }, { ...scope }]);
    wrapper.unmount();
  });
});
