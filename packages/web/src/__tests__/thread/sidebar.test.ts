import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import BotAvatar from "../../components/BotAvatar.vue";
import GroupAvatarStack from "../../components/GroupAvatarStack.vue";
import { createThreadEngine } from "../../thread/store";
import { loadPinnedThreads } from "../../lib/sidebar-prefs";
import {
  fakeClient,
  makeEvent,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeTurn,
  makeWorkspace,
} from "./helpers";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  localStorage.clear();
});
beforeEach(() => localStorage.clear());

function setup(options: { paginateSessions?: boolean } = {}) {
  const sessions = [
    makeThread({ id: "session-old", title: "Older session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-02T00:00:00.000Z", nextSeq: 2 }),
    makeThread({ id: "session-new", title: "Newer session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-05T00:00:00.000Z", nextSeq: 1 }),
    makeThread({ id: "session-docs", title: "Docs session", kind: "session", workspaceId: "w2", switchTarget: { agent: "claude" }, updatedAt: "2026-12-03T00:00:00.000Z" }),
  ];
  const archived = makeThread({
    id: "session-archived",
    title: "Old work",
    kind: "session",
    status: "archived",
    workspaceId: "w1",
    executionDriver: "codex",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  const group = makeThread({
    id: "group-thread",
    title: "Review crew",
    kind: "group",
    workspaceId: "w1",
    updatedAt: "2026-12-03T00:00:00.000Z",
  });
  Object.assign(group, { settings: { members: [
    { id: "member-ada", name: "Ada", enabled: true },
    { id: "member-lin", name: "Lin", enabled: false },
  ] } });
  const topic = makeThread({
    id: "topic-thread",
    title: "Release plan",
    kind: "topic",
    parentThreadId: "group-thread",
    workspaceId: "w1",
    updatedAt: "2026-12-04T00:00:00.000Z",
  });
  const direct = makeThread({
    id: "direct-thread",
    title: "Helper Bot",
    kind: "direct",
    profileId: "codex",
    workspaceId: "w1",
    updatedAt: "2026-12-05T00:00:00.000Z",
  });
  Object.assign(direct, { settings: { avatar: {
    version: 1, kind: "character", shape: "nuage", color: "violet", expression: "curieux", motion: "auto",
  } } });
  const remote = makeThread({ id: "remote-thread", title: "Remote task", updatedAt: "2026-12-02T00:00:00.000Z" });
  const workspaces = [
    { ...makeWorkspace("w1"), name: "repo" },
    { ...makeWorkspace("w2"), name: "docs" },
  ];
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [
        makeRuntimeStatus("i1", { online: true, name: "Laptop" }),
        makeRuntimeStatus("i2", { online: false }),
      ],
    }),
    "threads.list": (input) => {
      const query = input as { instanceId?: string; kind?: string; cursor?: string };
      if (query.instanceId === "i2") return { items: [remote] };
      if (query.kind === "session") {
        if (options.paginateSessions) {
          return query.cursor === "cursor-1"
            ? { items: [sessions[1]] }
            : { items: [sessions[0]], nextCursor: "cursor-1" };
        }
        return { items: [...sessions, archived] };
      }
      if (query.kind === "direct") return { items: [direct] };
      if (query.kind === "group") return { items: [group] };
      if (query.kind === "topic") return { items: [topic] };
      return { items: [] };
    },
    "workspaces.list": () => ({ workspaces }),
    "threads.update": (input) => ({
      thread: makeThread({
        id: (input as { threadId: string }).threadId,
        title: (input as { title: string }).title,
        revision: 2,
      }),
    }),
    "threads.archive": (input) => ({
      thread: makeThread({
        id: (input as { threadId: string }).threadId,
        title: "Older session",
        status: (input as { archived: boolean }).archived ? "archived" : "active",
        revision: 2,
      }),
    }),
    "threads.delete": () => ({ ok: true as const }),
  });
  return { store: createThreadEngine(fake.client), fake };
}

async function mountSidebar(options: { activeScope?: { instanceId: string; threadId: string } | null; paginateSessions?: boolean } = {}) {
  const { store, fake } = setup(options);
  const wrapper = mount(ThreadSidebar, {
    props: { store, ...(options.activeScope ? { activeScope: options.activeScope } : {}) },
  });
  wrappers.push(wrapper);
  await flushPromises();
  await flushPromises();
  return { store, fake, wrapper };
}

