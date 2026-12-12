import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine } from "../../thread/store";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { fakeClient, makeEvent, makeInteraction, makeThread } from "./helpers";

// Marker text that must never reach the closed-question row: it is the
// question body (only the answered payload carries it), the answer itself,
// and device/answerer identity (the event carries neither).
const PROMPT = "Which secret branch should we ship?";
const ANSWER = "secret-answer-from-A";

function interactionPayload(status: string, extra: Record<string, unknown> = {}) {
  return {
    id: "int-52",
    instanceId: "i1",
    threadId: "t1",
    turnId: "turn-1",
    kind: "question",
    status,
    prompt: PROMPT,
    ...(status === "answered" ? { answer: ANSWER } : {}),
    createdAt: "2026-12-04T00:00:00.000Z",
    ...extra,
  };
}

function interactionEvent(seq: number, status: string, extra: Record<string, unknown> = {}): ThreadEvent {
  return makeEvent("t1", seq, {
    id: `event-int-${seq}`,
    kind: "interaction",
    turnId: "turn-1",
    payload: interactionPayload(status, extra),
  });
}

/** The shape `interactions.respond` persists after the reader dismisses a
 *  question card: a question accepts any answer, so the kernel records the
 *  gesture as `status: "answered"` plus the structured `{action:"cancel"}`. */
function dismissedEvent(seq: number): ThreadEvent {
  return makeEvent("t1", seq, {
    id: `event-int-${seq}`,
    kind: "interaction",
    turnId: "turn-1",
    payload: { ...interactionPayload("answered"), answer: { action: "cancel" } },
  });
}

/** Same record shape for the card's own 「拒绝」 button (`declineInteraction`):
 *  `status: "answered"` plus the structured `{action:"decline"}`. */
function declinedEvent(seq: number): ThreadEvent {
  return makeEvent("t1", seq, {
    id: `event-int-${seq}`,
    kind: "interaction",
    turnId: "turn-1",
    payload: { ...interactionPayload("answered"), answer: { action: "decline" } },
  });
}

function baseEvents(): ThreadEvent[] {
  return [
    makeEvent("t1", 1, { id: "user-1", payload: { text: "please ship it", role: "user" } }),
    makeEvent("t1", 2, { id: "reply-1", turnId: "turn-1", payload: { text: "Sure, one decision first.", role: "assistant" } }),
  ];
}

const ANSWERED = '[data-test="thread-interaction-answered"]';
const CANCELLED = '[data-test="thread-interaction-cancelled"]';
const DECLINED = '[data-test="thread-interaction-declined"]';

beforeEach(() => { setActivePinia(createPinia()); });

function mountTimeline(events: ThreadEvent[], locale = "en", settledInteractionId?: string) {
  return mount(ThreadTimeline, {
    props: {
      events,
      kind: "session",
      driver: "codex",
      locale,
      ...(settledInteractionId === undefined ? {} : { settledInteractionId }),
    },
  });
}

function markerCount(wrapper: VueWrapper) {
  return wrapper.findAll(ANSWERED).length + wrapper.findAll(CANCELLED).length + wrapper.findAll(DECLINED).length;
}

