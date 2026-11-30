import { beforeEach, afterEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { computed } from "vue";
import { mount, flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import {
  paneKeyFor,
  primaryKeyFor,
  splitPrimaryKey,
  useSplitLayoutStore,
  type SplitPaneTarget,
} from "../stores/split-layout";
import { useChatStore } from "../stores/chat";
import { useDirectBotsStore } from "../stores/direct-bots";
import { useInstancesStore } from "../stores/instances";
import SplitWorkbench from "../components/SplitWorkbench.vue";
import DispatchedSessionCard from "../components/DispatchedSessionCard.vue";
import ChatPane from "../components/ChatPane.vue";
import DirectBotPane from "../components/DirectBotPane.vue";
import MobileConnStrip from "../components/MobileConnStrip.vue";
import MessageList from "../components/MessageList.vue";
import PromptInput from "../components/PromptInput.vue";
import DashboardView from "../views/DashboardView.vue";
import { api } from "../api/client";
import { MSG } from "@ganglion/xacpx-relay-protocol";
import { goHomeReclaiming } from "../lib/mobile-back";

// DashboardView drives on real browser APIs; copy the behavioral-suite harness:
// stub the WS client (capturing its callbacks), the router and the brand icons.
const disconnect = vi.fn();
const captured: { onEvent?: (e: unknown) => void; onStatus?: (online: boolean) => void } = {};
const { sendSubscribe } = vi.hoisted(() => ({ sendSubscribe: vi.fn() }));
vi.mock("../api/events", () => ({
  connectEvents: (onEvent: (e: unknown) => void, onStatus?: (online: boolean) => void) => {
    captured.onEvent = onEvent;
    captured.onStatus = onStatus;
    return disconnect;
  },
  subscribeWebEvents: () => () => {},
  sendSubscribe,
  isRetryableTerminalError: (code: string) =>
    code === "instance-offline" || code === "events-offline"
    || code === "terminal-timeout" || code === "instance-reconnected",
  TerminalRequestError: class extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));
vi.mock("vue-router", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../lib/agent-icons", () => ({ agentIconSvg: () => null }));

const sessionTarget = (alias: string, instanceId = "i1"): SplitPaneTarget => ({
  kind: "session",
  instanceId,
  sessionAlias: alias,
});
const botTarget = (botId: string, instanceId = "i1"): SplitPaneTarget => ({
  kind: "bot",
  instanceId,
  botId,
});

function seedInstance(extraSessions: string[] = ["a1", "a2"]): void {
  const instances = useInstancesStore();
  instances.instances = [
    {
      id: "i1",
      name: "pc",
      online: true,
      lastSeenAt: null,
      sessions: extraSessions.map((alias) => ({ alias, agent: "codex", workspace: "w" })),
      agents: [{ name: "codex", driver: "codex" }],
      workspaces: [{ name: "w", cwd: "/w" }],
      agentCatalog: [],
    } as never,
  ];
  const directBots = useDirectBotsStore();
  directBots.botsByInstance["i1"] = [
    { id: "b1", name: "Bee", agent: "codex", workspace: "w", enabled: true, updatedAt: "now" },
  ];
  directBots.botsLoaded["i1"] = true;
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  sessionStorage.clear();
  captured.onEvent = undefined;
  captured.onStatus = undefined;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ instances: [] }), { status: 200 })));
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes("1024"),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("split workbench store flows", () => {
  it("auto-open on a dispatched session appends a bot-dispatch column and focuses it", () => {
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(primary);
    const opened = store.autoOpenDispatchedSession(primary, "i1", "s9");
    expect(opened).not.toBeNull();
    expect(opened!.source).toBe("bot-dispatch");
    const layout = store.layoutFor(primary);
    expect(layout.columns).toHaveLength(2);
    expect(layout.focusedColumnId).toBe(opened!.id);
  });

  it("auto-open at the 4-column cap refuses without touching the layout", () => {
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a"));
    store.addColumn(primary, sessionTarget("b"));
    store.addColumn(primary, sessionTarget("c"));
    expect(store.layoutFor(primary).columns).toHaveLength(4);
    expect(store.autoOpenDispatchedSession(primary, "i1", "s9")).toBeNull();
    expect(store.layoutFor(primary).columns).toHaveLength(4);
  });

  it("dismissed sessions do not reopen until manually reopened", () => {
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(primary);
    const opened = store.autoOpenDispatchedSession(primary, "i1", "s9")!;
    store.removeColumn(primary, opened.id, { dismiss: true });
    expect(store.layoutFor(primary).dismissedSessionKeys).toContain("session::i1::s9");
    // Dismissed: no reopen.
    expect(store.autoOpenDispatchedSession(primary, "i1", "s9")).toBeNull();
    expect(store.layoutFor(primary).columns).toHaveLength(1);
    // Manual reopen un-dismisses, re-adds and focuses.
    const reopened = store.reopenDispatchedSession(primary, "i1", "s9")!;
    expect(store.layoutFor(primary).dismissedSessionKeys).toHaveLength(0);
    expect(store.layoutFor(primary).columns).toHaveLength(2);
    expect(store.layoutFor(primary).focusedColumnId).toBe(reopened.id);
    // Reopen focuses the already-open column instead of duplicating it.
    const again = store.reopenDispatchedSession(primary, "i1", "s9")!;
    expect(again.id).toBe(reopened.id);
    expect(store.layoutFor(primary).columns).toHaveLength(2);
  });

  it("promoteToPrimary moves the columns under the new key", () => {
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    const second = store.addColumn(primary, sessionTarget("a2"), "manual")!;
    const next = store.promoteToPrimary(primary, second.id);
    expect(next).toBe(primaryKeyFor(sessionTarget("a2")));
    expect(store.layoutsByPrimary[primary]).toBeUndefined();
    const moved = store.layoutFor(next);
    expect(moved.columns[0]!.id).toBe(second.id);
    expect(moved.focusedColumnId).toBe(second.id);
  });

  it("resizeAdjacentColumns shifts the pair fraction and clamps the minimum", () => {
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"));
    store.resizeAdjacentColumns(primary, 0, 0.1);
    let columns = store.layoutFor(primary).columns;
    expect(columns[0]!.widthFraction).toBeCloseTo(0.6);
    expect(columns[1]!.widthFraction).toBeCloseTo(0.4);
    store.resizeAdjacentColumns(primary, 0, -10);
    columns = store.layoutFor(primary).columns;
    expect(columns[0]!.widthFraction).toBeCloseTo(0.05);
    expect(columns[1]!.widthFraction).toBeCloseTo(0.95);
  });

  it("paneKeyFor covers bot topics while primaryKeyFor stays per bot", () => {
    expect(primaryKeyFor({ kind: "bot", instanceId: "i1", botId: "b1", topicId: "t1" })).toBe("bot::i1::b1");
    expect(paneKeyFor({ kind: "bot", instanceId: "i1", botId: "b1", topicId: "t1" })).toBe("bot::i1::b1#t1");
  });
});

