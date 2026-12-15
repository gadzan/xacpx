import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import {
  formatWorkedDuration,
  resolveTurnWorkedTiming,
  type WorkedTurnLike,
} from "../../lib/timeline-worked";
import { makeEvent } from "./helpers";

const wrappers: VueWrapper[] = [];
beforeEach(() => {
  setActivePinia(createPinia());
  vi.useRealTimers();
});
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function at(seconds: number): string {
  return new Date(Date.UTC(2026, 11, 4, 0, 0, seconds)).toISOString();
}

function started(turnId: string, seq: number, second = 0): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "lifecycle",
    turnId,
    createdAt: at(second),
    payload: { action: "turn.started" },
  });
}

function trace(turnId: string, seq: number, second: number, stream: Record<string, unknown>): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "trace",
    turnId,
    createdAt: at(second),
    payload: { stream: stream as never },
  });
}

function reply(turnId: string, seq: number, second: number, text: string, streaming = false): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "message",
    turnId,
    createdAt: at(second),
    payload: { text, role: "assistant", ...(streaming ? { streaming: true } : {}) },
  });
}

function completed(turnId: string, seq: number, second: number, action = "turn.completed", status = "completed"): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "lifecycle",
    turnId,
    createdAt: at(second),
    payload: { action, status, turnStatus: status },
  });
}

function mountTimeline(events: ThreadEvent[], props: Record<string, unknown> = {}) {
  const wrapper = mount(ThreadTimeline, {
    props: { events, kind: "session", locale: "zh", ...props },
    attachTo: document.body,
  });
  wrappers.push(wrapper);
  return wrapper;
}

describe("worked-duration calculation", () => {
  it("takes the earliest real start across same-turn events and pane turns", () => {
    const events = [
      started("turn-1", 1, 4),
      makeEvent("t1", 2, {
        kind: "message",
        turnId: "turn-1",
        createdAt: at(2),
        payload: { text: "question", role: "user" },
      }),
      trace("turn-1", 3, 5, { type: "prompt.segment", text: "work" }),
      reply("turn-1", 4, 10, "done"),
    ];
    const turns: WorkedTurnLike[] = [
      { id: "turn-1", state: "terminal", createdAt: at(3), startedAt: at(1), completedAt: at(8) },
    ];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events, turns, now: Date.parse(at(99)) });
    expect(timing.running).toBe(false);
    expect(new Date(timing.startedAtMs!).toISOString()).toBe(at(1));
    expect(new Date(timing.endedAtMs!).toISOString()).toBe(at(8));
    expect(timing.durationMs).toBe(7_000);
  });

  it("uses turn createdAt and startedAt when events start later", () => {
    const events = [trace("turn-1", 1, 5, { type: "prompt.thought", text: "x" }), reply("turn-1", 2, 10, "done")];
    const withStart = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events,
      turns: [{ id: "turn-1", state: "terminal", startedAt: at(2), createdAt: at(3), completedAt: at(12) }],
    });
    expect(withStart.durationMs).toBe(10_000);

    const createdOnly = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events,
      turns: [{ id: "turn-1", state: "terminal", createdAt: at(3), completedAt: at(9) }],
    });
    expect(createdOnly.durationMs).toBe(6_000);
  });

  it("freezes on turn.completed or turn.failed instead of a later final-message timestamp", () => {
    for (const action of ["turn.completed", "turn.failed"]) {
      const events = [
        started("turn-1", 1, 0),
        trace("turn-1", 2, 1, { type: "prompt.segment", text: "work" }),
        reply("turn-1", 3, 10, "final"),
        completed("turn-1", 4, 7, action, action === "turn.failed" ? "failed" : "completed"),
      ];
      const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events });
      expect(timing.running).toBe(false);
      expect(timing.durationMs).toBe(7_000);
    }
  });

  it("falls back to the final agent reply timestamp when no terminal event exists", () => {
    const events = [started("turn-1", 1, 0), reply("turn-1", 2, 6, "final")];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events });
    expect(timing.running).toBe(false);
    expect(timing.durationMs).toBe(6_000);
  });

  it("ticks while active or streaming and trusts the engine's active startedAt", () => {
    const events = [trace("turn-1", 1, 5, { type: "prompt.thought", text: "working" })];
    const active = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events,
      activeTurnId: "turn-1",
      activeTurnStartedAt: at(2),
      now: Date.parse(at(14)),
    });
    expect(active.running).toBe(true);
    expect(active.durationMs).toBe(12_000);

    const streaming = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events,
      streaming: true,
      now: Date.parse(at(9)),
    });
    expect(streaming.running).toBe(true);
    expect(streaming.durationMs).toBe(4_000);
  });

  it("never fabricates a duration from missing, invalid, negative or reversed timestamps", () => {
    const missing = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [makeEvent("t1", 1, { kind: "message", turnId: "turn-1", createdAt: "not-a-date", payload: { text: "x", role: "assistant" } })],
    });
    expect(missing.durationMs).toBeNull();
    expect(missing.startedAtMs).toBeNull();

    const reversed = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [started("turn-1", 1, 10)],
      turns: [{ id: "turn-1", state: "terminal", completedAt: at(5) }],
    });
    expect(reversed.durationMs).toBeNull();

    const noEnd = resolveTurnWorkedTiming({ turnId: "turn-1", events: [started("turn-1", 1, 0)] });
    expect(noEnd.durationMs).toBeNull();

    const negativeLive = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [started("turn-1", 1, 10)],
      activeTurnId: "turn-1",
      now: Date.parse(at(9)),
    });
    expect(negativeLive.running).toBe(true);
    expect(negativeLive.durationMs).toBeNull();

    const badCompletedAt = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [started("turn-1", 1, 0), reply("turn-1", 2, 3, "done")],
      turns: [{ id: "turn-1", state: "terminal", completedAt: "garbage" }],
    });
    expect(badCompletedAt.durationMs).toBe(3_000);
  });
});

