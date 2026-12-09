import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { WorkItem } from "@ganglion/xacpx-relay-protocol";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import { createThreadEngine } from "../../thread/store";
import { loadBotsViewMode, saveBotsViewMode, THREAD_BOTS_VIEW_STORAGE_KEY } from "../../lib/sidebar-prefs";
import { fakeClient, makeEvent, makeInteraction, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

beforeEach(() => localStorage.clear());
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  window.innerWidth = 1024;
  window.innerHeight = 768;
});

type Fixture = ReturnType<typeof fixture>;

function bot(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return makeThread({
    id,
    title,
    kind: "direct",
    profileId: "codex",
    workspaceId: "w1",
    nextSeq: 1,
    ...overrides,
  });
}

function fixture(options: { persona?: boolean } = {}) {
  const direct = bot("bot-direct", "Helper Bot");
  if (options.persona !== false) {
    Object.assign(direct, { settings: { persona: "A calm reviewer who reads every diff" } });
  }
  const group = makeThread({
    id: "group-thread",
    title: "Review crew",
    kind: "group",
    workspaceId: "w1",
    nextSeq: 1,
  });
  Object.assign(group, {
    settings: {
      members: [
        { id: "member-ada", name: "Ada", enabled: true },
        { id: "member-lin", name: "Lin", enabled: false },
      ],
    },
  });
  const topic = makeThread({
    id: "topic-thread",
    title: "Release plan",
    kind: "topic",
    parentThreadId: "group-thread",
    workspaceId: "w1",
    nextSeq: 1,
  });

  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })],
    }),
    "threads.list": (input) => {
      const kind = (input as { kind?: string }).kind;
      if (kind === "direct") return { items: [direct] };
      if (kind === "group") return { items: [group] };
      if (kind === "topic") return { items: [topic] };
      return { items: [] };
    },
    "workspaces.list": () => ({ workspaces: [{ ...makeWorkspace("w1"), name: "repo" }] }),
    "interactions.list": () => ({ interactions: [] }),
  });
  return { fake, store: createThreadEngine(fake.client), direct, group, topic };
}

async function mountSidebar(setup: Fixture = fixture()): Promise<{ wrapper: VueWrapper; setup: Fixture }> {
  const wrapper = mount(ThreadSidebar, { props: { store: setup.store } });
  await flushPromises();
  await flushPromises();
  return { wrapper, setup };
}

async function openBots(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-test="sidebar-tab-bots"]').trigger("click");
  await nextTick();
}

async function useGrid(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-test="sidebar-bots-view-grid"]').trigger("click");
  await nextTick();
}

