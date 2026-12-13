import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises } from "@vue/test-utils";
import { nextTick } from "vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import {
  computeDayDividers,
  formatDayDividerLabel,
  formatFullTimestamp,
  localDayKey,
} from "../../lib/timeline-dates";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";

beforeEach(() => { setActivePinia(createPinia()); });

const originalClipboard = navigator.clipboard;
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
afterEach(() => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: originalClipboard });
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  document.body.innerHTML = "";
});

async function flush() {
  await flushPromises();
  await nextTick();
}

/** Local noon on the given calendar day (DST-safe fixture base). */
function at(year: number, month: number, day: number, hour = 12): Date {
  return new Date(year, month - 1, day, hour, 0, 0);
}
function iso(date: Date): string { return date.toISOString(); }

const NOW = at(2026, 12, 14, 10);

describe("localDayKey", () => {
  it("formats the local calendar day", () => {
    expect(localDayKey(iso(at(2026, 12, 12, 23)))).toBe("2026-12-12");
    expect(localDayKey(iso(at(2026, 1, 5)))).toBe("2026-01-05");
    expect(localDayKey(at(2026, 12, 12).getTime())).toBe("2026-12-12");
  });

  it("returns null for missing or invalid input", () => {
    expect(localDayKey(undefined)).toBeNull();
    expect(localDayKey("not-a-date")).toBeNull();
    expect(localDayKey(Number.NaN)).toBeNull();
  });
});

describe("formatDayDividerLabel", () => {
  it("names today and yesterday in both locales", () => {
    expect(formatDayDividerLabel("2026-12-14", "zh", NOW)).toBe("今天");
    expect(formatDayDividerLabel("2026-12-14", "en", NOW)).toBe("Today");
    expect(formatDayDividerLabel("2026-12-13", "zh", NOW)).toBe("昨天");
    expect(formatDayDividerLabel("2026-12-13", "en", NOW)).toBe("Yesterday");
  });

  it("uses month-day for same-year dates and includes the year across years", () => {
    expect(formatDayDividerLabel("2026-12-12", "zh", NOW)).toBe("12月12日");
    expect(formatDayDividerLabel("2026-12-12", "en", NOW)).toBe("Dec 12");
    expect(formatDayDividerLabel("2025-11-03", "zh", NOW)).toBe("2025年11月3日");
    expect(formatDayDividerLabel("2025-11-03", "en", NOW)).toBe("Nov 3, 2025");
  });

  it("classifies midnight boundaries by calendar day, not elapsed hours", () => {
    // 23:59 yesterday vs 00:01 today are two minutes apart but two days.
    expect(formatDayDividerLabel(localDayKey(iso(new Date(2026, 11, 13, 23, 59)))!, "en", NOW)).toBe("Yesterday");
    expect(formatDayDividerLabel(localDayKey(iso(new Date(2026, 11, 14, 0, 1)))!, "en", NOW)).toBe("Today");
    // A 25-hour DST fall-back day still differs by exactly one calendar day.
    const dstNow = new Date(2026, 10, 2, 0, 30); // Nov 2 local
    expect(formatDayDividerLabel("2026-11-01", "en", dstNow)).toBe("Yesterday");
    expect(formatDayDividerLabel("2026-11-02", "en", dstNow)).toBe("Today");
  });

  it("returns an empty string (never throws) for malformed day keys", () => {
    for (const bad of ["garbage", "", "2026-02-31", "2026-13-01", "26-12-12", "2026/12/12"]) {
      expect(() => formatDayDividerLabel(bad, "en", NOW)).not.toThrow();
      expect(formatDayDividerLabel(bad, "en", NOW)).toBe("");
      expect(formatDayDividerLabel(bad, "zh", NOW)).toBe("");
    }
  });
});