describe("SplitWorkbench.vue", () => {
  // Pane stubs render their #actions slot so the single-column + button (which
  // docks into the pane header) stays queryable. Teleport is stubbed by the
  // default mount because the picker panel renders through one: stubbing keeps it
  // inside the wrapper for `wrapper.find`. The test that pins the panel's escape
  // below mounts with the real Teleport instead.
  const paneStubs = {
    ChatPane: {
      name: "ChatPane",
      props: ["instanceId", "sessionAlias", "paneMode", "splitCompactHeader"],
      template: '<div data-stub="chat-pane"><slot name="actions" /></div>',
    },
    DirectBotPane: {
      name: "DirectBotPane",
      props: ["instanceId", "botId", "topicId", "paneMode", "splitCompactHeader"],
      template: '<div data-stub="direct-bot-pane"><slot name="actions" /></div>',
    },
  };
  function mountWorkbench(primary: SplitPaneTarget = sessionTarget("a1")) {
    return mount(SplitWorkbench, {
      props: { primary },
      global: { stubs: { ...paneStubs, Teleport: true } },
    });
  }
  /** Real Teleport: for asserting the layers that render on <body> (the picker,
   *  the reorder preview pill). */
  function mountOnBody(primary: SplitPaneTarget = sessionTarget("a1")) {
    return mount(SplitWorkbench, {
      props: { primary },
      attachTo: document.body,
      global: { stubs: paneStubs },
    });
  }
  /** The mobile (<lg) workbench: same columns, rendered as full-width pages. Panes
   *  stay stubbed so the pager and its sheets can be asserted without the
   *  timeline; the real MobileSessionBar is exercised (it only needs the instance
   *  store, which seedInstance fills). */
  function mountMobile(primary: SplitPaneTarget = sessionTarget("a1")) {
    return mount(SplitWorkbench, {
      props: { primary, isDesktop: false },
      global: { stubs: { ...paneStubs, Teleport: true } },
    });
  }

  it("renders the primary session column with explicit target props", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    const columns = wrapper.findAll('[data-test="split-column"]');
    expect(columns).toHaveLength(1);
    const chatPane = wrapper.findComponent({ name: "ChatPane" });
    expect(chatPane.exists()).toBe(true);
    expect(chatPane.props("instanceId")).toBe("i1");
    expect(chatPane.props("sessionAlias")).toBe("a1");
    // Column 0 IS the selection, so it is the primary pane and keeps the
    // single-pane behaviour; only secondary columns are scoped.
    expect(chatPane.props("paneMode")).toBe("primary");
  });

  it("the picker adds a session column and close dismisses it", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    expect(wrapper.find('[data-test="split-picker"]').exists()).toBe(true);
    // The open session is excluded from the picker; the other one is listed.
    expect(wrapper.findAll('[data-test="split-pick-session"]')).toHaveLength(1);
    await wrapper.find('[data-test="split-pick-session"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(2);
    expect(wrapper.find('[data-test="split-picker"]').exists()).toBe(false);
    const store = useSplitLayoutStore();
    expect(store.layoutFor(primaryKeyFor(sessionTarget("a1"))).columns).toHaveLength(2);
    // Closing the non-primary column removes it and records the dismissal.
    await wrapper.find('[data-test="split-close"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(1);
    expect(store.layoutFor(primaryKeyFor(sessionTarget("a1"))).dismissedSessionKeys)
      .toContain("session::i1::a2");
  });

  it("the picker closes on an outside pointerdown but not from its own surface", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    const picker = wrapper.find('[data-test="split-picker"]');
    expect(picker.exists()).toBe(true);
    // A press inside the panel (the search field, a row) keeps it open: the panel
    // carries the shared data-dd-panel marker.
    picker.element.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="split-picker"]').exists()).toBe(true);
    // Anywhere else dismisses it, exactly like every other dropdown.
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await flushPromises();
    expect(wrapper.find('[data-test="split-picker"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("multi-column: 32px identity row + the pane's shared 28px strip", async () => {
    seedInstance();
    const wrapper = mount(SplitWorkbench, {
      props: { primary: sessionTarget("a1"), splitCompactHeader: true },
      global: { stubs: { ...paneStubs, Teleport: true } },
    });
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    await wrapper.find('[data-test="split-pick-session"]').trigger("click");
    await flushPromises();
    const headers = wrapper.findAll('[data-test="split-column-header"]');
    expect(headers).toHaveLength(2);
    // One fixed 32px identity row; the pane below owns the 28px strip, so both
    // column tops total 60px and never drift apart.
    expect(headers[0]!.classes()).toContain("h-8");
    // No seam of its own: the identity row and the chip strip share one surface,
    // so the column reads as a single header rather than two stacked boxes.
    expect(headers[0]!.classes()).not.toContain("border-b");
    expect(headers[0]!.classes()).not.toContain("backdrop-blur-md");
    // The pane is told to drop its own 44px header for the shared strip.
    const panes = wrapper.findAllComponents({ name: "ChatPane" });
    expect(panes).toHaveLength(2);
    for (const pane of panes) expect(pane.props("splitCompactHeader")).toBe(true);
    // Secondary column's promote/close shrink to 24px icon buttons but keep
    // their accessible names and test ids.
    const promote = wrapper.find('[data-test="split-promote"]');
    expect(promote.attributes("aria-label")).toBeTruthy();
    expect(promote.classes()).toContain("h-6");
    expect(wrapper.find('[data-test="split-close"]').classes()).toContain("h-6");
    // Identity appears once: the name lives in the identity row only, never
    // duplicated in the metadata strip below it.
    expect(wrapper.text()).toContain("a1");
  });

  it("single column: the pane keeps its own header (no compact strip)", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    expect(wrapper.findComponent({ name: "ChatPane" }).props("splitCompactHeader")).toBe(false);
  });

  it("mobile single page: no pager, no page counter, the pane keeps its own chrome", async () => {
    seedInstance();
    const wrapper = mountMobile();
    await flushPromises();
    // A single page renders exactly like the legacy single pane: the plain
    // workbench container, no snap pager, no scoped bar, no count.
    expect(wrapper.find('[data-test="split-workbench"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="mobile-split-pager"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="mobile-session-bar"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="mobile-split-pages-btn"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(1);
  });

  it("mobile multi-page: a scroll-snap pager with one scoped bar per session page", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountMobile();
    await flushPromises();
    const pager = wrapper.find('[data-test="mobile-split-pager"]');
    expect(pager.exists()).toBe(true);
    expect(pager.classes()).toContain("snap-x");
    expect(pager.classes()).toContain("snap-mandatory");
    const pages = wrapper.findAll('[data-test="split-column"]');
    expect(pages).toHaveLength(2);
    for (const page of pages) expect(page.classes()).toContain("snap-start");
    // No desktop identity rows and no dividers: pages never sit side by side.
    expect(wrapper.find('[data-test="split-column-header"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="split-divider"]').exists()).toBe(false);
    // Each Session page carries its own bar, and each bar shows the counter.
    const bars = wrapper.findAll('[data-test="mobile-session-bar"]');
    expect(bars).toHaveLength(2);
    expect(bars[0]!.text()).toContain("a1");
    expect(bars[1]!.text()).toContain("a2");
    const counters = wrapper.findAll('[data-test="mobile-split-pages-btn"]');
    expect(counters).toHaveLength(2);
    // The counter is layout-global: adding a page focuses it, so both bars read 2/2.
    expect(counters[0]!.text()).toContain("2/2");
    expect(counters[1]!.text()).toContain("2/2");
    // Focus the first page: every bar follows, because there is one focus.
    store.focusColumn(primary, store.layoutFor(primary).columns[0]!.id);
    await flushPromises();
    expect(wrapper.findAll('[data-test="mobile-split-pages-btn"]')[1]!.text()).toContain("1/2");
  });

  it("mobile swipe writes the focused page back into the layout", async () => {
    vi.useFakeTimers();
    try {
      seedInstance(["a1", "a2"]);
      const store = useSplitLayoutStore();
      const primary = primaryKeyFor(sessionTarget("a1"));
      store.ensureLayout(primary);
      const second = store.addColumn(primary, sessionTarget("a2"), "manual")!;
      store.focusColumn(primary, store.layoutFor(primary).columns[0]!.id);
      const wrapper = mountMobile();
      await flushPromises();
      const pager = wrapper.find('[data-test="mobile-split-pager"]').element as HTMLElement;
      Object.defineProperty(pager, "clientWidth", { configurable: true, get: () => 400 });
      let scrollLeft = 0;
      Object.defineProperty(pager, "scrollLeft", {
        configurable: true,
        get: () => scrollLeft,
        set: (v: number) => { scrollLeft = v; },
      });
      scrollLeft = 400;
      await pager.dispatchEvent(new Event("scroll"));
      await vi.advanceTimersByTimeAsync(150);
      await flushPromises();
      expect(store.layoutFor(primary).focusedColumnId).toBe(second.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a running page lights the counter's dot from any other page", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.focusColumn(primary, store.layoutFor(primary).columns[0]!.id);
    const wrapper = mountMobile();
    await flushPromises();
    // Idle: no dot anywhere.
    expect(wrapper.findAll('[data-test="mobile-split-pages-busy"]')).toHaveLength(0);

    // Page 2 starts streaming while the user reads page 1.
    const chat = useChatStore();
    chat.seedActiveTurns([{ instanceId: "i1", sessionAlias: "a2", parts: [], status: "running", startedAt: 1 } as never]);
    await flushPromises();
    // Every page's counter reports it, because there is one shared focus.
    expect(wrapper.findAll('[data-test="mobile-split-pages-busy"]')).toHaveLength(2);

    // Reading the busy page makes it "this page", not "another page".
    store.focusColumn(primary, store.layoutFor(primary).columns[1]!.id);
    await flushPromises();
    expect(wrapper.findAll('[data-test="mobile-split-pages-busy"]')).toHaveLength(0);
  });

  it("mobile page bars route back, quick switch and the primary page's sheet", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountMobile();
    await flushPromises();

    await wrapper.findAll('[data-test="mobile-back"]')[0]!.trigger("click");
    await wrapper.findAll('[data-test="mobile-session-title"]')[1]!.trigger("click");
    await wrapper.findAll('[data-test="mobile-more"]')[0]!.trigger("click");
    await flushPromises();
    expect(wrapper.emitted("back")).toBeTruthy();
    expect(wrapper.emitted("quickSwitch")?.[0]?.[0]).toBe("i1");
    expect(wrapper.emitted("pageMore")).toBeTruthy();

    // A background page's ⋯ is the split sheet, not the (primary-only) session sheet.
    await wrapper.findAll('[data-test="mobile-more"]')[1]!.trigger("click");
    await flushPromises();
    expect(store.splitSheet).toEqual({ kind: "pages", primary });
  });

  it("the page counter opens the store-hosted page sheet, not a local one", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountMobile();
    await flushPromises();
    await wrapper.findAll('[data-test="mobile-split-pages-btn"]')[0]!.trigger("click");
    await flushPromises();
    expect(store.splitSheet).toEqual({ kind: "pages", primary });
    // The sheets live above the workbench (DashboardView) so a lone mobile page,
    // which has no workbench, can open them too.
    expect(wrapper.find('[data-test="mobile-split-pages-sheet"]').exists()).toBe(false);
  });

  it("reorders columns by dragging the header, keeping ids and widths", async () => {
    seedInstance(["a1", "a2", "a3"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    const second = store.addColumn(primary, sessionTarget("a2"), "manual")!;
    store.addColumn(primary, sessionTarget("a3"), "manual");
    store.resizeAdjacentColumns(primary, 1, 0.1);
    const widths = store.layoutFor(primary).columns.map((c) => c.widthFraction);
    const wrapper = mountOnBody();
    await flushPromises();

    const header = wrapper.findAll('[data-test="split-column-header"]')[1]!;
    const sections = wrapper.findAll('[data-test="split-column"]');
    sections.forEach((section, i) => {
      Object.defineProperty(section.element, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 300, height: 600, top: 0, left: i * 300, right: (i + 1) * 300, bottom: 600, x: i * 300, y: 0 }),
      });
    });
    const container = wrapper.find('[data-test="split-workbench"]');
    Object.defineProperty(container.element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 900, height: 600, top: 0, left: 0, right: 900, bottom: 600, x: 0, y: 0 }),
    });

    // A 2px nudge is a click, not a drag.
    await header.trigger("pointerdown", { pointerId: 3, button: 0, clientX: 400, clientY: 10 });
    await header.trigger("pointermove", { pointerId: 3, clientX: 402, clientY: 10 });
    expect(document.querySelector('[data-test="split-drag-preview"]')).toBeNull();

    // Past the threshold the drag starts: preview pill plus insertion seam.
    await header.trigger("pointermove", { pointerId: 3, clientX: 120, clientY: 10 });
    await flushPromises();
    expect(document.querySelector('[data-test="split-drag-preview"]')).not.toBeNull();
    expect(document.querySelector('[data-test="split-drop-indicator"]')).not.toBeNull();

    await header.trigger("pointerup", { pointerId: 3, clientX: 120, clientY: 10 });
    await flushPromises();
    expect(document.querySelector('[data-test="split-drag-preview"]')).toBeNull();
    expect(document.querySelector('[data-test="split-drop-indicator"]')).toBeNull();

    const columns = store.layoutFor("session::i1::a2").columns;
    expect(columns.map((c) => c.id)).toEqual([second.id, columns[1]!.id, columns[2]!.id]);
    // Widths travel with their column.
    expect(columns.map((c) => c.widthFraction)).toEqual([widths[1], widths[0], widths[2]]);
  });

  it("dragging the first column elsewhere promotes it to the global selection", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountOnBody();
    await flushPromises();
    const header = wrapper.findAll('[data-test="split-column-header"]')[0]!;
    wrapper.findAll('[data-test="split-column"]').forEach((section, i) => {
      Object.defineProperty(section.element, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 300, height: 600, top: 0, left: i * 300, right: (i + 1) * 300, bottom: 600, x: i * 300, y: 0 }),
      });
    });
    await header.trigger("pointerdown", { pointerId: 4, button: 0, clientX: 20, clientY: 10 });
    await header.trigger("pointermove", { pointerId: 4, clientX: 700, clientY: 10 });
    await header.trigger("pointerup", { pointerId: 4, clientX: 700, clientY: 10 });
    await flushPromises();
    const emitted = wrapper.emitted("promote");
    expect(emitted).toBeTruthy();
    expect(emitted![0]![0]).toEqual(sessionTarget("a2"));
    expect(store.layoutsByPrimary[primary]).toBeUndefined();
  });

  it("Escape cancels a header drag without touching the layout", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const before = store.layoutFor(primary).columns.map((c) => c.id);
    const wrapper = mountOnBody();
    await flushPromises();
    wrapper.findAll('[data-test="split-column"]').forEach((section, i) => {
      Object.defineProperty(section.element, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 300, height: 600, top: 0, left: i * 300, right: (i + 1) * 300, bottom: 600, x: i * 300, y: 0 }),
      });
    });
    const header = wrapper.findAll('[data-test="split-column-header"]')[0]!;
    await header.trigger("pointerdown", { pointerId: 5, button: 0, clientX: 20, clientY: 10 });
    await header.trigger("pointermove", { pointerId: 5, clientX: 700, clientY: 10 });
    expect(document.querySelector('[data-test="split-drag-preview"]')).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(document.querySelector('[data-test="split-drag-preview"]')).toBeNull();
    await header.trigger("pointerup", { pointerId: 5, clientX: 700, clientY: 10 });
    await flushPromises();
    expect(store.layoutFor(primary).columns.map((c) => c.id)).toEqual(before);
  });

  it("a light tug inside the source column shows no seam and drops back home", async () => {
    seedInstance(["a1", "a2", "a3"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.addColumn(primary, sessionTarget("a3"), "manual");
    const before = store.layoutFor(primary).columns.map((c) => c.id);
    const wrapper = mountOnBody();
    await flushPromises();
    wrapper.findAll('[data-test="split-column"]').forEach((section, i) => {
      Object.defineProperty(section.element, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ width: 300, height: 600, top: 0, left: i * 300, right: (i + 1) * 300, bottom: 600, x: i * 300, y: 0 }),
      });
    });
    const header = wrapper.findAll('[data-test="split-column-header"]')[1]!;
    // The identity row always advertises the drag affordance.
    expect(header.classes()).toContain("cursor-grab");
    expect(header.classes()).toContain("select-none");
    // Column 1 spans 300..600: a tug to 406 is past the 5px threshold but still
    // over the source column's own seam, so no indicator renders.
    await header.trigger("pointerdown", { pointerId: 6, button: 0, clientX: 400, clientY: 10 });
    await header.trigger("pointermove", { pointerId: 6, clientX: 406, clientY: 10 });
    await flushPromises();
    expect(document.querySelector('[data-test="split-drag-preview"]')).not.toBeNull();
    expect(document.querySelector('[data-test="split-drop-indicator"]')).toBeNull();
    await header.trigger("pointerup", { pointerId: 6, clientX: 406, clientY: 10 });
    await flushPromises();
    expect(store.layoutFor(primary).columns.map((c) => c.id)).toEqual(before);
  });

  it("the insertion seam accounts for horizontal scroll", async () => {
    seedInstance(["a1", "a2"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountOnBody();
    await flushPromises();
    const container = wrapper.find('[data-test="split-workbench"]');
    Object.defineProperty(container.element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 900, height: 600, top: 0, left: 0, right: 900, bottom: 600, x: 0, y: 0 }),
    });
    Object.defineProperty(container.element, "scrollLeft", { configurable: true, get: () => 200 });
    // Scrolled 200px right: column 0 occupies viewport -200..100, column 1 100..400.
    wrapper.findAll('[data-test="split-column"]').forEach((section, i) => {
      Object.defineProperty(section.element, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
          width: 300, height: 600, top: 0,
          left: i * 300 - 200, right: (i + 1) * 300 - 200, bottom: 600, x: i * 300 - 200, y: 0,
        }),
      });
    });
    const header = wrapper.findAll('[data-test="split-column-header"]')[0]!;
    await header.trigger("pointerdown", { pointerId: 7, button: 0, clientX: 20, clientY: 10 });
    // Viewport x=350 sits in column 1's right half → seam 2, i.e. content x=600.
    await header.trigger("pointermove", { pointerId: 7, clientX: 350, clientY: 10 });
    await flushPromises();
    const indicator = document.querySelector('[data-test="split-drop-indicator"]') as HTMLElement | null;
    expect(indicator).not.toBeNull();
    expect(indicator!.style.left).toBe("600px");
    await header.trigger("pointerup", { pointerId: 7, clientX: 350, clientY: 10 });
    await flushPromises();
  });

  it("the picker lists enabled bots and opens a bot column", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    expect(wrapper.findAll('[data-test="split-pick-bot"]')).toHaveLength(1);
    await wrapper.find('[data-test="split-pick-bot"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(2);
    const botPane = wrapper.findComponent({ name: "DirectBotPane" });
    expect(botPane.exists()).toBe(true);
    expect(botPane.props("instanceId")).toBe("i1");
    expect(botPane.props("botId")).toBe("b1");
  });

  it("at the 4-column cap no + button renders and the store stays capped", async () => {
    seedInstance(["a1", "a2", "a3", "a4", "a5"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.addColumn(primary, sessionTarget("a3"), "manual");
    store.addColumn(primary, sessionTarget("a4"), "manual");
    const wrapper = mountWorkbench();
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(4);
    // The add affordance hides instead of offering a doomed pick.
    expect(wrapper.find('[data-test="split-add"]').exists()).toBe(false);
    expect(store.layoutFor(primary).columns).toHaveLength(4);
  });

  it("divider dblclick equalizes uneven columns", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.resizeAdjacentColumns(primary, 0, 0.3);
    const wrapper = mountWorkbench();
    await flushPromises();
    let columns = store.layoutFor(primary).columns;
    expect(columns[0]!.widthFraction).toBeCloseTo(0.8);
    await wrapper.find('[data-test="split-divider"]').trigger("dblclick");
    columns = store.layoutFor(primary).columns;
    expect(columns[0]!.widthFraction).toBeCloseTo(0.5);
    expect(columns[1]!.widthFraction).toBeCloseTo(0.5);
  });

  it("the divider is a 1px hairline with a wide invisible grab zone", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountWorkbench();
    await flushPromises();
    const divider = wrapper.find('[data-test="split-divider"]');
    // One pixel of paint, so the two panes' `bg-surface` tops meet edge to edge
    // instead of showing a canvas-coloured gap.
    expect(divider.classes()).toContain("w-px");
    expect(divider.classes()).not.toContain("w-1");
    expect(divider.classes()).toContain("bg-hairline");
    // The grab area comes from a transparent ::before, not from the paint box.
    expect(divider.classes()).toContain("before:-left-1");
    expect(divider.classes()).toContain("before:-right-1");
    expect(divider.classes()).toContain("before:content-['']");
    // Resting colour is the hairline; dragging highlights it.
    expect(divider.classes()).not.toContain("bg-accent");
    const container = wrapper.find('[data-test="split-workbench"]');
    Object.defineProperty(container.element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }),
    });
    await divider.trigger("pointerdown", { pointerId: 3, clientX: 500 });
    await flushPromises();
    expect(wrapper.find('[data-test="split-divider"]').classes()).toContain("bg-accent");
  });

  it("dragging one divider highlights only that divider", async () => {
    seedInstance(["a1", "a2", "a3"]);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    store.addColumn(primary, sessionTarget("a3"), "manual");
    const wrapper = mountWorkbench();
    await flushPromises();
    const container = wrapper.find('[data-test="split-workbench"]');
    Object.defineProperty(container.element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }),
    });
    const dividers = wrapper.findAll('[data-test="split-divider"]');
    expect(dividers).toHaveLength(2);

    // Grab the second seam: only it lights up, the other stays a hairline.
    await dividers[1]!.trigger("pointerdown", { pointerId: 4, clientX: 700 });
    await flushPromises();
    const lit = wrapper.findAll('[data-test="split-divider"]');
    expect(lit[0]!.classes()).not.toContain("bg-accent");
    expect(lit[1]!.classes()).toContain("bg-accent");

    await dividers[1]!.trigger("pointerup", { pointerId: 4 });
    await flushPromises();
    for (const line of wrapper.findAll('[data-test="split-divider"]')) {
      expect(line.classes()).not.toContain("bg-accent");
    }
  });

  it("divider drag resizes adjacent columns by pointer delta over width", async () => {
    seedInstance();
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountWorkbench();
    await flushPromises();
    const container = wrapper.find('[data-test="split-workbench"]');
    Object.defineProperty(container.element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width: 1000, height: 600, top: 0, left: 0, right: 1000, bottom: 600, x: 0, y: 0 }),
    });
    const divider = wrapper.find('[data-test="split-divider"]');
    await divider.trigger("pointerdown", { pointerId: 7, clientX: 500 });
    await divider.trigger("pointermove", { pointerId: 7, clientX: 600 });
    const columns = store.layoutFor(primary).columns;
    expect(columns[0]!.widthFraction).toBeCloseTo(0.6);
    expect(columns[1]!.widthFraction).toBeCloseTo(0.4);
  });

  it("set-as-primary emits the column target for the parent to select", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    await wrapper.find('[data-test="split-pick-session"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="split-promote"]').trigger("click");
    const emitted = wrapper.emitted("promote");
    expect(emitted).toBeTruthy();
    expect(emitted![0]![0]).toEqual(sessionTarget("a2"));
  });

  it("single column renders no split chrome and docks + into the pane actions", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="split-column-header"]').exists()).toBe(false);
    const add = wrapper.find('[data-test="split-add"]');
    expect(add.exists()).toBe(true);
    // The button lives inside the pane's own header actions (zero desktop regression).
    expect(add.element.closest('[data-stub="chat-pane"]')).not.toBeNull();
  });

  it("split columns show compact headers with + docked in the last one", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    await wrapper.find('[data-test="split-pick-session"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="split-column-header"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-test="split-add"]').length).toBe(1);
  });

  it("teleports the picker out of the pane header and pins it fixed", async () => {
    // The ChatPane header is glass (`backdrop-filter`), so it is the containing
    // block and a stacking context for absolute descendants: an absolute panel
    // there paints under the transcript that follows it in the DOM and takes no
    // clicks, and the wheel scrolls those messages instead. Measured live in
    // chromium at 1440x900 (elementFromPoint over the panel returned a <p> from
    // the transcript). Only a teleported, fixed panel escapes that.
    seedInstance();
    const wrapper = mount(SplitWorkbench, {
      props: { primary: sessionTarget("a1") },
      attachTo: document.body,
      global: { stubs: paneStubs },
    });
    await flushPromises();
    await wrapper.find('[data-test="split-add"]').trigger("click");
    await flushPromises();
    const panel = document.querySelector('[data-test="split-picker"]') as HTMLElement | null;
    expect(panel).not.toBeNull();
    expect(panel!.parentElement).toBe(document.body);
    expect(panel!.closest('[data-stub="chat-pane"]')).toBeNull();
    expect(panel!.classList.contains("fixed")).toBe(true);
    expect(panel!.classList.contains("absolute")).toBe(false);
    wrapper.unmount();
  });

  it("parent #actions renders once in single-col and never in split mode", async () => {
    seedInstance();
    const withActions = (primary: SplitPaneTarget) => mount(SplitWorkbench, {
      props: { primary },
      slots: { actions: "<button data-test=\"parent-actions\">a</button>" },
      global: {
        stubs: {
          Teleport: true,
          ChatPane: {
            name: "ChatPane",
            props: ["instanceId", "sessionAlias", "paneMode"],
            template: '<div data-stub="chat-pane"><slot name="actions" /></div>',
          },
        },
      },
    });
    const single = withActions(sessionTarget("a1"));
    await flushPromises();
    expect(single.findAll('[data-test="parent-actions"]')).toHaveLength(1);
    await single.find('[data-test="split-add"]').trigger("click");
    await single.find('[data-test="split-pick-session"]').trigger("click");
    await flushPromises();
    // Split: the column-0 header owns #actions; pane headers stay quiet.
    expect(single.findAll('[data-test="parent-actions"]')).toHaveLength(1);
    expect(single.findAll('[data-test="split-column-header"]')).toHaveLength(2);
  });

  it("forwards the session pane show-files event to the parent", async () => {
    seedInstance();
    const wrapper = mountWorkbench();
    await flushPromises();
    wrapper.findComponent({ name: "ChatPane" }).vm.$emit("show-files");
    expect(wrapper.emitted("showFiles")).toBeTruthy();
  });

  it("forwards bot pane navigation events to the parent", async () => {
    seedInstance();
    const wrapper = mountWorkbench(botTarget("b1"));
    await flushPromises();
    // Single bot column: no header chrome either.
    expect(wrapper.find('[data-test="split-column-header"]').exists()).toBe(false);
    const pane = wrapper.findComponent({ name: "DirectBotPane" });
    expect(pane.exists()).toBe(true);
    pane.vm.$emit("navigateBot", "i1", "b2");
    pane.vm.$emit("navigateGroup", "i1", "g1");
    pane.vm.$emit("back");
    expect(wrapper.emitted("navigateBot")).toEqual([["i1", "b2"]]);
    expect(wrapper.emitted("navigateGroup")).toEqual([["i1", "g1"]]);
    expect(wrapper.emitted("back")).toBeTruthy();
  });

  it("prune waits for fully-loaded session lists (sessionsHasMore)", async () => {
    seedInstance(["a1"]);
    const instances = useInstancesStore();
    const inst = instances.byId("i1")!;
    inst.sessionsLoaded = true;
    // Page 2 not fetched yet: a2 may still exist — the column must survive.
    inst.sessionsHasMore = true;
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(primary);
    store.addColumn(primary, sessionTarget("a2"), "manual");
    const wrapper = mountWorkbench();
    await flushPromises();
    expect(store.layoutFor(primary).columns).toHaveLength(2);
    // List complete and a2 absent → prune.
    inst.sessionsHasMore = false;
    await flushPromises();
    expect(store.layoutFor(primary).columns).toHaveLength(1);
    expect(wrapper.findAll('[data-test="split-column"]')).toHaveLength(1);
  });
});