describe("ThreadSidebar teammate view", () => {
  it("switches between list and grid, persists the choice, and boots in list by default", async () => {
    const first = await mountSidebar();
    await openBots(first.wrapper);

    expect(first.wrapper.get('[data-test="sidebar-bots-view-list"]').attributes("aria-pressed")).toBe("true");
    expect(first.wrapper.find('[data-test="bots-grid"]').exists()).toBe(false);
    expect(first.wrapper.get('[data-test="thread-row-bot-direct"]').classes()).not.toContain("thread-row-grid");

    await useGrid(first.wrapper);
    expect(first.wrapper.get('[data-test="thread-row-bot-direct"]').classes()).toContain("thread-row-grid");
    expect(first.wrapper.get('[data-test="thread-row-bot-direct"]').attributes("data-layout")).toBe("grid");
    expect(localStorage.getItem(THREAD_BOTS_VIEW_STORAGE_KEY)).toBe("grid");
    expect(loadBotsViewMode()).toBe("grid");
    first.wrapper.unmount();

    const second = await mountSidebar();
    await openBots(second.wrapper);
    expect(second.wrapper.get('[data-test="sidebar-bots-view-grid"]').attributes("aria-pressed")).toBe("true");
    expect(second.wrapper.find('[data-test="bots-grid"]').exists()).toBe(true);
  });

  it("renders only teammates in the grid, keeps search and split activation, and hides topics", async () => {
    const { wrapper } = await mountSidebar();
    await openBots(wrapper);
    await useGrid(wrapper);

    const grid = wrapper.get('[data-test="bots-grid"]');
    expect(grid.find('[data-test="thread-row-bot-direct"] [data-test="bot-avatar"]').exists()).toBe(true);
    expect(grid.find('[data-test="thread-row-group-thread"] [data-test="group-avatar-stack"]').exists()).toBe(true);
    expect(grid.find('[data-test="thread-row-topic-thread"]').exists()).toBe(false);

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Review");
    expect(grid.find('[data-test="thread-row-bot-direct"]').exists()).toBe(false);
    expect(grid.find('[data-test="thread-row-group-thread"]').exists()).toBe(true);

    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Helper");
    expect(grid.find('[data-test="thread-row-bot-direct"]').exists()).toBe(true);
    expect(grid.find('[data-test="thread-row-group-thread"]').exists()).toBe(false);
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("");
    await nextTick();

    const card = wrapper.get('[data-test="thread-row-bot-direct"]');
    await card.get(".thread-row-grid-main").trigger("click");
    expect(wrapper.emitted("open")?.at(-1)?.[0]).toEqual({
      scope: { instanceId: "i1", threadId: "bot-direct" },
      split: false,
    });

    await card.get(".thread-row-grid-main").trigger("click", { shiftKey: true });
    expect(wrapper.emitted("open")?.at(-1)?.[0]).toMatchObject({ split: true });

    await card.get(".thread-row-grid-main").trigger("auxclick", { button: 1 });
    expect(wrapper.emitted("open")?.at(-1)?.[0]).toMatchObject({ split: true });
  });

  it("opens the shared row menu at the pointer and closes it with Escape", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(176);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(220);
    window.innerWidth = 1024;
    window.innerHeight = 768;

    const { wrapper } = await mountSidebar();
    await openBots(wrapper);
    await useGrid(wrapper);

    const card = wrapper.get('[data-test="thread-row-bot-direct"]');
    await card.trigger("contextmenu", { clientX: 1000, clientY: 760 });
    await nextTick();
    await nextTick();

    const menu = card.get('[data-test="thread-row-menu-panel"]');
    expect((menu.element as HTMLElement).style.left).toBe("840px");
    expect((menu.element as HTMLElement).style.top).toBe("540px");
    expect(menu.find('[data-test="thread-pin-bot-direct"]').exists()).toBe(true);
    expect(wrapper.emitted("open")).toBeUndefined();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(card.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);

    await card.trigger("contextmenu", { clientX: 1000, clientY: 760 });
    await nextTick();
    await card.get('[data-test="thread-row-menu-backdrop"]').trigger("click");
    await nextTick();
    expect(card.find('[data-test="thread-row-menu-panel"]').exists()).toBe(false);
  });

  it("shows one persona/running subtitle on Bot list rows without touching Group or Session rows", async () => {
    const setup = fixture();
    const { wrapper } = await mountSidebar(setup);
    await openBots(wrapper);

    const direct = wrapper.get('[data-test="thread-row-bot-direct"]');
    expect(direct.get('[data-test="thread-subtitle"]').text()).toBe("A calm reviewer who reads every diff");
    expect(wrapper.find('[data-test="thread-row-group-thread"] [data-test="thread-subtitle"]').exists()).toBe(false);

    setup.fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "bot-direct",
      seq: 4,
      event: makeEvent("bot-direct", 4, {
        kind: "lifecycle",
        turnId: "turn-direct",
        payload: { attemptId: "attempt-direct" },
        createdAt: "2026-12-04T00:01:00.000Z",
      }),
    });
    await nextTick();

    expect(direct.find('[data-test="thread-subtitle"]').exists()).toBe(false);
    expect(direct.get('[data-test="thread-subtitle-running"]').text()).toContain("Running");
    expect(direct.find('[data-test="thread-subtitle-running"] [data-test="live-turn-row"]').exists()).toBe(true);
    expect(direct.find('[data-test="thread-status-running"]').exists()).toBe(false);
  });
});

