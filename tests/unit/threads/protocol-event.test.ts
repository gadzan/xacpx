import { describe, expect, it } from "bun:test";
import { toRpcEvent } from "../../../src/threads/plugin/protocol";
import type { ThreadEvent } from "../../../src/threads/types";

function event(overrides: Partial<ThreadEvent> = {}): ThreadEvent {
  return {
    id: 7,
    seq: 3,
    threadId: "th",
    turnId: "turn",
    workItemId: "item",
    kind: "turn.settled",
    actor: "owner",
    payload: { status: "completed", turnStatus: "completed", turnTerminal: true },
    createdAt: "2026-12-04T00:00:00.000Z",
    ...overrides,
  };
}

describe("thread RPC event projection", () => {
  it("adds the lifecycle action without mutating the stored payload", () => {
    const stored = event();
    const projected = toRpcEvent(stored);
    expect(projected.kind).toBe("lifecycle");
    expect(projected.payload).toMatchObject({
      status: "completed",
      turnStatus: "completed",
      turnTerminal: true,
      action: "turn.settled",
    });
    expect(stored.payload).not.toHaveProperty("action");
  });

  it("keeps an explicit action and supports non-object payloads", () => {
    expect(toRpcEvent(event({ payload: { action: "custom", status: "failed" } })).payload)
      .toMatchObject({ action: "custom", status: "failed" });
    expect(toRpcEvent(event({ kind: "thread.updated", payload: null })).payload).toBeNull();
  });
});
