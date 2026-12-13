import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { resolveFailedTurnRetryDraft } from "../../lib/failed-turn-retry";
import { fakeClient, makeEvent, makeThread, makeTurn } from "./helpers";
import { createThreadEngine } from "../../thread/store";
import { threadText } from "../../thread/text";

beforeEach(() => { setActivePinia(createPinia()); });

const USER_METADATA = {
  mentions: [{ range: [2, 6], handle: "Ada" }],
  attachments: [{
    id: "att-1", filename: "note.txt", mimeType: "text/plain", size: 4, kind: "file",
    filePath: "thread/att-1/note.txt",
  }],
};

function ownMessage(seq: number, text: string, turnId = "turn-1", metadata?: unknown): ThreadEvent {
  return {
    id: `event-t1-${seq}`,
    threadId: "t1",
    seq,
    kind: "message",
    payload: metadata === undefined ? { text, role: "user" } : { text, role: "user", metadata },
    createdAt: "2026-12-04T00:00:00.000Z",
    turnId,
  } as ThreadEvent;
}

function failureEvent(seq = 9, turnId?: string): ThreadEvent {
  // Real kernel failure shape: a `turn.settled` event whose turnStatus is
  // failed (protocol maps it to kind lifecycle). No turnId => no turnId
  // anywhere.
  return {
    id: `event-t1-${seq}`,
    threadId: "t1",
    seq,
    kind: "lifecycle",
    payload: { action: "turn.settled", status: "failed", turnStatus: "failed", error: "ACP connection closed" },
    createdAt: "2026-12-04T00:00:00.000Z",
    ...(turnId ? { turnId } : {}),
  } as ThreadEvent;
}

function revised(seq: number, text: string, turnId = "turn-1"): ThreadEvent {
  return {
    id: `event-t1-${seq}`, threadId: "t1", seq, kind: "lifecycle",
    payload: { action: "message.revised", text }, createdAt: "2026-12-04T00:00:00.000Z", turnId,
  } as ThreadEvent;
}

describe("resolveFailedTurnRetryDraft", () => {
  it("recovers the original prompt, mentions and attachments", () => {
    const draft = resolveFailedTurnRetryDraft([ownMessage(1, "ship the release", "turn-1", USER_METADATA)], failureEvent(9, "turn-1"));
    expect(draft).toEqual({
      text: "ship the release",
      mentions: USER_METADATA.mentions,
      attachments: USER_METADATA.attachments,
    });
  });

  it("uses the latest message.revised text", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "first wording", "turn-1"),
      revised(2, "second wording"),
      revised(3, "final wording"),
    ], failureEvent(9, "turn-1"));
    expect(draft?.text).toBe("final wording");
  });

  it("returns null without a turn id", () => {
    expect(resolveFailedTurnRetryDraft([ownMessage(1, "hi")], failureEvent(2, undefined))).toBeNull();
  });

  it("returns null when no own user message matches the turn", () => {
    const assistant = makeEvent("t1", 1, {
      kind: "message", payload: { text: "bot reply", role: "assistant" }, turnId: "turn-1",
    }) as unknown as ThreadEvent;
    expect(resolveFailedTurnRetryDraft([assistant], failureEvent(9, "turn-1"))).toBeNull();
  });

  it("returns null for a blank prompt with no attachments", () => {
    expect(resolveFailedTurnRetryDraft([ownMessage(1, "   ", "turn-1")], failureEvent(9, "turn-1"))).toBeNull();
  });

  it("drops malformed metadata but keeps the text", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "still usable", "turn-1", { mentions: "Ada", attachments: "nope" }),
    ], failureEvent(9, "turn-1"));
    expect(draft).toEqual({ text: "still usable" });
  });

  it("drops malformed mention and attachment items", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "usable", "turn-1", {
        mentions: [{ range: [0], handle: "Ada" }],
        attachments: [{ id: "x" }],
      }),
    ], failureEvent(9, "turn-1"));
    expect(draft).toEqual({ text: "usable" });
  });

  it("keeps a blank revised text recoverable only with attachments", () => {
    const withAttachment = resolveFailedTurnRetryDraft([
      ownMessage(1, "wording", "turn-1", { attachments: USER_METADATA.attachments }),
      revised(2, "   "),
    ], failureEvent(9, "turn-1"));
    expect(withAttachment).toEqual({ text: "", attachments: USER_METADATA.attachments });
    const without = resolveFailedTurnRetryDraft([
      ownMessage(1, "wording", "turn-1"),
      revised(2, "   "),
    ], failureEvent(9, "turn-1"));
    expect(without).toBeNull();
  });
});

function mountTimeline(events: ThreadEvent[], props: Record<string, unknown> = {}) {
  return mount(ThreadTimeline, {
    attachTo: document.body,
    props: { events, kind: "session", ...props },
  });
}

