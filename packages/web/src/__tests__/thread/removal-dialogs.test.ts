import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import BotRemovalDialog from "../../components/BotRemovalDialog.vue";
import GroupRemovalDialog from "../../components/GroupRemovalDialog.vue";
import { createThreadEngine } from "../../thread/store";
import {
  deferred,
  fakeClient,
  makeThread,
} from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const wrappers: VueWrapper[] = [];

function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}

function botThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "direct",
    title: "Helper Bot",
    profileId: "pf-1",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

function groupThread(overrides: Partial<Thread> = {}): Thread {
  return makeThread({
    id: "t1",
    kind: "group",
    title: "Review crew",
    workspaceId: "w1",
    settings: {},
    ...overrides,
  });
}

function engineWith(handlers: Record<string, (input: unknown) => unknown>) {
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

function query<T extends HTMLElement = HTMLElement>(selector: string): T {
  return document.querySelector(selector) as T;
}

beforeEach(() => {
  wrappers.splice(0);
  vi.clearAllMocks();
});

describe("BotRemovalDialog", () => {
  it("shows the bot identity and never offers to delete a public workspace", async () => {
    const thread = botThread();
    const { store, fake } = engineWith({
      "plugin.bots.removeImpact": () => ({
        topicCount: 2,
        groups: [{ threadId: "g1", title: "Review crew" }],
        activeTurnCount: 1,
        workspace: { workspaceId: "w1", name: "shared", path: "D:/shared", managed: false },
      }),
      "plugin.bots.remove": () => ({ removed: true, warnings: [] }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();

    expect(query('[data-test="bot-removal-avatar"]')).not.toBeNull();
    expect(query('[data-test="bot-removal-impact"]').textContent).toContain("2");
    expect(query('[data-test="bot-removal-groups"]').textContent).toContain("Review crew");
    expect(query('[data-test="bot-removal-active"]').textContent).toContain("stopped");
    expect(query('[data-test="bot-removal-delete-workspace"]')).toBeNull();
    expect(query('[data-test="bot-removal-workspace-protected"]').textContent).toContain("never deleted");

    query<HTMLButtonElement>('[data-test="bot-removal-confirm"]').click();
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "plugin.bots.remove")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      deleteWorkspace: false,
    });
    expect(query('[data-test="bot-removal-done"]')).not.toBeNull();
  });

  it("keeps the chosen options when the parent re-renders with an equal scope", async () => {
    const thread = botThread();
    const { store, fake } = engineWith({
      "plugin.bots.removeImpact": () => ({ topicCount: 1, groups: [], activeTurnCount: 0 }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();
    query<HTMLInputElement>('[data-test="bot-removal-topics"] input[value="archive"]').click();
    await nextTick();
    const before = fake.calls.filter((call) => call.name === "plugin.bots.removeImpact").length;

    await wrapper.setProps({ scope: { ...scope }, thread: { ...thread } });
    await flushPromises();

    expect(fake.calls.filter((call) => call.name === "plugin.bots.removeImpact")).toHaveLength(before);
    expect(query<HTMLInputElement>('[data-test="bot-removal-topics"] input[value="archive"]').checked).toBe(true);
  });

  it("locks closing and re-entry while removal is running", async () => {
    const thread = botThread();
    const pending = deferred<Record<string, unknown>>();
    const { store, fake } = engineWith({
      "plugin.bots.removeImpact": () => ({ topicCount: 0, groups: [], activeTurnCount: 0 }),
      "plugin.bots.remove": () => pending.promise,
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();

    const confirm = query<HTMLButtonElement>('[data-test="bot-removal-confirm"]');
    confirm.click();
    confirm.click();
    await nextTick();
    expect(fake.calls.filter((call) => call.name === "plugin.bots.remove")).toHaveLength(1);
    expect(query<HTMLButtonElement>('[data-test="bot-removal-close"]').disabled).toBe(true);
    expect(query<HTMLButtonElement>('[data-test="bot-removal-cancel"]').disabled).toBe(true);

    query<HTMLButtonElement>('[data-test="bot-removal-close"]').click();
    query<HTMLButtonElement>('[data-test="bot-removal-cancel"]').click();
    query('[data-test="bot-removal-dialog"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(wrapper.emitted("close")).toBeUndefined();

    pending.resolve({ removed: true, warnings: [] });
    await flushPromises();
    expect(query('[data-test="bot-removal-done"]')).not.toBeNull();
    query<HTMLButtonElement>('[data-test="bot-removal-done"]').click();
    await flushPromises();
    expect(wrapper.emitted("removed")).toHaveLength(1);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("keeps the chosen options after a failure and retries in place", async () => {
    const thread = botThread();
    let attempts = 0;
    const { store, fake } = engineWith({
      "plugin.bots.removeImpact": () => ({
        topicCount: 1,
        groups: [{ threadId: "g1", title: "Review crew" }],
        activeTurnCount: 0,
        workspace: { workspaceId: "w2", name: "bots/helper", path: "D:/bots/helper", managed: true, occupiedByThreads: 0 },
      }),
      "plugin.bots.remove": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("disk busy");
        return { removed: true, topicsArchived: 1, groupsDetached: 1, workspaceDeleted: true, warnings: [] };
      },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();

    const archive = query<HTMLInputElement>('[data-test="bot-removal-topics"] input[value="archive"]');
    archive.click();
    const workspace = query<HTMLInputElement>('[data-test="bot-removal-delete-workspace"] input');
    workspace.click();
    await nextTick();
    query<HTMLButtonElement>('[data-test="bot-removal-confirm"]').click();
    await flushPromises();

    expect(query('[data-test="bot-removal-error"]').textContent).toContain("disk busy");
    expect(query('[data-test="bot-removal-retry"]')).not.toBeNull();
    expect(query('[data-test="bot-removal-done"]')).toBeNull();
    expect(query<HTMLInputElement>('[data-test="bot-removal-topics"] input[value="archive"]').checked).toBe(true);
    expect(query<HTMLInputElement>('[data-test="bot-removal-delete-workspace"] input').checked).toBe(true);

    query<HTMLButtonElement>('[data-test="bot-removal-retry"]').click();
    await flushPromises();
    const removals = fake.calls.filter((call) => call.name === "plugin.bots.remove");
    expect(removals).toHaveLength(2);
    expect(removals[1]?.input).toMatchObject({ topics: "archive", deleteWorkspace: true, detachGroups: true });
    expect(query('[data-test="bot-removal-error"]')).toBeNull();
    expect(query('[data-test="bot-removal-done"]')).not.toBeNull();
  });

  it("ignores a removal result after the visible scope changes", async () => {
    const thread = botThread();
    const pending = deferred<Record<string, unknown>>();
    const { store } = engineWith({
      "plugin.bots.removeImpact": (input) => {
        const threadId = (input as { threadId: string }).threadId;
        return { topicCount: threadId === "t2" ? 7 : 1, groups: [], activeTurnCount: 0 };
      },
      "plugin.bots.remove": () => pending.promise,
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    const wrapper = track(mount(BotRemovalDialog, { props: { scope, store, thread }, attachTo: document.body }));
    await flushPromises();
    query<HTMLButtonElement>('[data-test="bot-removal-confirm"]').click();
    await nextTick();

    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      thread: { ...thread, id: "t2" },
    });
    await flushPromises();
    pending.resolve({ removed: true, warnings: [] });
    await flushPromises();

    expect(wrapper.emitted("removed")).toBeUndefined();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(query('[data-test="bot-removal-error"]')).toBeNull();
    expect(query('[data-test="bot-removal-impact"]').textContent).toContain("7");
  });

  it("uses the locale prop for the new risk and workspace copy", async () => {
    const thread = botThread();
    const { store } = engineWith({
      "plugin.bots.removeImpact": () => ({
        topicCount: 0,
        groups: [],
        activeTurnCount: 0,
        workspace: { workspaceId: "w1", name: "shared", managed: false },
      }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = thread;
    track(mount(BotRemovalDialog, { props: { scope, store, thread, locale: "zh" }, attachTo: document.body }));
    await flushPromises();

    expect(query('[data-test="bot-removal-dialog"]').textContent).toContain("不可撤销");
    expect(query('[data-test="bot-removal-workspace-protected"]').textContent).toContain("绝不会随 Bot 一起删除");
  });
});

describe("GroupRemovalDialog", () => {
  it("shows the group stack, impact summary and shared-workspace protection", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 3, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();

    expect(query('[data-test="group-removal-avatar"]')).not.toBeNull();
    expect(query('[data-test="group-removal-impact"]').textContent).toContain("3");
    expect(query('[data-test="group-removal-workspace"]').textContent).toContain("shared workspace");
    expect(query('[data-test="group-removal-delete"]').hasAttribute("disabled")).toBe(false);
  });

  it("keeps the dialog open on failure and retries permanent deletion in place", async () => {
    const group = groupThread({ revision: 5 });
    let attempts = 0;
    const { store, fake } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 1, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 }),
      "threads.delete": () => {
        attempts += 1;
        if (attempts === 1) throw new Error("worktree busy");
        return { ok: true };
      },
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();

    query<HTMLButtonElement>('[data-test="group-removal-delete"]').click();
    await flushPromises();
    expect(query('[data-test="group-removal-error"]').textContent).toContain("worktree busy");
    expect(query('[data-test="group-removal-retry"]')).not.toBeNull();
    expect(wrapper.emitted("close")).toBeUndefined();

    query<HTMLButtonElement>('[data-test="group-removal-retry"]').click();
    await flushPromises();
    const deletes = fake.calls.filter((call) => call.name === "threads.delete");
    expect(deletes).toHaveLength(2);
    expect(deletes[1]?.input).toMatchObject({ mode: "delete", expectedRevision: 5 });
    expect(wrapper.emitted("removed")?.[0]).toEqual(["deleted"]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("locks closing and duplicate deletion while the group delete is running", async () => {
    const group = groupThread();
    const pending = deferred<{ ok: boolean }>();
    const { store, fake } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 0, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 }),
      "threads.delete": () => pending.promise,
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();

    const remove = query<HTMLButtonElement>('[data-test="group-removal-delete"]');
    remove.click();
    remove.click();
    await nextTick();
    expect(fake.calls.filter((call) => call.name === "threads.delete")).toHaveLength(1);
    expect(query<HTMLButtonElement>('[data-test="group-removal-close"]').disabled).toBe(true);
    expect(query<HTMLButtonElement>('[data-test="group-removal-cancel"]').disabled).toBe(true);
    expect(query<HTMLButtonElement>('[data-test="group-removal-archive"]').disabled).toBe(true);

    query<HTMLButtonElement>('[data-test="group-removal-close"]').click();
    query<HTMLButtonElement>('[data-test="group-removal-cancel"]').click();
    query('[data-test="group-removal-dialog"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    expect(wrapper.emitted("close")).toBeUndefined();

    pending.resolve({ ok: true });
    await flushPromises();
    expect(wrapper.emitted("removed")?.[0]).toEqual(["deleted"]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("drops an in-flight group delete after switching threads and reloads the new impact", async () => {
    const group = groupThread();
    const pending = deferred<{ ok: boolean }>();
    const { store } = engineWith({
      "plugin.groups.removeImpact": (input) => {
        const threadId = (input as { threadId: string }).threadId;
        return { topicCount: threadId === "t2" ? 4 : 1, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 };
      },
      "threads.delete": () => pending.promise,
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    const wrapper = track(mount(GroupRemovalDialog, { props: { scope, store, thread: group }, attachTo: document.body }));
    await flushPromises();
    query<HTMLButtonElement>('[data-test="group-removal-delete"]').click();
    await nextTick();

    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      thread: { ...group, id: "t2" },
    });
    await flushPromises();
    pending.resolve({ ok: true });
    await flushPromises();

    expect(wrapper.emitted("removed")).toBeUndefined();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(query('[data-test="group-removal-error"]')).toBeNull();
    expect(query('[data-test="group-removal-impact"]').textContent).toContain("4");
  });

  it("uses the locale prop for the new shared-workspace copy", async () => {
    const group = groupThread();
    const { store } = engineWith({
      "plugin.groups.removeImpact": () => ({ topicCount: 0, activeMemberCount: 0, activeTurnCount: 0, worktreeCount: 0 }),
    });
    store.ensurePane(scope);
    store.pane(scope)!.thread = group;
    track(mount(GroupRemovalDialog, { props: { scope, store, thread: group, locale: "zh" }, attachTo: document.body }));
    await flushPromises();

    expect(query('[data-test="group-removal-workspace"]').textContent).toContain("共享工作区不会随群组一起删除");
  });
});
