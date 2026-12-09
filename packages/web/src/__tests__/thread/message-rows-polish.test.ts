import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { h } from "vue";
import { createPinia, setActivePinia } from "pinia";
import TranscriptRow from "../../components/TranscriptRow.vue";
import LiveTurnRow from "../../components/LiveTurnRow.vue";
import TurnParts from "../../components/TurnParts.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { i18n } from "../../i18n";
import type { TurnPartView } from "../../lib/turn-parts";
import { makeEvent } from "./helpers";
import transcriptSource from "../../components/TranscriptRow.vue?raw";
import liveSource from "../../components/LiveTurnRow.vue?raw";
import turnPartsSource from "../../components/TurnParts.vue?raw";

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");

beforeEach(() => { setActivePinia(createPinia()); });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  i18n.global.locale.value = "en";
});

function stubClipboard(writeText = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  return writeText;
}

function stubExecCommand(copied: boolean) {
  const exec = vi.fn(() => copied);
  Object.defineProperty(document, "execCommand", { configurable: true, value: exec });
  return exec;
}

function directRow(props: Record<string, unknown> = {}) {
  return mount(TranscriptRow, {
    props: { copyText: "Visible message", ...props },
    slots: {
      default: () => h("div", { class: "timeline-user-bubble" }, [h("p", "Visible message")]),
      meta: () => h("div", { class: "timeline-meta" }, [
        h("button", { "data-test": "timeline-copy" }, "Copy"),
      ]),
    },
  });
}

function timeline(events = [
  makeEvent("t1", 1, { payload: { text: "Hello from user", role: "user" } }),
  makeEvent("t1", 2, { turnId: "turn-1", payload: { text: "Reply text", role: "assistant" } }),
]) {
  return mount(ThreadTimeline, { props: { events, kind: "session" } });
}

describe("TranscriptRow copy polish", () => {
  it("copies the visible message with the async clipboard and shows Copied", async () => {
    const writeText = stubClipboard();
    const wrapper = directRow();
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).toContain("Visible message");
    expect(wrapper.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copied");
  });

  it("falls back to execCommand when the clipboard rejects", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    const exec = stubExecCommand(true);
    const wrapper = directRow();
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(exec).toHaveBeenCalledOnce();
    expect(document.querySelector("textarea")).toBeNull();
    expect(wrapper.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copied");
  });

  it("reports Copy failed when neither clipboard path works", async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    stubExecCommand(false);
    const wrapper = directRow();
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copy failed");
    expect(wrapper.get('[data-test="transcript-copy-feedback"]').classes()).toContain("is-error");
  });

  it("localizes feedback and clears the timer on unmount", async () => {
    vi.useFakeTimers();
    const writeText = stubClipboard();
    const wrapper = directRow({ locale: "zh" });
    await wrapper.get('[data-test="timeline-copy"]').trigger("click");
    await vi.advanceTimersByTimeAsync(0);

    expect(writeText).toHaveBeenCalledOnce();
    expect(wrapper.get('[data-test="transcript-copy-feedback"]').text()).toBe("已复制");
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    wrapper.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the user row copy action on touch and copies its bubble text", async () => {
    const writeText = stubClipboard();
    const wrapper = timeline([
      makeEvent("t1", 1, { payload: { text: "Hello from user", role: "user" } }),
      makeEvent("t1", 2, { turnId: "turn-1", payload: { text: "Reply text", role: "assistant" } }),
    ]);
    const userRow = wrapper.get('[data-test="timeline-user-message"]');
    await userRow.get('[data-test="transcript-copy"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).toContain("Hello from user");
    expect(userRow.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copied");
    expect(userRow.find('[data-test="timeline-copy"]').exists()).toBe(false);
  });

  it("copies an assistant row through the existing timeline action", async () => {
    const writeText = stubClipboard();
    const wrapper = timeline([
      makeEvent("t1", 1, { payload: { text: "Hello from user", role: "user" } }),
      makeEvent("t1", 2, { turnId: "turn-1", payload: { text: "Reply text", role: "assistant" } }),
    ]);
    const reply = wrapper.get('[data-test="timeline-agent-reply"]');
    await reply.get('[data-test="timeline-copy"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText.mock.calls[0]?.[0]).toContain("Reply text");
    expect(reply.get('[data-test="transcript-copy-feedback"]').text()).toBe("Copied");
  });

  it("preserves the row identity and every existing meta action", () => {
    const wrapper = timeline();
    expect(wrapper.find('[data-test="timeline-agent-reply"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-user-message"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-meta"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-meta-time"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-trace"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-fork"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="timeline-copy"]').exists()).toBe(true);
  });
});

describe("TranscriptRow identity rhythm", () => {
  it("derives a compact role from the driver and never repeats the speaker name", () => {
    const wrapper = mount(TranscriptRow, { props: { speaker: "Reviewer", driver: "codex" } });
    expect(wrapper.get(".transcript-speaker-name").text()).toBe("Reviewer");
    expect(wrapper.get('[data-test="transcript-speaker-role"]').text()).toBe("Codex");

    const direct = mount(TranscriptRow, { props: { speaker: "codex", driver: "codex" } });
    expect(direct.find('[data-test="transcript-speaker-role"]').exists()).toBe(false);
  });

  it("shows an explicit role ahead of the driver fallback", () => {
    const wrapper = mount(TranscriptRow, { props: { speaker: "Reviewer", speakerRole: "Auditor", driver: "codex" } });
    expect(wrapper.get('[data-test="transcript-speaker-role"]').text()).toBe("Auditor");
  });
});

describe("LiveTurnRow phases", () => {
  it("shows a thinking phase and elapsed time in Chinese", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));
    const wrapper = mount(LiveTurnRow, {
      props: { status: "thinking", locale: "zh", startedAt: "2026-12-04T00:00:05.000Z" },
    });
    expect(wrapper.get('[data-test="live-turn-row"]').attributes("data-status")).toBe("thinking");
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toContain("思考中");
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toContain("5s");
    expect(wrapper.get('[data-test="live-turn-row"]').attributes("aria-label")).toContain("思考中");
    expect(wrapper.find(".live-turn-pulse").exists()).toBe(true);
  });

  it("renders the waiting, interrupted, failed and completed capsules without breathing", () => {
    const waiting = mount(LiveTurnRow, { props: { status: "waiting", locale: "zh" } });
    expect(waiting.get('[data-test="live-turn-row"]').text()).toContain("等待审批");

    for (const [status, label] of [["interrupted", "已中断"], ["failed", "失败"], ["completed", "已完成"]] as const) {
      const wrapper = mount(LiveTurnRow, { props: { status, locale: "zh" } });
      expect(wrapper.get('[data-test="live-turn-row"]').attributes("data-status")).toBe(status);
      expect(wrapper.get('[data-test="live-turn-row"]').text()).toContain(label);
      expect(wrapper.find(".live-turn-pulse").exists()).toBe(false);
    }
  });

  it("keeps the compact legacy pill when no phase is supplied", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:10.000Z"));
    const wrapper = mount(LiveTurnRow, { props: { label: "Running", startedAt: "2026-12-04T00:00:05.000Z" } });
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toBe("5s");
    expect(wrapper.get('[data-test="live-turn-row"]').attributes("data-status")).toBe("running");
  });

  it("keeps a named speaker beside the live phase without widening the pill", () => {
    const wrapper = mount(LiveTurnRow, { props: { status: "thinking", speaker: "Reviewer", locale: "en" } });
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toContain("Reviewer");
    expect(wrapper.get('[data-test="live-turn-row"]').text()).toContain("Thinking");
  });
});

