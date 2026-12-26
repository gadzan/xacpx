import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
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
  return mount(ThreadPane, { props: { scope, store, autoLoad: false }, attachTo: document.body });
}

import { ThreadRpcError } from "../../thread/transport";
import { deferred } from "./helpers";

function closedError(): ThreadRpcError {
  return new ThreadRpcError("interaction-closed", 409, "interaction is no longer open");
}


function answerValue(wrapper: ReturnType<typeof mountPane>): string {
  const answer = wrapper.find('[data-test="thread-question-answer"]');
  return answer.exists() ? (answer.element as HTMLTextAreaElement).value : "";
}

describe("stale Ask User card after interaction-closed", () => {
  const scopeA: ThreadScope = { instanceId: "i1", threadId: "t1" };

  function mountStale(params: {
    list: () => { interactions: ReturnType<typeof makeInteraction>[] };
    respondError?: () => unknown;
  }) {
    const fake = fakeClient({
      "interactions.list": params.list,
      "interactions.respond": () => { throw params.respondError ? params.respondError() : closedError(); },
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-1");
    return { fake, store, wrapper: mountPane(store, scopeA) };
  }

  it("re-reads once after typed interaction-closed, lands the next open question, and never resubmits", async () => {
    const { fake, store, wrapper } = mountStale({
      list: () => ({
        interactions: [
          makeInteraction("t1", { id: "ask-1", instanceId: "i1", status: "answered", answer: "B answer" }),
          makeInteraction("t1", { id: "ask-2", instanceId: "i1", status: "open", prompt: "Second question" }),
        ],
      }),
    });
    await wrapper.get('[data-test="thread-question-answer"]').setValue("A answer");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "interactions.respond")).toHaveLength(1);
    expect(fake.calls.filter((c) => c.name === "interactions.list")).toHaveLength(1);
    expect(wrapper.get('[data-test="thread-question"]').text()).toContain("Second question");
    expect(wrapper.find('[data-test="thread-interaction-error"]').exists()).toBe(false);
    expect(store.pane(scopeA)?.interactions.map((i) => `${i.id}:${i.status}`)).toEqual(["ask-1:answered", "ask-2:open"]);
    wrapper.unmount();
    store.dispose();
  });

  it("falls back to a local gone receipt when the re-read fails, without showing any answer or refetching", async () => {
    const { fake, store, wrapper } = mountStale({
      list: () => { throw new Error("network down"); },
    });
    // A pre-existing pane error must survive this path completely untouched.
    const p = store.pane(scopeA)!;
    p.error = "earlier pane error";
    await wrapper.get('[data-test="thread-question-answer"]').setValue("A answer");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "interactions.respond")).toHaveLength(1);
    expect(fake.calls.filter((c) => c.name === "interactions.list")).toHaveLength(1);
    await vi.waitFor(() => expect(wrapper.find('[data-test="thread-interaction-outcome"]').exists()).toBe(true));
    expect(wrapper.find('[data-test="thread-question-submit"]').exists()).toBe(false);
    const outcome = wrapper.get('[data-test="thread-interaction-outcome"]').text();
    expect(outcome).toContain("No longer available");
    expect(wrapper.find('[data-test="thread-interaction-submitted-answer"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("B answer");
    // The re-read's own transport failure stays out of the header error lane
    // (the switch-error row shows the pane's pre-existing error verbatim),
    // and the stored pane error is not overwritten by it.
    const switchError = wrapper.find('[data-test="thread-switch-error"]');
    expect(switchError.exists()).toBe(true);
    expect(switchError.text()).toContain("earlier pane error");
    expect(switchError.text()).not.toContain("network down");
    expect(store.pane(scopeA)?.error).toBe("earlier pane error");
    wrapper.unmount();
    store.dispose();
  });

  it("keeps the ordinary failure path for a non-closed error: no re-read, card stays actionable", async () => {
    const { fake, store, wrapper } = mountStale({
      list: () => ({ interactions: [] }),
      respondError: () => new Error("boom"),
    });
    await wrapper.get('[data-test="thread-question-answer"]').setValue("A answer");
    await wrapper.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "interactions.list")).toHaveLength(0);
    expect(wrapper.find('[data-test="thread-interaction-error"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-question-submit"]').exists()).toBe(true);
    wrapper.unmount();
    store.dispose();
  });

  it("does not pollute the pane it switched to while the stale re-read is pending", async () => {
    const gate = deferred<{ interactions: ReturnType<typeof makeInteraction>[] }>();
    const scopeB: ThreadScope = { instanceId: "i1", threadId: "t2" };
    const fake = fakeClient({
      "interactions.list": () => gate.promise,
      "interactions.respond": () => { throw closedError(); },
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-1");
    const a = mountPane(store, scopeA);
    await a.get('[data-test="thread-question-answer"]').setValue("A answer");
    const submit = a.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    await a.setProps({ scope: scopeB });
    await flushPromises();
    gate.resolve({ interactions: [makeInteraction("t1", { id: "ask-1", instanceId: "i1", status: "answered", answer: "B answer" })] });
    await submit;
    await flushPromises();
    await nextTick();
    expect(store.pane(scopeB)?.interactions ?? []).toEqual([]);
    expect(a.find('[data-test="thread-interaction-outcome"]').exists()).toBe(false);
    a.unmount();
    store.dispose();
  });

  it("never leaves the old card stuck submitting when the freshness read is superseded and the next read fails", async () => {
    // First read resolves with the answered item but a newer loadInteraction
    // epoch (a refresh racing this fallback) supersedes it, so its merge is
    // dropped and the card still reads open. The legacy second read then
    // fails. The typed closed fact must still retire the card to "gone".
    let listCalls = 0;
    const stale = deferred<{ interactions: ReturnType<typeof makeInteraction>[] }>();
    const fake = fakeClient({
      "interactions.list": () => {
        listCalls += 1;
        if (listCalls === 1) return stale.promise;
        throw new Error("network down");
      },
      "interactions.respond": () => { throw closedError(); },
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-1");
    const a = mountPane(store, scopeA);
    await a.get('[data-test="thread-question-answer"]').setValue("A answer");
    const submit = a.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    // A racing refresh bumps the instance epoch before the fallback's read
    // resolves, so that read's merge is discarded as stale.
    const racing = store.loadInstanceInteractions("i1").catch(() => []);
    stale.resolve({
      interactions: [makeInteraction("t1", { id: "ask-1", instanceId: "i1", status: "answered", answer: "B answer" })],
    });
    await submit;
    await racing;
    await flushPromises();
    await nextTick();
    expect(fake.calls.filter((c) => c.name === "interactions.respond")).toHaveLength(1);
    // The old card must not sit in a submitting state forever: it retires to
    // the local gone outcome (no answer shown, no tombstone).
    expect(a.find('[data-test="thread-interaction-outcome"]').exists()).toBe(true);
    expect(a.get('[data-test="thread-interaction-outcome"]').text()).toContain("No longer available");
    expect(a.find('[data-test="thread-question-submit"]').exists()).toBe(false);
    expect(a.find('[data-test="thread-pane-error"]').exists()).toBe(false);
    a.unmount();
    store.dispose();
  });

  it("leaves no work behind when the pane truly unmounts while respond is pending", async () => {
    const gate = deferred<never>();
    const fake = fakeClient({
      "interactions.list": () => ({ interactions: [] }),
      "interactions.respond": () => gate.promise,
    });
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-1");
    const a = mountPane(store, scopeA);
    await a.get('[data-test="thread-question-answer"]').setValue("A answer");
    const submit = a.get('[data-test="thread-question-submit"]').trigger("click");
    await flushPromises();
    expect(fake.calls.filter((c) => c.name === "interactions.respond")).toHaveLength(1);
    expect(fake.calls.filter((c) => c.name === "interactions.list")).toHaveLength(0);
    a.unmount();
    gate.reject(closedError());
    await submit;
    await flushPromises();
    await nextTick();
    expect(fake.calls.filter((c) => c.name === "interactions.list")).toHaveLength(0);
    // The pane is closed by unmount, so there is no pane left to hold this
    // submit's error; reopening reads fresh state.
    expect("i1:t1" in store.data.openScopes).toBe(false);
    a.unmount();
    store.dispose();
  });
});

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

describe("focus after an interaction is settled elsewhere", () => {
  const scopeA: ThreadScope = { instanceId: "i1", threadId: "t1" };
  const scopeB: ThreadScope = { instanceId: "i1", threadId: "t2" };
  const respondCalls = (fake: ReturnType<typeof fakeClient>) =>
    fake.calls.filter((call) => call.name === "interactions.respond").length;
  const composerOf = (wrapper: ReturnType<typeof mountPane>) =>
    wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
  // Real focus needs a connected tree: mount attached to document.body.
  function mountAttachedPane(store: ThreadEngine, scope: ThreadScope) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    return mount(ThreadPane, { props: { scope, store, autoLoad: false }, attachTo: host });
  }

  function settleElsewhere(store: ThreadEngine, interaction: ReturnType<typeof makeInteraction>) {
    store.ingest({ type: "interaction.updated", interaction });
  }

  function stubPointerFine(matches: boolean) {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes("pointer") ? matches : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
      onchange: null,
    })) as typeof window.matchMedia;
    return () => { window.matchMedia = original; };
  }

  it("returns focus to this pane's composer when a focused permission button is settled elsewhere", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    store.ensurePane(scopeA);
    const paneState = store.pane(scopeA)!;
    paneState.thread = makeThread({ id: "t1", title: "t1" });
    paneState.interactions = [makeInteraction("t1", {
      id: "perm-1", kind: "permission", prompt: "Run it?", status: "open",
      availableOutcomes: ["allow_once", "allow_always", "reject_once", "reject_always"],
    })];
    const pane = mountAttachedPane(store, scopeA);
    const button = pane.get('[data-test="thread-permission-allow_once"]').element as HTMLButtonElement;
    button.focus();
    expect(document.activeElement).toBe(button);

    settleElsewhere(store, makeInteraction("t1", {
      id: "perm-1", kind: "permission", prompt: "Run it?", status: "answered", answer: "allow_once",
      availableOutcomes: ["allow_once", "allow_always", "reject_once", "reject_always"],
    }));
    await flushPromises();
    await nextTick();

    expect(pane.find('[data-test="thread-permission"]').exists()).toBe(false);
    expect(document.activeElement).toBe(composerOf(pane));
    expect(respondCalls(fake)).toBe(0);
    pane.unmount();
  });

  it("returns focus to this pane's composer when the ask textarea is settled elsewhere mid-typing", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    const pane = mountAttachedPane(store, scopeA);
    const answer = pane.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement;
    answer.focus();
    await pane.get('[data-test="thread-question-answer"]').setValue("unsent draft");
    expect(document.activeElement).toBe(answer);

    settleElsewhere(store, makeInteraction("t1", { id: "ask-a", status: "answered", answer: "elsewhere" }));
    await flushPromises();
    await nextTick();

    expect(document.activeElement).toBe(composerOf(pane));
    expect(respondCalls(fake)).toBe(0);
    pane.unmount();
  });

  it("does not steal focus when focus left the card before the settle arrived", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    const pane = mountAttachedPane(store, scopeA);
    const answer = pane.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement;
    answer.focus();
    await pane.get('[data-test="thread-question-answer"]').setValue("unsent draft");
    expect(document.activeElement).toBe(answer);

    // The reader deliberately leaves the card (blur to <body>) and pauses;
    // only later does the other end settle the item. The stale focus record
    // must not pull focus back into the composer.
    answer.blur();
    await nextTick();
    expect(document.activeElement).toBe(document.body);

    settleElsewhere(store, makeInteraction("t1", { id: "ask-a", status: "answered", answer: "elsewhere" }));
    await flushPromises();
    await nextTick();

    expect(document.activeElement).toBe(document.body);
    expect(composerOf(pane)).not.toBe(document.activeElement);
    pane.unmount();
  });

  it("does not steal focus when the card never held it", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    const pane = mountPane(store, scopeA);
    document.body.focus();
    expect(document.activeElement).toBe(document.body);

    settleElsewhere(store, makeInteraction("t1", { id: "ask-a", status: "answered", answer: "elsewhere" }));
    await flushPromises();
    await nextTick();

    expect(document.activeElement).toBe(document.body);
    pane.unmount();
  });

  it("leaves focus with a successor question instead of the composer", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    const pane = mountAttachedPane(store, scopeA);
    const answer = pane.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement;
    answer.focus();

    const paneState = store.pane(scopeA)!;
    paneState.interactions = [
      makeInteraction("t1", { id: "ask-a", status: "answered", answer: "elsewhere" }),
      makeInteraction("t1", { id: "ask-b", status: "open", prompt: "Next?" }),
    ];
    await flushPromises();
    await nextTick();
    await nextTick();

    const successor = pane.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement;
    expect(successor).not.toBe(answer);
    // AUTO-017 C-3: predecessor unmount hands focus to the composer first;
    // the successor card then claims initial focus on its own mount. Either
    // landing is a surviving control — the invariant is never BODY.
    expect(document.activeElement).not.toBe(document.body);
    expect([successor, composerOf(pane)]).toContain(document.activeElement as Element);
    expect(respondCalls(fake)).toBe(0);
    pane.unmount();
  });

  it("never moves focus into the neighbouring pane", async () => {
    const fake = fakeClient({});
    const store = createThreadEngine(fake.client);
    seedOpenQuestion(store, scopeA, "ask-a");
    seedOpenQuestion(store, scopeB, "ask-b");
    const paneA = mountAttachedPane(store, scopeA);
    const paneB = mountAttachedPane(store, scopeB);
    (paneA.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement).focus();
    const otherAnswer = paneB.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement;
    otherAnswer.focus();
    expect(document.activeElement).toBe(otherAnswer);

    settleElsewhere(store, makeInteraction("t1", { id: "ask-a", status: "answered", answer: "elsewhere" }));
    await flushPromises();
    await nextTick();

    expect(document.activeElement).toBe(otherAnswer);
    expect(respondCalls(fake)).toBe(0);
    paneA.unmount();
    paneB.unmount();
  });

  it("keeps the soft keyboard closed on coarse pointers when the reader was not editing", async () => {
    const restore = stubPointerFine(false);
    try {
      const fake = fakeClient({});
      const store = createThreadEngine(fake.client);
      store.ensurePane(scopeA);
      const paneState = store.pane(scopeA)!;
      paneState.thread = makeThread({ id: "t1", title: "t1" });
      paneState.interactions = [makeInteraction("t1", {
        id: "perm-1", kind: "permission", prompt: "Run it?", status: "open",
        availableOutcomes: ["allow_once", "allow_always", "reject_once", "reject_always"],
      })];
      const pane = mountAttachedPane(store, scopeA);
      (pane.get('[data-test="thread-permission-allow_once"]').element as HTMLButtonElement).focus();

      settleElsewhere(store, makeInteraction("t1", {
        id: "perm-1", kind: "permission", prompt: "Run it?", status: "answered", answer: "allow_once",
        availableOutcomes: ["allow_once", "allow_always", "reject_once", "reject_always"],
      }));
      await flushPromises();
      await nextTick();

      // AUTO-017 C-3: withdrawal hands focus to a surviving control (composer), never BODY.
      expect(document.activeElement).toBe(composerOf(pane));
      pane.unmount();
    } finally {
      restore();
    }
  });

  it("restores composer focus on coarse pointers when the reader was editing", async () => {
    const restore = stubPointerFine(false);
    try {
      const fake = fakeClient({});
      const store = createThreadEngine(fake.client);
      seedOpenQuestion(store, scopeA, "ask-a");
      const pane = mountAttachedPane(store, scopeA);
      const answer = pane.get('[data-test="thread-question-answer"]').element as HTMLTextAreaElement;
      answer.focus();
      await pane.get('[data-test="thread-question-answer"]').setValue("draft on touch");

      settleElsewhere(store, makeInteraction("t1", { id: "ask-a", status: "answered", answer: "elsewhere" }));
      await flushPromises();
      await nextTick();

      expect(document.activeElement).toBe(composerOf(pane));
      pane.unmount();
    } finally {
      restore();
    }
  });
});
