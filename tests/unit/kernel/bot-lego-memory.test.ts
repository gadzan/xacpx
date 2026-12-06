import { expect, test } from "bun:test";

import type { ThreadEvent, ThreadMemorySnapshot, ThreadTurnBeforeEvent } from "../../../src/threads/types";
import { pluginMemory } from "../../../src/kernel/plugins/bot-lego/memory";

type Handler = (event: ThreadTurnBeforeEvent | { attemptId: string; status: "completed" }) => Promise<void>;

function scope(attemptId = "attempt-1") {
  return {
    threadId: "thread-1",
    turnId: "turn-current",
    workItemId: "work-1",
    attemptId,
    memberId: "member-1",
    clearEpoch: 0,
    attemptGeneration: 1,
  };
}

function event(seq: number, kind: string, payload: unknown, turnId = `turn-${seq}`): ThreadEvent {
  return {
    id: seq,
    seq,
    threadId: "thread-1",
    turnId,
    kind,
    actor: "assistant",
    payload,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function harness(snapshot: ThreadMemorySnapshot) {
  const handlers = new Map<string, Handler>();
  const advances: Array<{ expectedCursor: number; throughSeq: number }> = [];
  const ctx = {
    on: (name: string, handler: Handler) => { handlers.set(name, handler); },
    rpc: { register: () => undefined, dispatch: async () => ({}) },
    threads: {
      core: { getThread: () => ({ id: "thread-1", policy: { memory: "on" }, clearEpoch: 0 }) },
      memory: {
        snapshot: () => snapshot,
        advance: (input: { expectedCursor: number; throughSeq: number }) => {
          advances.push(input);
          return "advanced";
        },
      },
    },
  };
  pluginMemory(ctx as never);
  return { handlers, advances };
}

function beforeEvent(text = "new question"): ThreadTurnBeforeEvent {
  return {
    ...scope(),
    input: { text },
    profile: { id: "profile-1", name: "Bot", agent: "codex" },
    annotations: {},
  };
}

test("memory includes settled assistant replies and advances only when injected", async () => {
  const events = [
    event(1, "turn.settled", { result: { text: "the answer" } }),
    event(2, "message", { text: "the question" }),
    event(3, "message", { text: "current" }, "turn-current"),
  ];
  const { handlers, advances } = harness({ cursor: 0, throughSeq: 3, events });
  const before = beforeEvent();
  await handlers.get("thread/turn.before")!(before);
  expect(before.input.text).toContain("assistant: the answer");
  expect(before.input.text).toContain("assistant: the question");
  expect(before.annotations.memoryThroughSeq).toBe(2);

  await handlers.get("thread/after-turn")!({ attemptId: before.attemptId, status: "completed" });
  expect(advances.at(-1)).toMatchObject({ expectedCursor: 0, throughSeq: 2 });
});

test("memory never advances past messages skipped for the budget", async () => {
  const events = Array.from({ length: 10 }, (_, index) => event(index + 1, "message", { text: "x".repeat(3_000) }));
  const { handlers, advances } = harness({ cursor: 0, throughSeq: 10, events });
  const before = beforeEvent();
  await handlers.get("thread/turn.before")!(before);
  expect(before.input.text).toContain("[Conversation memory]");
  expect(before.annotations.memoryThroughSeq).toBe(0);

  await handlers.get("thread/after-turn")!({ attemptId: before.attemptId, status: "completed" });
  expect(advances.at(-1)).toMatchObject({ expectedCursor: 0, throughSeq: 0 });
});

test("memory leaves the cursor untouched when nothing fits", async () => {
  const events = [event(1, "message", { text: "hello" })];
  const { handlers, advances } = harness({ cursor: 0, throughSeq: 1, events });
  const before = beforeEvent("x".repeat(200_000));
  await handlers.get("thread/turn.before")!(before);
  expect(before.input.text).toBe("x".repeat(200_000));
  expect(before.annotations).toEqual({});

  await handlers.get("thread/after-turn")!({ attemptId: before.attemptId, status: "completed" });
  expect(advances).toEqual([]);
});
