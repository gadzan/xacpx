import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import ConversationWorktreePanel from "../components/ConversationWorktreePanel.vue";
import { createThreadEngine } from "../thread/store";
import { deferred, fakeClient, makeThread } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function mountPanel(handlers: Parameters<typeof fakeClient>[0]) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  store.setRecentNamespace("relay:alice");
  const wrapper = mount(ConversationWorktreePanel, {
    props: {
      store,
      scope,
      thread: makeThread({ id: "t1", workspaceId: "w1" }),
      locale: "en",
    },
  });
  return { fake, store, wrapper };
}

const unbound = {
  isGit: true,
  bound: false,
  dirtyFiles: [],
  conflicts: [],
  ahead: 0,
  behind: 0,
  merging: false,
};

const bound = {
  isGit: true,
  bound: true,
  path: "/repo/.worktrees/t1",
  branch: "feat/topic",
  baseBranch: "main",
  dirtyFiles: ["src/a.ts"],
  conflicts: [],
  ahead: 2,
  behind: 1,
  merging: false,
};

describe("ConversationWorktreePanel", () => {
  it("degrades when the worktree plugin is unavailable", async () => {
    const { wrapper } = mountPanel({
      "plugin.worktree.status": () => {
        throw Object.assign(new Error("missing"), { status: 404 });
      },
    });
    await flushPromises();
    expect(wrapper.find("[data-test='worktree-unavailable']").exists()).toBe(true);
    expect(wrapper.find("[data-test='worktree-create-form']").exists()).toBe(false);
  });

  it("creates a worktree with the requested branch and base", async () => {
    let created = false;
    const { fake, wrapper } = mountPanel({
      "plugin.worktree.status": () => created ? bound : unbound,
      "plugin.worktree.create": () => {
        created = true;
        return { worktree: { path: "/repo/.worktrees/t1", branch: "feat/new", baseBranch: "main", sourceRoot: "/repo" } };
      },
    });
    await flushPromises();

    await wrapper.get("[data-test='worktree-branch-name']").setValue("feat/new");
    await wrapper.get("[data-test='worktree-base-branch']").setValue("main");
    await wrapper.get("[data-test='worktree-create-form']").trigger("submit");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugin.worktree.create")).toMatchObject({
      name: "plugin.worktree.create",
      input: { instanceId: "i1", threadId: "t1", branchName: "feat/new", baseBranch: "main" },
    });
    expect(wrapper.get("[data-test='worktree-status']").text()).toContain("/repo/.worktrees/t1");
    expect(wrapper.get("[data-test='worktree-notice']").text()).toContain("Worktree created");
  });

  it("previews a clean merge and rewrites the target branch", async () => {
    const { fake, wrapper } = mountPanel({
      "plugin.worktree.status": () => bound,
      "plugin.worktree.mergePreview": () => ({ clean: true, targetBranch: "main", changedFiles: ["src/a.ts"], conflicts: [] }),
    });
    await flushPromises();

    await wrapper.get("[data-test='worktree-target']").setValue("release");
    await wrapper.get("[data-test='worktree-preview']").trigger("click");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugin.worktree.mergePreview")).toMatchObject({
      name: "plugin.worktree.mergePreview",
      input: { instanceId: "i1", threadId: "t1", targetBranch: "release" },
    });
    expect(wrapper.get("[data-test='worktree-preview-summary']").text().toLowerCase()).toContain("clean");
    expect(wrapper.get("[data-test='worktree-preview-result']").text()).toContain("src/a.ts");
  });

  it("surfaces merge conflicts and then reports a successful merge", async () => {
    let conflicts = true;
    const { fake, wrapper } = mountPanel({
      "plugin.worktree.status": () => bound,
      "plugin.worktree.merge": () => conflicts
        ? { merged: false, conflicts: ["src/a.ts"] }
        : { merged: true, commit: "abc123" },
    });
    await flushPromises();

    await wrapper.get("[data-test='worktree-merge']").trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-test='worktree-preview-summary']").text().toLowerCase()).toContain("conflict");
    expect(wrapper.get("[data-test='worktree-conflicts']").text()).toContain("src/a.ts");

    conflicts = false;
    await wrapper.get("[data-test='worktree-merge']").trigger("click");
    await flushPromises();
    expect(wrapper.get("[data-test='worktree-notice']").text()).toContain("Merged");
    expect(fake.calls.filter((call) => call.name === "plugin.worktree.merge")).toHaveLength(2);
  });

  it("continues an in-progress merge and cleans up with the branch", async () => {
    let merging = true;
    const { fake, wrapper } = mountPanel({
      "plugin.worktree.status": () => merging
        ? { ...bound, merging: true, conflicts: ["src/a.ts"] }
        : { ...bound, merging: false, conflicts: [] },
      "plugin.worktree.continueMerge": () => {
        merging = false;
        return { merged: true, commit: "abc123" };
      },
      "plugin.worktree.cleanup": () => {
        merging = false;
        return { cleaned: true, branchDeleted: true };
      },
    });
    await flushPromises();

    expect(wrapper.find("[data-test='worktree-continue']").exists()).toBe(true);
    expect(wrapper.find("[data-test='worktree-merge']").attributes("disabled")).toBeDefined();
    await wrapper.get("[data-test='worktree-continue']").trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.worktree.continueMerge")).toBe(true);
    expect(wrapper.get("[data-test='worktree-notice']").text()).toContain("Merged");

    await wrapper.get("[data-test='worktree-delete-branch']").setValue(true);
    await wrapper.get("[data-test='worktree-cleanup']").trigger("click");
    await flushPromises();
    expect(fake.calls.at(-2)).toMatchObject({
      name: "plugin.worktree.cleanup",
      input: { instanceId: "i1", threadId: "t1", deleteBranch: true },
    });
    expect(wrapper.get("[data-test='worktree-notice']").text()).toContain("cleaned");
  });

  it("aborts an in-progress merge", async () => {
    let merging = true;
    const { fake, wrapper } = mountPanel({
      "plugin.worktree.status": () => ({ ...bound, merging }),
      "plugin.worktree.abortMerge": () => {
        merging = false;
        return { aborted: true };
      },
    });
    await flushPromises();

    await wrapper.get("[data-test='worktree-abort']").trigger("click");
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "plugin.worktree.abortMerge")).toBe(true);
    expect(wrapper.find("[data-test='worktree-abort']").exists()).toBe(false);
  });

  it("drops a merge preview that arrives after the account changed", async () => {
    const pending = deferred<{ clean: boolean; targetBranch: string; changedFiles: string[]; conflicts: string[] }>();
    const { store, wrapper } = mountPanel({
      "plugin.worktree.status": () => bound,
      "plugin.worktree.mergePreview": () => pending.promise,
    });
    await flushPromises();

    await wrapper.get("[data-test='worktree-preview']").trigger("click");
    await flushPromises();
    store.setRecentNamespace("relay:bob");
    pending.resolve({ clean: true, targetBranch: "main", changedFiles: ["src/a.ts"], conflicts: [] });
    await flushPromises();

    expect(wrapper.find("[data-test='worktree-preview-result']").exists()).toBe(false);
    expect(wrapper.find("[data-test='worktree-preview-summary']").exists()).toBe(false);
  });

  it("drops a create result that arrives after the account changed", async () => {
    const pending = deferred<{ worktree: Record<string, string> }>();
    let created = false;
    const { store, wrapper } = mountPanel({
      "plugin.worktree.status": () => created ? bound : unbound,
      "plugin.worktree.create": () => {
        created = true;
        return pending.promise;
      },
    });
    await flushPromises();

    await wrapper.get("[data-test='worktree-create-form']").trigger("submit");
    await flushPromises();
    store.setRecentNamespace("relay:bob");
    pending.resolve({ worktree: { path: "/repo/.worktrees/t1", branch: "feat/new" } });
    await flushPromises();

    expect(wrapper.find("[data-test='worktree-notice']").exists()).toBe(false);
  });
});
