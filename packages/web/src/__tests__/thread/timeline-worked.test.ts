import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import {
  formatWorkedDuration,
  indexWorkedEvents,
  resolveTurnWorkedTiming,
  splitRowParts,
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

function started(turnId: string, seq: number, second = 0, workItemId?: string): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "lifecycle",
    turnId,
    ...(workItemId ? { workItemId } : {}),
    createdAt: at(second),
    payload: { action: "turn.started" },
  });
}

function trace(
  turnId: string,
  seq: number,
  second: number,
  stream: Record<string, unknown>,
  workItemId?: string,
  memberId?: string,
): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "trace",
    turnId,
    ...(workItemId ? { workItemId } : {}),
    ...(memberId ? { memberId } : {}),
    createdAt: at(second),
    payload: { stream: stream as never },
  });
}

function reply(
  turnId: string,
  seq: number,
  second: number,
  text: string,
  streaming = false,
  workItemId?: string,
  memberId?: string,
): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "message",
    turnId,
    ...(workItemId ? { workItemId } : {}),
    ...(memberId ? { memberId } : {}),
    createdAt: at(second),
    payload: { text, role: "assistant", ...(streaming ? { streaming: true } : {}) },
  });
}

function settled(
  turnId: string,
  seq: number,
  second: number,
  options: { workItemId?: string; turnTerminal?: boolean; status?: string } = {},
): ThreadEvent {
  return makeEvent("t1", seq, {
    kind: "lifecycle",
    turnId,
    ...(options.workItemId ? { workItemId: options.workItemId } : {}),
    createdAt: at(second),
    payload: {
      action: "turn.settled",
      status: options.status ?? "completed",
      turnStatus: options.status ?? "completed",
      turnTerminal: options.turnTerminal ?? true,
    },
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
  it("starts only from the row's own turn.started event", () => {
    const events = [
      started("turn-1", 1, 4),
      reply("turn-1", 2, 10, "done"),
      settled("turn-1", 3, 12),
    ];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events, now: Date.parse(at(99)) });
    expect(timing.running).toBe(false);
    expect(timing.startedAtMs).toBe(Date.parse(at(4)));
    expect(timing.endedAtMs).toBe(Date.parse(at(12)));
    expect(timing.durationMs).toBe(8_000);
  });

  it("reports nothing when the start event was truncated out of the page", () => {
    const events = [
      trace("turn-1", 1, 5, { type: "prompt.thought", text: "working" }),
      reply("turn-1", 2, 10, "done"),
      settled("turn-1", 3, 12),
    ];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events, activeTurnId: "turn-1", now: Date.parse(at(20)) });
    expect(timing.startedAtMs).toBeNull();
    expect(timing.durationMs).toBeNull();
  });

  it("never borrows a message timestamp or a page-top event as the start", () => {
    const events = [
      makeEvent("t1", 1, { kind: "message", turnId: "turn-1", createdAt: at(1), payload: { text: "question", role: "user" } }),
      reply("turn-1", 2, 9, "answer"),
      trace("turn-9", 3, 2, { type: "prompt.thought", text: "other turn" }),
    ];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events, now: Date.parse(at(30)) });
    expect(timing.startedAtMs).toBeNull();
    expect(timing.durationMs).toBeNull();
  });

  it("ends on that member's settle even when the turn keeps running", () => {
    const events = [
      started("turn-1", 1, 0, "w-a"),
      started("turn-1", 2, 1, "w-b"),
      reply("turn-1", 3, 4, "a done", false, "w-a"),
      settled("turn-1", 4, 6, { workItemId: "w-a", turnTerminal: false, status: "running" }),
      reply("turn-1", 5, 8, "b done", false, "w-b"),
      settled("turn-1", 6, 9, { workItemId: "w-b", turnTerminal: true }),
    ];
    const a = resolveTurnWorkedTiming({ turnId: "turn-1", workItemId: "w-a", events, now: Date.parse(at(40)) });
    expect(a.running).toBe(false);
    expect(a.durationMs).toBe(6_000);

    const b = resolveTurnWorkedTiming({ turnId: "turn-1", workItemId: "w-b", events, now: Date.parse(at(40)) });
    expect(b.running).toBe(false);
    expect(b.durationMs).toBe(8_000);
  });

  it("falls back to the turn-level settle when a row carries no work item", () => {
    const events = [started("turn-1", 1, 2), reply("turn-1", 2, 5, "done"), settled("turn-1", 3, 9)];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events, now: Date.parse(at(40)) });
    expect(timing.durationMs).toBe(7_000);
  });

  it("ignores a synthetic turn timestamp and only trusts real lifecycle events", () => {
    // A page whose events start late must not be repaired from the turn row's
    // createdAt: that is when the request was accepted, not when work started.
    const events = [reply("turn-1", 1, 20, "Done.")];
    const timing = resolveTurnWorkedTiming({ turnId: "turn-1", events });
    expect(timing.startedAtMs).toBeNull();
    expect(timing.durationMs).toBeNull();
  });

  it("ticks while the active turn is running and freezes on settle", () => {
    const events = [started("turn-1", 1, 0), trace("turn-1", 2, 4, { type: "prompt.thought", text: "working" })];
    const active = resolveTurnWorkedTiming({ turnId: "turn-1", events, activeTurnId: "turn-1", now: Date.parse(at(14)) });
    expect(active.running).toBe(true);
    expect(active.durationMs).toBe(14_000);

    const frozen = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [...events, settled("turn-1", 3, 9)],
      activeTurnId: "turn-1",
      now: Date.parse(at(30)),
    });
    expect(frozen.running).toBe(false);
    expect(frozen.durationMs).toBe(9_000);
  });

  it("never fabricates a duration from missing, invalid, negative or future timestamps", () => {
    const missing = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [makeEvent("t1", 1, { kind: "message", turnId: "turn-1", createdAt: "not-a-date", payload: { text: "x", role: "assistant" } })],
    });
    expect(missing.durationMs).toBeNull();
    expect(missing.startedAtMs).toBeNull();

    const reversed = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [started("turn-1", 1, 10), settled("turn-1", 2, 5)],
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

    // An end after now is not usable: the row must not claim more worked time
    // than has actually elapsed.
    const futureSettle = resolveTurnWorkedTiming({
      turnId: "turn-1",
      events: [started("turn-1", 1, 0), settled("turn-1", 2, 60)],
      now: Date.parse(at(20)),
    });
    expect(futureSettle.running).toBe(false);
    expect(futureSettle.endedAtMs).toBe(Date.parse(at(60)));
    expect(futureSettle.durationMs).toBeNull();
  });

  it("builds one index and resolves every row from it", () => {
    const events = [
      started("turn-1", 1, 0),
      started("turn-2", 2, 5),
      settled("turn-1", 3, 4),
      settled("turn-2", 4, 11),
    ];
    const index = indexWorkedEvents(events);
    expect(index.starts.size).toBe(2);
    expect(resolveTurnWorkedTiming({ turnId: "turn-1", events }).durationMs).toBe(4_000);
    expect(resolveTurnWorkedTiming({ turnId: "turn-2", events }).durationMs).toBe(6_000);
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

describe("worked-time surface", () => {
  it("keeps the answer body out of the collapsed process", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 10, { type: "prompt.thought", text: "Thinking quietly" }),
      trace("turn-1", 3, 20, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success" },
      }),
      reply("turn-1", 4, 60, "Final answer."),
      settled("turn-1", 5, 83),
    ];
    const wrapper = mountTimeline(events);
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = replyRow.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(divider.attributes("data-state")).toBe("completed");
    expect(divider.attributes("aria-label")).toBe("展开工作过程（已工作 1 分 23 秒）");
    expect(divider.attributes("aria-controls")).toBeUndefined();
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 1 分 23 秒");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.get('[data-test="timeline-work-process"]').attributes("inert")).toBeDefined();
    expect(replyRow.get(".timeline-agent-message").isVisible()).toBe(true);
    expect(replyRow.get(".timeline-agent-message").text()).toBe("Final answer.");

    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(divider.attributes("aria-controls")).toMatch(/^thread-timeline-process-.+-event-t1-4$/);
    expect(replyRow.find(`#${divider.attributes("aria-controls")}`).exists()).toBe(true);
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(replyRow.get('[data-test="timeline-work-process"]').attributes("inert")).toBeUndefined();
    expect(replyRow.find('[data-part="reasoning"]').exists()).toBe(true);
    expect(replyRow.find('[data-part="tools"]').exists()).toBe(true);
    expect(replyRow.get(".timeline-agent-message").isVisible()).toBe(true);

    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.get('[data-test="timeline-work-process"]').attributes("inert")).toBeDefined();
    expect(divider.attributes("aria-controls")).toBeUndefined();
    expect(replyRow.get(".timeline-agent-message").isVisible()).toBe(true);
  });

  it("splits a trace-only row into process and answer so the answer stays readable", () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 5, { type: "prompt.thought", text: "Thinking" }),
      trace("turn-1", 3, 6, { type: "prompt.segment", text: "First thought out loud." }),
      trace("turn-1", 4, 7, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success" },
      }),
      trace("turn-1", 5, 8, { type: "prompt.segment", text: "The answer." }),
      settled("turn-1", 6, 12),
    ];
    const wrapper = mountTimeline(events);
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = replyRow.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    const body = replyRow.get('[data-test="timeline-agent-body"]');
    expect(body.text()).toContain("The answer.");
    expect(body.text()).not.toContain("Thinking");
    expect(body.text()).not.toContain("First thought out loud.");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);

    const split = splitRowParts([
      { key: "r", type: "reasoning", text: "Thinking", streaming: false },
      { key: "t", type: "tool", step: { toolCallId: "tool-1", title: "Read", kind: "read", status: "success" } },
      { key: "m", type: "markdown", text: "Narration.", streaming: false },
      { key: "a", type: "markdown", text: "Answer.", streaming: false },
    ]);
    // The reply is the trailing run of text; the narration before the tool
    // step is still process.
    expect(split.work.map((part) => part.key)).toEqual(["r", "t"]);
    expect(split.reply.map((part) => part.key)).toEqual(["m", "a"]);
  });

  it("keeps settled failed process parts folded and shows a compact failure badge on the divider", async () => {
    const events = [
      started("turn-1", 1, 0),
      trace("turn-1", 2, 5, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Run tests", kind: "shell", status: "error", error: "boom" },
      }),
      reply("turn-1", 3, 10, "Recovered."),
      settled("turn-1", 4, 12),
    ];
    const wrapper = mountTimeline(events);
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(wrapper.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    const badge = divider.get('[data-test="timeline-work-failed"]');
    expect(badge.text()).toBe("1 步失败");
    expect(badge.find("svg").exists()).toBe(true);
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    expect(wrapper.get(".timeline-agent-message").text()).toBe("Recovered.");

    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(wrapper.get('[data-part="tools"]').isVisible()).toBe(true);
  });

  it("shows quiet worked time in the meta row for a settled plain reply (>= 1s only)", () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      reply("turn-1", 2, 18, "Plain answer."),
      settled("turn-1", 3, 18),
    ], { locale: "en" });
    const meta = wrapper.get('[data-test="timeline-meta"]');
    expect(meta.get('[data-test="timeline-meta-worked"]').text()).toBe("Worked for 18s");
    expect(wrapper.find('[data-test="timeline-work-divider"]').exists()).toBe(false);

    const tooFast = mountTimeline([
      started("turn-2", 1, 0),
      reply("turn-2", 2, 0, "Instant."),
      settled("turn-2", 3, 0),
    ], { locale: "en" });
    expect(tooFast.find('[data-test="timeline-meta-worked"]').exists()).toBe(false);
  });

  it("omits worked time when the row has no real start event", () => {
    const wrapper = mountTimeline([reply("turn-1", 1, 20, "Done.")], { locale: "zh" });
    expect(wrapper.find('[data-test="timeline-meta-worked"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("已工作");
  });

  it("folds a running process by default, shows the live ticker, ticks every second, then removes the ticker on settle", async () => {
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
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(divider.attributes("data-state")).toBe("running");
    expect(divider.get('[data-test="timeline-work-status-dot"]').classes()).toContain("is-running");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.find('[data-test="work-process-ticker"]').exists()).toBe(true);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 10 秒");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 11 秒");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 13 秒");

    // Real time moves past the settle stamp before the settle arrives, so the
    // finished duration is not read as "still in the future".
    vi.setSystemTime(new Date(at(16)));
    await wrapper.setProps({
      events: [...base.slice(0, 2), reply("turn-1", 3, 9, "Partial answer", false), settled("turn-1", 4, 14)],
      activeTurnId: null,
    });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("data-state")).toBe("completed");
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 14 秒");
    expect(clearIntervalSpy).toHaveBeenCalled();
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.find('[data-test="work-process-ticker"]').exists()).toBe(false);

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

  it("keeps the worked chrome left-aligned, quiet, tabular, motion-guarded, and safe at narrow widths", () => {
    const source = readFileSync(`${process.cwd()}/src/thread/ThreadTimeline.vue`, "utf8");
    expect(source).not.toContain(".timeline-work-divider::before");
    expect(source).not.toContain(".timeline-work-divider::after");
    expect(source).toMatch(/\.timeline-work-divider \{[\s\S]*?display: inline-flex;[\s\S]*?width: fit-content;[\s\S]*?max-width: 100%;[\s\S]*?text-align: left;/);
    expect(source).toContain("padding: 0.25rem 0.5rem;");
    expect(source).toContain("border-radius: 0.375rem;");
    expect(source).toContain("background: color-mix(in srgb, var(--fg) 5%, transparent);");
    expect(source).toContain("color: var(--fg);");
    expect(source).not.toMatch(/\.timeline-work-divider[^}]*box-shadow/);
    expect(source).toContain("font-variant-numeric: tabular-nums;");
    expect(source).toContain(".timeline-work-chevron.is-expanded { transform: rotate(180deg); }");
    expect(source).toContain("timeline-work-fold-enter-active");
    expect(source).toContain('name="timeline-work-fold"');
    expect(source).toMatch(/\.timeline-work-process \{[^}]*width: 100%;[^}]*min-width: 0;[^}]*max-width: 100%;/s);
    expect(source).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.timeline-work-chevron \{ transition: none; \}[\s\S]*?\.timeline-work-fold-enter-active/);
    expect(source).toContain("flex-wrap: wrap;");
    expect(source).toContain("min-height: 2.75rem;");
    expect(source).not.toContain("-mx-");
  });

  it("tweens the outer work fold by grid row height and compacts it on mobile", () => {
    const source = readFileSync(`${process.cwd()}/src/thread/ThreadTimeline.vue`, "utf8");
    expect(source).toMatch(/\.timeline-work-process \{[^}]*display: grid;[^}]*grid-template-rows: 1fr;/s);
    expect(source).toContain("grid-template-rows: 0fr");
    expect(source).toMatch(/\.timeline-work-fold-inner \{[^}]*min-height: 0;[^}]*overflow: hidden;/s);
    expect(source).toContain("grid-template-rows var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1))");
    expect(source).toContain(":inert=\"processExpanded(row) ? undefined : true\"");
    expect(source).toMatch(/@media \(max-width: 640px\) \{\s*\.timeline-work-divider \{[^}]*min-height: 2rem;[^}]*padding: 0\.25rem 0\.5rem;\s*\}[^}]*\.timeline-work-process :deep\(\.turn-parts\) \{[^}]*gap: 0\.1875rem;/s);
  });
});

