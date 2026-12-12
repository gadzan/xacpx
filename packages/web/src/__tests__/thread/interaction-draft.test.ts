import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadPane from "../../thread/ThreadPane.vue";
import { createThreadEngine, type ThreadEngine, type ThreadScope } from "../../thread/store";
import { fakeClient, makeInteraction, makeThread } from "./helpers";

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.clear();
});

function seedOpenQuestion(store: ThreadEngine, scope: ThreadScope, interactionId: string): void {
  store.ensurePane(scope);
  const pane = store.pane(scope)!;
  pane.thread = makeThread({ id: scope.threadId, title: scope.threadId });
  pane.interactions = [
    makeInteraction(scope.threadId, { id: interactionId, instanceId: scope.instanceId }),
  ];
}

function mountPane(store: ThreadEngine, scope: ThreadScope) {
  return mount(ThreadPane, { props: { scope, store, autoLoad: false } });
}

function answerValue(wrapper: ReturnType<typeof mountPane>): string {
  const answer = wrapper.find('[data-test="thread-question-answer"]');
  return answer.exists() ? (answer.element as HTMLTextAreaElement).value : "";
}

describe("Ask User draft while switching conversations", () => {
  const scopeA: ThreadScope = { instanceId: "i1", threadId: "t1" };
  const scopeB: ThreadScope = { instanceId: "i1", threadId: "t2" };

  it("keeps an unsubmitted answer after leaving and returning to the conversation", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");

    const first = mountPane(store, scopeA);
    await first.get('[data-test="thread-question-answer"]').setValue("draft for A only");
    first.unmount();

    const second = mountPane(store, scopeA);
    expect(answerValue(second)).toBe("draft for A only");
  });

    it("never shows one conversation's draft in another", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    seedOpenQuestion(store, scopeB, "ask-b");

    const a = mountPane(store, scopeA);
    await a.get('[data-test="thread-question-answer"]').setValue("A draft");
    a.unmount();

    const b = mountPane(store, scopeB);
    expect(answerValue(b)).toBe("");
    await b.get('[data-test="thread-question-answer"]').setValue("B draft");
    b.unmount();

    const aAgain = mountPane(store, scopeA);
    expect(answerValue(aAgain)).toBe("A draft");
    aAgain.unmount();

    const bAgain = mountPane(store, scopeB);
    expect(answerValue(bAgain)).toBe("B draft");
  });

  it("answers nothing and persists nothing while the reader moves between conversations", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    seedOpenQuestion(store, scopeB, "ask-b");

    const a = mountPane(store, scopeA);
    await a.get('[data-test="thread-question-answer"]').setValue("unsent");
    a.unmount();
    const b = mountPane(store, scopeB);
    b.unmount();
    const back = mountPane(store, scopeA);

    expect(back.emitted("submit")).toBeUndefined();
    expect(fake.calls.filter((call) => call.name === "interactions.respond")).toHaveLength(0);
    expect(JSON.stringify(localStorage)).not.toContain("unsent");
  });

  it("drops the draft when the question ends while the reader is elsewhere", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");

    const pane = mountPane(store, scopeA);
    await pane.get('[data-test="thread-question-answer"]').setValue("never sent");
    pane.unmount();

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "ask-a", status: "answered", answer: "answered elsewhere" }),
    });
    await flushPromises();

    expect(store.interactionDraft(scopeA, "ask-a")).toBe("");
    const again = mountPane(store, scopeA);
    expect(again.find('[data-test="thread-question-answer"]').exists()).toBe(false);
  });

  it("drops the draft once the reader submits the answer", async () => {
    const fake = fakeClient({
      "interactions.respond": () => ({
        interaction: makeInteraction("t1", { id: "ask-a", status: "answered", answer: "draft for A only" }),
      }),
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");

    const pane = mountPane(store, scopeA);
    await pane.get('[data-test="thread-question-answer"]').setValue("draft for A only");
    await pane.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();

    expect(fake.calls.find((call) => call.name === "interactions.respond")?.input).toMatchObject({
      instanceId: "i1",
      interactionId: "ask-a",
      answer: "draft for A only",
    });
    expect(store.interactionDraft(scopeA, "ask-a")).toBe("");
  });

  it("drops the draft once the reader declines", async () => {
    const fake = fakeClient({
      "interactions.respond": () => ({
        interaction: makeInteraction("t1", { id: "ask-a", status: "cancelled", answer: { action: "decline" } }),
      }),
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");

    const pane = mountPane(store, scopeA);
    await pane.get('[data-test="thread-question-answer"]').setValue("half a thought");
    await pane.get('[data-test="thread-question-decline"]').trigger("click");
    await flushPromises();

    expect(store.interactionDraft(scopeA, "ask-a")).toBe("");
  });

  it("keeps the draft when a newest-100 snapshot evicts the still-open question, and restores it when the question returns", async () => {
    // The kernel lists interactions newest-first with no open-first
    // priority and the client requests limit 100: an older still-open
    // question can fall out of one snapshot entirely. Absence from a
    // snapshot is not the server saying the question ended, so the typed
    // text must survive the eviction and show again when the same open
    // question is listed/replayed back into the pane.
    const baseTime = Date.parse("2026-12-04T00:00:00.000Z");
    const at = (offsetSec: number) => new Date(baseTime + offsetSec * 1000).toISOString();
    const olderOpen = makeInteraction("t1", { id: "ask-old", instanceId: "i1", status: "open", createdAt: at(0) });
    const newerSettled = Array.from({ length: 100 }, (_v, i) =>
      makeInteraction("t1", { id: `done-${i}`, instanceId: "i1", status: "answered", createdAt: at(60 + i) }));
    let page: unknown[] = [olderOpen];
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: page }),
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-old");

    const pane = mountPane(store, scopeA);
    await pane.get('[data-test="thread-question-answer"]').setValue("still typing on the old question");
    pane.unmount();
    expect(store.interactionDraft(scopeA, "ask-old")).toBe("still typing on the old question");

    // Refresh returns the newest 100 without ask-old (createdAt DESC, the
    // kernel's order). The question is evicted from the pane list...
    page = newerSettled.slice().reverse();
    await store.loadInstanceInteractions("i1");
    expect(store.pane(scopeA)!.interactions.some((entry) => entry.id === "ask-old")).toBe(false);
    // ...but absence is not an ending: the draft must still be held.
    expect(store.interactionDraft(scopeA, "ask-old")).toBe("still typing on the old question");

    // The same open question comes back (replayed update): text is there.
    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "ask-old", instanceId: "i1", status: "open", createdAt: at(0) }),
    });
    await flushPromises();
    expect(store.pane(scopeA)!.interactions.some((entry) => entry.id === "ask-old" && entry.status === "open")).toBe(true);
    const back = mountPane(store, scopeA);
    expect(answerValue(back)).toBe("still typing on the old question");
    back.unmount();

    // And it is refilled by a later snapshot too (no replay needed).
    page = [olderOpen];
    await store.loadInstanceInteractions("i1");
    const again = mountPane(store, scopeA);
    expect(answerValue(again)).toBe("still typing on the old question");
  });

  it("drops the draft when a snapshot explicitly lists the question as ended", async () => {
    const fake = fakeClient({
      "interactions.list": () => ({
        interactions: [makeInteraction("t1", { id: "ask-old", instanceId: "i1", status: "answered", answer: "done elsewhere" })],
      }),
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-old");
    store.setInteractionDraft(scopeA, "ask-old", "draft to drop");

    await store.loadInstanceInteractions("i1");
    expect(store.interactionDraft(scopeA, "ask-old")).toBe("");
  });

  it("drops the draft on a realtime ending even when the pane is not the current one", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-old");
    const other = mountPane(store, scopeB);
    store.setInteractionDraft(scopeA, "ask-old", "draft in the background pane");
    expect(store.interactionDraft(scopeA, "ask-old")).toBe("draft in the background pane");

    store.ingest({
      type: "interaction.updated",
      interaction: makeInteraction("t1", { id: "ask-old", instanceId: "i1", status: "cancelled" }),
    });
    await flushPromises();
    expect(store.interactionDraft(scopeA, "ask-old")).toBe("");
    other.unmount();
  });
});
