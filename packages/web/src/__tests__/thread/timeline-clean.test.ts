import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import TranscriptRow from "../../components/TranscriptRow.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { makeEvent } from "./helpers";

beforeEach(() => { setActivePinia(createPinia()); });

function realStream() {
  return [
    makeEvent("t1", 1, { kind: "lifecycle", payload: { action: "thread.created" } }),
    makeEvent("t1", 2, { kind: "switch", payload: { target: { agent: "codex", model: "gpt-5.4" } } }),
    makeEvent("t1", 3, { payload: { text: "hi", metadata: { source: "web" } } }),
    makeEvent("t1", 4, { kind: "route", payload: { memberIds: ["member-1"], rounds: 1 } }),
    makeEvent("t1", 5, { kind: "lifecycle", payload: { action: "turn.started" } }),
    makeEvent("t1", 6, { kind: "trace", turnId: "turn-1", payload: { stream: { type: "prompt.commands" } } }),
    makeEvent("t1", 7, { kind: "trace", turnId: "turn-1", payload: { stream: { type: "prompt.segment", text: "Let me inspect." } } }),
    makeEvent("t1", 8, {
      kind: "trace",
      turnId: "turn-1",
      payload: { stream: { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success", rawInput: { path: "a.ts" } } } },
    }),
    makeEvent("t1", 9, { kind: "trace", turnId: "turn-1", payload: { stream: { type: "prompt.segment", text: "Done." } } }),
    makeEvent("t1", 10, { kind: "trace", turnId: "turn-1", payload: { stream: { type: "prompt.usage", used: 40, size: 100 } } }),
    makeEvent("t1", 11, { kind: "lifecycle", payload: { action: "turn.settled", status: "completed", turnStatus: "completed" } }),
    makeEvent("t1", 12, { kind: "lifecycle", payload: { action: "thread.updated" } }),
  ];
}

describe("clean Thread timeline", () => {
  it("renders the real turns.send stream as one user bubble and one agent reply", () => {
    const wrapper = mount(ThreadTimeline, { props: { events: realStream(), kind: "session", driver: "codex" } });

    expect(wrapper.findAll('[data-test="timeline-user-bubble"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="timeline-user-bubble"]').text()).toBe("hi");
    expect(wrapper.get('[data-test="timeline-user-bubble"]').classes()).toEqual(expect.arrayContaining([
      "rounded-2xl",
      "rounded-br-[4px]",
      "border",
      "border-accent/20",
      "bg-accent-soft",
      "shadow-press",
    ]));

    const replies = wrapper.findAll('[data-test="timeline-agent-reply"]');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text()).toContain("Let me inspect.");
    expect(replies[0]!.text()).toContain("Done.");
    expect(replies[0]!.find('[data-test="agent-icon"]').exists()).toBe(true);
    expect(replies[0]!.find('[data-test="turn-parts"]').exists()).toBe(true);

    expect(wrapper.find('[data-test="thread-event"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="timeline-agent-switch"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-timeline-empty"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-timeline"]').text()).not.toContain("thread.created");
    expect(wrapper.get('[data-test="thread-timeline"]').text()).not.toContain("prompt.commands");
  });

  it("shows a divider only for a switch after dialogue has started", () => {
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [
          makeEvent("t1", 1, { payload: { text: "First answer", role: "assistant" } }),
          makeEvent("t1", 2, { kind: "switch", payload: { target: { agent: "claude", model: "sonnet" } } }),
        ],
        kind: "session",
      },
    });

    expect(wrapper.get('[data-test="timeline-agent-switch"]').text()).toContain("claude");
  });

  it("opens trace from replies with turn ids and keeps own timestamps anchored", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [
          makeEvent("t1", 1, { id: "user-1", turnId: "turn-1", payload: { text: "hi", role: "user" } }),
          makeEvent("t1", 2, { id: "reply-1", turnId: "turn-1", payload: { text: "Done.", role: "assistant" } }),
        ],
        kind: "session",
      },
    });

    const reply = wrapper.get("[data-test='timeline-agent-reply']");
    await reply.get("[data-test='timeline-trace']").trigger("click");
    expect(wrapper.emitted("trace")?.at(-1)).toEqual(["turn-1"]);
    expect(reply.find("[data-test='timeline-trace']").attributes("aria-label")).toBe("Trace");
    expect(reply.find("[data-test='timeline-trace']").attributes("title")).toBe("Trace");
    expect(wrapper.get("[data-test='timeline-user-message']").find("[data-test='timeline-trace']").exists()).toBe(false);
    expect(wrapper.get("[data-test='timeline-user-message']").get(".timeline-meta").classes()).toContain("flex-row-reverse");
  });

  it("omits trace on replies without a turn id", () => {
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [makeEvent("t1", 1, { payload: { text: "Done.", role: "assistant" } })],
        kind: "session",
      },
    });
    expect(wrapper.find("[data-test='timeline-trace']").exists()).toBe(false);
  });

  it("lets named non-session speakers open their run", async () => {
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [makeEvent("t1", 1, { turnId: "turn-1", payload: { text: "Done.", role: "assistant", speaker: "Reviewer" } })],
        kind: "group",
      },
    });
    const row = wrapper.findComponent(TranscriptRow);
    expect(row.props("speakerClickable")).toBe(true);
    await row.get("[data-test='transcript-speaker']").trigger("click");
    expect(wrapper.emitted("trace")?.at(-1)).toEqual(["turn-1"]);
  });

  it("shows a failed turn as a concise alert instead of a debug payload", () => {
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [
          makeEvent("t1", 1, { kind: "lifecycle", payload: { action: "turn.started" } }),
          makeEvent("t1", 2, { kind: "lifecycle", payload: { action: "turn.failed", reason: "compiler exploded", turnStatus: "failed" } }),
        ],
        kind: "session",
      },
    });

    const alert = wrapper.get('[data-test="thread-event-failed"]');
    expect(alert.attributes("role")).toBe("alert");
    expect(alert.text()).toContain("compiler exploded");
    expect(wrapper.find('[data-test="thread-event"]').exists()).toBe(false);
  });
});