describe("ThreadSidebar navigation", () => {
  it("separates Sessions from Bots and Groups, shows counts, and follows the active kind", async () => {
    const { wrapper } = await mountSidebar({ activeScope: { instanceId: "i1", threadId: "session-old" } });

    expect(wrapper.get('[data-test="sidebar-tab-sessions"]').classes()).toContain("active");
    expect(wrapper.get('[data-test="sessions-tab-count"]').text()).toBe("5");
    expect(wrapper.get('[data-test="bots-tab-count"]').text()).toBe("3");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(false);

    await wrapper.get('[data-test="sidebar-tab-bots"]').trigger("click");
    expect(wrapper.get('[data-test="sidebar-tab-bots"]').classes()).toContain("active");
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(false);

    await wrapper.setProps({ activeScope: { instanceId: "i1", threadId: "session-new" } });
    await nextTick();
    expect(wrapper.get('[data-test="sidebar-tab-sessions"]').classes()).toContain("active");

    await wrapper.setProps({ activeScope: { instanceId: "i1", threadId: "direct-thread" } });
    await nextTick();
    expect(wrapper.get('[data-test="sidebar-tab-bots"]').classes()).toContain("active");
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').classes()).toContain("active");
  });

  it("groups sessions by machine, workspace and Agent, with independent archive and pagination controls", async () => {
    const { wrapper } = await mountSidebar({ paginateSessions: true });

    const machine = wrapper.get('[data-instance-id="i1"]');
    expect(machine.get(".thread-instance-name").text()).toBe("Laptop");
    expect(machine.findAll('[data-test="session-group-toggle"]')).toHaveLength(1);
    expect(machine.get('[data-test="session-group-toggle"]').attributes("data-group-key")).toBe("w1:codex");
    expect(machine.text()).toContain("repo");
    expect(machine.text()).toContain("codex");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-new"]').exists()).toBe(false);

    await wrapper.get('[data-test="session-load-more"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-new"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="session-load-more"]').exists()).toBe(false);
  });

  it("keeps archived sessions collapsed behind a per-group control and can collapse a group", async () => {
    const { wrapper } = await mountSidebar();

    expect(wrapper.findAll('[data-test="session-group-toggle"]').length).toBe(3);
    expect(wrapper.text()).toContain("repo");
    expect(wrapper.text()).toContain("docs");
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(false);

    await wrapper.get('[data-test="archive-toggle"][data-group-key="w1:codex"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(true);

    await wrapper.get('[data-test="session-group-toggle"][data-group-key="w1:codex"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(false);
  });

  it("renders Bots, Groups and nested Topics with real avatars and quick create actions", async () => {
    const { wrapper } = await mountSidebar();
    await wrapper.get('[data-test="sidebar-tab-bots"]').trigger("click");

    expect(wrapper.find('[data-test="thread-row-direct-thread"] [data-test="bot-avatar"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-row-direct-thread"]').getComponent(BotAvatar).props("avatar")).toMatchObject({
      shape: "nuage",
      color: "violet",
    });
    expect(wrapper.find('[data-test="thread-row-group-thread"] [data-test="group-avatar-stack"]').exists()).toBe(true);
    const groupAvatars = wrapper.getComponent(GroupAvatarStack);
    expect(groupAvatars.props("totalCount")).toBe(2);
    expect(groupAvatars.props("disabledCount")).toBe(1);
    expect(wrapper.get('[data-test="thread-row-topic-thread"]').attributes("data-depth")).toBe("1");

    const botOrder = () => wrapper.findAll('[data-test="thread-row-direct-thread"], [data-test="thread-row-group-thread"]')
      .map((row) => row.attributes("data-test"));
    expect(botOrder()).toEqual(["thread-row-direct-thread", "thread-row-group-thread"]);
    await wrapper.get('[data-test="thread-pin-group-thread"]').trigger("click");
    expect(botOrder()).toEqual(["thread-row-group-thread", "thread-row-direct-thread"]);

    await wrapper.get('[data-test="thread-create-direct"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "direct" });
    await wrapper.get('[data-test="thread-create-group"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "group" });
  });
});

describe("ThreadSidebar pins and badges", () => {
  it("pins a session first, persists it to localStorage, and restores it on remount", async () => {
    const first = await mountSidebar();
    const rowOrder = () => first.wrapper.findAll('[data-test="thread-row-session-old"], [data-test="thread-row-session-new"]')
      .map((row) => row.attributes("data-test"));
    expect(rowOrder()).toEqual(["thread-row-session-new", "thread-row-session-old"]);

    await first.wrapper.get('[data-test="thread-pin-session-old"]').trigger("click");
    expect(rowOrder()).toEqual(["thread-row-session-old", "thread-row-session-new"]);
    expect(loadPinnedThreads()).toContain("i1:session-old");
    expect(first.wrapper.find('[data-test="thread-row-session-old"] [data-test="thread-pinned"]').exists()).toBe(true);

    first.wrapper.unmount();
    wrappers.splice(wrappers.indexOf(first.wrapper), 1);
    const second = await mountSidebar();
    const restored = second.wrapper.findAll('[data-test="thread-row-session-old"], [data-test="thread-row-session-new"]')
      .map((row) => row.attributes("data-test"));
    expect(restored).toEqual(["thread-row-session-old", "thread-row-session-new"]);
  });

  it("pins from the row context menu as well as the inline control", async () => {
    const { wrapper } = await mountSidebar();
    await wrapper.get('[data-test="thread-row-session-old"]').trigger("contextmenu");
    expect(wrapper.find('[data-test="thread-context-menu"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-context-pin"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-old"] [data-test="thread-pinned"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-context-menu"]').exists()).toBe(false);
  });

  it("shows unread, Needs You and live elapsed badges from the pane state", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:02:05.000Z"));
    const clearSpy = vi.spyOn(window, "clearInterval");
    const { store, wrapper } = await mountSidebar();
    const scope = { instanceId: "i1", threadId: "session-old" };
    const pane = store.pane(scope)!;
    pane.nextSeq = 8;
    pane.interactions = [makeInteraction("session-old", { id: "needs-1" })];
    pane.turns = [makeTurn("session-old", { state: "running", createdAt: "2026-12-04T00:01:00.000Z" })];
    await nextTick();

    const row = wrapper.get('[data-test="thread-row-session-old"]');
    expect(row.get('[data-test="unread-badge"]').text()).toBe("6");
    expect(row.get('[data-test="needs-you-badge"]').text()).toBe("Needs You");
    expect(row.get('[data-test="live-turn-row"]').text()).toBe("1m 05s");

    wrapper.unmount();
    wrappers.splice(wrappers.indexOf(wrapper), 1);
    expect(clearSpy).toHaveBeenCalled();
  });
});