describe("ChatPane split props", () => {
  function seedChatSession(): void {
    const instances = useInstancesStore();
    instances.instances.push({
      id: "i1", name: "pc", online: true, lastSeenAt: null,
      sessions: [{ alias: "backend", agent: "codex", workspace: "gaia" }],
      agents: [], workspaces: [], agentCatalog: [],
    } as never);
  }

  it("renders scoped messages without a global selection and passes pane keys down", async () => {
    seedChatSession();
    const chat = useChatStore();
    chat.getSessionState("i1", "backend").messages = [
      { instanceId: "i1", sessionAlias: "backend", direction: "out", text: "scoped hello", createdAt: "2026-01-01T00:00:00.000Z" },
    ];
    const ensureSpy = vi.spyOn(chat, "ensureSessionLoaded").mockResolvedValue(undefined);
    const wrapper = mount(ChatPane, { props: { instanceId: "i1", sessionAlias: "backend", paneMode: "split" } });
    await flushPromises();
    expect(chat.instanceId).toBeNull();
    expect(ensureSpy).toHaveBeenCalledWith("i1", "backend");
    const list = wrapper.findComponent(MessageList);
    expect(list.exists()).toBe(true);
    expect(list.props("messages")).toHaveLength(1);
    expect(list.props("sessionKey")).toBe("i1\0backend");
    expect(list.props("scrollPaneKey")).toBe(paneKeyFor(sessionTarget("backend")));
  });

  it("send in scoped mode delegates to sendPromptFor for that session", async () => {
    seedChatSession();
    const chat = useChatStore();
    vi.spyOn(chat, "ensureSessionLoaded").mockResolvedValue(undefined);
    const sendSpy = vi.spyOn(chat, "sendPromptFor").mockResolvedValue(undefined);
    const wrapper = mount(ChatPane, { props: { instanceId: "i1", sessionAlias: "backend", paneMode: "split" } });
    await flushPromises();
    await wrapper.findComponent(PromptInput).vm.$emit("send", "hello");
    expect(sendSpy).toHaveBeenCalledWith("i1", "backend", "hello", [], undefined);
  });
});

