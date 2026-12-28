import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import WorkProcessTicker from "../../components/WorkProcessTicker.vue";
import {
  createTickerThrottle,
  extractTickerEntries,
  selectTickerEntries,
  tickerEntriesEqual,
  type TickerEntry,
} from "../../lib/work-ticker";
import type { PlanEntryView, ToolStepView, TurnPartView } from "../../lib/turn-parts";
import { makeEvent } from "./helpers";

const wrappers: VueWrapper[] = [];
beforeEach(() => {
  setActivePinia(createPinia());
  vi.useRealTimers();
  window.innerWidth = 1280;
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function mountTicker(parts: TurnPartView[], locale = "en"): VueWrapper {
  const wrapper = mount(WorkProcessTicker, {
    props: { parts, locale },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  return wrapper;
}

function tool(
  key: string,
  id: string,
  title: string,
  kind: string,
  status: ToolStepView["status"],
): TurnPartView {
  return { key, type: "tool", step: { toolCallId: id, title, kind, status } };
}

function thinking(key: string, text: string, streaming = true): TurnPartView {
  return { key, type: "reasoning", text, streaming };
}

function plan(key: string, entries: PlanEntryView[]): TurnPartView {
  return { key, type: "plan", entries };
}

function at(seconds: number): string {
  return new Date(Date.UTC(2026, 11, 4, 0, 0, seconds)).toISOString();
}

function timelineEvent(seq: number, overrides: Partial<ThreadEvent> = {}): ThreadEvent {
  return makeEvent("t1", seq, { createdAt: at(seq), ...overrides });
}

function mountTimeline(events: ThreadEvent[], props: Record<string, unknown> = {}) {
  const wrapper = mount(ThreadTimeline, {
    props: { events, kind: "session", locale: "en", ...props },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  return wrapper;
}

describe("ticker extraction", () => {
  it("keeps only tool, thinking and plan parts and filters reply-only frames", () => {
    const entries = extractTickerEntries([
      { key: "m", type: "markdown", text: "Narration", streaming: true },
      tool("t1", "call-1", "Read file", "read", "running"),
      thinking("r1", "Looking at the layout", true),
      { key: "a", type: "agent-message", message: { id: "m1", direction: "sent", peer: { handle: "peer" }, text: "Hi" } },
      { key: "u", type: "usage", usage: { contextTokens: 1, contextWindow: 10, percent: 10 } },
      { key: "x", type: "unknown", label: "unknown", detail: "{}" },
      plan("p1", [{ content: "Ship it", status: "in_progress" }]),
    ], "en");
    expect(entries.map((entry) => entry.kind)).toEqual(["tool", "thinking", "plan"]);
    expect(entries.map((entry) => entry.label)).toEqual(["Read file", "Looking at the layout", "Ship it"]);
  });

  it("updates a tool in place on running → completed without changing its key", () => {
    const running = extractTickerEntries([tool("t1", "call-1", "Read file", "read", "running")], "en");
    expect(running).toHaveLength(1);
    expect(running[0]!.key).toBe("tool:call-1");
    expect(running[0]!.status).toBe("running");
    const completed = extractTickerEntries([
      tool("t1", "call-1", "Read file", "read", "success"),
      tool("t2", "call-1", "Read file", "read", "success"),
    ], "en");
    expect(completed).toHaveLength(1);
    expect(completed[0]!.key).toBe("tool:call-1");
    expect(completed[0]!.status).toBe("completed");
  });

  it("merges only adjacent identical completed tools into ×N", () => {
    const merged = extractTickerEntries([
      tool("t1", "call-1", "Read file", "read", "success"),
      tool("t2", "call-2", "Read file", "read", "success"),
      tool("t3", "call-3", "Run tests", "shell", "success"),
    ], "en");
    expect(merged.map((entry) => [entry.label, entry.count])).toEqual([
      ["Read file", 2],
      ["Run tests", undefined],
    ]);

    const brokenByRunning = extractTickerEntries([
      tool("t1", "call-1", "Read file", "read", "success"),
      tool("t2", "call-2", "Read file", "read", "running"),
      tool("t3", "call-3", "Read file", "read", "success"),
    ], "en");
    expect(brokenByRunning.map((entry) => entry.count)).toEqual([undefined, undefined, undefined]);

    const failed = extractTickerEntries([
      tool("t1", "call-1", "Read file", "read", "error"),
      tool("t2", "call-2", "Read file", "read", "error"),
    ], "en");
    expect(failed.every((entry) => entry.status === "error" && entry.count === undefined)).toBe(true);
  });

  it("takes the last non-empty sentence, strips Markdown, and caps thinking text at 96 chars", () => {
    const entries = extractTickerEntries([
      thinking(
        "r1",
        "# Heading\n**Bold** and `code` [link](https://example.com)\n> first sentence!\n\nFinal **thought**.",
        true,
      ),
      thinking("r2", "First sentence. Second **sentence**.", true),
      thinking("r3", "   \n# \n**  **\n", true),
      thinking("r4", `${"a".repeat(200)}`, true),
    ], "en");
    expect(entries[0]!.label).toBe("Final thought.");
    expect(entries[0]!.label).not.toMatch(/[#*`>]|https?:/);
    expect(entries[1]!.label).toBe("Second sentence.");
    expect(entries[2]!.label).toHaveLength(96);
    expect(entries).toHaveLength(3);
  });

  it("extracts only in-progress plan entries and attaches completed/total progress", () => {
    const entries = extractTickerEntries([
      plan("p1", [
        { content: "Stage release", status: "completed" },
        { content: "Pending item", status: "pending" },
        { content: "Ship it", status: "completed" },
        { content: "Verify", status: "in_progress" },
        { content: "Another live item", status: "in_progress" },
      ]),
    ], "en");
    expect(entries).toHaveLength(2);
    expect(entries[0]!.key).toBe("plan:p1:3");
    expect(entries[0]!.progress).toBe("2/5");
    expect(entries[1]!.key).toBe("plan:p1:4");
    expect(entries.every((entry) => entry.status === "running")).toBe(true);
  });
});

describe("ticker selection", () => {
  const entry = (key: string, status: TickerEntry["status"], kind: TickerEntry["kind"] = "tool"): TickerEntry => ({
    key,
    kind,
    status,
    label: key,
  });

  it("defaults to the newest window", () => {
    const entries = [entry("a", "completed"), entry("b", "completed"), entry("c", "completed"), entry("d", "completed")];
    expect(selectTickerEntries(entries, 2).map((row) => row.key)).toEqual(["c", "d"]);
    expect(selectTickerEntries(entries, 4)).toEqual(entries);
    expect(selectTickerEntries(entries, 0)).toEqual([]);
  });

  it("pins an older running row to the bottom without growing past the window", () => {
    const entries = [
      entry("old-running", "running"),
      entry("b", "completed"),
      entry("c", "completed"),
      entry("d", "completed"),
    ];
    const selected = selectTickerEntries(entries, 2);
    expect(selected).toHaveLength(2);
    expect(selected.map((row) => row.key)).toEqual(["d", "old-running"]);
    expect(selectTickerEntries(entries, 1).map((row) => row.key)).toEqual(["old-running"]);
  });

  it("pins a running plan and never pins completed thinking", () => {
    const entries = [
      entry("think", "completed", "thinking"),
      entry("plan", "running", "plan"),
      entry("a", "completed"),
      entry("b", "completed"),
    ];
    expect(selectTickerEntries(entries, 2).map((row) => row.key)).toEqual(["b", "plan"]);
    const withoutRunning = entries.map((row) => row.key === "plan" ? { ...row, status: "completed" as const } : row);
    expect(selectTickerEntries(withoutRunning, 2).map((row) => row.key)).toEqual(["a", "b"]);
  });
});

describe("ticker throttle", () => {
  it("emits leading and trailing snapshots, dedupes identical ones, and cancels cleanly", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(0);
    const emitted: TickerEntry[][] = [];
    const throttle = createTickerThrottle((entries) => emitted.push(entries), 250);
    const one = [{ key: "a", kind: "tool" as const, status: "running" as const, label: "Read" }];
    const two = [{ ...one[0]!, status: "completed" as const }];

    throttle.push(one);
    expect(emitted).toHaveLength(1);
    throttle.push([{ ...one[0]! }]);
    expect(emitted).toHaveLength(1);

    throttle.push(two);
    expect(emitted).toHaveLength(1);
    vi.advanceTimersByTime(249);
    expect(emitted).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(emitted).toHaveLength(2);
    expect(emitted[1]![0]!.status).toBe("completed");

    throttle.push([{ ...two[0]! }]);
    vi.advanceTimersByTime(500);
    expect(emitted).toHaveLength(2);

    throttle.push([{ key: "b", kind: "tool", status: "running", label: "Run" }]);
    expect(emitted).toHaveLength(3);
    throttle.cancel();
    vi.advanceTimersByTime(500);
    expect(emitted).toHaveLength(3);
    expect(tickerEntriesEqual(emitted[2]!, [{ key: "b", kind: "tool", status: "running", label: "Run" }])).toBe(true);
  });
});

describe("ticker component", () => {
  it("renders the newest rows, caps them by viewport, and keeps a fixed 24px row rhythm", async () => {
    const parts = Array.from({ length: 5 }, (_, index) => tool(`t${index}`, `c${index}`, `Step ${index}`, "read", "success"));
    const desktop = mountTicker(parts);
    await nextTick();
    const desktopRows = desktop.findAll('[data-test="work-process-ticker-row"]');
    expect(desktopRows).toHaveLength(4);
    expect(desktopRows.map((row) => row.text())).toEqual(["Step 1", "Step 2", "Step 3", "Step 4"]);
    expect(desktop.get(".work-ticker-window").attributes("style")).toContain("height: 96px");
    expect(desktopRows.at(-1)!.classes()).toContain("is-latest");
    expect(desktopRows.at(-1)!.find(".work-ticker-label").classes()).toContain("work-ticker-label");

    window.innerWidth = 390;
    window.dispatchEvent(new Event("resize"));
    await nextTick();
    expect(desktop.findAll('[data-test="work-process-ticker-row"]')).toHaveLength(3);
    expect(desktop.get(".work-ticker-window").attributes("style")).toContain("height: 72px");

    window.innerWidth = 390;
    const phone = mountTicker(parts);
    await nextTick();
    expect(phone.findAll('[data-test="work-process-ticker-row"]')).toHaveLength(3);
    expect(phone.get(".work-ticker-window").attributes("style")).toContain("height: 72px");

    window.innerWidth = 320;
    const small = mountTicker(parts);
    await nextTick();
    expect(small.findAll('[data-test="work-process-ticker-row"]')).toHaveLength(2);
    expect(small.get(".work-ticker-window").attributes("style")).toContain("height: 48px");
    expect(small.get('[data-test="work-process-ticker"]').attributes("aria-expanded")).toBe("false");
    expect(small.get('[data-test="work-process-ticker"]').find('[aria-hidden="true"]').exists()).toBe(true);
  });

  it("moves one tool row through running, completed, and error without changing its key", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(0);
    const wrapper = mountTicker([tool("t1", "call-1", "Read file", "read", "running")]);
    await nextTick();
    const row = () => wrapper.get('[data-test="work-process-ticker-row"]');
    expect(row().attributes("data-ticker-key")).toBe("tool:call-1");
    expect(row().attributes("data-status")).toBe("running");
    expect(row().find(".work-ticker-icon.is-running").exists()).toBe(true);

    await wrapper.setProps({ parts: [tool("t1", "call-1", "Read file", "read", "success")] });
    await nextTick();
    vi.advanceTimersByTime(250);
    await nextTick();
    expect(row().attributes("data-ticker-key")).toBe("tool:call-1");
    expect(row().attributes("data-status")).toBe("completed");
    expect(row().find(".work-ticker-icon.is-error").exists()).toBe(false);

    await wrapper.setProps({ parts: [tool("t1", "call-1", "Read file", "read", "error")] });
    await nextTick();
    vi.advanceTimersByTime(250);
    await nextTick();
    expect(row().attributes("data-ticker-key")).toBe("tool:call-1");
    expect(row().attributes("data-status")).toBe("error");
    expect(row().find(".work-ticker-icon.is-error").exists()).toBe(true);
  });

  it("updates the live region only when the newest key or status changes, at a 2s floor", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(0);
    const wrapper = mountTicker([thinking("r1", "First thought", true)], "zh");
    await nextTick();
    const live = wrapper.get('[data-test="work-process-ticker-live"]');
    expect(live.attributes("role")).toBe("status");
    expect(live.text()).toContain("执行中");
    expect(live.text()).toContain("First thought");

    await wrapper.setProps({ parts: [thinking("r1", "First thought grows", true)] });
    await nextTick();
    expect(live.text()).toContain("First thought");
    expect(live.text()).not.toContain("grows");

    vi.advanceTimersByTime(500);
    await wrapper.setProps({ parts: [thinking("r1", "First thought grows", false)] });
    await nextTick();
    expect(live.text()).not.toContain("已完成");
    vi.advanceTimersByTime(1499);
    expect(live.text()).not.toContain("已完成");
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(live.text()).toContain("已完成");
  });

  it("keeps a leaving row animated briefly, then prunes it and cancels every timer on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const wrapper = mountTicker([
      tool("a", "a", "Alpha", "read", "success"),
      tool("b", "b", "Bravo", "read", "success"),
      tool("c", "c", "Charlie", "read", "success"),
    ], "en");
    await nextTick();
    await wrapper.setProps({ parts: [
      tool("b", "b", "Bravo", "read", "success"),
      tool("c", "c", "Charlie", "read", "success"),
      tool("d", "d", "Delta", "read", "success"),
    ] });
    await nextTick();
    vi.advanceTimersByTime(250);
    await nextTick();
    expect(wrapper.findAll('[data-test="work-process-ticker-row"]')).toHaveLength(4);
    expect(wrapper.findAll(".is-leaving")).toHaveLength(1);
    expect(wrapper.findAll(".is-entering")).toHaveLength(1);
    vi.advanceTimersByTime(180);
    await nextTick();
    expect(wrapper.findAll('[data-test="work-process-ticker-row"]')).toHaveLength(3);

    await wrapper.setProps({ parts: [
      tool("b", "b", "Bravo", "read", "success"),
      tool("c", "c", "Charlie", "read", "success"),
      tool("e", "e", "Echo", "read", "success"),
    ] });
    await nextTick();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    wrapper.unmount();
    expect(clearSpy).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses the reduced-motion guard and keeps the visual treatment restrained", () => {
    const source = readFileSync(`${process.cwd()}/src/components/WorkProcessTicker.vue`, "utf8");
    expect(source).toContain("@media (prefers-reduced-motion: reduce)");
    expect(source).toContain("transition: none;");
    expect(source).toContain("animation: none;");
    expect(source).not.toContain("backdrop-filter");
    expect(source).not.toContain("box-shadow");
    expect(source).toContain("rgb(var(--c-accent-text))");
    expect(source).toContain("rgb(var(--c-danger-text))");
    expect(source).toContain("mask-image: linear-gradient(to bottom, transparent 0px, #000 22px, #000 100%)");
  });
});

describe("ticker on the real timeline", () => {
  function started(turnId: string, seq: number, second: number): ThreadEvent {
    return timelineEvent(seq, { kind: "lifecycle", turnId, createdAt: at(second), payload: { action: "turn.started" } });
  }
  function trace(turnId: string, seq: number, second: number, stream: Record<string, unknown>): ThreadEvent {
    return timelineEvent(seq, { kind: "trace", turnId, createdAt: at(second), payload: { stream: stream as never } });
  }
  function reply(turnId: string, seq: number, second: number, text: string, streaming: boolean): ThreadEvent {
    return timelineEvent(seq, {
      kind: "message",
      turnId,
      createdAt: at(second),
      payload: { text, role: "assistant", ...(streaming ? { streaming: true } : {}) },
    });
  }
  function settled(turnId: string, seq: number, second: number): ThreadEvent {
    return timelineEvent(seq, {
      kind: "lifecycle",
      turnId,
      createdAt: at(second),
      payload: { action: "turn.settled", status: "completed", turnStatus: "completed", turnTerminal: true },
    });
  }

  it("shows the ticker in the trace-only parts branch and returns keyboard focus to the divider", async () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, { type: "prompt.thought", text: "Reading the layout" }),
      trace("turn-1", 3, 3, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "running" },
      }),
    ], { activeTurnId: "turn-1" });
    await flushPromises();
    const ticker = wrapper.get('[data-test="work-process-ticker"]');
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('[data-test="work-process-ticker-live"]').text()).toContain("Running");
    (ticker.element as HTMLElement).focus();
    await ticker.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(divider.element);
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(false);
  });

  it("shows the ticker in the merged message branch and expands from a whole-window click", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "running" },
      }),
      reply("turn-1", 3, 3, "Partial answer", true),
    ];
    const wrapper = mountTimeline(events, { activeTurnId: "turn-1" });
    await flushPromises();
    const ticker = wrapper.get('[data-test="work-process-ticker"]');
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(true);
    await ticker.trigger("click");
    await nextTick();
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(document.activeElement).toBe(divider.element);
  });

  it("does not treat a pending-only plan as running work", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, {
        type: "prompt.plan",
        entries: [
          { content: "Stage release", status: "completed" },
          { content: "Ship it", status: "pending" },
        ],
      }),
      reply("turn-1", 3, 3, "Still deciding.", false),
      settled("turn-1", 4, 4),
    ];
    const wrapper = mountTimeline(events);
    await flushPromises();
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("data-state")).toBe("completed");
    expect(divider.find('[data-test="timeline-work-status-dot"]').exists()).toBe(false); // UI-029 P0-3: ended rows render no dot slot
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(false);
  });

  it("keeps a manual expansion after the turn settles", async () => {
    const base = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, { type: "prompt.thought", text: "Working on it" }),
      reply("turn-1", 3, 3, "Partial answer", true),
    ];
    const wrapper = mountTimeline(base, { activeTurnId: "turn-1" });
    await flushPromises();
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);

    await wrapper.setProps({
      events: [...base.slice(0, 2), reply("turn-1", 3, 3, "Final answer", false), settled("turn-1", 4, 4)],
      activeTurnId: null,
    });
    await flushPromises();
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(wrapper.find(".timeline-agent-message").text()).toBe("Final answer");
  });

  it("shows a compact failure badge in the collapsed divider in both locales", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Run tests", kind: "shell", status: "error" },
      }),
      trace("turn-1", 3, 3, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-2", title: "Read log", kind: "read", status: "error" },
      }),
      reply("turn-1", 4, 4, "Recovered.", false),
      settled("turn-1", 5, 5),
    ];
    const en = mountTimeline(events, { locale: "en" });
    await flushPromises();
    expect(en.get('[data-test="timeline-work-failed"]').text()).toBe("2 failed");
    const zh = mountTimeline(events, { locale: "zh" });
    await flushPromises();
    expect(zh.get('[data-test="timeline-work-failed"]').text()).toBe("2 步失败");
  });

  it("loads a settled history row with no ticker and no live ticker timer", async () => {
    vi.useFakeTimers();
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success" },
      }),
      reply("turn-1", 3, 3, "Done.", false),
      settled("turn-1", 4, 4),
    ];
    const wrapper = mountTimeline(events);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(50);
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never mounts a zero-height ticker on a merged row whose work is only narration", async () => {
    // A merged row folds its whole part list, and a `prompt.segment` trace is a
    // markdown part: it divides the fold but narrates nothing the ticker can
    // announce. Mounting a focusable `<button>` with no rows would put an empty
    // tab stop in the timeline.
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, { type: "prompt.segment", text: "Let me look at the layout." }),
      reply("turn-1", 3, 3, "Partial answer", true),
    ];
    const wrapper = mountTimeline(events, { activeTurnId: "turn-1" });
    await flushPromises();
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("data-state")).toBe("running");
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="work-process-ticker-live"]').exists()).toBe(false);
    // The fold itself stays available: the narration is still hidden process.
    await divider.trigger("click");
    expect(wrapper.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-test="timeline-work-process"]').text()).toContain("Let me look at the layout.");
  });

  it("announces failed steps in the divider aria-label so the badge is spoken", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Run tests", kind: "shell", status: "error" },
      }),
      trace("turn-1", 3, 3, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-2", title: "Read log", kind: "read", status: "error" },
      }),
      reply("turn-1", 4, 4, "Recovered.", false),
      settled("turn-1", 5, 5),
    ];
    const zh = mountTimeline(events, { locale: "zh" });
    await flushPromises();
    const zhLabel = zh.get('[data-test="timeline-work-divider"]').attributes("aria-label")!;
    expect(zhLabel).toContain("展开工作过程");
    expect(zhLabel).toContain("含 2 步失败");
    expect(zh.get('[data-test="timeline-work-failed"]').text()).toBe("2 步失败");

    const en = mountTimeline(events, { locale: "en" });
    await flushPromises();
    const enLabel = en.get('[data-test="timeline-work-divider"]').attributes("aria-label")!;
    expect(enLabel).toContain("Expand work process");
    expect(enLabel).toContain("2 failed");
    expect(en.get('[data-test="timeline-work-failed"]').text()).toBe("2 failed");
  });

  it("UI-029 P0-3: running rows show the pulsing dot, ended rows render no dot slot (symmetric pill)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(10)));
    const base = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 4, { type: "prompt.thought", text: "Working on it" }),
      reply("turn-1", 3, 9, "Partial answer", true),
    ];
    const wrapper = mountTimeline(base, { activeTurnId: "turn-1", locale: "zh" });
    await flushPromises();
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    const runningDot = divider.get('[data-test="timeline-work-status-dot"]');
    expect(runningDot.classes()).toContain("is-running");
    const runningText = divider.get('[data-test="timeline-worked-label"]').text();

    vi.setSystemTime(new Date(at(16)));
    await wrapper.setProps({
      events: [...base.slice(0, 2), reply("turn-1", 3, 9, "Partial answer", false), settled("turn-1", 4, 14)],
      activeTurnId: null,
    });
    await flushPromises();
    // Ended rows render no dot at all, so the worked pill keeps symmetric
    // 8px padding instead of a dead 12px (6px dot + 6px gap) lead-in.
    expect(wrapper.findAll('[data-test="timeline-work-status-dot"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="timeline-work-status-dot"]').exists()).toBe(false); // UI-029 P0-3: ended rows render no dot slot
    expect(divider.get('[data-test="timeline-worked-label"]').text()).not.toBe(runningText);
    expect(divider.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 14 秒");

    const source = readFileSync(`${process.cwd()}/src/thread/ThreadTimeline.vue`, "utf8");
    expect(source).toMatch(/\.timeline-work-status-dot \{[^}]*width: 0\.375rem;[^}]*height: 0\.375rem;/s);
    const dotRule = source.match(/\.timeline-work-status-dot \{([^}]*)\}/)?.[1] ?? "";
    expect(dotRule).not.toContain("opacity: 0");
    expect(source).toMatch(/\.timeline-work-status-dot\.is-running \{[^}]*opacity: 1;[^}]*animation: timeline-work-dot-pulse/s);
    expect(source.match(/v-if="processIsRunning\(row\)"/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
