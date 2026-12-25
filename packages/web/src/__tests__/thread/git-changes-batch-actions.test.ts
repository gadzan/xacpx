import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import GitChangesPanel from "../../components/GitChangesPanel.vue";
import { createThreadEngine } from "../../thread/store";
import { i18n } from "../../i18n";
import { deferred, fakeClient, makeWorkspace } from "./helpers";
import { resetFilesPanelState } from "../../lib/files-panel-state";

const scope = { instanceId: "i1", threadId: "t1" };

beforeEach(() => { resetFilesPanelState(); });

vi.mock("../../lib/use-confirm", () => ({
  confirm: vi.fn().mockResolvedValue(true),
}));

function manifest(enabled = true) {
  return { id: "plugin-files", name: "Git", version: "1.0.0", enabled, revision: 1, rpcs: [] };
}

const STATUS = {
  workspaceId: "repo",
  branch: "main",
  detached: false,
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  staged: ["staged-a.ts", "staged-b.ts"],
  unstaged: ["changed-a.ts", "other.ts"],
  untracked: ["new-a.ts"],
  conflicted: ["clash.ts"],
  files: [
    { path: "staged-a.ts", index: "M", worktree: " ", conflicted: false },
    { path: "staged-b.ts", index: "M", worktree: " ", conflicted: false },
    { path: "changed-a.ts", index: " ", worktree: "M", conflicted: false },
    { path: "other.ts", index: " ", worktree: "M", conflicted: false },
    { path: "new-a.ts", index: "?", worktree: "?", conflicted: false },
    { path: "clash.ts", index: "U", worktree: "U", conflicted: true },
  ],
  truncated: false,
};

function setup(extra: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "plugins.set": () => ({ plugin: manifest(true) }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "plugin.git.status": () => STATUS,
    "plugin.git.branches": () => ({ current: "main", branches: ["main"] }),
    "plugin.git.stage": () => ({ paths: [] }),
    "plugin.git.unstage": () => ({ paths: [] }),
    "plugin.git.discard": () => ({ paths: [] }),
    "plugin.git.untrack": () => ({ paths: [] }),
    "plugin.files.delete": () => ({ path: "new-a.ts", deleted: true, ok: true }),
    ...extra,
  });
  return { fake, store: createThreadEngine(fake.client) };
}

async function mountPanel(extra?: Record<string, (input: unknown) => unknown>) {
  const { fake, store } = setup(extra);
  await store.loadWorkspaces(scope);
  const wrapper = mount(GitChangesPanel, { attachTo: document.body, props: { store, scope } });
  await flushPromises();
  await flushPromises();
  return { fake, store, wrapper };
}

const gitCalls = (fake: ReturnType<typeof setup>["fake"], name: string) =>
  fake.calls.filter((call) => call.name === name);

