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

async function openViewMenu(wrapper: VueWrapper): Promise<void> {
  if (wrapper.find('[data-test="sidebar-bots-view-grid"]').exists()) return;
  await wrapper.get('[data-test="sidebar-bots-view-trigger"]').trigger("click");
  await nextTick();
}

async function useGrid(wrapper: VueWrapper): Promise<void> {
  await openViewMenu(wrapper);
  await wrapper.get('[data-test="sidebar-bots-view-grid"]').trigger("click");
  await nextTick();
}

async function useList(wrapper: VueWrapper): Promise<void> {
  await openViewMenu(wrapper);
  await wrapper.get('[data-test="sidebar-bots-view-list"]').trigger("click");
  await nextTick();
}

describe("ThreadSidebar teammate view", () => {
  it("switches between list and grid through the section-head menu, persists the choice, and boots in list by default", async () => {
    const first = await mountSidebar();

    expect(first.wrapper.find('[data-test="sidebar-bots-view-toggle"]').exists()).toBe(false);
    expect(first.wrapper.get('[data-test="sidebar-bots-view-trigger"]').attributes("aria-expanded")).toBe("false");
    expect(first.wrapper.find('[data-test="bots-grid"]').exists()).toBe(false);
    expect(first.wrapper.get('[data-test="thread-row-bot-direct"]').classes()).not.toContain("thread-row-grid");

    await first.wrapper.get('[data-test="sidebar-bots-view-trigger"]').trigger("click");
    expect(first.wrapper.get('[data-test="sidebar-bots-view-trigger"]').attributes("aria-expanded")).toBe("true");
    expect(first.wrapper.get('[data-test="sidebar-bots-view-list"]').attributes("aria-checked")).toBe("true");
    expect(first.wrapper.get('[data-test="sidebar-bots-view-grid"]').attributes("aria-checked")).toBe("false");
    expect(first.wrapper.get('[data-test="sidebar-bots-view-list"]').text()).toContain("List view");
    expect(first.wrapper.get('[data-test="sidebar-bots-view-grid"]').text()).toContain("Grid view");

    await useGrid(first.wrapper);
    expect(first.wrapper.get('[data-test="sidebar-bots-view-trigger"]').attributes("aria-expanded")).toBe("false");
    expect(first.wrapper.find('[data-test="sidebar-bots-view-list"]').exists()).toBe(false);
    expect(first.wrapper.get('[data-test="thread-row-bot-direct"]').classes()).toContain("thread-row-grid");
    expect(first.wrapper.get('[data-test="thread-row-bot-direct"]').attributes("data-layout")).toBe("grid");
    expect(localStorage.getItem(THREAD_BOTS_VIEW_STORAGE_KEY)).toBe("grid");
    expect(loadBotsViewMode()).toBe("grid");
    first.wrapper.unmount();

    const second = await mountSidebar();
    expect(second.wrapper.find('[data-test="bots-grid"]').exists()).toBe(true);
    await second.wrapper.get('[data-test="sidebar-bots-view-trigger"]').trigger("click");
    expect(second.wrapper.get('[data-test="sidebar-bots-view-grid"]').attributes("aria-checked")).toBe("true");
    await useList(second.wrapper);
    expect(second.wrapper.get('[data-test="thread-row-bot-direct"]').classes()).not.toContain("thread-row-grid");
  });

  it("renders only teammates in the grid, keeps search and split activation, and hides topics", async () => {
    const { wrapper } = await mountSidebar();
    await useGrid(wrapper);

    const grid = wrapper.get('[data-test="bots-grid"]');
    expect(grid.find('[data-test="thread-row-bot-direct"] [data-test="bot-avatar"]').exists()).toBe(true);
    expect(grid.get('[data-test="thread-row-bot-direct"] [data-test="bot-avatar"]').attributes("style")).toContain("width: 32px; height: 32px;");
    expect(grid.find('[data-test="thread-row-group-thread"] [data-test="group-avatar-stack"]').exists()).toBe(true);
    expect(grid.get('[data-test="thread-row-group-thread"] [data-test="group-avatar-stack"]').attributes("style")).toContain("width: 32px; height: 32px;");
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
  it("renders grid teammates as bare avatars: no name, status dot, pin, plugin badge or ... menu", async () => {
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

    const card = (id: string) => wrapper.get(`[data-test="thread-row-${id}"]`);
    expect(card("bot-running").find('[data-test="teammate-status-dot"]').exists()).toBe(false);
    expect(card("bot-needs").find('[data-test="teammate-status-dot"]').exists()).toBe(false);
    expect(card("bot-queued").find('[data-test="teammate-status-dot"]').exists()).toBe(false);
    expect(card("bot-unread").find('[data-test="teammate-status-dot"]').exists()).toBe(false);
    for (const id of ["bot-running", "bot-needs", "bot-queued", "bot-unread"]) {
      expect(card(id).find('.thread-row-grid-name').exists()).toBe(false);
      expect(card(id).find('[data-test="thread-grid-pinned"]').exists()).toBe(false);
      expect(card(id).find('[data-test="thread-row-grid-badges"]').exists()).toBe(false);
      expect(card(id).find('[data-test="thread-row-menu"]').exists()).toBe(false);
      expect(card(id).find('.thread-row-actions').exists()).toBe(false);
      // The name survives only as the avatar button's accessible name/title.
      const main = card(id).get('.thread-row-grid-main');
      expect(main.attributes("title")).toBeTruthy();
      expect(main.attributes("aria-label")).toBe(main.attributes("title"));
    }
    expect(wrapper.find('[data-test="thread-row-bot-running"] [data-test="thread-row-badges"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-bot-running"] [data-test="thread-row-grid-badges"]').exists()).toBe(false);
  });

  it("keeps sidebar.row.badges plugin extensions rendered in list view and drops them from the bare grid avatar", async () => {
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
    expect(wrapper.find('[data-test="thread-row-bot-ext"][data-layout="list"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="custom-plugin-badge"]').exists()).toBe(true);

    await useGrid(wrapper);
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-bot-ext"][data-layout="grid"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="custom-plugin-badge"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("ThreadSidebar compact teammate grid", () => {
  async function mountBotsGrid(options: { activeId?: string } = {}) {
    const threads = Array.from({ length: 7 }, (_, index) => bot(`bot-${index + 1}`, `Bot ${index + 1}`, {
      updatedAt: `2026-12-0${7 - index}T00:00:00.000Z`,
      nextSeq: 1,
    }));
    const fake = fakeClient({
      "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })] }),
      "threads.list": (input) => ((input as { kind?: string }).kind === "direct" ? { items: threads } : { items: [] }),
      "workspaces.list": () => ({ workspaces: [{ ...makeWorkspace("w1"), name: "repo" }] }),
      "interactions.list": () => ({ interactions: [] }),
    });
    const store = createThreadEngine(fake.client);
    saveBotsViewMode("grid");
    const wrapper = mount(ThreadSidebar, {
      props: { store, locale: "en", ...(options.activeId ? { activeScope: { instanceId: "i1", threadId: options.activeId } } : {}) },
    });
    await flushPromises();
    await flushPromises();
    await nextTick();
    return { wrapper, threads };
  }

  it("uses 32px avatars and folds a single row to the default five slots with a round +N toggle", async () => {
    const { wrapper } = await mountBotsGrid();
    const grid = wrapper.get('[data-test="bots-grid"]');
    expect(grid.findAll(".thread-row-grid")).toHaveLength(4);
    const firstAvatar = grid.get('[data-test="thread-row-bot-1"] [data-test="bot-avatar"]');
    expect(firstAvatar.attributes("style")).toContain("width: 32px; height: 32px;");
    expect(grid.find('[data-test="thread-row-bot-1"] .thread-row-grid-avatar').exists()).toBe(true);
    const toggle = grid.get('[data-test="bots-grid-overflow"]');
    expect(toggle.text()).toBe("+3");
    expect(toggle.attributes("aria-expanded")).toBe("false");
    expect(toggle.classes()).toContain("thread-bots-overflow-btn");

    await toggle.trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="bots-grid"]').findAll(".thread-row-grid")).toHaveLength(7);
    const expandedToggle = wrapper.get('[data-test="bots-grid-overflow"]');
    expect(expandedToggle.attributes("aria-expanded")).toBe("true");
    expect(expandedToggle.attributes("aria-label")).toBe("Collapse");
    expect(wrapper.get('[data-test="bots-grid"]').classes()).toContain("is-expanded");

    await expandedToggle.trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="bots-grid"]').findAll(".thread-row-grid")).toHaveLength(4);
    expect(wrapper.get('[data-test="bots-grid-overflow"]').text()).toBe("+3");
  });

  it("keeps the active teammate visible when it sits in the hidden overflow range", async () => {
    const { wrapper } = await mountBotsGrid({ activeId: "bot-7" });
    const grid = wrapper.get('[data-test="bots-grid"]');
    expect(grid.findAll(".thread-row-grid")).toHaveLength(4);
    expect(grid.find('[data-test="thread-row-bot-4"]').exists()).toBe(false);
    const active = grid.get('[data-test="thread-row-bot-7"]');
    expect(active.classes()).toContain("active");
    expect(grid.get('[data-test="bots-grid-overflow"]').text()).toBe("+3");

    await grid.get('[data-test="bots-grid-overflow"]').trigger("click");
    await nextTick();
    expect(wrapper.get('[data-test="bots-grid"]').find('[data-test="thread-row-bot-4"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="bots-grid"]').find('[data-test="thread-row-bot-7"]').classes()).toContain("active");
  });

  it("recomputes visible slots from ResizeObserver width", async () => {
    class MockResizeObserver {
      static instances: MockResizeObserver[] = [];
      observed: Element[] = [];
      constructor(private callback: ResizeObserverCallback) { MockResizeObserver.instances.push(this); }
      observe(target: Element): void { this.observed.push(target); }
      unobserve(target: Element): void { this.observed = this.observed.filter((entry) => entry !== target); }
      disconnect(): void { this.observed = []; }
      trigger(width: number): void {
        this.callback(this.observed.map((target) => ({ target, contentRect: { width } } as unknown as ResizeObserverEntry)), this as unknown as ResizeObserver);
      }
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
    try {
      const { wrapper } = await mountBotsGrid();
      const observer = MockResizeObserver.instances.at(-1)!;
      expect(observer.observed).toHaveLength(1);
      expect(observer.observed[0]!.getAttribute("data-grid-instance")).toBe("i1");
      expect(wrapper.get('[data-test="bots-grid-overflow"]').text()).toBe("+3");
      observer.trigger(120);
      await nextTick();
      expect(wrapper.get('[data-test="bots-grid"]').findAll(".thread-row-grid")).toHaveLength(2);
      expect(wrapper.get('[data-test="bots-grid-overflow"]').text()).toBe("+5");
      observer.trigger(300);
      await nextTick();
      expect(wrapper.get('[data-test="bots-grid"]').findAll(".thread-row-grid")).toHaveLength(7);
      expect(wrapper.find('[data-test="bots-grid-overflow"]').exists()).toBe(false);
    } finally {
      globalThis.ResizeObserver = original;
    }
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