describe("DirectBotPane dispatched sessions", () => {
  function seedBotConversation(): void {
    const instances = useInstancesStore();
    instances.instances = [
      {
        id: "i1", name: "Local", online: true, lastSeenAt: null, sessions: [],
        agents: [{ name: "codex", driver: "codex" }],
        workspaces: [{ name: "repo", cwd: "/repo" }],
        agentCatalog: [],
        capabilities: ["conversations.timeline.v1"],
      } as never,
    ];
    const directBots = useDirectBotsStore();
    directBots.instanceId = "i1";
    directBots.selectedBotId = "b1";
    directBots.activeConversationId = "c1";
    directBots.activeTopicId = "t1";
    directBots.botsByInstance["i1"] = [
      { id: "b1", name: "Reviewer", agent: "codex", workspace: "repo", enabled: true, updatedAt: "now" },
    ];
    directBots.topicsByConversation["i1:c1"] = [
      { id: "t1", conversationId: "c1", title: "Default", status: "active", createdAt: "now", updatedAt: "now" },
    ];
    directBots.messages = [
      {
        id: "m1", conversationId: "c1", topicId: "t1", seq: 1, role: "system",
        content: "dispatched", createdAt: "2026-01-01T00:00:00.000Z",
        dispatchedSession: { sessionAlias: "s9", agent: "codex", workspace: "w" },
      } as never,
    ];
  }

  it("the primary column keeps the full Topic menu; a scoped column drops Fork", async () => {
    seedBotConversation();
    const instances = useInstancesStore();
    // `direct.topics.fork.v1` on the instance: the entry is gated on it AND on the
    // pane not being scoped.
    instances.instances = [{ ...instances.instances[0]!, capabilities: ["conversations.timeline.v1", "direct.topics.fork.v1"] } as never];
    vi.spyOn(api, "rpc").mockRejectedValue(new Error("offline"));
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);

    // Column 0 carries the scope props too (its target IS the selection), so a
    // scope-presence check used to strip the primary pane of its own entries.
    const primary = mount(DirectBotPane, { props: { instanceId: "i1", botId: "b1", paneMode: "primary" } });
    await flushPromises();
    expect(primary.findComponent({ name: "TopicSwitcher" }).props("forkTopic")).toBeTypeOf("function");

    const scoped = mount(DirectBotPane, { props: { instanceId: "i1", botId: "b1", paneMode: "split" } });
    await flushPromises();
    expect(scoped.findComponent({ name: "TopicSwitcher" }).props("forkTopic")).toBeUndefined();
    primary.unmount();
    scoped.unmount();
  });

  it("shows the dispatched menu and opens the session in a split column", async () => {
    seedBotConversation();
    vi.spyOn(api, "rpc").mockRejectedValue(new Error("offline"));
    const instances = useInstancesStore();
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    const wrapper = mount(DirectBotPane);
    await flushPromises();
    const button = wrapper.find('[data-test="dispatched-menu-button"]');
    expect(button.exists()).toBe(true);
    expect(button.text()).toContain("1");
    await button.trigger("click");
    expect(wrapper.find('[data-test="dispatched-menu"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="dispatched-row"]').text()).toContain("s9");
    await wrapper.find('[data-test="dispatched-open"]').trigger("click");
    await flushPromises();
    const store = useSplitLayoutStore();
    const layout = store.layoutFor(primaryKeyFor(botTarget("b1")));
    expect(layout.columns).toHaveLength(2);
    expect(layout.columns[1]!.target).toEqual(sessionTarget("s9"));
    expect(instances.loadSessions).toHaveBeenCalledWith("i1");
  });

  it("focuses the already-open column instead of duplicating it", async () => {
    seedBotConversation();
    vi.spyOn(api, "rpc").mockRejectedValue(new Error("offline"));
    const instances = useInstancesStore();
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    const store = useSplitLayoutStore();
    const primary = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(primary);
    const opened = store.reopenDispatchedSession(primary, "i1", "s9")!;
    store.focusColumn(primary, store.layoutFor(primary).columns[0]!.id);
    const wrapper = mount(DirectBotPane);
    await flushPromises();
    await wrapper.find('[data-test="dispatched-menu-button"]').trigger("click");
    expect(wrapper.find('[data-test="dispatched-focus"]').exists()).toBe(true);
    await wrapper.find('[data-test="dispatched-focus"]').trigger("click");
    expect(store.layoutFor(primary).columns).toHaveLength(2);
    expect(store.layoutFor(primary).focusedColumnId).toBe(opened.id);
  });

  it("a scoped pane renders its own real timeline instead of a placeholder", async () => {
    seedBotConversation();
    // Scope resolution + timeline pages served from RPC mocks; the selection
    // (nothing selected) must not matter.
    const directBots = useDirectBotsStore();
    directBots.instanceId = null;
    directBots.selectedBotId = null;
    directBots.activeConversationId = null;
    directBots.activeTopicId = null;
    // The selection's transcript is empty: a feed-driven menu still lists 1.
    directBots.messages = [];
    vi.spyOn(api, "rpc").mockImplementation(async (_instanceId: unknown, method: unknown) => {
      if (method === MSG.botsList) return { bots: directBots.botsByInstance["i1"] };
      if (method === MSG.conversationsList) return { conversations: [{ id: "c1", botId: "b1" }] };
      if (method === MSG.topicsList) return { topics: directBots.topicsByConversation["i1:c1"] };
      if (method === MSG.runsList) return { runs: [], activeRunId: undefined };
      if (method === MSG.conversationTimeline) {
        return {
          entries: [
            {
              kind: "message",
              message: {
                id: "m1", conversationId: "c1", topicId: "t1", seq: 1, role: "system",
                content: "dispatched", createdAt: "2026-01-01T00:00:00.000Z",
                dispatchedSession: { sessionAlias: "s9", agent: "codex", workspace: "w" },
              },
            },
          ],
          hasMoreBefore: false,
          hasMoreAfter: false,
        };
      }
      throw new Error(`unexpected rpc ${String(method)}`);
    });
    const wrapper = mount(DirectBotPane, { props: { instanceId: "i1", botId: "b1", paneMode: "split" } });
    await flushPromises();
    // No placeholder: the real timeline mounts and the dispatched menu derives
    // from the pane's own feed (the selection's messages stay empty).
    expect(wrapper.find('[data-test="bot-background-pane"]').exists()).toBe(false);
    expect(wrapper.findComponent({ name: "ConversationTimeline" }).exists()).toBe(true);
    expect(directBots.messages).toHaveLength(0);
    const button = wrapper.find('[data-test="dispatched-menu-button"]');
    expect(button.exists()).toBe(true);
    expect(button.text()).toContain("1");
  });
});

