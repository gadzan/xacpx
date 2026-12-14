import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { WorkItem } from "@ganglion/xacpx-relay-protocol";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import { createThreadEngine, scopeKey } from "../../thread/store";
import { countAttention, needsAttention, type SidebarAttentionSignals } from "../../lib/sidebar-filter";
import { fakeClient, makeInteraction, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const signals = (overrides: Partial<SidebarAttentionSignals> = {}): SidebarAttentionSignals => ({
  running: false,
  needsYou: 0,
  queued: false,
  unread: 0,
  ...overrides,
});

function queuedItem(threadId: string): WorkItem {
  return {
    id: `wi-${threadId}`,
    threadId,
    turnId: `turn-${threadId}`,
    kind: "member-turn",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
  };
}

function setupThreads() {
  localStorage.setItem("xacpx-sidebar-read-sequences", JSON.stringify({ "i1:unread-session": 0, "i1:topic-thread": 0, "i1:disabled-direct": 0 }));
  const quietSession = makeThread({ id: "quiet-session", title: "Quiet session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-02T00:00:00.000Z", nextSeq: 1 });
  const runningSession = makeThread({ id: "running-session", title: "Running session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-03T00:00:00.000Z", nextSeq: 1 });
  const needsSession = makeThread({ id: "needs-session", title: "Needs session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-04T00:00:00.000Z", nextSeq: 1 });
  const queuedSession = makeThread({ id: "queued-session", title: "Queued session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-05T00:00:00.000Z", nextSeq: 1 });
  const unreadSession = makeThread({ id: "unread-session", title: "Unread session", kind: "session", workspaceId: "w1", executionDriver: "codex", updatedAt: "2026-12-06T00:00:00.000Z", nextSeq: 3 });
  const archivedSession = makeThread({ id: "archived-session", title: "Archived session", kind: "session", workspaceId: "w1", executionDriver: "codex", status: "archived", updatedAt: "2026-12-01T00:00:00.000Z", nextSeq: 1 });
  const direct = makeThread({ id: "direct-thread", title: "Helper Bot", kind: "direct", workspaceId: "w1", updatedAt: "2026-12-05T00:00:00.000Z", nextSeq: 1 });
  const quietDirect = makeThread({ id: "quiet-direct", title: "Quiet Bot", kind: "direct", workspaceId: "w1", updatedAt: "2026-12-04T00:00:00.000Z", nextSeq: 1 });
  const disabledDirect = makeThread({ id: "disabled-direct", title: "Disabled Bot", kind: "direct", workspaceId: "w1", updatedAt: "2026-12-04T00:00:00.000Z", nextSeq: 2 });
  Object.assign(disabledDirect, { settings: { disabled: true } });
  const group = makeThread({ id: "group-thread", title: "Review crew", kind: "group", workspaceId: "w1", updatedAt: "2026-12-03T00:00:00.000Z", nextSeq: 1 });
  const topic = makeThread({ id: "topic-thread", title: "Release plan", kind: "topic", parentThreadId: "group-thread", workspaceId: "w1", updatedAt: "2026-12-06T00:00:00.000Z", nextSeq: 2 });
  const sessions = [quietSession, runningSession, needsSession, queuedSession, unreadSession, archivedSession];
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })] }),
    "threads.list": (input) => {
      const query = input as { kind?: string };
      if (query.kind === "session") return { items: sessions };
      if (query.kind === "direct") return { items: [direct, quietDirect, disabledDirect] };
      if (query.kind === "group") return { items: [group] };
      if (query.kind === "topic") return { items: [topic] };
      return { items: [] };
    },
    "workspaces.list": () => ({ workspaces: [{ ...makeWorkspace("w1"), name: "repo" }] }),
    "interactions.list": () => ({ interactions: [makeInteraction("needs-session")] }),
  });
  const store = createThreadEngine(fake.client);
  const runningScope = { instanceId: "i1", threadId: "running-session" };
  store.data.activeTurns[scopeKey(runningScope)] = { scope: runningScope, turnId: "turn-running", state: "running", startedAt: "2026-12-13T00:00:00.000Z" };
  const queuedScope = { instanceId: "i1", threadId: "queued-session" };
  const queuedPane = store.ensurePane(queuedScope);
  queuedPane.queue = [queuedItem("queued-session")];
  queuedPane.thread = queuedSession;
  return { store, fake };
}

const wrappers: VueWrapper[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  localStorage.clear();
});

async function mountSidebar(locale = "en") {
  const { store, fake } = setupThreads();
  const wrapper = mount(ThreadSidebar, { props: { store, locale } });
  wrappers.push(wrapper);
  await flushPromises();
  await flushPromises();
  return { store, fake, wrapper };
}

function rowTitles(wrapper: VueWrapper): string[] {
  return wrapper.findAll('[data-test^="thread-row-"]')
    .map((row) => row.attributes("data-test")?.replace("thread-row-", "") ?? "")
    .filter((test) => test && !test.includes("menu") && !test.includes("badges"));
}