describe("TurnParts rhythm", () => {
  it("drops whitespace-only and empty parts without leaving gaps", () => {
    const parts: TurnPartView[] = [
      { key: "blank", type: "markdown", text: "   \n ", streaming: false },
      { key: "thought", type: "reasoning", text: "", streaming: false },
      { key: "plan", type: "plan", entries: [] },
      {
        key: "empty-agent",
        type: "agent-message",
        message: { id: "agent-1", direction: "sent", peer: { handle: "peer" }, text: "   " },
      },
      { key: "tool", type: "tool", step: { toolCallId: "tool-1", title: "Read", kind: "read", status: "success" } },
      { key: "visible", type: "markdown", text: "Visible text", streaming: false },
    ];
    const wrapper = mount(TurnParts, { props: { parts } });

    expect(wrapper.findAll('[data-part="text"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-part="tools"]')).toHaveLength(1);
    expect(wrapper.findAll(".turn-part")).toHaveLength(2);
    expect(wrapper.find('[data-test="turn-unknown"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="plan-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="agent-message-card"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="turn-narrative"]').text()).toBe("Visible text");
  });

  it("omits the whole column when every part is empty", () => {
    const wrapper = mount(TurnParts, { props: { parts: [{ key: "blank", type: "markdown", text: " ", streaming: false }] } });
    expect(wrapper.find('[data-test="turn-parts"]').exists()).toBe(false);
  });
});

describe("message row polish contracts", () => {
  it("keeps 390px wrapping, touch targets and reduced-motion guards in the scoped CSS", () => {
    expect(transcriptSource).toContain("overflow-wrap: anywhere");
    expect(transcriptSource).toContain("word-break: break-word");
    expect(transcriptSource).toContain("max-width: 100%");
    expect(transcriptSource).toContain("@media (pointer: coarse), (max-width: 1023px)");
    expect(transcriptSource).toContain("width: 2.75rem");
    expect(transcriptSource).toContain("@media (prefers-reduced-motion: reduce)");
    expect(transcriptSource).toContain("onBeforeUnmount");
    expect(transcriptSource).toContain("execCommand");
    expect(transcriptSource).toContain('data-test="transcript-copy-feedback"');
    expect(liveSource).toContain("prefers-reduced-motion");
    expect(liveSource).toContain("live-turn-breathe");
    expect(liveSource).toContain("max-width: 100%");
    expect(turnPartsSource).toContain("gap: 0.625rem");
    expect(turnPartsSource).toContain("min-width: 0");
  });
});
