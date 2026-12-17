import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import ThreadPane from "../../thread/ThreadPane.vue";
import { resolveFailedTurnRetryDraft } from "../../lib/failed-turn-retry";
import { deferred, fakeClient, makeEvent, makeThread, makeTurn } from "./helpers";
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

  it("fails closed when carried attachments do not validate (never drops them silently)", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "see this image", "turn-1", { attachments: "nope" }),
    ], failureEvent(9, "turn-1"));
    expect(draft).toBeNull();
    const badItem = resolveFailedTurnRetryDraft([
      ownMessage(1, "see this image", "turn-1", { attachments: [{ id: "x" }] }),
    ], failureEvent(9, "turn-1"));
    expect(badItem).toBeNull();
  });

  it("fails closed when carried mentions do not validate (never loses routing)", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "ask @Ada", "turn-1", { mentions: "Ada" }),
    ], failureEvent(9, "turn-1"));
    expect(draft).toBeNull();
    const badItem = resolveFailedTurnRetryDraft([
      ownMessage(1, "ask @Ada", "turn-1", { mentions: [{ range: [0], handle: "Ada" }] }),
    ], failureEvent(9, "turn-1"));
    expect(badItem).toBeNull();
  });

  it("still retries text when attachments/mentions are absent or empty arrays", () => {
    const absent = resolveFailedTurnRetryDraft([
      ownMessage(1, "plain question", "turn-1"),
    ], failureEvent(9, "turn-1"));
    expect(absent).toEqual({ text: "plain question" });
    const empty = resolveFailedTurnRetryDraft([
      ownMessage(1, "plain question", "turn-1", { attachments: [], mentions: [] }),
    ], failureEvent(9, "turn-1"));
    expect(empty).toEqual({ text: "plain question" });
  });

  it("clamps mention ranges into the shortened revised text, keeping handles", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "please ask @Ada about the long release plan", "turn-1", {
        mentions: [{ range: [11, 15], handle: "Ada" }, { range: [30, 40], handle: "Bob" }],
      }),
      revised(2, "ask @Ada now"),
    ], failureEvent(9, "turn-1"));
    expect(draft?.text).toBe("ask @Ada now");
    expect(draft?.mentions).toEqual([
      { range: [11, 12], handle: "Ada" },
      // Fully past the end: clamps to an empty range at the text end,
      // handle retained for routing.
      { range: [12, 12], handle: "Bob" },
    ]);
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

  it("fails closed when the revised prompt carried invalid attachments", () => {
    const draft = resolveFailedTurnRetryDraft([
      ownMessage(1, "wording", "turn-1", { attachments: [{ id: "broken" }] }),
      revised(2, "final wording"),
    ], failureEvent(9, "turn-1"));
    expect(draft).toBeNull();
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
  it("shows the nested turn.settled error instead of the raw lifecycle event kind", async () => {
    const nestedFailure = {
      id: "event-t1-9",
      threadId: "t1",
      seq: 9,
      kind: "lifecycle",
      payload: {
        action: "turn.settled",
        status: "failed",
        result: { error: 'runtime initialization failed for session "th_b4d59e9b": Internal error' },
        turnStatus: "failed",
        turnTerminal: true,
      },
      createdAt: "2026-12-17T01:11:00.839Z",
      turnId: "turn-1",
    } as ThreadEvent;
    const wrapper = mountTimeline([ownMessage(1, "让 worker 都介绍一下自己"), nestedFailure], { canRetry: true });
    await flush();
    const alert = wrapper.get('[data-test="thread-event-failed"]');
    expect(alert.text()).toContain('runtime initialization failed for session "th_b4d59e9b": Internal error');
    expect(alert.text()).not.toContain("lifecycle");
    expect(wrapper.find('[data-test="thread-failed-retry"]').exists()).toBe(true);
  });

  it("uses a readable failure fallback when a failed settle carries no error text", async () => {
    const bareFailure = {
      id: "event-t1-9",
      threadId: "t1",
      seq: 9,
      kind: "lifecycle",
      payload: { action: "turn.settled", status: "failed", turnStatus: "failed", turnTerminal: true },
      createdAt: "2026-12-17T01:11:00.839Z",
      turnId: "turn-1",
    } as ThreadEvent;
    const wrapper = mountTimeline([ownMessage(1, "hello"), bareFailure], { canRetry: true });
    await flush();
    const alert = wrapper.get('[data-test="thread-event-failed"]');
    expect(alert.text()).toContain("Execution failed");
    expect(alert.text()).not.toContain("lifecycle");
  });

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

  it("a late settle from the previous scope never unlocks the new scope's retry (success path)", async () => {
    const { wrapper, store } = mountPane([
      ownMessage(1, "first question", "turn-a"),
      failureEvent(9, "turn-a"),
    ]);
    await flush();
    const first = deferred<never>();
    store.send = () => first.promise as never;
    await wrapper.get('[data-test="thread-failed-retry"]').trigger("click");
    await flush();
    expect((wrapper.get('[data-test="thread-failed-retry"]').element as HTMLButtonElement).disabled).toBe(true);

    // Switch scopes: the watcher clears the lock and token.
    const scope2 = { instanceId: "i1", threadId: "t2" };
    const pane2 = store.ensurePane(scope2);
    pane2.thread = makeThread({ id: "t2", title: "Second", kind: "session" }) as never;
    pane2.events = [ownMessage(1, "second question", "turn-b"), failureEvent(9, "turn-b")];
    pane2.timelineLoaded = true;
    await wrapper.setProps({ scope: scope2 });
    await flush();

    const second = deferred<never>();
    store.send = () => second.promise as never;
    const buttonB = wrapper.get('[data-test="thread-failed-retry"]');
    await buttonB.trigger("click");
    await flush();
    expect((buttonB.element as HTMLButtonElement).disabled).toBe(true);

    // Scope1's request settles late: it must not release scope2's lock
    // and must not write any error into scope2.
    first.resolve(undefined as never);
    await flush();
    const errorEl = wrapper.find('[data-test="thread-pane-error"]');
    expect(errorEl.exists()).toBe(false);
    expect((wrapper.get('[data-test="thread-failed-retry"]').element as HTMLButtonElement).disabled).toBe(true);

    second.resolve(undefined as never);
    await flush();
    expect((wrapper.get('[data-test="thread-failed-retry"]').element as HTMLButtonElement).disabled).toBe(false);
  });

  it("a late failure from the previous scope neither unlocks nor pollutes the new scope", async () => {
    const { wrapper, store } = mountPane([
      ownMessage(1, "first question", "turn-a"),
      failureEvent(9, "turn-a"),
    ]);
    await flush();
    const first = deferred<never>();
    store.send = () => first.promise as never;
    await wrapper.get('[data-test="thread-failed-retry"]').trigger("click");
    await flush();

    const scope2 = { instanceId: "i1", threadId: "t2" };
    const pane2 = store.ensurePane(scope2);
    pane2.thread = makeThread({ id: "t2", title: "Second", kind: "session" }) as never;
    pane2.events = [ownMessage(1, "second question", "turn-b"), failureEvent(9, "turn-b")];
    pane2.timelineLoaded = true;
    await wrapper.setProps({ scope: scope2 });
    await flush();

    const second = deferred<never>();
    store.send = () => second.promise as never;
    await wrapper.get('[data-test="thread-failed-retry"]').trigger("click");
    await flush();
    expect((wrapper.get('[data-test="thread-failed-retry"]').element as HTMLButtonElement).disabled).toBe(true);

    first.reject(new Error("scope1 network down"));
    await flush();
    expect(wrapper.find('[data-test="thread-pane-error"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="thread-failed-retry"]').element as HTMLButtonElement).disabled).toBe(true);

    second.resolve(undefined as never);
    await flush();
    expect((wrapper.get('[data-test="thread-failed-retry"]').element as HTMLButtonElement).disabled).toBe(false);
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
