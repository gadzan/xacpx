import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import type { Interaction } from "@ganglion/xacpx-relay-protocol";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import BotAvatar from "../../components/BotAvatar.vue";
import GroupAvatarStack from "../../components/GroupAvatarStack.vue";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { loadPinnedThreads, THREAD_PINS_STORAGE_KEY } from "../../lib/sidebar-prefs";
import {
  fakeClient,
  makeEvent,
  makeInteraction,
  makeRuntimeStatus,
  makeThread,
  makeWorkspace,
} from "./helpers";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  localStorage.clear();
});
beforeEach(() => localStorage.clear());

function manifest(overrides: Partial<WebPluginManifest> = {}): WebPluginManifest {
  return {
    id: "sidebar-plugin",
    name: "Sidebar plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/sidebar-plugin/web/asset.js",
    rpcs: [],
    ...overrides,
  };
}

function setup(options: { paginateSessions?: boolean; paginateAcrossGroups?: boolean; interactions?: Interaction[]; directDisabled?: boolean } = {}) {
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
  Object.assign(direct, { settings: {
    ...(options.directDisabled ? { disabled: true } : {}),
    avatar: {
      version: 1, kind: "character", shape: "nuage", color: "violet", expression: "curieux", motion: "auto",
    },
  } });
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
        if (options.paginateAcrossGroups) {
          return query.cursor === "cursor-1"
            ? { items: [sessions[1]] }
            : { items: [sessions[0], sessions[2]], nextCursor: "cursor-1" };
        }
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
    "interactions.list": () => ({ interactions: options.interactions ?? [] }),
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
    "threads.get": (input) => ({ thread: direct.id === (input as { threadId?: string }).threadId ? direct : group }),
    "plugin.bots.setDisabled": (input) => {
      const disabled = Boolean((input as { disabled?: boolean }).disabled);
      direct.settings = {
        ...(typeof direct.settings === "object" && direct.settings !== null && !Array.isArray(direct.settings) ? direct.settings : {}),
        disabled,
      };
      return { bot: { threadId: direct.id, disabled } };
    },
  });
  return { store: createThreadEngine(fake.client), fake };
}

async function mountSidebar(options: { activeScope?: { instanceId: string; threadId: string } | null; paginateSessions?: boolean; paginateAcrossGroups?: boolean; interactions?: Interaction[]; directDisabled?: boolean } = {}) {
  const { store, fake } = setup(options);
  const wrapper = mount(ThreadSidebar, {
    props: { store, ...(options.activeScope ? { activeScope: options.activeScope } : {}) },
  });
  wrappers.push(wrapper);
  await flushPromises();
  await flushPromises();
  return { store, fake, wrapper };
}

async function openRowMenu(wrapper: VueWrapper | DOMWrapper<Element>, threadId: string): Promise<DOMWrapper<Element>> {
  const row = wrapper.get(`[data-test="thread-row-${threadId}"]`);
  await row.get('[data-test="thread-row-menu"]').trigger("click");
  await nextTick();
  return row as DOMWrapper<Element>;
}