describe("formatFullTimestamp", () => {
  it("renders a full local timestamp with seconds", () => {
    const text = formatFullTimestamp(iso(new Date(2026, 11, 12, 5, 40, 7)), "zh")!;
    expect(text).toContain("2026");
    expect(text).toContain("05:40:07");
    const en = formatFullTimestamp(iso(new Date(2026, 11, 12, 5, 40, 7)), "en")!;
    expect(en).toContain("Dec 12, 2026");
    expect(en).toContain("05:40:07");
  });

  it("returns undefined for invalid input", () => {
    expect(formatFullTimestamp(undefined, "en")).toBeUndefined();
    expect(formatFullTimestamp("nope", "zh")).toBeUndefined();
  });
});

describe("computeDayDividers placement rule", () => {
  const item = (date: Date) => ({ createdAt: iso(date) });

  it("returns an empty map when the whole session is today", () => {
    const items = [item(at(2026, 12, 14, 8)), item(at(2026, 12, 14, 9))];
    expect(computeDayDividers(items, "zh", NOW).size).toBe(0);
    expect(computeDayDividers(items, "en", NOW).size).toBe(0);
  });

  it("shows a first divider when a single-day session is not today", () => {
    const yesterday = computeDayDividers([item(at(2026, 12, 13, 9)), item(at(2026, 12, 13, 10))], "zh", NOW);
    expect([...yesterday.entries()]).toEqual([[0, "昨天"]]);
    const lastWeek = computeDayDividers([item(at(2026, 12, 7, 9))], "en", NOW);
    expect([...lastWeek.entries()]).toEqual([[0, "Dec 7"]]);
  });

  it("shows first-day plus transition dividers across two days", () => {
    const items = [item(at(2026, 12, 13, 23)), item(at(2026, 12, 14, 0)), item(at(2026, 12, 14, 9))];
    expect([...computeDayDividers(items, "zh", NOW).entries()]).toEqual([[0, "昨天"], [1, "今天"]]);
    expect([...computeDayDividers(items, "en", NOW).entries()]).toEqual([[0, "Yesterday"], [1, "Today"]]);
  });

  it("never duplicates dividers around undated rows", () => {
    const items = [
      item(at(2026, 12, 13, 9)),
      { createdAt: "not-a-date" },
      {},
      item(at(2026, 12, 13, 10)),
      item(at(2026, 12, 14, 8)),
    ];
    expect([...computeDayDividers(items, "en", NOW).entries()]).toEqual([[0, "Yesterday"], [4, "Today"]]);
    // Undated leading rows do not consume the first-divider slot.
    const leading = computeDayDividers([{ createdAt: "bad" }, item(at(2026, 12, 13, 9))], "en", NOW);
    expect([...leading.entries()]).toEqual([[1, "Yesterday"]]);
  });

  it("returns an empty map when no row has a valid date", () => {
    expect(computeDayDividers([{ createdAt: "bad" }, {}], "en", NOW).size).toBe(0);
    expect(computeDayDividers([], "en", NOW).size).toBe(0);
  });
});

function assistantEvent(seq: number, createdAt: string, text: string): ThreadEvent {
  return {
    id: `event-t1-${seq}`, threadId: "t1", kind: "trace", seq,
    turnId: `turn-${seq}`, createdAt,
    payload: { stream: { type: "prompt.segment", text } },
  } as ThreadEvent;
}

function userEvent(seq: number, createdAt: string, text: string): ThreadEvent {
  return {
    id: `event-t1-${seq}`, threadId: "t1", kind: "message", seq,
    turnId: `turn-${seq}`, createdAt,
    payload: { text, role: "user" },
  } as ThreadEvent;
}

function mountTimelineEvents(events: ThreadEvent[], locale = "en") {
  return mount(ThreadTimeline, {
    attachTo: document.body,
    props: { events, kind: "session", driver: "codex", locale },
  });
}