describe("real stream regression", () => {
  /** The exact shape `turns.send` produces today: one lifecycle start, trace
   *  frames carrying workItemId, then a member settle. */
  function realStream(events: ThreadEvent[]): ThreadEvent[] {
    return events;
  }

  it("measures the real turns.send stream end to end and freezes on turn.settled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(30)));
    const events = realStream([
      makeEvent("t1", 1, { kind: "lifecycle", createdAt: at(0), payload: { action: "thread.created" } }),
      makeEvent("t1", 2, { kind: "switch", createdAt: at(0), payload: { target: { agent: "codex", model: "gpt-5.4" } } }),
      makeEvent("t1", 3, { createdAt: at(1), payload: { text: "hi", metadata: { source: "web" } } }),
      makeEvent("t1", 4, { kind: "route", createdAt: at(1), payload: { memberIds: ["member-1"], rounds: 1 } }),
      makeEvent("t1", 5, { kind: "lifecycle", turnId: "turn-1", workItemId: "w-1", createdAt: at(2), payload: { action: "turn.started", attemptId: "a-1" } }),
      trace("turn-1", 6, 4, { type: "prompt.segment", text: "Let me inspect." }, "w-1"),
      trace("turn-1", 7, 8, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success", rawInput: { path: "a.ts" } },
      }, "w-1"),
      reply("turn-1", 8, 12, "Done.", false, "w-1"),
      settled("turn-1", 9, 14, { workItemId: "w-1" }),
      makeEvent("t1", 10, { kind: "lifecycle", createdAt: at(14), payload: { action: "thread.updated" } }),
    ]);
    const wrapper = mountTimeline(events, { activeTurnId: null });

    expect(wrapper.findAll('[data-test="timeline-user-bubble"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-test="timeline-agent-reply"]')).toHaveLength(1);
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = replyRow.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("data-state")).toBe("completed");
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(divider.attributes("aria-label")).toBe("展开工作过程（已工作 12 秒）");
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 12 秒");
    // The answer body stays outside the fold.
    const body = replyRow.get(".timeline-agent-message");
    expect(body.text()).toContain("Done.");
    expect(replyRow.get('[data-test="timeline-work-process"]').text()).toContain("Let me inspect.");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 12 秒");
  });

  it("keeps a group turn's members on their own settle boundaries", async () => {
    const events = realStream([
      started("turn-g", 1, 0, "w-a"),
      started("turn-g", 2, 1, "w-b"),
      trace("turn-g", 3, 3, { type: "prompt.thought", text: "A works" }, "w-a", "member-a"),
      reply("turn-g", 4, 5, "A answer", false, "w-a", "member-a"),
      settled("turn-g", 5, 6, { workItemId: "w-a", turnTerminal: false, status: "running" }),
      trace("turn-g", 6, 7, { type: "prompt.segment", text: "B works" }, "w-b", "member-b"),
      reply("turn-g", 7, 9, "B answer", false, "w-b", "member-b"),
      settled("turn-g", 8, 11, { workItemId: "w-b", turnTerminal: true }),
    ]);
    const wrapper = mountTimeline(events, { kind: "group" });
    const replies = wrapper.findAll('[data-test="timeline-agent-reply"]');
    expect(replies).toHaveLength(2);
    expect(replies[0]!.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 6 秒");
    expect(replies[1]!.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 10 秒");
  });

  it("splits a group turn by workItemId when legacy events carry no memberId", async () => {
    const events = realStream([
      started("turn-g", 1, 0, "w-a"),
      started("turn-g", 2, 1, "w-b"),
      trace("turn-g", 3, 3, { type: "prompt.thought", text: "A thinks" }, "w-a"),
      trace("turn-g", 4, 5, { type: "prompt.segment", text: "A answer" }, "w-a"),
      settled("turn-g", 5, 6, { workItemId: "w-a", turnTerminal: false, status: "running" }),
      trace("turn-g", 6, 7, { type: "prompt.thought", text: "B thinks" }, "w-b"),
      trace("turn-g", 7, 9, { type: "prompt.segment", text: "B answer" }, "w-b"),
      settled("turn-g", 8, 11, { workItemId: "w-b", turnTerminal: true }),
    ]);
    const wrapper = mountTimeline(events, { kind: "group" });
    const replies = wrapper.findAll('[data-test="timeline-agent-reply"]');
    expect(replies).toHaveLength(2);
    expect(replies[0]!.text()).toContain("A answer");
    expect(replies[1]!.text()).toContain("B answer");
    expect(replies[0]!.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 6 秒");
    expect(replies[1]!.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 10 秒");
  });

  it("shows a single worked-time label while a running process row has a divider", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(6)));
    const wrapper = mountTimeline([
      started("turn-g", 1, 0, "w-a"),
      trace("turn-g", 2, 3, { type: "prompt.thought", text: "Thinking" }, "w-a"),
      trace("turn-g", 3, 4, { type: "prompt.segment", text: "Partial answer" }, "w-a"),
    ], { kind: "group", activeTurnId: "turn-g", locale: "zh" });
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    const labels = replyRow.findAll('[data-test="timeline-worked-label"]');
    expect(labels).toHaveLength(1);
    expect(labels[0]!.text()).toBe("已工作 6 秒");
    expect(replyRow.find('[data-test="timeline-worked-live"]').exists()).toBe(false);
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("data-state")).toBe("running");
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("aria-expanded")).toBe("false");
    expect(replyRow.find('[data-test="work-process-ticker"]').exists()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(replyRow.findAll('[data-test="timeline-worked-label"]')).toHaveLength(1);
    expect(replyRow.get('[data-test="timeline-worked-label"]').text()).toBe("已工作 7 秒");
  });
});

