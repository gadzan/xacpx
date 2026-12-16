import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import type { JsonValue } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import AgentMessageCard from "../../components/AgentMessageCard.vue";
import PeerChipGroup from "../../components/PeerChipGroup.vue";
import AgentSwitchDivider from "../../components/AgentSwitchDivider.vue";
import SessionModelBanner from "../../components/SessionModelBanner.vue";
import UsagePopover from "../../components/UsagePopover.vue";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type TimelineCardContext, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/client";
import {
  clearTailCache,
  configureTailCache,
  readTailCache,
  resetTailCacheForTests,
  writeTailCache,
} from "../../lib/session-tail-cache";
import { clearTranscriptScroll, readTranscriptScroll, writeTranscriptScroll } from "../../lib/transcript-scroll";
import { fakeClient, makeEvent, makeMember, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const state = { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "dark" as const };

function trace(seq: number, stream: Record<string, unknown>) {
  return makeEvent("t1", seq, { kind: "trace", turnId: "turn-1", payload: { stream: stream as unknown as JsonValue } });
}

function manifest() {
  return {
    id: "web",
    name: "Web plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/web/web/asset.js",
    rpcs: [],
  };
}

function pluginHost(activate: (ui: WorkbenchUI) => void, safeMode = false): { host: PluginUIHost; store: ReturnType<typeof createThreadEngine> } {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const store = createThreadEngine(fake.client);
  const host = new PluginUIHost({
    store,
    safeMode,
    getState: () => state,
    loadModule: async () => ({ activate }),
  });
  return { host, store };
}

function contextFor(event: ReturnType<typeof makeEvent>): TimelineCardContext {
  return { state, scope, thread: undefined, event, part: {}, streamType: "prompt.tool_event" };
}

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
  clearTranscriptScroll();
});