describe("worked-duration formatting", () => {
  it("formats Chinese boundaries naturally", () => {
    expect(formatWorkedDuration(0, "zh")).toBe("已工作不到 1 秒");
    expect(formatWorkedDuration(999, "zh")).toBe("已工作不到 1 秒");
    expect(formatWorkedDuration(1_000, "zh")).toBe("已工作 1 秒");
    expect(formatWorkedDuration(18_000, "zh")).toBe("已工作 18 秒");
    expect(formatWorkedDuration(83_000, "zh")).toBe("已工作 1 分 23 秒");
    expect(formatWorkedDuration(120_000, "zh")).toBe("已工作 2 分");
    expect(formatWorkedDuration(3_600_000, "zh")).toBe("已工作 1 小时");
    expect(formatWorkedDuration(3_900_000, "zh")).toBe("已工作 1 小时 05 分");
  });

  it("formats English completed and running wording", () => {
    expect(formatWorkedDuration(0, "en", "completed")).toBe("Worked for <1s");
    expect(formatWorkedDuration(0, "en", "running")).toBe("Working for <1s");
    expect(formatWorkedDuration(18_000, "en", "completed")).toBe("Worked for 18s");
    expect(formatWorkedDuration(18_000, "zh-CN", "running")).toBe("已工作 18 秒");
    expect(formatWorkedDuration(18_000, "en", "running")).toBe("Working for 18s");
    expect(formatWorkedDuration(83_000, "en", "completed")).toBe("Worked for 1m 23s");
    expect(formatWorkedDuration(3_900_000, "en", "completed")).toBe("Worked for 1h 05m");
    expect(formatWorkedDuration(-1, "en")).toBeNull();
    expect(formatWorkedDuration(Number.NaN, "zh")).toBeNull();
  });
});

