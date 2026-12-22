import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { createThreadEngine } from "../../thread/store";
import {
  TIMELINE_DEFAULT_ROUNDS,
  TIMELINE_MAX_PAGES,
  TIMELINE_PAGE_EVENTS,
  countRounds,
  isOwnUserMessage,
  roundAnchors,
  roundStartSeq,
  trimToRounds,
} from "../../thread/timeline-rounds";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

/** A page that starts a round then streams trace frames for the same turn. */
function roundPage(fromSeq: number, count: number): ThreadEvent[] {
  return Array.from({ length: count }, (_, index) => makeEvent(
    "t1",
    fromSeq + index,
    index === 0 ? {} : { kind: "trace", payload: { text: "chunk", streamType: "prompt.segment" } },
  ));
}

function tracePage(fromSeq: number, count: number): ThreadEvent[] {
  return Array.from({ length: count }, (_, index) => makeEvent(
    "t1",
    fromSeq + index,
    { kind: "trace", payload: { text: "step", streamType: "tool" } },
  ));
}

describe("timeline round boundary", () => {
  it("treats only a human message as a round anchor", () => {
    const user = makeEvent("t1", 1);
    const trace = makeEvent("t1", 2, { kind: "trace", payload: { text: "step", role: "user" } });
    const agent = makeEvent("t1", 3, { payload: { text: "reply", role: "assistant" } });
    const member = makeEvent("t1", 4, { memberId: "m1", payload: { text: "from member" } });
    expect(isOwnUserMessage(user)).toBe(true);
    expect(isOwnUserMessage(trace)).toBe(false);
    expect(isOwnUserMessage(agent)).toBe(false);
    expect(isOwnUserMessage(member)).toBe(false);
    expect(countRounds([user, trace, agent, member, makeEvent("t1", 5)])).toBe(2);
  });

  it("names the seq of the Nth newest round and trims above it", () => {
    const events = [makeEvent("t1", 1), makeEvent("t1", 5), makeEvent("t1", 9), makeEvent("t1", 12)];
    expect(roundAnchors(events).map((event) => event.seq)).toEqual([1, 5, 9, 12]);
    expect(roundStartSeq(events, 1)).toBe(12);
    expect(roundStartSeq(events, 3)).toBe(5);
    expect(roundStartSeq(events, 4)).toBe(1);
    expect(roundStartSeq(events, 5)).toBeUndefined();
    expect(trimToRounds(events, 2).map((event) => event.seq)).toEqual([9, 12]);
    expect(trimToRounds(events, 9).map((event) => event.seq)).toEqual([1, 5, 9, 12]);
  });
});