describe("ThreadSidebar navigation", () => {
  it("shows Bots & Groups above Sessions in one list, with counts, and keeps the active row highlighted across sorts", async () => {
    const { wrapper } = await mountSidebar({ activeScope: { instanceId: "i1", threadId: "session-old" } });

    expect(wrapper.find('[data-test="sidebar-tab-sessions"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-tab-bots"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="sessions-tab-count"]').text()).toBe("4");
    expect(wrapper.get('[data-test="bots-tab-count"]').text()).toBe("3");
    expect(wrapper.find('[data-test="sidebar-bots-title"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidebar-sessions-title"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
    const scroll = wrapper.get('.thread-sidebar-scroll');
    const botTitleIndex = scroll.html().indexOf('sidebar-bots-title');
    const sessionTitleIndex = scroll.html().indexOf('sidebar-sessions-title');
    expect(botTitleIndex).toBeGreaterThanOrEqual(0);
    expect(sessionTitleIndex).toBeGreaterThan(botTitleIndex);

    await wrapper.setProps({ activeScope: { instanceId: "i1", threadId: "session-new" } });
    await nextTick();
    expect(wrapper.get('[data-test="thread-row-session-new"]').classes()).toContain("active");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);

    await wrapper.setProps({ activeScope: { instanceId: "i1", threadId: "direct-thread" } });
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').classes()).toContain("active");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
  });

  it("search filters both bots and sessions, and empty sections disappear", async () => {
    const { wrapper } = await mountSidebar();
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Helper");
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidebar-bots-title"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidebar-sessions-title"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(false);
    expect(wrapper.find('[data-sidebar-section="sessions"]').exists()).toBe(false);

    expect(wrapper.find('[data-test="thread-sidebar-no-results"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-bots-view-trigger"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidebar-bots-view-toggle"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Older");
    await nextTick();
    expect(wrapper.find('[data-test="sidebar-bots-title"]').exists()).toBe(false);
    expect(wrapper.find('[data-sidebar-section="bots"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-sessions-title"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-bots-view-trigger"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="sessions-tab-count"]').text()).toBe("1");

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("no-such-thread-xyz");
    await nextTick();
    expect(wrapper.find('[data-test="thread-sidebar-no-results"]').text()).toContain("No results");
    expect(wrapper.find('[data-test="sidebar-bots-title"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-sessions-title"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="thread-create-direct"]').length).toBe(0);
  });

  it("gives a bot-less machine its own create menu beside a machine with bots", async () => {
    const { wrapper } = await mountSidebar();
    // i1 has bots, i2 has none: each instance header carries its own `+` create menu.
    expect(wrapper.find('[data-sidebar-section="bots"][data-instance-id="i1"] [data-test="sidebar-bots-create-trigger-i1"]').exists()).toBe(true);
    expect(wrapper.find('[data-sidebar-empty-bots][data-instance-id="i2"] [data-test="sidebar-bots-create-trigger-i2"]').exists()).toBe(true);
    expect(wrapper.find('[data-sidebar-section="bots"][data-instance-id="i2"]').exists()).toBe(false);

    await wrapper.get('[data-test="sidebar-bots-create-trigger-i2"]').trigger("click");
    await nextTick();
    const emptyDirect = wrapper.find('[data-test="thread-create-direct"][data-instance-id="i2"]');
    expect(emptyDirect.exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-create-group"][data-instance-id="i2"]').exists()).toBe(true);
    await emptyDirect.trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i2", kind: "direct" });

    await wrapper.get('[data-test="sidebar-bots-create-trigger-i2"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="thread-create-group"][data-instance-id="i2"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i2", kind: "group" });
  });

  it("hides create menus while searching and restores the bot-less machine's after clearing", async () => {
    const { wrapper } = await mountSidebar();
    // Search hits only a session on i1; i2 (no bots) must not offer create.
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Older");
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidebar-bots-create-trigger-i2"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-bots-create-trigger-i1"]').exists()).toBe(false);
    // i1's bots are all filtered out by this search, so its whole bots section is absent.
    expect(wrapper.find('[data-sidebar-section="bots"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-create-direct"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("");
    await nextTick();
    const restored = wrapper.find('[data-sidebar-empty-bots][data-instance-id="i2"] [data-test="sidebar-bots-create-trigger-i2"]');
    expect(restored.exists()).toBe(true);
    await restored.trigger("click");
    await nextTick();
    await wrapper.get('[data-test="thread-create-direct"][data-instance-id="i2"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i2", kind: "direct" });
  });

  it("keeps a visible machine's header create menu during search, drops it when its bots are filtered out, and restores after clearing", async () => {
    const { wrapper } = await mountSidebar();
    // Unfiltered today: the i1 bots section header has its `+` create menu.
    const i1Trigger = () => wrapper.find('[data-test="sidebar-bots-create-trigger-i1"]');
    expect(i1Trigger().exists()).toBe(true);

    // Search still shows an i1 bot (Helper Bot): the create menu stays, on i1.
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Helper");
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
    expect(i1Trigger().exists()).toBe(true);
    await i1Trigger().trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="thread-create-direct"][data-instance-id="i1"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-create-direct"][data-instance-id="i1"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "direct" });

    // Search filters all i1 bots out: no create trigger or menu remains.
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Older");
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-sidebar-section="bots"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-bots-create-trigger-i1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-create-direct"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-create-group"]').exists()).toBe(false);

    // Clearing restores the create menu on i1.
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("");
    await nextTick();
    expect(i1Trigger().exists()).toBe(true);
    await i1Trigger().trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="thread-create-group"][data-instance-id="i1"]').exists()).toBe(true);
  });

  it("keeps Bots and Sessions expansion independent per instance", async () => {
    const { wrapper } = await mountSidebar();
    const botsSection = wrapper.get('[data-sidebar-section="bots"][data-instance-id="i1"]');
    const sessionsSection = wrapper.get('[data-sidebar-section="sessions"][data-instance-id="i1"]');
    expect(botsSection.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
    expect(sessionsSection.find('[data-test="thread-row-session-old"]').exists()).toBe(true);

    await botsSection.get('.thread-instance-toggle').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);

    await wrapper.get('[data-sidebar-section="sessions"][data-instance-id="i1"] .thread-instance-toggle').trigger('click');
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sidebar-sessions-title"]').exists()).toBe(true);
  });

  it("keeps every idle row free of a rename field and shows the session Agent icon without a redundant kind tag", async () => {
    const { wrapper } = await mountSidebar();

    for (const id of ["session-old", "session-new", "session-docs"]) {
      const row = wrapper.get(`[data-test="thread-row-${id}"]`);
      expect(row.find('[data-test="thread-rename-input"]').exists()).toBe(false);
      expect(row.find(`[data-test="thread-kind-${id}"]`).exists()).toBe(false);
      expect(row.find('[data-test="agent-icon"]').exists()).toBe(true);
    }
    expect(wrapper.get('[data-test="thread-row-session-old"]').get('[data-test="agent-icon"]').attributes("data-driver")).toBe("codex");
    expect(wrapper.get('[data-test="thread-row-session-docs"]').get('[data-test="agent-icon"]').attributes("data-driver")).toBe("claude");
    const sessionRow = wrapper.get('[data-test="thread-row-session-old"]');
    expect(sessionRow.findAll('[data-test="thread-row-menu"]')).toHaveLength(1);
    expect(sessionRow.find('[data-test="thread-pin-session-old"]').exists()).toBe(false);
    expect(sessionRow.find('[data-test="thread-split"]').exists()).toBe(false);

    for (const id of ["direct-thread", "group-thread", "topic-thread"]) {
      expect(wrapper.get(`[data-test="thread-row-${id}"]`).find('[data-test="thread-rename-input"]').exists()).toBe(false);
    }
    expect(wrapper.find('[data-test="thread-kind-group-thread"]').exists()).toBe(true);
  });

  it("opens rename from the row menu and closes it on outside click or Escape", async () => {
    const { wrapper } = await mountSidebar();
    const row = await openRowMenu(wrapper, "session-old");

    expect(row.find('[data-test="thread-row-menu-panel"]').exists()).toBe(true);
    expect(row.find('[data-test="thread-rename-input"]').exists()).toBe(false);
    expect(row.get('[data-test="thread-row-menu"]').attributes("aria-expanded")).toBe("true");

    await row.get('[data-test="thread-rename"]').trigger("click");
    await nextTick();
    const input = row.get('[data-test="thread-rename-input"]');
    expect((input.element as HTMLInputElement).value).toBe("Older session");
    expect(row.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);

    await input.trigger("keydown", { key: "Escape" });
    expect(row.find('[data-test="thread-rename-input"]').exists()).toBe(false);

    const reopened = await openRowMenu(wrapper, "session-new");
    await reopened.get('[data-test="thread-row-menu-backdrop"]').trigger("click");
    expect(reopened.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);

    const escaped = await openRowMenu(wrapper, "session-new");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(escaped.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);
  });

  it("keeps the menu open for a second delete confirmation and cancels it when dismissed", async () => {
    const { fake, wrapper } = await mountSidebar();
    const row = await openRowMenu(wrapper, "session-old");

    await row.get('[data-test="thread-delete"]').trigger("click");
    await nextTick();
    expect(row.find('[data-test="thread-row-menu-panel"]').exists()).toBe(true);
    expect(row.get('[data-test="thread-delete"]').text()).toContain("Confirm delete thread");
    expect(fake.calls.filter((call) => call.name === "threads.delete")).toHaveLength(0);

    await row.get('[data-test="thread-row-menu-backdrop"]').trigger("click");
    await nextTick();
    expect(row.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);

    await openRowMenu(wrapper, "session-old");
    expect(wrapper.get('[data-test="thread-delete"]').text()).toContain("Delete thread");
  });

  it("groups sessions by machine and workspace, without splitting one project by Agent", async () => {
    const { wrapper } = await mountSidebar({ paginateSessions: true });

    const machine = wrapper.get('[data-sidebar-section="sessions"][data-instance-id="i1"]');
    expect(machine.get(".thread-instance-name").text()).toBe("Laptop");
    expect(machine.findAll('[data-test="session-group-toggle"]')).toHaveLength(1);
    expect(machine.get('[data-test="session-group-toggle"]').attributes("data-group-key")).toBe("w1");
    const groupHeader = machine.get('[data-test="session-group-toggle"]');
    expect(groupHeader.text()).toContain("repo");
    expect(groupHeader.text()).not.toContain("codex");
    expect(groupHeader.find(".thread-session-group-agent").exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-new"]').exists()).toBe(false);

    await wrapper.get('[data-test="session-load-more"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-new"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="session-load-more"]').exists()).toBe(false);
  });

  it("renders one machine-level sessions load-more control across groups", async () => {
    const { wrapper } = await mountSidebar({ paginateAcrossGroups: true });
    const machine = wrapper.get('[data-sidebar-section="sessions"][data-instance-id="i1"]');
    expect(machine.findAll('[data-test="session-group-toggle"]')).toHaveLength(2);
    expect(machine.findAll('[data-test="session-load-more"]')).toHaveLength(1);

    await machine.get('[data-test="session-load-more"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-session-new"]').exists()).toBe(true);
    expect(machine.find('[data-test="session-load-more"]').exists()).toBe(false);
  });

  it("collects archived sessions into one collapsed bottom row independent of project groups", async () => {
    const { wrapper } = await mountSidebar();

    expect(wrapper.findAll('[data-test="session-group-toggle"]').length).toBe(3);
    expect(wrapper.text()).toContain("repo");
    expect(wrapper.text()).toContain("docs");
    const bottom = wrapper.get('[data-test="archived-sessions"]');
    expect(bottom.text()).toContain("Archived (1)");
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(false);

    await wrapper.get('[data-test="archive-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-row-session-archived"]').text()).toContain("Laptop · repo");

    await wrapper.get('[data-test="session-group-toggle"][data-group-key="w1"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(true);

    await wrapper.get('[data-test="archive-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-archived"]').exists()).toBe(false);
  });

  it("keeps a disabled Bot collapsed at the bottom and restores it from that list", async () => {
    const { wrapper, fake } = await mountSidebar({ directDisabled: true });

    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="disabled-bots"]').text()).toContain("Disabled Bots (1)");

    await wrapper.get('[data-test="disabled-bots-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="disabled-bots-list"] [data-test="thread-row-direct-thread"]').exists()).toBe(true);
    await wrapper.get('[data-test="thread-restore-direct-thread"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "plugin.bots.setDisabled")?.input).toEqual({
      instanceId: "i1",
      threadId: "direct-thread",
      disabled: false,
    });
    expect(wrapper.find('[data-test="disabled-bots"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
  });

  it("creates a session directly from the Sessions machine action", async () => {
    const { wrapper } = await mountSidebar();

    const create = wrapper.get('[data-test="thread-sidebar-new-i1"]');
    expect(create.attributes("aria-label")).toBe("New session");
    expect(create.attributes("title")).toBe("New session");
    await create.trigger("click");

    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "session" });
    expect(wrapper.find('[data-test="thread-create-menu-i1"]').exists()).toBe(false);
  });

  it("renders Bots, Groups and nested Topics with real avatars and quick create actions", async () => {
    const { wrapper } = await mountSidebar();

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
    await openRowMenu(wrapper, "group-thread");
    await wrapper.get('[data-test="thread-pin-group-thread"]').trigger("click");
    expect(botOrder()).toEqual(["thread-row-group-thread", "thread-row-direct-thread"]);

    await wrapper.get('[data-test="sidebar-bots-create-trigger-i1"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="thread-create-direct"][data-instance-id="i1"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "direct" });
    await wrapper.get('[data-test="sidebar-bots-create-trigger-i1"]').trigger("click");
    await nextTick();
    await wrapper.get('[data-test="thread-create-group"][data-instance-id="i1"]').trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "group" });
  });
});