describe("ThreadTimeline day dividers", () => {
  it("renders no divider for an all-today session", async () => {
    const wrapper = mountTimelineEvents([
      userEvent(1, iso(new Date()), "morning question"),
      assistantEvent(2, iso(new Date()), "morning reply"),
    ]);
    await flush();
    expect(wrapper.find('[data-test="timeline-day-divider"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("renders yesterday and today dividers at the right rows without breaking find", async () => {
    const now = new Date();
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 30);
    const today = new Date(now);
    const wrapper = mountTimelineEvents([
      userEvent(1, iso(yesterday), "old question about release"),
      assistantEvent(2, iso(yesterday), "old reply about release"),
      userEvent(3, iso(today), "fresh question"),
      assistantEvent(4, iso(today), "fresh reply"),
    ], "zh");
    await flush();
    const dividers = wrapper.findAll('[data-test="timeline-day-divider"]');
    const labels = dividers.map((d) => d.text());
    expect(labels).toEqual(["昨天", "今天"]);
    // Each divider sits inside the <li> of the row it introduces.
    const listItems = wrapper.findAll(".thread-timeline-list > li");
    expect(listItems).toHaveLength(4);
    expect(listItems[0]!.find('[data-test="timeline-day-divider"]').exists()).toBe(true);
    expect(listItems[1]!.find('[data-test="timeline-day-divider"]').exists()).toBe(false);
    expect(listItems[2]!.find('[data-test="timeline-day-divider"]').exists()).toBe(true);
    // Find still matches by row index (dividers insert no rows).
    const findInput = wrapper.find('[data-test="find-input"]');
    if (findInput.exists()) {
      await findInput.setValue("release");
      await flush();
      const active = wrapper.find('[data-find-active="true"]');
      expect(active.exists()).toBe(true);
      expect(active.text()).toContain("old question about release");
    }
    wrapper.unmount();
  });

  it("gives the meta time a full timestamp title", async () => {
    const wrapper = mountTimelineEvents([
      assistantEvent(1, iso(new Date(2026, 11, 12, 5, 40, 7)), "timed reply"),
    ]);
    await flush();
    const time = wrapper.get('[data-test="timeline-meta-time"]');
    const title = time.attributes("title") ?? "";
    expect(title).toContain("2026");
    expect(title).toContain("05:40:07");
    wrapper.unmount();
  });
});

// The meta Copy button's click is captured at the TranscriptRow root,
// which performs the copy with its own async-clipboard → textarea
// fallback and owns the feedback state (`data-copy-state` on the row).
// These tests pin that row-level contract, which is what makes Copy work
// on insecure LAN HTTP contexts where navigator.clipboard is absent.
describe("ThreadTimeline copy fallback (row-level)", () => {
  function mountCopyable() {
    return mountTimelineEvents([assistantEvent(1, iso(new Date()), "copyable reply text")]);
  }

  it("falls back to execCommand when the async clipboard is unavailable and cleans up", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    let areaValue: string | null = null;
    Object.defineProperty(document, "execCommand", {
      configurable: true, writable: true,
      value: (command: string) => {
        if (command !== "copy") return false;
        areaValue = [...document.querySelectorAll("textarea")]
          .map((el) => (el as HTMLTextAreaElement).value)
          .find((value) => value === "copyable reply text") ?? null;
        return true;
      },
    });
    const wrapper = mountCopyable();
    await flush();
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flush();
    expect(areaValue).toBe("copyable reply text");
    expect(wrapper.find('[data-copy-state="copied"]').exists()).toBe(true);
    expect(document.querySelectorAll("textarea")).toHaveLength(0);
    wrapper.unmount();
  });

  it("shows the honest failed state when both clipboard paths fail", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Object.defineProperty(document, "execCommand", { configurable: true, writable: true, value: () => false });
    const wrapper = mountCopyable();
    await flush();
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flush();
    expect(wrapper.find('[data-copy-state="failed"]').exists()).toBe(true);
    expect(wrapper.find('[data-copy-state="copied"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("still prefers the async clipboard when it resolves", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { written.push(text); } },
    });
    const execSpy = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, writable: true, value: execSpy });
    const wrapper = mountCopyable();
    await flush();
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flush();
    expect(written).toEqual(["copyable reply text"]);
    expect(execSpy).not.toHaveBeenCalled();
    expect(wrapper.find('[data-copy-state="copied"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