describe("closed question feedback row", () => {
  it("renders exactly one fact-neutral row for a persisted answered question and leaks nothing", () => {
    const wrapper = mountTimeline([...baseEvents(), interactionEvent(3, "answered")]);
    const rows = wrapper.findAll(ANSWERED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toBe("Question answered");
    const text = wrapper.text();
    expect(text).not.toContain(PROMPT);
    expect(text).not.toContain(ANSWER);
    expect(text).not.toContain("another client");
    expect(wrapper.findAll(CANCELLED)).toHaveLength(0);
    wrapper.unmount();
  });

  it("localises the row through threadText", () => {
    expect(mountTimeline([...baseEvents(), interactionEvent(3, "answered")], "zh").get(ANSWERED).text()).toBe("问题已回答");
    expect(mountTimeline([...baseEvents(), interactionEvent(3, "cancelled")], "zh").get(CANCELLED).text()).toBe("问题已取消");
    expect(mountTimeline([...baseEvents(), declinedEvent(3)], "zh").get(DECLINED).text()).toBe("问题已拒绝");
  });

  it("renders no row for a question that is still open", () => {
    const wrapper = mountTimeline([...baseEvents(), interactionEvent(3, "open")]);
    expect(markerCount(wrapper)).toBe(0);
    wrapper.unmount();
  });

  it("renders exactly one cancelled row for a question the runtime withdrew", () => {
    const wrapper = mountTimeline([...baseEvents(), interactionEvent(3, "cancelled")]);
    const rows = wrapper.findAll(CANCELLED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toBe("Question cancelled");
    expect(wrapper.text()).not.toContain(PROMPT);
    expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
    wrapper.unmount();
  });

  it("reads the structured dismissal answer as cancelled, not as an answer", () => {
    const wrapper = mountTimeline([...baseEvents(), dismissedEvent(3)]);
    const rows = wrapper.findAll(CANCELLED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toBe("Question cancelled");
    expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
    const html = wrapper.get(CANCELLED).html();
    expect(html).not.toContain(PROMPT);
    // The structured gesture is read, never echoed: no raw payload text and no
    // answer field reach the row.
    expect(html).not.toContain('"cancel"');
    expect(html).not.toContain("answer");
    expect(wrapper.text().replace("Question cancelled", "")).not.toContain("cancel");
    wrapper.unmount();
  });

  it("reads the structured refusal as declined, not as an answer", () => {
    const wrapper = mountTimeline([...baseEvents(), declinedEvent(3)]);
    const rows = wrapper.findAll(DECLINED);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toBe("Question declined");
    expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
    expect(wrapper.findAll(CANCELLED)).toHaveLength(0);
    const html = rows[0]!.html();
    expect(html).not.toContain(PROMPT);
    expect(html).not.toContain('"decline"');
    expect(html).not.toContain("answer");
    wrapper.unmount();
  });

  it("keeps a real answer as answered however it is shaped", () => {
    // Text that reads like a gesture is still a typed answer; every shape the
    // row does not recognise is a real answer, never a closure by gesture.
    for (const answer of ["cancel", "decline", "please decline", { action: "CANCEL" }, { action: "DECLINE" }, { action: "refuse" }, { decline: true }, { outcome: "reject_once" }, [1, 2], 42, true, null]) {
      const wrapper = mountTimeline([
        ...baseEvents(),
        makeEvent("t1", 3, {
          id: "event-int-3",
          kind: "interaction",
          turnId: "turn-1",
          payload: { ...interactionPayload("answered"), answer } as never,
        }),
      ]);
      expect(wrapper.findAll(ANSWERED)).toHaveLength(1);
      expect(wrapper.findAll(CANCELLED)).toHaveLength(0);
      expect(wrapper.findAll(DECLINED)).toHaveLength(0);
      wrapper.unmount();
    }
  });

  it("renders nothing for a settled record that carries no usable interaction id", () => {
    // An incomplete record is not evidence: without its id the row cannot be
    // matched to a receipt and must not be shown at all.
    for (const payload of [
      { ...interactionPayload("answered"), id: undefined },
      { ...interactionPayload("answered"), id: "" },
      { ...interactionPayload("cancelled"), id: "" },
      { ...dismissedEvent(3).payload as Record<string, unknown>, id: "" },
      { ...declinedEvent(3).payload as Record<string, unknown>, id: "" },
    ]) {
      const wrapper = mountTimeline([
        ...baseEvents(),
        makeEvent("t1", 3, { id: "event-int-3", kind: "interaction", turnId: "turn-1", payload: payload as never }),
      ]);
      expect(markerCount(wrapper)).toBe(0);
      wrapper.unmount();
    }
  });

  it("renders no row for expired questions or for permissions and approvals", () => {
    for (const [kind, status] of [
      ["question", "expired"],
      ["permission", "answered"],
      ["permission", "cancelled"],
      ["approval", "answered"],
    ] as const) {
      const wrapper = mountTimeline([...baseEvents(), interactionEvent(3, status, { kind })]);
      expect(markerCount(wrapper)).toBe(0);
      wrapper.unmount();
    }
  });

  it("shows each closed question once at its own position in the timeline", () => {
    // open -> answered is the shape a refresh/reconnect load presents: the
    // timeline still carries both events, but only the settled one may
    // produce feedback, and only once.
    const wrapper = mountTimeline([
      ...baseEvents(),
      interactionEvent(3, "open"),
      interactionEvent(4, "answered"),
      makeEvent("t1", 5, { id: "reply-2", turnId: "turn-1", payload: { text: "Shipping main.", role: "assistant" } }),
    ]);
    const rows = wrapper.get(ANSWERED);
    expect(wrapper.findAll(ANSWERED)).toHaveLength(1);
    const items = wrapper.findAll("li");
    const rowItem = items.findIndex((item) => item.element.contains(rows.element));
    const replyItem = items.findIndex((item) => item.text().includes("Shipping main."));
    expect(rowItem).toBeGreaterThanOrEqual(0);
    expect(replyItem).toBe(rowItem + 1);
    wrapper.unmount();
  });

  it("carries only the interaction id and never the question body or the answer", () => {
    const wrapper = mountTimeline([...baseEvents(), interactionEvent(3, "answered")]);
    const row = wrapper.get(ANSWERED);
    expect(row.attributes("data-interaction-id")).toBe("int-52");
    expect(row.text()).toBe("Question answered");
    expect(row.html()).not.toContain(PROMPT);
    expect(row.html()).not.toContain(ANSWER);
    wrapper.unmount();
  });

  it("stands down for the one id this pane already receipts, and only that id", () => {
    const events = [
      ...baseEvents(),
      interactionEvent(3, "answered"),
      { ...dismissedEvent(4), payload: { ...dismissedEvent(4).payload as Record<string, unknown>, id: "int-other" } },
    ];
    // The id this pane receipts disappears; the other closure still shows, and
    // it keeps its own wording.
    const wrapper = mountTimeline(events, "en", "int-52");
    expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
    const cancelled = wrapper.findAll(CANCELLED);
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.attributes("data-interaction-id")).toBe("int-other");
    wrapper.unmount();
    // Without a receipt id nothing stands down.
    const unfiltered = mountTimeline(events);
    expect(unfiltered.findAll(ANSWERED)).toHaveLength(1);
    expect(unfiltered.findAll(CANCELLED)).toHaveLength(1);
    unfiltered.unmount();
  });

  it("is not claimed by an extension slot or a plugin card", () => {
    const wrapper = mountTimeline([...baseEvents(), interactionEvent(3, "answered")]);
    const row = wrapper.get(ANSWERED);
    expect(row.find('[data-slot]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="plugin-timeline-card"]')).toHaveLength(0);
    wrapper.unmount();
  });
});

describe("closed question feedback row across clients", () => {
  beforeEach(() => { document.body.innerHTML = ""; });
  afterEach(() => { document.body.innerHTML = ""; });

  function mountPane(answered: ReturnType<typeof makeInteraction>, open: ReturnType<typeof makeInteraction>) {
    const calls: Array<Record<string, unknown>> = [];
    const fake = fakeClient({
      "interactions.respond": (input) => {
        calls.push(input as Record<string, unknown>);
        return { interaction: answered };
      },
      "interactions.list": () => ({ interactions: [answered] }),
    });
    const store = createThreadEngine(fake.client);
    const scope = { instanceId: "i1", threadId: "t1" };
    const pane = store.ensurePane(scope);
    pane.thread = makeThread({ id: "t1" });
    pane.events = baseEvents();
    pane.interactions = [open];
    pane.timelineLoaded = true;
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, locale: "en", autoLoad: false },
    });
    return { wrapper, fake, pane, calls, answered };
  }

  it("shows a cancelled row for another client's dismissal, and one receipt for this client's own", async () => {
    const open = makeInteraction("t1", { id: "int-52", kind: "question", status: "open", prompt: PROMPT });
    const answered = makeInteraction("t1", { id: "int-52", kind: "question", status: "answered", prompt: PROMPT, answer: { action: "cancel" } });
    const { wrapper, fake, pane, calls } = mountPane(answered, open);
    try {
      await flushPromises();
      expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(true);

      // The exact frames the kernel publishes when ANOTHER end dismisses the
      // card: a settled interaction event on the thread, then the update.
      fake.emit({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 3, event: dismissedEvent(3) });
      fake.emit({ type: "interaction.updated", interaction: answered });
      await flushPromises();

      expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(false);
      expect(wrapper.findAll(CANCELLED)).toHaveLength(1);
      expect(wrapper.get(CANCELLED).text()).toBe("Question cancelled");
      expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
      expect(wrapper.text().replace("Question cancelled", "")).not.toContain("cancel");
      expect(calls).toHaveLength(0);

      // Refresh: the same settled record reloaded from the persisted timeline
      // reproduces the cancelled row without any card in play.
      pane.events = [...baseEvents(), dismissedEvent(3)];
      pane.interactions = [answered];
      await flushPromises();
      expect(wrapper.findAll(CANCELLED)).toHaveLength(1);
      expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
      expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(false);

      // This client dismisses its own question: the receipt says cancelled and
      // the timeline must not repeat it.
      pane.events = baseEvents();
      pane.interactions = [open];
      await flushPromises();
      await wrapper.get('[data-test="thread-question-cancel"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.answer).toEqual({ action: "cancel" });
      expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Cancelled");
      fake.emit({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 3, event: dismissedEvent(3) });
      await flushPromises();
      expect(markerCount(wrapper)).toBe(0);
      expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Cancelled");
      expect(calls).toHaveLength(1);
    } finally {
      wrapper.unmount();
    }
  });

  it("shows a declined row for another client's refusal, and one receipt for this client's own", async () => {
    const open = makeInteraction("t1", { id: "int-52", kind: "question", status: "open", prompt: PROMPT });
    const answered = makeInteraction("t1", { id: "int-52", kind: "question", status: "answered", prompt: PROMPT, answer: { action: "decline" } });
    const { wrapper, fake, pane, calls } = mountPane(answered, open);
    try {
      await flushPromises();
      expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(true);

      // Another end pressed 「拒绝」: same record shape as a dismissal, only the
      // structured action differs.
      fake.emit({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 3, event: declinedEvent(3) });
      fake.emit({ type: "interaction.updated", interaction: answered });
      await flushPromises();

      expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(false);
      expect(wrapper.findAll(DECLINED)).toHaveLength(1);
      expect(wrapper.get(DECLINED).text()).toBe("Question declined");
      expect(wrapper.findAll(ANSWERED)).toHaveLength(0);
      expect(wrapper.findAll(CANCELLED)).toHaveLength(0);
      expect(wrapper.text()).not.toContain(PROMPT);
      expect(wrapper.text().replace("Question declined", "")).not.toContain("decline");
      expect(calls).toHaveLength(0);

      // Refresh reproduces the declined row from the persisted record alone.
      pane.events = [...baseEvents(), declinedEvent(3)];
      pane.interactions = [answered];
      await flushPromises();
      expect(wrapper.findAll(DECLINED)).toHaveLength(1);
      expect(wrapper.find('[data-test="thread-interaction"]').exists()).toBe(false);

      // This client refuses its own question: the receipt says declined and
      // the timeline must not repeat it.
      pane.events = baseEvents();
      pane.interactions = [open];
      await flushPromises();
      await wrapper.get('[data-test="thread-question-decline"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(calls).toHaveLength(1);
      expect(calls[0]!.answer).toEqual({ action: "decline" });
      expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Declined");
      fake.emit({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 3, event: declinedEvent(3) });
      await flushPromises();
      expect(markerCount(wrapper)).toBe(0);
      expect(wrapper.get('[data-test="thread-interaction-outcome"]').text()).toBe("Declined");
      expect(calls).toHaveLength(1);
    } finally {
      wrapper.unmount();
    }
  });

  it("keeps a real answer on both ends: receipt answer here, one answered row elsewhere", async () => {
    const open = makeInteraction("t1", { id: "int-52", kind: "question", status: "open", prompt: PROMPT });
    const answered = makeInteraction("t1", { id: "int-52", kind: "question", status: "answered", prompt: PROMPT, answer: ANSWER });
    const { wrapper, fake, pane, calls } = mountPane(answered, open);
    try {
      await flushPromises();
      fake.emit({ type: "thread.event", instanceId: "i1", threadId: "t1", seq: 3, event: interactionEvent(3, "answered") });
      fake.emit({ type: "interaction.updated", interaction: answered });
      await flushPromises();
      expect(wrapper.findAll(ANSWERED)).toHaveLength(1);
      expect(wrapper.findAll(CANCELLED)).toHaveLength(0);
      expect(wrapper.text()).not.toContain(ANSWER);
      expect(calls).toHaveLength(0);

      pane.events = [...baseEvents(), interactionEvent(3, "answered")];
      pane.interactions = [open];
      await flushPromises();
      await wrapper.get('[data-test="thread-question-answer"]').setValue(ANSWER);
      await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
      await flushPromises();
      await flushPromises();
      expect(calls).toHaveLength(1);
      expect(wrapper.get('[data-test="thread-interaction-submitted-answer"]').text()).toBe(ANSWER);
      expect(markerCount(wrapper)).toBe(0);
    } finally {
      wrapper.unmount();
    }
  });
});