describe("ThreadSidebar pins and badges", () => {  it("pins a session first, persists it to localStorage, and restores it on remount", async () => {
    const first = await mountSidebar();
    const rowOrder = () => first.wrapper.findAll('[data-test="thread-row-session-old"], [data-test="thread-row-session-new"]')
      .map((row) => row.attributes("data-test"));
    expect(rowOrder()).toEqual(["thread-row-session-new", "thread-row-session-old"]);

    await openRowMenu(first.wrapper, "session-old");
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

  it("pins from the row menu as well as the right-click menu", async () => {
    const { wrapper } = await mountSidebar();
    const row = wrapper.get('[data-test="thread-row-session-old"]');
    await row.trigger("contextmenu");
    await nextTick();
    expect(row.find('[data-test="thread-row-menu-panel"]').exists()).toBe(true);
    await row.get('[data-test="thread-pin-session-old"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-session-old"] [data-test="thread-pinned"]').exists()).toBe(true);
    expect(row.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);
  });

  it("shows one trailing status per row from realtime state without opening rows", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:02:05.000Z"));
    const clearSpy = vi.spyOn(window, "clearInterval");
    const { fake, store, wrapper } = await mountSidebar({
      interactions: [makeInteraction("session-old", { id: "needs-1" })],
    });
    const scope = { instanceId: "i1", threadId: "session-old" };
    expect(store.pane(scope)).toBeUndefined();

    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "session-old",
      seq: 8,
      event: makeEvent("session-old", 8, {
        kind: "lifecycle",
        turnId: "turn-live",
        payload: { attemptId: "attempt-1" },
        createdAt: "2026-12-04T00:01:00.000Z",
      }),
    });
    await nextTick();

    // Running outranks the six unread events and the pending approval in the
    // row's single trailing slot; nothing else stacks beside it.
    const row = wrapper.get('[data-test="thread-row-session-old"]');
    expect(row.get('[data-test="thread-status-running"]').attributes("aria-label")).toBe("Running");
    expect(row.get('[data-test="live-turn-row"]').text()).toBe("1m 05s");
    expect(row.find('[data-test="unread-badge"]').exists()).toBe(false);
    expect(row.find('[data-test="needs-you-badge"]').exists()).toBe(false);
    expect(store.activeTurn(scope)?.startedAt).toBe("2026-12-04T00:01:00.000Z");
    expect(store.pane(scope)).toBeUndefined();

    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "session-old",
      seq: 9,
      event: makeEvent("session-old", 9, {
        kind: "lifecycle",
        turnId: "turn-live",
        payload: { turnTerminal: true, turnStatus: "completed" },
      }),
    });
    await nextTick();
    expect(row.find('[data-test="live-turn-row"]').exists()).toBe(false);
    // The approval is still waiting, so it takes the slot over the unread count.
    expect(row.get('[data-test="needs-you-badge"]').attributes("aria-label")).toBe("Needs You: 1");
    expect(row.find('[data-test="unread-badge"]').exists()).toBe(false);
    expect(store.activeTurn(scope)).toBeUndefined();

    wrapper.unmount();
    wrappers.splice(wrappers.indexOf(wrapper), 1);
    expect(clearSpy).toHaveBeenCalled();
  });

  it("shows cold-start approvals and never hydrates unopened rows on reconnect", async () => {
    const { fake, store, wrapper } = await mountSidebar({
      interactions: [makeInteraction("session-old", { id: "needs-cold" })],
    });
    expect(wrapper.get('[data-test="thread-row-session-old"]').find('[data-test="needs-you-badge"]').exists()).toBe(true);
    expect(store.pane({ instanceId: "i1", threadId: "session-old" })).toBeUndefined();
    expect(fake.calls.filter((call) => call.name === "threads.get")).toHaveLength(0);
    expect(fake.calls.filter((call) => call.name === "threads.timeline.get")).toHaveLength(0);

    fake.calls.length = 0;
    fake.reconnect();
    await flushPromises();
    await flushPromises();
    expect(fake.calls.filter((call) => call.name === "threads.get")).toHaveLength(0);
    expect(fake.calls.filter((call) => call.name === "threads.timeline.get")).toHaveLength(0);
    const refresh = fake.calls.filter((call) => call.name === "interactions.list");
    expect(refresh).toHaveLength(1);
    expect(refresh[0]?.input).toMatchObject({ instanceId: "i1" });
    expect(store.pane({ instanceId: "i1", threadId: "session-old" })).toBeUndefined();
  });

  it("isolates identical thread ids across machines for pins, counts and active state", async () => {
    const shared = makeThread({ id: "shared", title: "Shared", kind: "session", workspaceId: "w1" });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Laptop" }), makeRuntimeStatus("i2", { name: "Desktop" })] }),
      "threads.list": (input) => ({ items: (input as { instanceId: string }).instanceId === "i1" ? [shared] : [{ ...shared, title: "Shared remote" }] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadSidebar, {
      props: { store, activeScope: { instanceId: "i1", threadId: "shared" } },
    });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="sessions-tab-count"]').text()).toBe("2");
    const local = wrapper.get('[data-instance-id="i1"] [data-test="thread-row-shared"]');
    const remote = wrapper.get('[data-instance-id="i2"] [data-test="thread-row-shared"]');
    expect(local.classes()).toContain("active");
    expect(remote.classes()).not.toContain("active");

    await local.get('[data-test="thread-row-menu"]').trigger("click");
    await nextTick();
    await local.get('[data-test="thread-pin-shared"]').trigger("click");
    expect(wrapper.get('[data-instance-id="i1"] [data-test="thread-row-shared"]').find('[data-test="thread-pinned"]').exists()).toBe(true);
    expect(wrapper.get('[data-instance-id="i2"] [data-test="thread-row-shared"]').find('[data-test="thread-pinned"]').exists()).toBe(false);
  });

  it("ignores no-kind search cache rows that the sidebar kind pages no longer contain", async () => {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { name: "Laptop" })] }),
      "threads.list": (input) => {
        const query = input as { kind?: string };
        if (query.kind === "session") return { items: [makeThread({ id: "kept", title: "Kept", kind: "session", workspaceId: "w1" })] };
        if (!query.kind) return { items: [makeThread({ id: "deleted", title: "Deleted", kind: "session", workspaceId: "w1" })] };
        return { items: [] };
      },
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadThreads({ instanceId: "i1" });
    const wrapper = mount(ThreadSidebar, { props: { store } });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="thread-row-kept"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-deleted"]').exists()).toBe(false);
  });

  it("opens sidebar tabs, group headers, row badges and row actions to plugins", async () => {
    const { store } = setup();
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui) {
          ui.slot("sidebar.tabs", (el) => {
            el.dataset.test = "plugin-sidebar-tab";
            el.textContent = "Board";
          });
          ui.slot("sidebar.row.badges", (el, ctx) => {
            el.dataset.test = "plugin-sidebar-badge";
            el.textContent = `plugin ${(ctx.thread as { id: string }).id}`;
          });
          ui.slot("sidebar.row.actions", (el) => {
            el.dataset.test = "plugin-sidebar-action";
            el.textContent = "Plugin action";
          });
          ui.override("sidebar.group.header", (el) => {
            el.dataset.test = "plugin-group-header";
            el.textContent = "Plugin group header";
          });
        },
      }),
    });
    await host.sync([manifest()]);
    const wrapper = mount(ThreadSidebar, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="plugin-sidebar-tab"]').text()).toBe("Board");
    expect(wrapper.find('[data-test="plugin-group-header"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="session-group-toggle"]').isVisible()).toBe(false);
    const row = wrapper.get('[data-test="thread-row-session-old"]');
    expect(row.get('[data-test="plugin-sidebar-badge"]').text()).toBe("plugin session-old");
    expect(row.find('[data-test="plugin-sidebar-action"]').exists()).toBe(true);

    host.dispose();
  });

  it("lets a plugin override the whole sidebar while keeping the shell", async () => {
    const { store } = setup();
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui) {
          ui.override("sidebar", (el, raw) => {
            const ctx = raw as unknown as { actions: { openThread(scope: { instanceId: string; threadId: string }, split?: boolean): void } };
            el.dataset.test = "plugin-sidebar-override";
            el.textContent = "Plugin sidebar";
            const button = document.createElement("button");
            button.dataset.test = "plugin-open-thread";
            button.textContent = "Open session";
            button.addEventListener("click", () => ctx.actions.openThread({ instanceId: "i1", threadId: "session-old" }, true));
            el.append(button);
          });
        },
      }),
    });
    await host.sync([manifest()]);
    const wrapper = mount(ThreadSidebar, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="thread-sidebar"]').text()).toContain("Plugin sidebar");
    expect(wrapper.get('[data-test="thread-sidebar-search"]').isVisible()).toBe(false);
    await wrapper.get('[data-test="plugin-open-thread"]').trigger("click");
    expect(wrapper.emitted("open")?.at(-1)?.[0]).toEqual({
      scope: { instanceId: "i1", threadId: "session-old" },
      split: true,
    });
    host.dispose();
  });

  it("gives plugin overrides live context and action callbacks", async () => {
    const { store } = setup();
    type SlotActions = {
      mode?: string;
      unread?: number;
      needsYou?: number;
      expanded?: boolean;
      pinned?: boolean;
      groupKey?: string;
      thread?: { id: string };
      actions: {
        setMode(mode: "sessions" | "bots"): void;
        toggleGroup(): void;
        togglePin(): void;
      };
    };
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui) {
          ui.override("sidebar.tabs", (el, raw) => {
            const ctx = raw as unknown as SlotActions;
            const button = document.createElement("button");
            button.dataset.test = "plugin-mode";
            button.textContent = `mode:${ctx.mode}:unread:${ctx.unread}`;
            button.addEventListener("click", () => ctx.actions.setMode("bots"));
            el.append(button);
          });
          ui.override("sidebar.group.header", (el, raw) => {
            const ctx = raw as unknown as SlotActions;
            const button = document.createElement("button");
            button.dataset.test = "plugin-group-toggle";
            button.dataset.groupKey = ctx.groupKey ?? "";
            button.textContent = `group:${ctx.expanded}`;
            button.addEventListener("click", () => ctx.actions.toggleGroup());
            el.append(button);
          });
          ui.override("sidebar.row.actions", (el, raw) => {
            const ctx = raw as unknown as SlotActions;
            const button = document.createElement("button");
            button.dataset.test = "plugin-row-action";
            button.dataset.threadId = ctx.thread?.id ?? "";
            button.textContent = `pin:${ctx.pinned}:needs:${ctx.needsYou}`;
            button.addEventListener("click", () => ctx.actions.togglePin());
            el.append(button);
          });
          ui.override("sidebar.row.badges", (el) => {
            const badge = document.createElement("button");
            badge.dataset.test = "plugin-badge";
            badge.textContent = "Badge";
            el.append(badge);
          });
        },
      }),
    });
    await host.sync([manifest()]);
    const wrapper = mount(ThreadSidebar, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="plugin-mode"]').text()).toBe("mode:undefined:unread:0");
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);

    const rowAction = () => wrapper.get('[data-test="plugin-row-action"][data-thread-id="session-old"]');
    await rowAction().trigger("click");
    await flushPromises();
    await nextTick();
    expect(rowAction().text()).toBe("pin:true:needs:0");

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("session-old", { id: "plugin-needs" }),
    });
    await flushPromises();
    await nextTick();
    expect(rowAction().text()).toBe("pin:true:needs:1");

    await wrapper.get('[data-test="plugin-badge"]').trigger("click");
    expect(wrapper.emitted("open")).toBeUndefined();

    await wrapper.get('[data-test="plugin-group-toggle"][data-group-key="w1"]').trigger("click");
    await flushPromises();
    await nextTick();
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="plugin-group-toggle"][data-group-key="w1"]').text()).toBe("group:false");

    await wrapper.get('[data-test="plugin-mode"]').trigger("click");
    await nextTick();
    // setMode no longer switches the visible region; mode follows the open thread.
    expect(wrapper.get('[data-test="plugin-mode"]').text()).toBe("mode:undefined:unread:0");
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-old"]').exists()).toBe(true);

    host.dispose();
  });

  it("keeps plugin thread actions inside the row menu", async () => {
    const { store } = setup();
    const host = new PluginUIHost({
      store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui) {
          ui.slot("sidebar.thread-actions", (el) => {
            el.dataset.test = "plugin-thread-action";
            el.textContent = "Plugin thread action";
          });
        },
      }),
    });
    await host.sync([manifest()]);
    const wrapper = mount(ThreadSidebar, {
      props: { store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();

    const row = await openRowMenu(wrapper, "session-old");
    const action = row.get('[data-test="plugin-thread-action"]');
    expect(action.element.closest('[data-test="thread-row-menu-panel"]')).not.toBeNull();
    host.dispose();
  });
});