describe("ThreadTimeline worked-time surface", () => {
  it("collapses settled process parts behind a Cindy divider and still shows the final reply", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 10, { type: "prompt.thought", text: "Thinking quietly" }),
      trace("turn-1", 3, 20, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success" },
      }),
      reply("turn-1", 4, 60, "Final answer."),
      completed("turn-1", 5, 83),
    ];
    const wrapper = mountTimeline(events);
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = replyRow.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(divider.attributes("data-state")).toBe("completed");
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 1 分 23 秒");
    expect(replyRow.find(".timeline-work-divider-label").text()).toBe("已工作 1 分 23 秒");
    expect(replyRow.get('[data-test="turn-parts"]').isVisible()).toBe(false);
    expect(replyRow.get(".timeline-agent-message").isVisible()).toBe(true);
    expect(replyRow.get(".timeline-agent-message").text()).toBe("Final answer.");

    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(replyRow.get('[data-test="turn-parts"]').isVisible()).toBe(true);
    expect(replyRow.find('[data-part="reasoning"]').exists()).toBe(true);
    expect(replyRow.find('[data-part="tools"]').exists()).toBe(true);
    expect(replyRow.get(".timeline-agent-message").isVisible()).toBe(true);

    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="turn-parts"]').isVisible()).toBe(false);
    expect(replyRow.get(".timeline-agent-message").isVisible()).toBe(true);
  });

  it("keeps settled process parts expanded by default when a tool step failed", () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 5, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Run tests", kind: "shell", status: "error", error: "boom" },
      }),
      reply("turn-1", 3, 10, "Recovered."),
      completed("turn-1", 4, 12),
    ];
    const wrapper = mountTimeline(events);
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="turn-parts"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-part="tools"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-test="turn-parts"]').text()).toContain("Tool steps");
    expect(wrapper.get(".timeline-agent-message").text()).toBe("Recovered.");
  });

  it("shows quiet worked time in the meta row for a settled plain-text reply (>= 1s only)", () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      reply("turn-1", 2, 18, "Plain answer."),
      completed("turn-1", 3, 18),
    ], { locale: "en" });
    const meta = wrapper.get('[data-test="timeline-meta"]');
    expect(meta.get('[data-test="timeline-meta-worked"]').text()).toBe("Worked for 18s");
    expect(wrapper.find('[data-test="timeline-work-divider"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="turn-parts"]').exists()).toBe(false);

    const tooFast = mountTimeline([
      started("turn-2", 1, 0),
      reply("turn-2", 2, 0, "Instant."),
      completed("turn-2", 3, 0),
    ], { locale: "en" });
    expect(tooFast.find('[data-test="timeline-meta-worked"]').exists()).toBe(false);
  });

  it("prefers pane turn startedAt/completedAt for a settled plain-text reply", () => {
    const wrapper = mountTimeline([
      reply("turn-1", 1, 20, "Done."),
    ], {
      turns: [{ id: "turn-1", state: "terminal", createdAt: at(2), startedAt: at(2), completedAt: at(12) }],
      locale: "zh",
    });
    expect(wrapper.get('[data-test="timeline-meta-worked"]').text()).toBe("已工作 10 秒");
  });

  it("expands a running process by default and ticks the top status every second, then freezes on completion", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(10)));
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const base = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 4, { type: "prompt.thought", text: "Working on it" }),
      reply("turn-1", 3, 9, "Partial answer", true),
    ];
    const wrapper = mountTimeline(base, { activeTurnId: "turn-1", locale: "zh" });
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = replyRow.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(divider.attributes("data-state")).toBe("running");
    expect(replyRow.get('[data-test="turn-parts"]').isVisible()).toBe(true);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 10 秒");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 11 秒");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 13 秒");

    await wrapper.setProps({
      events: [...base.slice(0, 2), reply("turn-1", 3, 9, "Partial answer", false), completed("turn-1", 4, 14)],
      activeTurnId: null,
    });
    await flushPromises();
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("data-state")).toBe("completed");
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 14 秒");
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(replyRow.get('[data-test="turn-parts"]').isVisible()).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 14 秒");
  });

  it("shows the live status bar above a streaming plain reply and cleans up its timer on unmount", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(12)));
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      reply("turn-1", 2, 11, "Streaming text", true),
    ], { activeTurnId: "turn-1", locale: "zh" });
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    expect(replyRow.get('[data-test="timeline-worked-live"]').text()).toBe("已工作 12 秒");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(replyRow.get('[data-test="timeline-worked-live"]').text()).toBe("已工作 13 秒");

    const wrapperToUnmount = wrapper;
    wrappers.splice(wrappers.indexOf(wrapperToUnmount), 1);
    wrapperToUnmount.unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it("shows a live status bar above an in-flight trace-only process", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(7)));
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 5, { type: "prompt.thought", text: "Investigating" }),
    ], { activeTurnId: "turn-1", locale: "zh" });
    expect(wrapper.get('[data-test="timeline-worked-live"]').text()).toBe("已工作 7 秒");
    expect(wrapper.get('[data-test="turn-parts"]').isVisible()).toBe(true);
  });

  it("keeps the worked chrome hairline-thin, tabular, motion-guarded, and safe at narrow widths", () => {
    const source = readFileSync(`${process.cwd()}/src/thread/ThreadTimeline.vue`, "utf8");
    expect(source).toContain("height: 1px;");
    expect(source).toContain("background: var(--hairline);");
    expect(source).toContain("font-variant-numeric: tabular-nums;");
    expect(source).toContain(".timeline-work-chevron.is-expanded { transform: rotate(180deg); }");
    expect(source).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.timeline-work-chevron \{ transition: none; \}/);
    expect(source).toContain("flex-wrap: wrap;");
    expect(source).toContain("min-height: 2.75rem;");
  });

  it("omits worked time altogether when timestamps are invalid", () => {
    const wrapper = mountTimeline([
      makeEvent("t1", 1, {
        kind: "message",
        turnId: "turn-1",
        createdAt: "not-a-date",
        payload: { text: "No timing.", role: "assistant" },
      }),
    ], { locale: "en" });
    expect(wrapper.find('[data-test="timeline-meta-worked"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Worked for");
    expect(wrapper.text()).not.toContain("Worked");
  });
});