describe("Wave 2A timeline cards", () => {
  it("renders structured turn parts instead of raw trace JSON", async () => {
    const events = [
      trace(1, { type: "prompt.segment", text: "Finished the change" }),
      trace(2, { type: "prompt.thought", text: "Need to inspect the file" }),
      trace(3, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success", rawInput: { path: "a.ts" }, rawOutput: { content: "hello" } } }),
      trace(4, { type: "prompt.plan", entries: [{ content: "Inspect", status: "completed" }, { content: "Patch", status: "in_progress" }] }),
    ];
    const wrapper = mount(ThreadTimeline, { props: { events, kind: "session" } });
    await flushPromises();

    expect(wrapper.find('[data-test="turn-narrative"]').text()).toContain("Finished the change");
    expect(wrapper.find('[data-test="reasoning-toggle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="plan-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tool-call-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-event-payload"]').exists()).toBe(false);

    await wrapper.get('[data-test="reasoning-toggle"]').trigger("click");
    expect(wrapper.get('[data-test="reasoning-body"]').text()).toContain("Need to inspect the file");
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await wrapper.get('[data-test="tool-row"]').trigger("click");
    expect(wrapper.get('[data-test="tool-detail"]').text()).toContain("a.ts");
    expect(wrapper.get('[data-test="tool-detail"]').text()).toContain("hello");
  });

  it("renders a peer agent message inside the turn timeline", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [trace(1, { type: "agent_message", message: { id: "peer-1", direction: "received", peer: { handle: "reviewer", displayName: "Reviewer", agent: "claude" }, text: "Looks good" } })],
        kind: "direct",
      },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="agent-message-card"]').text()).toContain("Looks good");
    expect(wrapper.get('[data-test="peer-name"]').text()).toBe("Reviewer");
  });

  it("keeps an expanded tool row and plan open while their stream updates", async () => {
    const first = trace(1, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read", kind: "read", status: "running", rawInput: { path: "a.ts" } } });
    const wrapper = mount(ThreadTimeline, { props: { events: [first], kind: "session" } });
    await flushPromises();
    await wrapper.get('[data-test="tool-call-toggle"]').trigger("click");
    await wrapper.get('[data-test="tool-row"]').trigger("click");
    expect(wrapper.get('[data-test="tool-detail"]').text()).toContain("a.ts");

    await wrapper.setProps({
      events: [
        first,
        trace(2, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read complete", kind: "read", status: "success", rawInput: { path: "a.ts" }, rawOutput: { content: "finished" } } }),
      ],
    });
    await flushPromises();
    expect(wrapper.get('[data-test="tool-detail"]').text()).toContain("finished");
  });

  it("lets a higher-priority plugin replace a native timeline card and cleans up on unload", async () => {
    let cleaned = 0;
    const { host } = pluginHost((ui) => {
      ui.registerTimelineCard({ id: "low", priority: 1, match: () => true, render: (el) => { el.textContent = "low card"; } });
      ui.registerTimelineCard({ id: "high", priority: 5, match: () => true, render: (el) => { el.textContent = "high card"; return () => { cleaned += 1; }; } });
    });
    await host.refresh();
    const event = trace(1, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read", kind: "read", status: "success" } });
    expect(host.matchTimelineCard(event, contextFor(event))?.id).toBe("high");

    const wrapper = mount(ThreadTimeline, {
      props: { events: [event], kind: "session" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-timeline-card"]').text()).toContain("high card");
    expect(wrapper.find('[data-test="tool-call-panel"]').exists()).toBe(false);

    await host.sync([]);
    await flushPromises();
    expect(cleaned).toBe(1);
    expect(wrapper.find('[data-test="plugin-timeline-card"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tool-call-panel"]').exists()).toBe(true);
    host.dispose();
  });

  it("falls back to the native card when a plugin renderer throws", async () => {
    const { host } = pluginHost((ui) => {
      ui.registerTimelineCard({ id: "broken", priority: 9, match: () => true, render: () => { throw new Error("card boom"); } });
    });
    await host.refresh();
    const event = trace(1, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read", kind: "read", status: "success" } });
    const wrapper = mount(ThreadTimeline, {
      props: { events: [event], kind: "session" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    await nextTick();
    expect(wrapper.find('[data-test="plugin-timeline-card"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tool-call-panel"]').exists()).toBe(true);
    host.dispose();
  });

  it("ignores timeline-card registration in safe mode", async () => {
    const { host } = pluginHost((ui) => {
      ui.registerTimelineCard({ id: "unsafe", match: () => true, render: (el) => { el.textContent = "unsafe"; } });
    }, true);
    await host.refresh();
    const event = trace(1, { type: "prompt.segment", text: "safe" });
    expect(host.matchTimelineCard(event, contextFor(event))).toBeNull();
    host.dispose();
  });

  it("lets a plugin card claim an internal lifecycle event instead of hiding it", async () => {
    const { host } = pluginHost((ui) => {
      ui.registerTimelineCard({
        id: "thread-born",
        priority: 5,
        match: (event) => event.kind === "lifecycle" && (event.payload as { action?: string }).action === "thread.created",
        render: (el) => { el.textContent = "Thread created by plugin"; },
      });
    });
    await host.refresh();
    const event = makeEvent("t1", 1, { kind: "lifecycle", payload: { action: "thread.created" } });
    const wrapper = mount(ThreadTimeline, {
      props: { events: [event], kind: "session" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-timeline-card"]').text()).toContain("Thread created by plugin");
    expect(wrapper.find('[data-test="thread-event"]').exists()).toBe(false);
    host.dispose();
  });

  it("keeps timeline.message-actions inside the transcript meta row", async () => {
    const { host } = pluginHost((ui) => {
      ui.slot("timeline.message-actions", (el) => { el.textContent = "plugin action"; });
    });
    await host.refresh();
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1)], kind: "session" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    const meta = wrapper.get('[data-test="timeline-meta"]');
    expect(meta.find('[data-plugin-slot="timeline.message-actions"]').exists()).toBe(true);
    expect(meta.text()).toContain("plugin action");
    host.dispose();
  });

  it("exposes timeline.footer and thread.banner extension regions", async () => {
    const { host } = pluginHost((ui) => {
      ui.slot("timeline.footer", (el) => { el.textContent = "footer extension"; });
      ui.override("thread.banner", (el) => { el.textContent = "banner extension"; });
      ui.slot("thread.usage", (el) => { el.textContent = "usage extension"; });
    });
    await host.refresh();
    const wrapper = mount(ThreadTimeline, {
      props: { events: [], kind: "session" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("footer extension");

    const fake = fakeClient({ "plugin.usage.get": () => ({ usage: null }) });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope).thread = makeThread({ id: "t1" });
    store.pane(scope)!.events = [trace(1, { type: "prompt.usage", used: 10, size: 100 })];
    const pane = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(pane.text()).toContain("banner extension");
    await pane.get('[data-test="thread-usage"]').trigger("click");
    expect(document.querySelector('[data-plugin-slot="thread.usage"]')?.textContent).toContain("usage extension");
    host.dispose();
  });
  it("keeps the thread.usage plugin slot inside the mobile usage sheet", async () => {
    const { host } = pluginHost((ui) => {
      ui.slot("thread.usage", (el) => { el.textContent = "mobile usage extension"; });
    });
    await host.refresh();
    const originalWidth = window.innerWidth;
    window.innerWidth = 700;
    const fake = fakeClient({ "plugin.usage.get": () => ({ usage: null }) });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope).thread = makeThread({ id: "t1" });
    store.pane(scope)!.events = [trace(1, { type: "prompt.usage", used: 10, size: 100 })];
    const pane = mount(ThreadPane, {
      props: { scope, store, autoLoad: false },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    try {
      await flushPromises();
      await pane.get('[data-test="thread-usage"]').trigger("click");
      await nextTick();
      expect(document.querySelector('[data-test="usage-sheet"]')).not.toBeNull();
      expect(document.querySelector('[data-plugin-slot="thread.usage"]')?.textContent).toContain("mobile usage extension");
    } finally {
      pane.unmount();
      window.innerWidth = originalWidth;
      document.body.replaceChildren();
      host.dispose();
    }
  });
});

describe("Wave 2A member, usage and switch surfaces", () => {
  it("renders an agent message with its real peer identity", () => {
    const wrapper = mount(AgentMessageCard, {
      props: {
        message: {
          id: "message-1",
          direction: "received",
          peer: { handle: "reviewer", displayName: "Reviewer", agent: "codex", model: "gpt-5.4", workspace: "/repo" },
          text: "Please inspect the diff",
          status: "delivered",
          durationMs: 12_400,
        },
      },
    });
    expect(wrapper.get('[data-test="peer-name"]').text()).toBe("Reviewer");
    expect(wrapper.get('[data-test="peer-agent"]').text()).toContain("codex");
    expect(wrapper.get('[data-test="peer-model"]').text()).toContain("gpt-5.4");
    expect(wrapper.get('[data-test="peer-duration"]').text()).toContain("12.4s");
    expect(wrapper.get('[data-test="agent-message-card"]').text()).toContain("Please inspect the diff");
    expect(wrapper.find('[data-test="bot-avatar"]').exists()).toBe(true);
  });

  it("renders group member chips and emits mention/inspect", async () => {
    const members = [
      { id: "lead", name: "Lead", driver: "codex", enabled: true },
      { id: "worker", name: "Worker", driver: "claude", enabled: true },
    ];
    const wrapper = mount(PeerChipGroup, { props: { members, leadId: "lead", runningIds: ["worker"], onlineIds: ["lead"] } });
    expect(wrapper.get('[data-test="peer-chip-lead"]').attributes("data-state")).toBe("online");
    expect(wrapper.find('[data-test="peer-chip-lead"] .peer-chip-dot').exists()).toBe(false);
    expect(wrapper.get('[data-test="peer-chip-worker"]').attributes("data-state")).toBe("running");
    expect(wrapper.find('[data-test="peer-chip-worker"] .peer-chip-dot').exists()).toBe(true);
    await wrapper.get('[data-test="peer-chip-worker"]').trigger("click");
    expect(wrapper.emitted("mention")?.[0]?.[0]).toMatchObject({ id: "worker" });
    await wrapper.get('[data-test="peer-chip-worker"]').trigger("contextmenu");
    expect(wrapper.emitted("inspect")?.[0]?.[0]).toMatchObject({ id: "worker" });
  });

  it("marks an unreachable member offline when reachability is known", () => {
    const wrapper = mount(PeerChipGroup, {
      props: {
        members: [{ id: "lead", name: "Lead", enabled: true }, { id: "remote", name: "Remote", enabled: true }],
        onlineIds: ["lead"],
      },
    });
    expect(wrapper.get('[data-test="peer-chip-remote"]').attributes("data-state")).toBe("offline");
  });

  it("uses the usage RPC, falls back to a trace and follows newer realtime usage", async () => {
    const fake = fakeClient({
      "plugin.usage.get": () => ({
        usage: {
          contextTokens: 40,
          contextWindow: 100,
          percent: 40,
          inputTokens: 20,
          outputTokens: 10,
          cost: { amount: 0.25, currency: "USD" },
          eventSeq: 1,
        },
      }),
    });
    const store = createThreadEngine(fake.client);
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1" });
    pane.events = [trace(1, { type: "prompt.usage", used: 20, size: 100 })];
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    expect(wrapper.get('[data-test="thread-usage-percent"]').text()).toBe("40%");
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    expect(document.querySelector('[data-test="usage-context"]')?.textContent).toContain("40 / 100");
    expect(document.querySelector('[data-test="usage-cost"]')?.textContent).toContain("0.25");

    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 2,
      event: trace(2, { type: "prompt.usage", used: 80, size: 100 }),
    });
    await flushPromises();
    expect(wrapper.get('[data-test="thread-usage-percent"]').text()).toBe("80%");
    expect(document.querySelector('[data-test="usage-context"]')?.textContent).toContain("80 / 100");
  });

  it("never reports an error when the usage plugin is disabled", async () => {
    const fake = fakeClient({
      "plugin.usage.get": () => { throw new ThreadRpcError("METHOD_NOT_FOUND", 404, "unknown RPC"); },
    });
    const store = createThreadEngine(fake.client);
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1" });
    pane.events = [trace(1, { type: "prompt.usage", used: 30, size: 120, breakdown: { inputTokens: 10, outputTokens: 20 } })];
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-pane-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-usage-percent"]').text()).toBe("25%");
    await wrapper.get('[data-test="thread-usage"]').trigger("click");
    expect(document.querySelector('[data-test="usage-source-trace"]')).not.toBeNull();
    expect(document.querySelector('[data-test="usage-inputTokens"]')?.textContent).toBe("10");
  });

  it("keeps the usage popover open for its trigger but closes on an outside press", async () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    const wrapper = mount(UsagePopover, {
      props: { usage: { contextTokens: 1, contextWindow: 2, percent: 50 }, trigger },
      attachTo: document.body,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    trigger.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(wrapper.emitted("dismiss")).toBeUndefined();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(wrapper.emitted("dismiss")).toHaveLength(1);
    wrapper.unmount();
    trigger.remove();
  });

  it("renders the usage breakdown in a native sheet on mobile", async () => {
    const originalWidth = window.innerWidth;
    window.innerWidth = 700;
    const wrapper = mount(UsagePopover, {
      props: { usage: { contextTokens: 40, contextWindow: 100, percent: 40, cost: { amount: 0.25, currency: "USD" } } },
      attachTo: document.body,
    });
    try {
      await nextTick();
      expect(document.querySelector('[data-test="usage-sheet"]')).not.toBeNull();
      expect(document.querySelector('[data-test="usage-context"]')?.textContent).toContain("40 / 100");
      expect(document.querySelector('[data-test="usage-popover"]')?.textContent).toContain("0.25");
      (document.querySelector('[data-test="sheet-close"]') as HTMLButtonElement).click();
      await nextTick();
      expect(wrapper.emitted("dismiss")).toHaveLength(1);
    } finally {
      wrapper.unmount();
      window.innerWidth = originalWidth;
      document.body.replaceChildren();
    }
  });

  it("renders pending switch, model banner and timeline switch divider", async () => {
    const pending = mount(AgentSwitchDivider, {
      props: {
        to: { agent: "codex", model: "gpt-5", effort: "high" },
        compact: true,
        pending: { revision: 7 },
      },
    });
    expect(pending.get('[data-test="timeline-agent-switch"]').attributes("data-pending")).toBe("true");
    expect(pending.get('[data-test="pending-switch"]').text()).toContain("codex");
    await pending.get('[data-test="cancel-pending-switch"]').trigger("click");
    expect(pending.emitted("cancel")?.[0]).toEqual([7]);

    const banner = mount(SessionModelBanner, { props: { agent: "codex", model: "gpt-5", effort: "high", instanceName: "Mac" } });
    expect(banner.get('[data-test="session-model-banner"]').text()).toContain("gpt-5");
    const divider = mount(AgentSwitchDivider, {
      props: { to: { agent: "claude", model: "sonnet" }, from: { agent: "codex" }, compact: true },
    });
    expect(divider.get('[data-test="timeline-agent-switch"]').text()).toContain("claude");

    const timeline = mount(ThreadTimeline, {
      props: {
        events: [
          makeEvent("t1", 1, { payload: { text: "hello", role: "assistant" } }),
          makeEvent("t1", 2, { kind: "switch", payload: { target: { agent: "claude", model: "sonnet", effort: "high" } } }),
        ],
        kind: "session",
      },
    });
    expect(timeline.get('[data-test="agent-switch-to"]').text()).toContain("claude · sonnet · high");
  });

  it("hides the initial model switch until dialogue has started", () => {
    const timeline = mount(ThreadTimeline, {
      props: {
        events: [
          makeEvent("t1", 1, { kind: "lifecycle", payload: { action: "thread.created" } }),
          makeEvent("t1", 2, { kind: "switch", payload: { target: { agent: "codex", model: "gpt-5" } } }),
        ],
        kind: "session",
      },
    });
    expect(timeline.find('[data-test="timeline-agent-switch"]').exists()).toBe(false);
    expect(timeline.find('[data-test="thread-event"]').exists()).toBe(false);
    expect(timeline.find('[data-test="thread-timeline-empty"]').exists()).toBe(true);
  });

  it("keeps a persisted switch pending until a turn starts under it", async () => {
    const fake = fakeClient({ "plugin.usage.get": () => ({ usage: null }) });
    const store = createThreadEngine(fake.client);
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", switchTarget: { agent: "codex", model: "gpt-5" } });
    pane.events = [makeEvent("t1", 1, { kind: "switch", payload: { target: { agent: "codex", model: "gpt-5" } } })];
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(true);

    pane.events = [
      ...pane.events,
      makeEvent("t1", 2),
    ];
    await flushPromises();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
  });

  it("does not call a thread's initial target a pending switch", async () => {
    const fake = fakeClient({ "plugin.usage.get": () => ({ usage: null }) });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope).thread = makeThread({ id: "t1", switchTarget: { agent: "codex" }, executionDriver: "codex" });
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    expect(wrapper.find('[data-test="pending-switch"]').exists()).toBe(false);
  });
});

describe("Wave 2A jump-to-latest", () => {
  function metrics(element: HTMLElement, top: number, height = 500): void {
    Object.defineProperty(element, "clientHeight", { configurable: true, value: 100 });
    Object.defineProperty(element, "scrollHeight", { configurable: true, value: height });
    element.scrollTop = top;
  }

  it("keeps the reading position, counts new events and jumps back to latest", async () => {
    const first = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1)], kind: "session", scope },
    });
    await flushPromises();
    const element = first.get('[data-test="thread-timeline"]').element as HTMLElement;
    metrics(element, 100);
    element.dispatchEvent(new Event("scroll"));
    await nextTick();
    expect(first.find('[data-test="jump-latest"]').exists()).toBe(true);
    await first.setProps({ events: [makeEvent("t1", 1), makeEvent("t1", 2)] });
    await flushPromises();
    expect(first.get('[data-test="jump-latest-count"]').text()).toContain("1");
    expect(element.scrollTop).toBe(100);
    await first.setProps({ events: [makeEvent("t1", 1), makeEvent("t1", 2), trace(3, { type: "prompt.thought", text: "thinking" })] });
    await flushPromises();
    expect(first.get('[data-test="jump-latest-count"]').text()).toContain("1");
    await first.get('[data-test="jump-latest"]').trigger("click");
    expect(element.scrollTop).toBe(500);
    expect(first.find('[data-test="jump-latest"]').exists()).toBe(false);
    first.unmount();
    expect(readTranscriptScroll("i1", "t1")).toMatchObject({ atBottom: true });
  });

  it("restores a saved non-bottom position for the same thread", async () => {
    localStorage.setItem("{{SECRET_0a2g9ay1}}", JSON.stringify({ "i1:t1": { top: 120, atBottom: false, updatedAt: Date.now() } }));
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1), makeEvent("t1", 2)], kind: "session", scope },
    });
    const element = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
    metrics(element, 0, 500);
    await flushPromises();
    expect(element.scrollTop).toBe(120);
  });

  it("saves the old reading position and restores the next thread on a scope switch", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1), makeEvent("t1", 2)], kind: "session", scope },
    });
    await flushPromises();
    const element = wrapper.get('[data-test="thread-timeline"]').element as HTMLElement;
    metrics(element, 123, 500);
    element.dispatchEvent(new Event("scroll"));
    writeTranscriptScroll("i2", "t2", { top: 77, atBottom: false });
    await wrapper.setProps({
      scope: { instanceId: "i2", threadId: "t2" },
      events: [makeEvent("t2", 1), makeEvent("t2", 2)],
    });
    await flushPromises();
    expect(readTranscriptScroll("i1", "t1")?.top).toBe(123);
    expect(element.scrollTop).toBe(77);
  });
});