describe("GitChangesPanel batch actions", () => {
  it("shows unstage-all for the staged group with no search and calls unstage with all staged paths", async () => {
    const { fake, wrapper } = await mountPanel();
    const btn = wrapper.get('[data-test="git-unstage-all"]');
    expect(btn.text()).toContain("Unstage all");
    await btn.trigger("click");
    await flushPromises();
    const calls = gitCalls(fake, "plugin.git.unstage");
    expect(calls).toHaveLength(1);
    expect((calls[0]!.input as { paths: string[] }).paths).toEqual(["staged-a.ts", "staged-b.ts"]);
    wrapper.unmount();
  });

  it("never shows batch buttons on the conflicted group", async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.findAll('[data-test="git-stage-all"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="git-unstage-all"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="git-stage-matching"]').length + wrapper.findAll('[data-test="git-unstage-matching"]').length).toBe(0);
    wrapper.unmount();
  });

  it("in search mode stages/unstages only the matching paths", async () => {
    const { fake, wrapper } = await mountPanel();
    await wrapper.get('[data-test="git-search"]').setValue(".ts");
    await nextTick();
    expect(wrapper.find('[data-test="git-stage-all"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="git-unstage-all"]').exists()).toBe(false);
    await wrapper.get('[data-test="git-search"]').setValue("staged-a");
    await nextTick();
    const unstageMatching = wrapper.get('[data-test="git-unstage-matching"]');
    expect(unstageMatching.text()).toContain("Unstage matching (1)");
    await unstageMatching.trigger("click");
    await flushPromises();
    expect((gitCalls(fake, "plugin.git.unstage")[0]!.input as { paths: string[] }).paths).toEqual(["staged-a.ts"]);

    await wrapper.get('[data-test="git-search"]').setValue("changed");
    await nextTick();
    const stageMatching = wrapper.get('[data-test="git-stage-matching"]');
    expect(stageMatching.text()).toContain("Stage matching (1)");
    await stageMatching.trigger("click");
    await flushPromises();
    expect((gitCalls(fake, "plugin.git.stage")[0]!.input as { paths: string[] }).paths).toEqual(["changed-a.ts"]);
    wrapper.unmount();
  });

  it("disables every batch button while an operation is in flight and ignores repeat clicks", async () => {
    const gate = deferred<{ paths: string[] }>();
    const { fake, wrapper } = await mountPanel({
      "plugin.git.unstage": () => gate.promise,
    });
    const btn = wrapper.get('[data-test="git-unstage-all"]');
    await btn.trigger("click");
    await nextTick();
    expect((btn.element as HTMLButtonElement).disabled).toBe(true);
    const stageAll = wrapper.get('[data-test="git-stage-all"]');
    expect((stageAll.element as HTMLButtonElement).disabled).toBe(true);
    await btn.trigger("click");
    await stageAll.trigger("click");
    await nextTick();
    expect(gitCalls(fake, "plugin.git.unstage")).toHaveLength(1);
    expect(gitCalls(fake, "plugin.git.stage")).toHaveLength(0);
    gate.resolve({ paths: [] });
    await flushPromises();
    expect((wrapper.get('[data-test="git-unstage-all"]').element as HTMLButtonElement).disabled).toBe(false);
    wrapper.unmount();
  });
});

describe("GitChangesPanel search clear", () => {
  it("shows the inline clear only with a query, clears and refocuses on click", async () => {
    const { wrapper } = await mountPanel();
    expect(wrapper.find('[data-test="git-search-clear"]').exists()).toBe(false);
    await wrapper.get('[data-test="git-search"]').setValue("changed");
    await nextTick();
    const clear = wrapper.get('[data-test="git-search-clear"]');
    await clear.trigger("click");
    await nextTick();
    expect((wrapper.get('[data-test="git-search"]').element as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(wrapper.get('[data-test="git-search"]').element);
    expect(wrapper.find('[data-test="git-stage-all"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("Escape in the search box clears only the query (and not during IME composition)", async () => {
    const { wrapper } = await mountPanel();
    const input = wrapper.get('[data-test="git-search"]').element as HTMLInputElement;
    await wrapper.get('[data-test="git-search"]').setValue("changed");
    await nextTick();
    input.focus();
    const composing = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, isComposing: true });
    input.dispatchEvent(composing);
    await nextTick();
    expect(input.value).toBe("changed");
    expect(composing.defaultPrevented).toBe(false);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    await nextTick();
    expect(input.value).toBe("");
    expect(escape.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    // Empty box: Escape is released to the surrounding drawer.
    const release = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(release);
    expect(release.defaultPrevented).toBe(false);
    wrapper.unmount();
  });

  it("labels the batch buttons in Chinese too", async () => {
    i18n.global.locale.value = "zh-CN";
    try {
    const { wrapper } = await mountPanel();
    expect(wrapper.get('[data-test="git-unstage-all"]').text()).toContain("全部取消暂存");
    await wrapper.get('[data-test="git-search"]').setValue("changed");
    await nextTick();
    expect(wrapper.get('[data-test="git-stage-matching"]').text()).toContain("暂存匹配项 (1)");
    wrapper.unmount();
    } finally {
      i18n.global.locale.value = "en";
    }
  });
});