describe("interleaved concurrent group stream", () => {
  it("keeps exactly two replies when two members' events interleave", async () => {
    // The real concurrent order a two-member group produces: each member's
    // thought/tool/answer frames arrive interleaved, not in two clean blocks.
    const events = realStreamLike([
      started("turn-g", 1, 0, "w-a"),
      started("turn-g", 2, 1, "w-b"),
      trace("turn-g", 3, 2, { type: "prompt.thought", text: "B thinking" }, "w-b", "member-b"),
      trace("turn-g", 4, 3, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-b1", title: "Read b.ts", kind: "read", status: "success" },
      }, "w-b", "member-b"),
      trace("turn-g", 5, 4, { type: "prompt.thought", text: "A thinking" }, "w-a", "member-a"),
      trace("turn-g", 6, 5, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-a1", title: "Read a.ts", kind: "read", status: "success" },
      }, "w-a", "member-a"),
      trace("turn-g", 7, 6, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-b2", title: "Run b tests", kind: "shell", status: "success" },
      }, "w-b", "member-b"),
      trace("turn-g", 8, 7, { type: "prompt.segment", text: "A final answer" }, "w-a", "member-a"),
      settled("turn-g", 9, 8, { workItemId: "w-a", turnTerminal: false, status: "running" }),
      trace("turn-g", 10, 9, { type: "prompt.segment", text: "B final answer" }, "w-b", "member-b"),
      settled("turn-g", 11, 12, { workItemId: "w-b", turnTerminal: true }),
    ]);
    const wrapper = mountTimeline(events, { kind: "group", locale: "zh" });
    const replies = wrapper.findAll('[data-test="timeline-agent-reply"]');
    expect(replies).toHaveLength(2);

    // Collapsed by default: each row shows only its own answer plus its own
    // duration, and no ghost row carries a duplicated label.
    for (const reply of replies) {
      expect(reply.findAll('[data-test="timeline-worked-label"]')).toHaveLength(1);
      expect(reply.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    }
    // Rows hold the position of their member's first event: B's first frame is
    // seq 3, so B's row comes first and A's follows.
    const bReply = replies[0]!;
    const aReply = replies[1]!;
    const labels = replies.map((reply) => reply.get('[data-test="timeline-worked-label"]').text());
    expect(labels).toEqual(["已工作 11 秒", "已工作 8 秒"]);
    expect(bReply.text()).toContain("B final answer");
    expect(bReply.text()).not.toContain("A final answer");
    expect(aReply.text()).toContain("A final answer");
    expect(aReply.text()).not.toContain("B final answer");

    // Expanded: each member keeps its own thought and tool history.
    for (const reply of replies) await reply.get('[data-test="timeline-work-divider"]').trigger("click");
    const bProcess = bReply.get('[data-test="timeline-work-process"]');
    const aProcess = aReply.get('[data-test="timeline-work-process"]');
    await bProcess.get('[data-test="tool-call-toggle"]').trigger("click");
    await aProcess.get('[data-test="tool-call-toggle"]').trigger("click");
    expect(bProcess.text()).toContain("Read b.ts");
    expect(bProcess.text()).toContain("Run b tests");
    expect(bProcess.text()).not.toContain("A thinking");
    expect(bProcess.text()).not.toContain("Read a.ts");
    expect(aProcess.text()).toContain("Read a.ts");
    expect(aProcess.text()).not.toContain("B thinking");
    expect(aProcess.text()).not.toContain("Run b tests");
    // Each member's thought text lives in its own reasoning body.
    await bProcess.get('[data-test="reasoning-toggle"]').trigger("click");
    await aProcess.get('[data-test="reasoning-toggle"]').trigger("click");
    expect(bProcess.get('[data-test="reasoning-body"]').text()).toBe("B thinking");
    expect(aProcess.get('[data-test="reasoning-body"]').text()).toBe("A thinking");
  });

  /** Identity helper: the interleaved fixture above is already ordered as the
   *  real stream delivers it. */
  function realStreamLike(events: ThreadEvent[]): ThreadEvent[] {
    return events;
  }
});