describe("timeline round paging", () => {
  it("pages back until three whole rounds are loaded instead of one truncated turn", async () => {
    const calls: Array<{ beforeSeq?: number; limit?: number }> = [];
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": (input) => {
        const before = (input as { beforeSeq?: number }).beforeSeq;
        calls.push(input as { beforeSeq?: number; limit?: number });
        if (before === undefined) {
          // The newest page is one long turn that fills the whole page.
          return { events: roundPage(500, TIMELINE_PAGE_EVENTS), hasMore: true, nextSeq: 699, clearEpoch: 0, revision: 1 };
        }
        if (before === 500) {
          return { events: roundPage(300, TIMELINE_PAGE_EVENTS), hasMore: true, nextSeq: 499, clearEpoch: 0, revision: 1 };
        }
        // Third page carries the third-newest round plus the tail of the one
        // above it, which must not survive.
        return { events: tracePage(97, 3).concat(roundPage(100, 10)), hasMore: true, nextSeq: 299, clearEpoch: 0, revision: 1 };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scope);

    expect(calls).toHaveLength(TIMELINE_DEFAULT_ROUNDS);
    expect(calls.every((call) => call.limit === TIMELINE_PAGE_EVENTS)).toBe(true);
    expect(calls.map((call) => call.beforeSeq)).toEqual([undefined, 500, 300]);
    const pane = store.pane(scope)!;
    // The partial round above the third one (seq 97-99) is dropped, so the
    // conversation never starts mid-turn.
    expect(pane.events[0]?.seq).toBe(100);
    expect(countRounds(pane.events)).toBeGreaterThanOrEqual(TIMELINE_DEFAULT_ROUNDS);
    expect(pane.hasMore).toBe(true);
  });

  it("reveals every round when a promoted side-chat fork requests full history", async () => {
    const allEvents = Array.from({ length: 8 }, (_, index) => {
      const seq = index + 1;
      return seq % 2 === 1
        ? makeEvent("t1", seq, { kind: "message", payload: { text: `question ${seq}` } })
        : makeEvent("t1", seq, { kind: "lifecycle", payload: { action: "turn.settled", result: { text: `reply ${seq}` } } });
    });
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": () => ({ events: allEvents, hasMore: false, nextSeq: 8, clearEpoch: 0, revision: 1 }),
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scope);
    expect(store.pane(scope)!.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);

    store.revealAllHistory(scope);
    await store.loadTimeline(scope);
    expect(store.pane(scope)!.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("scopes revealAllHistory to the promoted fork without widening main or other panes", async () => {
    const eventsFor = (threadId: string) => Array.from({ length: 8 }, (_, index) => {
      const seq = index + 1;
      return seq % 2 === 1
        ? makeEvent(threadId, seq, { kind: "message", payload: { text: `${threadId}-q${seq}` } })
        : makeEvent(threadId, seq, { kind: "lifecycle", payload: { action: "turn.settled", result: { text: `${threadId}-r${seq}` } } });
    });
    const fake = fakeClient({
      "threads.get": (input) => ({ thread: makeThread({ id: (input as { threadId: string }).threadId }) }),
      "threads.timeline.get": (input) => {
        const threadId = (input as { threadId: string }).threadId;
        return { events: eventsFor(threadId), hasMore: false, nextSeq: 8, clearEpoch: 0, revision: 1 };
      },
    });
    const store = createThreadEngine(fake.client);
    const main = { instanceId: "i1", threadId: "main" };
    const fork = { instanceId: "i1", threadId: "fork" };
    const other = { instanceId: "i1", threadId: "other" };
    for (const target of [main, fork, other]) await store.loadTimeline(target);
    for (const target of [main, fork, other]) {
      expect(store.pane(target)!.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);
      expect(store.pane(target)!.timelineRounds).toBeNull();
    }

    store.revealAllHistory(fork);
    await store.loadTimeline(fork);
    expect(store.pane(fork)!.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(store.pane(main)!.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(store.pane(other)!.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(store.pane(main)!.timelineRounds).toBeNull();
    expect(store.pane(other)!.timelineRounds).toBeNull();

    await store.loadTimeline(main);
    expect(store.pane(main)!.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(store.pane(other)!.events.map((event) => event.seq)).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it("stops at the page cap when a thread has no human round to count", async () => {
    let calls = 0;
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": (input) => {
        calls += 1;
        const before = (input as { beforeSeq?: number }).beforeSeq ?? 1_000_000;
        return { events: tracePage(before - TIMELINE_PAGE_EVENTS, TIMELINE_PAGE_EVENTS), hasMore: true, clearEpoch: 0, revision: 1 };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scope);
    expect(calls).toBe(TIMELINE_MAX_PAGES);
    expect(store.pane(scope)?.events).toHaveLength(TIMELINE_MAX_PAGES * TIMELINE_PAGE_EVENTS);
  });

  it("loads one whole round per older gesture and keeps the pane below it", async () => {
    const firstPage = [
      makeEvent("t1", 400),
      makeEvent("t1", 401, { kind: "trace" }),
      makeEvent("t1", 403),
      makeEvent("t1", 404, { kind: "trace" }),
      makeEvent("t1", 406),
      makeEvent("t1", 407, { kind: "trace" }),
    ];
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": (input) => {
        const before = (input as { beforeSeq?: number }).beforeSeq;
        if (before === undefined) {
          return { events: firstPage, hasMore: true, nextSeq: 407, clearEpoch: 0, revision: 1 };
        }
        if (before === 400) {
          return { events: roundPage(200, 200), hasMore: true, clearEpoch: 0, revision: 1 };
        }
        return { events: roundPage(100, 4), hasMore: false, clearEpoch: 0, revision: 1 };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scope);
    expect(store.pane(scope)!.events.map((event) => event.seq)).toEqual([400, 401, 403, 404, 406, 407]);

    await store.loadOlder(scope);
    const pane = store.pane(scope)!;
    // One gesture brings a whole round, starting exactly on its human message.
    expect(pane.events[0]?.seq).toBe(200);
    expect(pane.events).toHaveLength(206);
    expect(pane.hasMore).toBe(true);

    await store.loadOlder(scope);
    expect(store.pane(scope)!.events[0]?.seq).toBe(100);
    expect(store.pane(scope)!.hasMore).toBe(false);
  });

  it("offers the dropped partial round when the server says there is no more", async () => {
    // The newest page already carries three anchors, so the pager stops at one
    // request and trims the tail of the round above them. The server's own
    // `hasMore: false` describes the page, not that dropped tail: the pane must
    // still offer it, and one more gesture must fetch it.
    const newest = [
      makeEvent("t1", 1, { payload: { text: "tail of an older round", role: "assistant" } }),
      makeEvent("t1", 2, { payload: { text: "q1", role: "user" } }),
      makeEvent("t1", 3, { payload: { text: "a1", role: "assistant" } }),
      makeEvent("t1", 4, { payload: { text: "q2", role: "user" } }),
      makeEvent("t1", 5, { payload: { text: "a2", role: "assistant" } }),
      makeEvent("t1", 6, { payload: { text: "q3", role: "user" } }),
      makeEvent("t1", 7, { payload: { text: "a3", role: "assistant" } }),
    ];
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": (input) => {
        const before = (input as { beforeSeq?: number }).beforeSeq;
        return before === undefined
          ? { events: newest, hasMore: false, clearEpoch: 0, revision: 1 }
          : { events: [newest[0]!], hasMore: false, clearEpoch: 0, revision: 1 };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scope);

    expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(store.pane(scope)?.hasMore).toBe(true);

    await store.loadOlder(scope);
    expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(store.pane(scope)?.hasMore).toBe(false);
  });

  it("keeps a short history in one request", async () => {
    const calls: unknown[] = [];
    const fake = fakeClient({
      "threads.get": () => ({ thread: makeThread({ id: "t1" }) }),
      "threads.timeline.get": (input) => {
        calls.push(input);
        return { events: roundPage(1, 3), hasMore: false, clearEpoch: 0, revision: 1 };
      },
    });
    const store = createThreadEngine(fake.client);
    await store.loadTimeline(scope);
    expect(calls).toHaveLength(1);
    expect(store.pane(scope)?.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(store.pane(scope)?.hasMore).toBe(false);
  });
});