describe("ThreadSidebar Cindy-style session structure", () => {
  async function mountWithThreads(threads: ReturnType<typeof makeThread>[], instances = [makeRuntimeStatus("i1", { online: true, name: "Laptop" })], workspaces = [{ ...makeWorkspace("w1"), name: "repo" }, { ...makeWorkspace("w2"), name: "docs" }]) {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances }),
      "threads.list": (input) => {
        const kind = (input as { kind?: string }).kind;
        return { items: threads.filter((thread) => thread.kind === kind) };
      },
      "workspaces.list": () => ({ workspaces }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadSidebar, { props: { store, locale: "en" } });
    wrappers.push(wrapper);
    await flushPromises();
    await flushPromises();
    return { wrapper, fake, store };
  }

  it("drops redundant instance headers for a single machine and moves session creation into the section head", async () => {
    const { wrapper } = await mountWithThreads([
      makeThread({ id: "single-session", title: "Single session", kind: "session", workspaceId: "w1", nextSeq: 1 }),
      makeThread({ id: "single-bot", title: "Single bot", kind: "direct", profileId: "codex", workspaceId: "w1", nextSeq: 1 }),
    ]);

    expect(wrapper.find('.thread-instance-toggle').exists()).toBe(false);
    expect(wrapper.find('[data-sidebar-section="bots"] .thread-instance-header').exists()).toBe(false);
    expect(wrapper.find('[data-sidebar-section="sessions"] .thread-instance-header').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-single-bot"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-single-session"]').exists()).toBe(true);

    const create = wrapper.get('[data-test="thread-sidebar-new-i1"]');
    expect(create.element.closest(".thread-sidebar-section-head")).not.toBeNull();
    await create.trigger("click");
    expect(wrapper.emitted("create")?.at(-1)?.[0]).toEqual({ instanceId: "i1", kind: "session" });
    expect(wrapper.find('[data-test="sidebar-bots-create-trigger"]').element.closest(".thread-sidebar-section-head")).not.toBeNull();
  });

  it("keeps lightweight instance headers for multiple machines", async () => {
    const { wrapper } = await mountSidebar();
    const bots = wrapper.get('[data-sidebar-section="bots"][data-instance-id="i1"]');
    const sessions = wrapper.get('[data-sidebar-section="sessions"][data-instance-id="i1"]');
    expect(bots.find(".thread-instance-toggle").exists()).toBe(true);
    expect(sessions.find(".thread-instance-toggle").exists()).toBe(true);
    expect(sessions.get(".thread-instance-name").text()).toBe("Laptop");
    expect(sessions.get('[data-test="thread-sidebar-new-i1"]').element.closest(".thread-instance-header")).not.toBeNull();
  });

  it("merges one project across Agents, drops archived-only projects from active groups, and collects archives at the bottom", async () => {
    const { wrapper } = await mountWithThreads([
      makeThread({ id: "s-codex", title: "Codex work", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-05T00:00:00.000Z", nextSeq: 1 }),
      makeThread({ id: "s-claude", title: "Claude work", kind: "session", workspaceId: "w1", switchTarget: { agent: "claude" }, updatedAt: "2026-12-04T00:00:00.000Z", nextSeq: 1 }),
      makeThread({ id: "s-arch-repo", title: "Repo archive", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-12-03T00:00:00.000Z", nextSeq: 1 }),
      makeThread({ id: "s-arch-docs", title: "Docs archive", kind: "session", status: "archived", workspaceId: "w2", updatedAt: "2026-12-02T00:00:00.000Z", nextSeq: 1 }),
    ]);

    const groups = wrapper.findAll('[data-test="session-group-toggle"]');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.attributes("data-group-key")).toBe("w1");
    expect(groups[0]!.text()).toContain("repo");
    expect(groups[0]!.text()).toContain("2");
    expect(groups[0]!.text()).not.toContain("codex");
    expect(groups[0]!.text()).not.toContain("claude");
    expect(wrapper.find('.thread-session-group[data-group-key="w2"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-s-codex"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-s-claude"]').exists()).toBe(true);

    const archived = wrapper.get('[data-test="archived-sessions"]');
    expect(archived.text()).toContain("Archived (2)");
    expect(wrapper.find('[data-test="thread-row-s-arch-repo"]').exists()).toBe(false);
    await wrapper.get('[data-test="archive-toggle"]').trigger("click");
    const archivedList = wrapper.get('[data-test="archived-sessions-list"]');
    expect(archivedList.find('[data-test="thread-row-s-arch-repo"]').exists()).toBe(true);
    expect(archivedList.find('[data-test="thread-row-s-arch-docs"]').exists()).toBe(true);
    expect(archivedList.get('[data-test="thread-row-s-arch-docs"]').text()).toContain("docs");
    const scrollChildren = Array.from(wrapper.get(".thread-sidebar-scroll").element.children);
    expect(scrollChildren.at(-1)?.textContent).toContain("Archived (2)");
  });
});

describe("ThreadSidebar closeout: offline single machine, archived-only paging and active count", () => {
  function mountWithListing(
    list: (input: { instanceId?: string; kind?: string; cursor?: string }) => { items: ReturnType<typeof makeThread>[]; nextCursor?: string },
    instances: ReturnType<typeof makeRuntimeStatus>[],
    options: { creatableKinds?: Array<{ kind: "session" | "direct" | "group" | "topic"; label: string; pluginId: string }> } = {},
  ) {
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances }),
      "threads.list": (input) => list(input as { instanceId?: string; kind?: string; cursor?: string }),
      "workspaces.list": () => ({ workspaces: [{ ...makeWorkspace("w1"), name: "repo" }] }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    const host = options.creatableKinds
      ? {
          revision: ref(1),
          creatableKinds: ref(options.creatableKinds),
          hasOverride: () => false,
          adapterFor: () => ({ fallbackTitle: "New session" }),
          getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
          render: () => () => {},
        }
      : undefined;
    const wrapper = mount(ThreadSidebar, {
      props: { store, locale: "en" },
      ...(host ? { global: { provide: { [PLUGIN_UI_HOST_KEY as symbol]: host } } } : {}),
    });
    wrappers.push(wrapper);
    return { wrapper, fake, store };
  }

  it("shows the offline dot in both single-machine section titles", async () => {
    const { wrapper } = mountWithListing(
      (input) => input.kind === "session"
        ? { items: [makeThread({ id: "single-session", title: "Session", kind: "session", workspaceId: "w1" })] }
        : input.kind === "direct"
          ? { items: [makeThread({ id: "single-bot", title: "Bot", kind: "direct", profileId: "codex", workspaceId: "w1" })] }
          : { items: [] },
      [makeRuntimeStatus("i1", { online: false, name: "Laptop" })],
    );
    await flushPromises();
    await flushPromises();

    expect(wrapper.find(".thread-instance-toggle").exists()).toBe(false);
    for (const title of ["sidebar-bots-title", "sidebar-sessions-title"]) {
      const dot = wrapper.get(`[data-test="${title}"] .thread-instance-dot`);
      expect(dot.attributes("title")).toBe("Offline");
      expect(dot.attributes("aria-label")).toBe("Offline");
    }
  });

  it("omits a bare Bots 0 heading when a single machine has no bots and no bot create entry", async () => {
    const { wrapper } = mountWithListing(
      (input) => input.kind === "session"
        ? { items: [makeThread({ id: "only-session", title: "Session", kind: "session", workspaceId: "w1" })] }
        : { items: [] },
      [makeRuntimeStatus("i1", { online: true, name: "Laptop" })],
      { creatableKinds: [{ kind: "session", label: "New session", pluginId: "builtin" }] },
    );
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="sidebar-sessions-title"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sidebar-bots-title"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="bots-tab-count"]').exists()).toBe(false);
  });

  it("keeps load-more and the active-only count for an archived-only single machine", async () => {
    const archived = makeThread({ id: "arch-only", title: "Archived only", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-12-03T00:00:00.000Z" });
    const active = makeThread({ id: "active-later", title: "Active later", kind: "session", workspaceId: "w1", updatedAt: "2026-12-04T00:00:00.000Z" });
    const { wrapper } = mountWithListing(
      (input) => {
        if (input.kind !== "session") return { items: [] };
        return input.cursor === "next-page" ? { items: [active] } : { items: [archived], nextCursor: "next-page" };
      },
      [makeRuntimeStatus("i1", { online: false, name: "Laptop" })],
    );
    await flushPromises();
    await flushPromises();

    expect(wrapper.get('[data-test="sessions-tab-count"]').text()).toBe("0");
    expect(wrapper.get('[data-test="sidebar-sessions-title"] .thread-instance-dot').attributes("title")).toBe("Offline");
    expect(wrapper.get('[data-test="archived-sessions"]').text()).toContain("Archived (1)");
    expect(wrapper.find('[data-test="session-load-more"]').exists()).toBe(true);

    await wrapper.get('[data-test="session-load-more"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-active-later"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="session-load-more"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="sessions-tab-count"]').text()).toBe("1");
  });

  it("keeps the multi-machine session header, + action and offline dot for an archived-only instance", async () => {
    const archive = makeThread({ id: "i2-archive", title: "Archived on Studio", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-12-02T00:00:00.000Z" });
    const loaded = makeThread({ id: "i2-active", title: "Loaded later", kind: "session", workspaceId: "w1", updatedAt: "2026-12-05T00:00:00.000Z" });
    const { wrapper } = mountWithListing(
      (input) => {
        if (input.instanceId === "i1") {
          return input.kind === "session"
            ? { items: [makeThread({ id: "i1-active", title: "Laptop session", kind: "session", workspaceId: "w1" })] }
            : { items: [] };
        }
        if (input.kind !== "session") return { items: [] };
        return input.cursor === "i2-next" ? { items: [loaded] } : { items: [archive], nextCursor: "i2-next" };
      },
      [makeRuntimeStatus("i1", { online: true, name: "Laptop" }), makeRuntimeStatus("i2", { online: false, name: "Studio" })],
    );
    await flushPromises();
    await flushPromises();

    const i2 = wrapper.get('[data-sidebar-section="sessions"][data-instance-id="i2"]');
    expect(i2.find('.thread-instance-toggle').exists()).toBe(true);
    expect(i2.get('.thread-instance-toggle .thread-instance-dot').attributes("title")).toBe("Offline");
    expect(i2.find('[data-test="thread-sidebar-new-i2"]').exists()).toBe(true);
    expect(i2.find('[data-test="session-load-more"]').exists()).toBe(true);

    await i2.get('[data-test="session-load-more"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-i2-active"]').exists()).toBe(true);
    expect(i2.find('[data-test="session-load-more"]').exists()).toBe(false);
  });

  it("sorts the cross-instance archived drawer by pinned then updatedAt", async () => {
    localStorage.setItem(THREAD_PINS_STORAGE_KEY, JSON.stringify(["i2:arch-pinned"]));
    const { wrapper } = mountWithListing(
      (input) => {
        if (input.kind !== "session") return { items: [] };
        if (input.instanceId === "i1") {
          return { items: [
            makeThread({ id: "arch-new", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-12-05T00:00:00.000Z" }),
            makeThread({ id: "arch-old", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-12-01T00:00:00.000Z" }),
          ] };
        }
        return { items: [
          makeThread({ id: "arch-pinned", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-11-01T00:00:00.000Z" }),
          makeThread({ id: "arch-mid", kind: "session", status: "archived", workspaceId: "w1", updatedAt: "2026-12-03T00:00:00.000Z" }),
        ] };
      },
      [makeRuntimeStatus("i1", { online: true, name: "Laptop" }), makeRuntimeStatus("i2", { online: true, name: "Studio" })],
    );
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="archive-toggle"]').trigger("click");
    const list = wrapper.get('[data-test="archived-sessions-list"]');
    expect(list.findAll('[data-test^="thread-row-arch-"]').map((row) => row.attributes("data-test"))).toEqual([
      "thread-row-arch-pinned",
      "thread-row-arch-new",
      "thread-row-arch-mid",
      "thread-row-arch-old",
    ]);
  });
});