describe("DispatchedSessionCard layout primary", () => {
  function dispatchedMessage(alias: string): unknown {
    return {
      id: "m1", conversationId: "c1", topicId: "t1", seq: 1, role: "system",
      content: "dispatched", createdAt: "2026-01-01T00:00:00.000Z",
      dispatchedSession: { sessionAlias: alias, agent: "codex", workspace: "w" },
    };
  }

  it("opens under the injected layout primary, not the selection fallback", async () => {
    seedInstance(["s9"]);
    const store = useSplitLayoutStore();
    const injected = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(injected);
    const wrapper = mount(DispatchedSessionCard, {
      props: { message: dispatchedMessage("s9") as never, instanceId: "i1" },
      global: { provide: { [splitPrimaryKey as symbol]: computed(() => injected) } },
    });
    await wrapper.find('[data-test="dispatched-session-open"]').trigger("click");
    await flushPromises();
    const layout = store.layoutFor(injected);
    expect(layout.columns.some((c) => c.target.kind === "session" && c.target.sessionAlias === "s9")).toBe(true);
    // The selection-fallback layout stayed untouched (only its own primary).
    expect(store.layoutFor(primaryKeyFor(sessionTarget("s9"))).columns).toHaveLength(1);
  });
});

describe("DashboardView split workbench wiring", () => {
  function seedBotSelection(): void {
    const instances = useInstancesStore();
    instances.instances = [
      {
        id: "i1", name: "pc", online: true, lastSeenAt: null, sessions: [],
        agents: [], workspaces: [], agentCatalog: [],
      } as never,
    ];
    const directBots = useDirectBotsStore();
    directBots.instanceId = "i1";
    directBots.selectedBotId = "b1";
    directBots.activeConversationId = "c1";
    directBots.activeTopicId = "t1";
  }

  function dispatchedEvent(topicId: string, alias: string): unknown {
    return {
      kind: "control-event",
      instanceId: "i1",
      event: {
        type: "conversation-message",
        message: {
          id: "m9", conversationId: "c1", topicId, seq: 9, role: "system",
          content: "dispatched", createdAt: "2026-01-01T00:00:00.000Z",
          dispatchedSession: { sessionAlias: alias, agent: "codex", workspace: "w" },
        },
      },
    };
  }

  it("renders the workbench on desktop and auto-opens dispatched sessions", async () => {
    seedBotSelection();
    const instances = useInstancesStore();
    const loadSpy = vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    const wrapper = mount(DashboardView, {
      global: { stubs: { ChatPane: true, InstanceTree: true, SplitWorkbench: true, "router-link": true } },
    });
    await flushPromises();
    const workbench = wrapper.findComponent({ name: "SplitWorkbench" });
    expect(workbench.exists()).toBe(true);
    expect(workbench.props("primary")).toEqual(botTarget("b1"));
    // The legacy single panes step aside while the workbench owns the column.
    expect(wrapper.findComponent(DirectBotPane).exists()).toBe(false);

    captured.onEvent!(dispatchedEvent("t1", "s9"));
    await flushPromises();
    const store = useSplitLayoutStore();
    const layout = store.layoutFor(primaryKeyFor(botTarget("b1")));
    expect(layout.columns).toHaveLength(2);
    expect(layout.columns[1]!.target).toEqual(sessionTarget("s9"));
    expect(loadSpy).toHaveBeenCalledWith("i1");
  });

  it("ignores dispatched sessions from a topic that is not visible", async () => {
    seedBotSelection();
    const instances = useInstancesStore();
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    mount(DashboardView, {
      global: { stubs: { ChatPane: true, InstanceTree: true, SplitWorkbench: true, "router-link": true } },
    });
    await flushPromises();
    captured.onEvent!(dispatchedEvent("other-topic", "s9"));
    await flushPromises();
    expect(useSplitLayoutStore().layoutFor(primaryKeyFor(botTarget("b1"))).columns).toHaveLength(1);
  });

  it("promoting a split column selects it as the new primary", async () => {
    seedInstance(["a1", "s9"]);
    const directBots = useDirectBotsStore();
    directBots.instanceId = "i1";
    directBots.selectedBotId = "b1";
    directBots.activeConversationId = "c1";
    directBots.activeTopicId = "t1";
    const instances = useInstancesStore();
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    const wrapper = mount(DashboardView, {
      global: { stubs: { ChatPane: true, InstanceTree: true, SplitWorkbench: true, "router-link": true } },
    });
    await flushPromises();
    // Start on the bot primary, then promote a dispatched session column.
    const store = useSplitLayoutStore();
    const botPrimary = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(botPrimary);
    store.addColumn(botPrimary, sessionTarget("s9"), "bot-dispatch");
    const workbench = wrapper.findComponent({ name: "SplitWorkbench" });
    expect(workbench.exists()).toBe(true);
    workbench.vm.$emit("promote", sessionTarget("s9"));
    await flushPromises();
    const chat = useChatStore();
    expect(chat.instanceId).toBe("i1");
    expect(chat.sessionAlias).toBe("s9");
    expect(workbench.props("primary")).toEqual(sessionTarget("s9"));
  });

  it("auto-opens dispatched sessions from a bot running in a split column", async () => {
    seedBotSelection();
    const instances = useInstancesStore();
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    mount(DashboardView, {
      global: { stubs: { ChatPane: true, InstanceTree: true, SplitWorkbench: true, "router-link": true } },
    });
    await flushPromises();
    // A second Bot lives in a column of the current layout; the selection stays
    // on b1, but the column's pane resolved conversation c2.
    const store = useSplitLayoutStore();
    const layoutKey = primaryKeyFor(botTarget("b1"));
    store.ensureLayout(layoutKey);
    store.addColumn(layoutKey, botTarget("b2"), "manual");
    const directBots = useDirectBotsStore();
    directBots.getBotPaneState("i1", "b2").conversationId = "c2";
    captured.onEvent!({
      kind: "control-event",
      instanceId: "i1",
      event: {
        type: "conversation-message",
        message: {
          id: "m9", conversationId: "c2", topicId: "t2", seq: 9, role: "system",
          content: "dispatched", createdAt: "2026-01-01T00:00:00.000Z",
          dispatchedSession: { sessionAlias: "s9", agent: "codex", workspace: "w" },
        },
      },
    });
    await flushPromises();
    const layout = store.layoutFor(layoutKey);
    expect(layout.columns.some((c) => c.target.kind === "session" && c.target.sessionAlias === "s9")).toBe(true);
  });

  // ── mobile (<lg) ───────────────────────────────────────────────────────────
  /** Mount the dashboard below lg. `matchMedia` is read once at setup, so it is
   *  redefined before mounting and restored after. */
  function mountMobileDashboard() {
    const realWidth = window.innerWidth;
    const realMatch = window.matchMedia;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 500 });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    const wrapper = mount(DashboardView, {
      attachTo: document.body,
      global: { stubs: { ChatPane: true, DirectBotPane: true, InstanceTree: true, "router-link": true } },
    });
    onTestFinished(() => {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: realWidth });
      Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: realMatch });
    });
    return wrapper;
  }

  it("mobile single page: the outer bar stays and the ⋯ sheet offers adding a page", async () => {
    seedInstance(["a1"]);
    const chat = useChatStore();
    chat.instanceId = "i1";
    chat.sessionAlias = "a1";
    const wrapper = mountMobileDashboard();
    await flushPromises();
    // Exactly one bar — the outer single-session one;
    // the workbench renders no per-page chrome for a lone page.
    expect(wrapper.findAll('[data-test="mobile-session-bar"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="mobile-split-pager"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="mobile-split-pages-btn"]').exists()).toBe(false);

    await wrapper.find('[data-test="mobile-more"]').trigger("click");
    await flushPromises();
    const add = document.querySelector('[data-test="mobile-more-sheet"] [data-test="sheet-split-add"]');
    expect(add).not.toBeNull();
    await (add as HTMLElement).click();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-split-add-sheet"]')).not.toBeNull();
  });

  it("mobile multi-page: per-page bars, a pager and a 1/N counter that opens the pages sheet", async () => {
    seedInstance(["a1", "a2"]);
    const chat = useChatStore();
    chat.instanceId = "i1";
    chat.sessionAlias = "a1";
    const store = useSplitLayoutStore();
    const key = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(key);
    store.addColumn(key, sessionTarget("a2"), "manual");
    store.focusColumn(key, store.layoutFor(key).columns[0]!.id);
    const wrapper = mountMobileDashboard();
    await flushPromises();
    // The outer bar stepped aside: only the pager's own two page bars remain.
    expect(wrapper.findAll('[data-test="mobile-session-bar"]')).toHaveLength(2);
    expect(wrapper.find('[data-test="mobile-split-pager"]').exists()).toBe(true);
    const counters = wrapper.findAll('[data-test="mobile-split-pages-btn"]');
    expect(counters).toHaveLength(2);
    expect(counters[0]!.text()).toContain("1/2");

    // Buttons overlap without colliding: the session bar is one compact row.
    await wrapper.findAll('[data-test="mobile-more"]')[0]!.trigger("click");
    await flushPromises();
    const entry = document.querySelector('[data-test="mobile-more-sheet"] [data-test="sheet-split-pages"]');
    expect(entry?.textContent).toContain("1/2");
    await (entry as HTMLElement).click();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-split-pages-sheet"]')).not.toBeNull();
  });

  it("mobile dispatch joins the pager silently and keeps the current page", async () => {
    seedBotSelection();
    const instances = useInstancesStore();
    vi.spyOn(instances, "loadSessions").mockResolvedValue(undefined);
    const wrapper = mountMobileDashboard();
    await flushPromises();
    const store = useSplitLayoutStore();
    const layoutKey = primaryKeyFor(botTarget("b1"));
    const botColumnId = store.layoutFor(layoutKey).columns[0]!.id;

    captured.onEvent!(dispatchedEvent("t1", "s9"));
    await flushPromises();
    const layout = store.layoutFor(layoutKey);
    expect(layout.columns).toHaveLength(2);
    expect(layout.columns.some((c) => c.target.kind === "session" && c.target.sessionAlias === "s9")).toBe(true);
    // The page the user is reading/typing on keeps the focus on mobile.
    expect(layout.focusedColumnId).toBe(botColumnId);
    expect(wrapper.find('[data-test="mobile-split-pager"]').exists()).toBe(true);
  });

  it("mobile multi-page shows one connection strip per page, not an extra outer one", async () => {
    seedInstance(["a1", "a2"]);
    const chat = useChatStore();
    chat.instanceId = "i1";
    chat.sessionAlias = "a1";
    const store = useSplitLayoutStore();
    const key = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(key);
    store.addColumn(key, sessionTarget("a2"), "manual");
    store.focusColumn(key, store.layoutFor(key).columns[0]!.id);
    const wrapper = mountMobileDashboard();
    await flushPromises();
    // The outer bar stepped aside, so only the per-page strips remain: one each,
    // never the outer one on top of them.
    expect(wrapper.findAll('[data-test="mobile-session-bar"]')).toHaveLength(2);
    expect(wrapper.findAllComponents(MobileConnStrip)).toHaveLength(2);

    // Control: a single page has exactly the outer bar's strip.
    store.removeColumn(key, store.layoutFor(key).columns[1]!.id);
    await flushPromises();
    expect(wrapper.findAllComponents(MobileConnStrip)).toHaveLength(1);
  });

  it("leaving the pane closes an open split sheet", async () => {
    seedInstance(["a1", "a2"]);
    const chat = useChatStore();
    chat.instanceId = "i1";
    chat.sessionAlias = "a1";
    const store = useSplitLayoutStore();
    const key = primaryKeyFor(sessionTarget("a1"));
    store.ensureLayout(key);
    store.addColumn(key, sessionTarget("a2"), "manual");
    store.openSplitSheet("pages", key);
    mountMobileDashboard();
    await flushPromises();
    expect(document.querySelector('[data-test="mobile-split-pages-sheet"]')).not.toBeNull();

    // Leaving the pane (the pane back layer's close) must take the page manager with
    // it: the next session must never open on a stale sheet.
    goHomeReclaiming();
    await flushPromises();
    expect(store.splitSheet).toBeNull();
    expect(document.querySelector('[data-test="mobile-split-pages-sheet"]')).toBeNull();
    expect(chat.instanceId).toBeNull();
  });
});