describe("ThreadSidebar teammate status dots", () => {
  it("keeps one avatar dot with the highest-priority realtime state", async () => {
    const threads = [
      bot("bot-running", "Running Bot"),
      bot("bot-needs", "Needs Bot"),
      bot("bot-queued", "Queued Bot"),
      bot("bot-unread", "Unread Bot"),
    ];
    const fake = fakeClient({
      "remote.instances.list": () => ({
        instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })],
      }),
      "threads.list": (input) => ((input as { kind?: string }).kind === "direct" ? { items: threads } : { items: [] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "interactions.list": () => ({
        interactions: [
          makeInteraction("bot-running", { id: "needs-running" }),
          makeInteraction("bot-needs", { id: "needs-approval" }),
        ],
      }),
      "turns.queue.list": (input) => ({
        items: [queuedItem((input as { threadId: string }).threadId)],
      }),
    });
    const store = createThreadEngine(fake.client);
    saveBotsViewMode("grid");

    const wrapper = mount(ThreadSidebar, { props: { store } });
    await flushPromises();
    await flushPromises();
    await openBots(wrapper);

    for (const threadId of ["bot-running", "bot-needs", "bot-queued"]) {
      await store.loadQueue({ instanceId: "i1", threadId });
    }
    for (const thread of threads) {
      fake.emit({
        type: "thread.event",
        instanceId: "i1",
        threadId: thread.id,
        seq: 6,
        event: makeEvent(thread.id, 6, { kind: "message", payload: { text: "new output", role: "assistant" } }),
      });
    }
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "bot-running",
      seq: 8,
      event: makeEvent("bot-running", 8, {
        kind: "lifecycle",
        turnId: "turn-running",
        payload: { attemptId: "attempt-running" },
        createdAt: "2026-12-04T00:01:00.000Z",
      }),
    });
    await nextTick();

    const dot = (id: string) => wrapper.get(`[data-test="thread-row-${id}"] [data-test="teammate-status-dot"]`);
    expect(dot("bot-running").attributes("data-status")).toBe("running");
    expect(dot("bot-running").attributes("aria-label")).toBe("Running");
    expect(dot("bot-needs").attributes("data-status")).toBe("needs");
    expect(dot("bot-needs").attributes("aria-label")).toBe("Needs You: 1");
    expect(dot("bot-queued").attributes("data-status")).toBe("queued");
    expect(dot("bot-queued").attributes("aria-label")).toBe("Queued");
    expect(dot("bot-unread").attributes("data-status")).toBe("unread");
    expect(dot("bot-unread").attributes("aria-label")).toBe("Unread events: 5");
    expect(wrapper.find('[data-test="thread-row-bot-running"] [data-test="thread-row-badges"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-bot-running"] [data-test="thread-row-grid-badges"]').exists()).toBe(true);
  });

  it("keeps sidebar.row.badges plugin extensions rendered in both list and grid views", async () => {
    saveBotsViewMode("list");
    const bot = makeThread({ id: "bot-ext", kind: "direct", title: "Ext Bot", profileId: "pf-ext" });
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })] }),
      "threads.list": (input) => ((input as { kind?: string }).kind === "direct" ? { items: [bot] } : { items: [] }),
      "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    const { ref } = await import("vue");
    const { PLUGIN_UI_HOST_KEY } = await import("../../thread/plugin-ui");
    const clicked = vi.fn();
    const host = {
      revision: ref(1),
      creatableKinds: ref([]),
      hasOverride: () => false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      render(_kind: string, name: string, container: HTMLElement) {
        if (name !== "sidebar.row.badges") return () => {};
        const badge = document.createElement("button");
        badge.type = "button";
        badge.dataset.test = "custom-plugin-badge";
        badge.textContent = "VIP";
        badge.addEventListener("click", clicked);
        container.appendChild(badge);
        return () => badge.remove();
      },
    };

    const wrapper = mount(ThreadSidebar, {
      props: { store, locale: "en" },
      global: { provide: { [PLUGIN_UI_HOST_KEY as symbol]: host } },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();
    await openBots(wrapper);
    expect(wrapper.find('[data-test="thread-row-bot-ext"][data-layout="list"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="custom-plugin-badge"]').exists()).toBe(true);

    await useGrid(wrapper);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-bot-ext"][data-layout="grid"]').exists()).toBe(true);
    const gridBadge = wrapper.get('[data-test="custom-plugin-badge"]');
    await gridBadge.trigger("click");
    expect(clicked).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});

function queuedItem(threadId: string): WorkItem {
  return {
    id: `queue-${threadId}`,
    threadId,
    turnId: `turn-${threadId}`,
    kind: "assignment",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
  };
}