describe("sidebar attention predicate", () => {
  it("hits on each signal alone and misses when every signal is quiet", () => {
    expect(needsAttention(signals())).toBe(false);
    expect(needsAttention(signals({ running: true }))).toBe(true);
    expect(needsAttention(signals({ needsYou: 1 }))).toBe(true);
    expect(needsAttention(signals({ queued: true }))).toBe(true);
    expect(needsAttention(signals({ unread: 1 }))).toBe(true);
  });

  it("counts attention items with the shared predicate", () => {
    const items = [signals(), signals({ running: true }), signals({ unread: 2 }), signals({ queued: true })];
    expect(countAttention(items, (item) => item)).toBe(3);
  });
});

describe("ThreadSidebar attention filter", () => {
  it("shows all by default, filters to the four attention signals, and toggles aria-pressed", async () => {
    const { wrapper } = await mountSidebar();
    const toggle = wrapper.get('[data-test="sidebar-filter-attention"]');
    expect(toggle.attributes("aria-pressed")).toBe("false");
    // The header bell is icon-only: the count lives in its accessible label /
    // tooltip text, never in a visible badge or the word "Attention".
    expect(toggle.attributes("aria-label")).toBe("Show only threads needing attention (5)");
    expect(toggle.text()).toBe("");
    expect(wrapper.find('[data-test="sidebar-filter-attention-count"]').exists()).toBe(false);
    for (const id of ["quiet-session", "running-session", "needs-session", "queued-session", "unread-session", "group-thread", "topic-thread", "direct-thread", "quiet-direct"]) {
      expect(wrapper.find(`[data-test="thread-row-${id}"]`).exists()).toBe(true);
    }

    await toggle.trigger("click");
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-pressed")).toBe("true");
    expect(wrapper.find('[data-test="thread-row-quiet-session"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-archived-session"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-running-session"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-needs-session"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-queued-session"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-unread-session"]').exists()).toBe(true);
    // Quiet direct parent is kept as context for its unread topic in list view.
    expect(wrapper.find('[data-test="thread-row-group-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-topic-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-quiet-direct"]').exists()).toBe(false);

    await wrapper.get('[data-test="sidebar-filter-attention"]').trigger("click");
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-pressed")).toBe("false");
    expect(wrapper.find('[data-test="thread-row-quiet-session"]').exists()).toBe(true);
  });

  it("stacks with search as an AND filter and keeps the matching parent visible", async () => {
    const { wrapper } = await mountSidebar();
    await wrapper.get('[data-test="sidebar-filter-attention"]').trigger("click");
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Release");
    expect(wrapper.find('[data-test="thread-row-topic-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-group-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-running-session"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-quiet-direct"]').exists()).toBe(false);
  });

  it("keeps a direct parent visible in grid view when only its topic needs attention", async () => {
    const { wrapper } = await mountSidebar();
    await wrapper.get('[data-test="sidebar-bots-view-trigger"]').trigger("click");
    await wrapper.get('[data-test="sidebar-bots-view-grid"]').trigger("click");
    await wrapper.get('[data-test="sidebar-filter-attention"]').trigger("click");
    expect(wrapper.find('[data-test="thread-row-group-thread"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-topic-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-direct-thread"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-quiet-direct"]').exists()).toBe(false);
  });

  it("excludes disabled bots from the bell count and drops it to zero under an unmatched search", async () => {
    const { wrapper } = await mountSidebar();
    // 4 session signals + unread topic = 5; the disabled bot's unread signal
    // must not inflate the count beyond what the filter actually shows.
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-label")).toBe("Show only threads needing attention (5)");
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("Disabled Bot");
    await flushPromises();
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-label")).toBe("Show only threads needing attention");
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("no-such-thread");
    await flushPromises();
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-label")).toBe("Show only threads needing attention");
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("");
    await flushPromises();
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-label")).toBe("Show only threads needing attention (5)");
  });

  it("keeps a queued-only session visible in a folded group preview", async () => {
    const { wrapper } = await mountSidebar();
    await wrapper.get('[data-test="session-group-toggle"][data-group-key="w1:codex"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="thread-row-queued-session"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-quiet-session"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-running-session"]').exists()).toBe(true);
  });

  it("shows an empty state with a one-click reset back to all threads", async () => {
    const { wrapper } = await mountSidebar("zh");
    await wrapper.get('[data-test="sidebar-filter-attention"]').trigger("click");
    await wrapper.get('[data-test="thread-sidebar-search"]').setValue("quiet");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-filter-attention-empty"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="sidebar-filter-attention-empty"]').text()).toContain("当前搜索下没有待处理会话");
    expect(wrapper.get('[data-test="sidebar-filter-attention-reset"]').text()).toBe("关闭待处理筛选");
    await wrapper.get('[data-test="sidebar-filter-attention-reset"]').trigger("click");
    expect(wrapper.get('[data-test="sidebar-filter-attention"]').attributes("aria-pressed")).toBe("false");
    expect(wrapper.find('[data-test="thread-row-quiet-session"]').exists()).toBe(true);
    expect(rowTitles(wrapper).length).toBeGreaterThan(0);
  });
});