describe("default work-process fold honesty", () => {
  it("folds a settled trace-only row by default and reveals it on manual expand", async () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 1, { type: "prompt.thought", text: "Inspecting the release" }),
      trace("turn-1", 3, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read CHANGELOG.md", kind: "read", status: "success" },
      }),
      settled("turn-1", 4, 3),
    ]);
    const reply = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = reply.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(reply.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(reply.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    await divider.trigger("click");
    expect(divider.attributes("aria-expanded")).toBe("true");
    expect(reply.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(reply.find('[data-test="reasoning-toggle"]').exists()).toBe(true);
    expect(reply.find('[data-test="tool-call-panel"]').exists()).toBe(true);
  });

  it("folds a settled plan whose last update left a step in progress, with no live chrome", async () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 1, {
        type: "prompt.plan",
        entries: [
          { content: "Stage release", status: "completed" },
          { content: "Ship it", status: "in_progress" },
        ],
      }),
      trace("turn-1", 3, 2, { type: "prompt.segment", text: "Waiting on the final step." }),
      settled("turn-1", 4, 3),
    ]);
    const reply = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = reply.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    // A settle wins over a stale `in_progress` entry: no running state, no dot,
    // no ticker left spinning for a turn that already finished.
    expect(divider.attributes("data-state")).toBe("completed");
    expect(divider.classes()).not.toContain("is-live");
    expect(divider.find('[data-test="timeline-work-status-dot"]').exists()).toBe(false); // UI-029 P0-3: ended rows render no dot slot
    expect(reply.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(reply.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    // The answer still lives outside the fold.
    expect(reply.get('[data-test="timeline-agent-body"]').text()).toContain("Waiting on the final step.");
    await divider.trigger("click");
    expect(reply.get('[data-test="timeline-work-process"]').isVisible()).toBe(true);
    expect(reply.find('[data-test="plan-panel"]').exists()).toBe(true);
  });

  it("drops live chrome for a cancelled turn that still carries a running tool", () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 1, { type: "prompt.thought", text: "Starting" }),
      trace("turn-1", 3, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Run tests", kind: "shell", status: "running" },
      }),
      makeEvent("t1", 4, {
        kind: "lifecycle",
        turnId: "turn-1",
        createdAt: at(3),
        payload: { action: "turn.cancelled", status: "cancelled", turnStatus: "cancelled", turnTerminal: true },
      }),
    // The store may still hold the cancelled turn as the active one for a
    // moment, so the gate must also honour the real cancel frame.
    ], { activeTurnId: "turn-1" });
    const reply = wrapper.get('[data-test="timeline-agent-reply"]');
    const divider = reply.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("aria-expanded")).toBe("false");
    expect(divider.attributes("data-state")).toBe("completed");
    expect(divider.classes()).not.toContain("is-live");
    expect(divider.find('[data-test="timeline-work-status-dot"]').exists()).toBe(false); // UI-029 P0-3: ended rows render no dot slot
    expect(reply.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(reply.find('[data-test="work-process-ticker"]').exists()).toBe(false);
  });

  it("shows no live chrome for an unsettled row whose turn is not the active one", async () => {
    const base = [
      started("turn-1", 1, 0, "w-a"),
      trace("turn-1", 2, 1, { type: "prompt.thought", text: "A thinking" }, "w-a"),
      reply("turn-1", 3, 2, "Done.", false, "w-a"),
    ];
    // A truncated page leaves the turn without a settle, but nothing is running
    // it now: an empty active turn must not resurrect the ticker from history.
    const wrapper = mountTimeline(base, { activeTurnId: null });
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("data-state")).toBe("completed");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.find('[data-test="work-process-ticker"]').exists()).toBe(false);

    // The real settle changes nothing: still folded, still no ticker.
    await wrapper.setProps({ events: [...base, settled("turn-1", 4, 5, { workItemId: "w-a" })] });
    await flushPromises();
    await flushPromises();
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    expect(replyRow.get(".timeline-agent-message").text()).toBe("Done.");
  });

  it("keeps a reloaded history row free of tickers and timers even with stale live steps", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(at(30)));
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 1, {
        type: "prompt.plan",
        entries: [
          { content: "Stage release", status: "completed" },
          { content: "Ship it", status: "in_progress" },
        ],
      }),
      trace("turn-1", 3, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Run tests", kind: "shell", status: "running" },
      }),
      trace("turn-1", 4, 3, { type: "prompt.segment", text: "Waiting on the final step." }),
      settled("turn-1", 5, 4),
    ], { activeTurnId: null });
    await flushPromises();
    const divider = wrapper.get('[data-test="timeline-work-divider"]');
    expect(divider.attributes("data-state")).toBe("completed");
    expect(divider.classes()).not.toContain("is-live");
    expect(divider.find('[data-test="timeline-work-status-dot"]').exists()).toBe(false); // UI-029 P0-3: ended rows render no dot slot
    expect(wrapper.find('[data-test="work-process-ticker"]').exists()).toBe(false);
    // No ticker means no throttle and no live clock: once the one-shot rAF work
    // drains, the timer count must stay flat instead of spinning.
    await vi.advanceTimersByTimeAsync(400);
    const drainedTimers = vi.getTimerCount();
    await vi.advanceTimersByTimeAsync(400);
    expect(vi.getTimerCount()).toBe(drainedTimers);
  });

  it("still collapses a settled row whose answer is readable outside the fold", () => {
    const wrapper = mountTimeline([
      started("turn-1", 1, 0),
      trace("turn-1", 2, 1, { type: "prompt.thought", text: "Thinking" }),
      trace("turn-1", 3, 2, {
        type: "prompt.tool_event",
        event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success" },
      }),
      trace("turn-1", 4, 3, { type: "prompt.segment", text: "Clean answer." }),
      settled("turn-1", 5, 4),
    ]);
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    expect(replyRow.get('[data-test="timeline-work-divider"]').attributes("aria-expanded")).toBe("false");
    expect(replyRow.get('[data-test="timeline-work-process"]').isVisible()).toBe(false);
    expect(replyRow.get('[data-test="timeline-agent-body"]').text()).toContain("Clean answer.");
  });
});