describe("Wave 2A session tail cache", () => {
  it("round-trips a tail, bounds it and isolates accounts", async () => {
    configureTailCache({ maxEvents: 10 });
    const events = Array.from({ length: 12 }, (_, index) => makeEvent("t1", index + 1));
    expect(await writeTailCache("relay:alice", "i1", "t1", events, 0)).toMatchObject({ stored: 10, dropped: 2 });
    expect((await readTailCache("relay:alice", "i1", "t1", 0))?.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(await readTailCache("relay:bob", "i1", "t1", 0)).toBeNull();
    expect(await readTailCache(null, "i1", "t1", 0)).toBeNull();
  });

  it("invalidates a tail when clearEpoch changes and clears one account only", async () => {
    const events = [makeEvent("t1", 1)];
    await writeTailCache("relay:alice", "i1", "t1", events, 0);
    await writeTailCache("relay:alice", "i1", "t2", [makeEvent("t2", 1)], 0);
    await writeTailCache("relay:bob", "i1", "t1", events, 0);
    expect(await readTailCache("relay:alice", "i1", "t1", 1)).toBeNull();
    await writeTailCache("relay:alice", "i1", "t1", events, 1);
    await clearTailCache("relay:alice");
    expect(await readTailCache("relay:alice", "i1", "t1", 1)).toBeNull();
    expect(await readTailCache("relay:alice", "i1", "t2", 0)).toBeNull();
    expect(await readTailCache("relay:bob", "i1", "t1", 0)).not.toBeNull();
  });

  it("seeds a cold pane, then replaces it atomically with the authoritative page", async () => {
    const page = { promise: Promise.resolve(), resolve: () => {} } as {
      promise: Promise<unknown>;
      resolve(value: unknown): void;
    };
    let resolvePage!: (value: unknown) => void;
    page.promise = new Promise((resolve) => { resolvePage = resolve; });
    const fake = fakeClient({
      "threads.timeline.get": () => page.promise,
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("local");
    await writeTailCache("local", "i1", "t1", [makeEvent("t1", 1), makeEvent("t1", 2)], 0);

    const loading = store.loadTimeline(scope);
    await vi.waitFor(() => {
      expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([1, 2]);
    });
    resolvePage({ events: [makeEvent("t1", 2), makeEvent("t1", 3)], hasMore: false, clearEpoch: 0, revision: 2 });
    await loading;
    expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([2, 3]);
    expect((await readTailCache("local", "i1", "t1", 0))?.events.map((event) => event.seq)).toEqual([2, 3]);
  });

  it("never paints a cached tail from a previous clearEpoch when the thread is already loaded", async () => {
    let resolvePage!: (value: unknown) => void;
    const fake = fakeClient({
      "threads.timeline.get": () => new Promise((resolve) => { resolvePage = resolve; }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("local");
    store.ensurePane(scope).thread = makeThread({ id: "t1", clearEpoch: 1 });
    await writeTailCache("local", "i1", "t1", [makeEvent("t1", 1)], 0);
    const loading = store.loadTimeline(scope);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.pane(scope)?.events).toEqual([]);
    resolvePage({ events: [], hasMore: false, clearEpoch: 1, revision: 2 });
    await loading;
  });

  it("reconciles a warm timeline by deletion and keeps events that arrived in flight", async () => {
    let resolvePage!: (value: unknown) => void;
    const fake = fakeClient({
      "threads.timeline.get": () => new Promise((resolve) => { resolvePage = resolve; }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("local");
    const pane = store.ensurePane(scope);
    pane.events = [makeEvent("t1", 1), makeEvent("t1", 2)];
    const loading = store.loadTimeline(scope);
    store.ingest({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 4, event: makeEvent("t1", 4) });
    resolvePage({ events: [makeEvent("t1", 2), makeEvent("t1", 3)], hasMore: false, clearEpoch: 0, revision: 2 });
    await loading;
    expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([2, 3, 4]);
  });

  it("drops a cached tail after account switch", async () => {
    let resolvePage!: (value: unknown) => void;
    const fake = fakeClient({
      "threads.timeline.get": () => new Promise((resolve) => { resolvePage = resolve; }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("relay:alice");
    await writeTailCache("relay:alice", "i1", "t1", [makeEvent("t1", 1)], 0);

    const loading = store.loadTimeline(scope);
    await vi.waitFor(() => {
      expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([1]);
    });
    store.setRecentNamespace("relay:bob");
    expect(store.pane(scope)?.events).toEqual([]);
    resolvePage({ events: [makeEvent("t1", 2)], hasMore: false, clearEpoch: 0, revision: 2 });
    await loading;
    expect(store.pane(scope)?.events).toEqual([]);
    expect((await readTailCache("relay:alice", "i1", "t1", 0))?.events.map((event) => event.seq)).toEqual([1]);
    expect(await readTailCache("relay:bob", "i1", "t1", 0)).toBeNull();
  });

  it("stays a no-op when IndexedDB is unavailable", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    vi.stubGlobal("indexedDB", undefined);
    await resetTailCacheForTests();
    expect(await writeTailCache("local", "i1", "t1", [makeEvent("t1", 1)], 0)).toEqual({ stored: 0, dropped: 0 });
    expect(await readTailCache("local", "i1", "t1", 0)).toBeNull();
    await clearTailCache();
    vi.unstubAllGlobals();
    debug.mockRestore();
  });

  it("bounds a session by bytes as well as event count", async () => {
    configureTailCache({ maxEvents: 100, maxBytes: 64 * 1024 });
    const events = Array.from({ length: 5 }, (_, index) => makeEvent("t1", index + 1, {
      payload: { text: "x".repeat(10_000) },
    }));
    const result = await writeTailCache("local", "i1", "t1", events, 0);
    expect(result.stored).toBeGreaterThan(0);
    expect(result.stored).toBeLessThan(5);
    expect((await readTailCache("local", "i1", "t1", 0))?.events.length).toBe(result.stored);
  });

  it("drops the cached tail when its thread is deleted", async () => {
    const fake = fakeClient({ "threads.delete": () => ({}) });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("local");
    store.ensurePane(scope);
    await writeTailCache("local", "i1", "t1", [makeEvent("t1", 1)], 0);
    await store.deleteThread(scope, "delete");
    expect(await readTailCache("local", "i1", "t1", 0)).toBeNull();
  });

  it("empties the pane and cache when another client clears the thread", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("local");
    const pane = store.ensurePane(scope);
    pane.events = [makeEvent("t1", 1), makeEvent("t1", 2)];
    await writeTailCache("local", "i1", "t1", pane.events, 0);
    fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "t1",
      seq: 3,
      event: makeEvent("t1", 3, { kind: "lifecycle", payload: { action: "thread.cleared", clearEpoch: 1 } }),
    });
    expect(store.pane(scope)?.events).toEqual([]);
    expect(store.pane(scope)?.clearEpoch).toBe(1);
    expect(await readTailCache("local", "i1", "t1", 1)).toBeNull();
  });

  it("drops a stale cached epoch instead of merging it into a cleared thread", async () => {
    const fake = fakeClient({
      "threads.timeline.get": () => ({ events: [makeEvent("t1", 3)], hasMore: false, clearEpoch: 1, revision: 2 }),
    });
    const store = createThreadEngine(fake.client);
    store.setRecentNamespace("local");
    await writeTailCache("local", "i1", "t1", [makeEvent("t1", 1)], 0);
    await store.loadTimeline(scope);
    expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([3]);
    expect(await readTailCache("local", "i1", "t1", 1)).toMatchObject({ events: [expect.objectContaining({ seq: 3 })] });
  });
});

describe("Wave 2A thread members", () => {
  it("shows group members in a real pane and inserts a mention from a chip", async () => {
    const fake = fakeClient({ "plugin.usage.get": () => ({ usage: null }) });
    const store = createThreadEngine(fake.client);
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1", kind: "group" });
    pane.members = [makeMember("t1", { id: "lead", profileId: "Lead", role: "lead" }), makeMember("t1", { id: "worker", profileId: "Worker" })];
    const wrapper = mount(ThreadPane, { props: { scope, store, autoLoad: false } });
    await flushPromises();
    expect(wrapper.find('[data-test="peer-chip-group"]').exists()).toBe(true);
    await wrapper.get('[data-test="peer-chip-worker"]').trigger("click");
    expect(wrapper.get("textarea").element.value).toContain("@Worker");
  });
});
