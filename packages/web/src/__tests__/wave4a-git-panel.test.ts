import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import GitChangesPanel from "../components/GitChangesPanel.vue";
import { confirm } from "../lib/use-confirm";
import { createThreadEngine } from "../thread/store";
import { deferred, fakeClient, makeWorkspace } from "./thread/helpers";

const scope = { instanceId: "i1", threadId: "t1" };

vi.mock("../lib/use-confirm", () => ({
  confirm: vi.fn().mockResolvedValue(true),
}));

function manifest(enabled = true) {
  return { id: "plugin-files", name: "Git", version: "1.0.0", enabled, revision: 1, rpcs: [] };
}

function setup(options: { enabled?: boolean; notGit?: boolean } = {}) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest(options.enabled ?? true)] }),
    "plugins.set": () => ({ plugin: manifest(true) }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.git.status": () => {
      if (options.notGit) throw { code: "not-a-git-repo", message: "not-a-git-repo" };
      return {
        workspaceId: "repo",
        branch: "main",
        detached: false,
        upstream: "origin/main",
        ahead: 2,
        behind: 1,
        staged: ["staged.ts"],
        unstaged: ["changed.ts"],
        untracked: ["new.ts"],
        conflicted: [],
        files: [
          { path: "staged.ts", index: "M", worktree: " ", conflicted: false },
          { path: "changed.ts", index: " ", worktree: "M", conflicted: false },
          { path: "new.ts", index: "?", worktree: "?", conflicted: false },
        ],
        truncated: false,
      };
    },
    "plugin.git.branches": () => ({ current: "main", branches: ["main", "release"] }),
    "plugin.git.stage": () => ({ paths: [] }),
    "plugin.git.unstage": () => ({ paths: [] }),
    "plugin.git.discard": () => ({ paths: [] }),
    "plugin.git.untrack": () => ({ paths: [] }),
    "plugin.git.checkout": () => ({ branch: "release" }),
    "plugin.git.createBranch": () => ({ name: "feature" }),
    "plugin.files.delete": () => ({ path: "new.ts", deleted: true, ok: true }),
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountPanel(options: Parameters<typeof setup>[0] = {}) {
  const { fake, store } = setup(options);
  await store.loadWorkspaces(scope);
  const wrapper = mount(GitChangesPanel, { props: { store, scope } });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

describe("GitChangesPanel", () => {
  it("shows branch, ahead/behind and every change group", async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.get('[data-test="git-branch"]').element).toHaveProperty("value", "main");
    expect(wrapper.get('[data-test="git-summary"]').text()).toContain("↑2 ↓1");
    expect(wrapper.text()).toContain("Staged");
    expect(wrapper.text()).toContain("Unstaged");
    expect(wrapper.text()).toContain("Untracked");
  });

  it("opens a file diff and stages or unstages paths through the plugin", async () => {
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="git-file"][data-path="changed.ts"]').trigger("click");
    expect(wrapper.emitted("open-diff")?.[0]).toEqual([{ path: "changed.ts" }]);

    await wrapper.get('[data-test="git-stage"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.git.stage")).toBe(true);

    await wrapper.get('[data-test="git-file"][data-path="staged.ts"]').trigger("click");
    await wrapper.get('[data-test="git-unstage"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.git.unstage")).toBe(true);
  });

  it("discards a tracked file and deletes an untracked one only after confirmation", async () => {
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="git-file"][data-path="new.ts"]').trigger("click");
    const discardButtons = wrapper.findAll('[data-test="git-discard"]');
    expect(discardButtons.length).toBeGreaterThan(0);
    await discardButtons.at(-1)!.trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.files.delete")).toBe(true);
  });

  it("aborts a discard when the account changes during confirmation", async () => {
    const pending = deferred<boolean>();
    vi.mocked(confirm).mockImplementationOnce(() => pending.promise);
    const { fake, store, wrapper } = await mountPanel();
    await wrapper.get('[data-test="git-file"][data-path="changed.ts"]').trigger("click");
    await wrapper.get('[data-test="git-discard"]').trigger("click");

    store.setRecentNamespace("relay:bob");
    pending.resolve(true);
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "plugin.git.discard")).toBe(false);
  });

  it("aborts an untracked delete when the target changes during confirmation", async () => {
    const pending = deferred<boolean>();
    vi.mocked(confirm).mockImplementationOnce(() => pending.promise);
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="git-file"][data-path="new.ts"]').trigger("click");
    await wrapper.findAll('[data-test="git-discard"]').at(-1)!.trigger("click");

    await wrapper.setProps({ scope: { instanceId: "i2", threadId: "t2" } });
    pending.resolve(true);
    await flushPromises();

    expect(fake.calls.some((call) => call.name === "plugin.files.delete")).toBe(false);
  });

  it("switches branch and creates a new one", async () => {
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="git-branch"]').setValue("release");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.git.checkout")?.input).toMatchObject({ branch: "release" });

    await wrapper.get('[data-test="git-new-branch"]').trigger("click");
    await wrapper.get('[data-test="git-new-branch-name"]').setValue("feature/x");
    await wrapper.get('[data-test="git-submit-branch"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.git.createBranch")?.input).toMatchObject({ name: "feature/x" });
  });

  it("turns a non-Git workspace into a calm note, not an error banner", async () => {
    const { wrapper } = await mountPanel({ notGit: true });
    expect(wrapper.find('[data-test="git-not-repo"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="git-error"]').exists()).toBe(false);
  });

  it("shows the disabled state and can enable the Git plugin", async () => {
    const { fake, wrapper } = await mountPanel({ enabled: false });
    expect(wrapper.find('[data-test="git-disabled"]').exists()).toBe(true);
    await wrapper.get('[data-test="git-enable"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugins.set")).toBe(true);
  });
});