async function flush() {
  await flushPromises();
  await nextTick();
}

describe("ThreadTimeline retry affordance", () => {
  it("hides the button by default and when it is not allowed", async () => {
    const wrapper = mountTimeline([ownMessage(1, "ship it"), failureEvent(9, "turn-1")], {});
    await flush();
    expect(wrapper.find('[data-test="thread-failed-retry"]').exists()).toBe(false);
  });

  it("shows the button and emits the draft payload", async () => {
    const wrapper = mountTimeline(
      [ownMessage(1, "ship it", "turn-1", USER_METADATA), failureEvent(9, "turn-1")],
      { canRetry: true },
    );
    await flush();
    const button = wrapper.get('[data-test="thread-failed-retry"]');
    expect(button.attributes("aria-label")).toBe(threadText("retryTurn", "en"));
    await button.trigger("click");
    expect(wrapper.emitted("retry")).toEqual([[{
      turnId: "turn-1",
      draft: {
        text: "ship it",
        mentions: USER_METADATA.mentions,
        attachments: USER_METADATA.attachments,
      },
    }]]);
  });

  it("shows the busy label and refuses a second emit while retrying", async () => {
    const wrapper = mountTimeline(
      [ownMessage(1, "ship it"), failureEvent(9, "turn-1")],
      { canRetry: true, retryingTurnId: "turn-1" },
    );
    await flush();
    const button = wrapper.get('[data-test="thread-failed-retry"]');
    expect(button.text()).toContain(threadText("retryingTurn", "en"));
    expect((button.element as HTMLButtonElement).disabled).toBe(true);
    await button.trigger("click");
    expect(wrapper.emitted("retry")).toBeUndefined();
  });

  it("does not offer retry for an unrecoverable failure", async () => {
    const wrapper = mountTimeline([failureEvent(9, "turn-1")], { canRetry: true });
    await flush();
    expect(wrapper.find('[data-test="thread-failed-retry"]').exists()).toBe(false);
  });
});

describe("ThreadPane failed-turn retry", () => {
  function mountPane(events: ThreadEvent[], overrides: Record<string, () => unknown> = {}, threadOverrides: Record<string, unknown> = {}) {
    const scope = { instanceId: "i1", threadId: "t1" };
    const thread = makeThread({ id: "t1", title: "T", kind: "session", ...threadOverrides });
    const fake = fakeClient({
      "threads.get": () => ({ thread }),
      "threads.timeline.get": () => ({
        events,
        hasMore: false,
        clearEpoch: 0,
        revision: 1,
      }),
      "interactions.list": () => ({ items: [] }),
      "turns.queue.list": () => ({ items: [] }),
      "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
      "turns.send": () => ({ turn: makeTurn("t1", { id: "turn-retry" }), event: makeEvent("t1", 99) }),
      ...overrides,
    });
    const store = createThreadEngine(fake.client);
    store.ensurePane(scope);
    const seeded = store.pane(scope)!;
    seeded.thread = thread;
    seeded.events = events;
    seeded.timelineLoaded = true;
    const wrapper = mount(ThreadPane, {
      attachTo: document.body,
      props: { scope, store, autoLoad: false },
    });
    return { wrapper, fake, store };
  }

  it("resends the original draft exactly once", async () => {
    const { wrapper, fake } = mountPane([
      ownMessage(1, "ship it", "turn-1", USER_METADATA),
      failureEvent(9, "turn-1"),
    ]);
    await flush();
    await wrapper.get('[data-test="thread-failed-retry"]').trigger("click");
    await flush();
    const sends = fake.calls.filter((call: { name: string }) => call.name === "turns.send");
    expect(sends).toHaveLength(1);
    expect(sends[0]?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      text: "ship it",
      mentions: USER_METADATA.mentions,
      attachments: USER_METADATA.attachments,
    });
  });

  it("surfaces a retry failure and releases the button", async () => {
    const { wrapper } = mountPane(
      [ownMessage(1, "ship it"), failureEvent(9, "turn-1")],
      {
        "turns.send": () => {
          throw new Error("network down");
        },
      },
    );
    await flush();
    await wrapper.get('[data-test="thread-failed-retry"]').trigger("click");
    await flush();
    expect(wrapper.get('[data-test="thread-pane-error"]').text()).toBe("network down");
    const button = wrapper.get('[data-test="thread-failed-retry"]');
    expect((button.element as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not expose retry on an archived thread", async () => {
    const { wrapper } = mountPane(
      [ownMessage(1, "ship it"), failureEvent(9, "turn-1")],
      {},
      { status: "archived" },
    );
    await flush();
    expect(wrapper.find('[data-test="thread-failed-retry"]').exists()).toBe(false);
  });
});
