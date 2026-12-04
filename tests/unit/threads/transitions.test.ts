import { describe, expect, it } from "bun:test";
import {
  aggregateTurnStatus,
  assertAttemptTransition,
  assertTurnTransition,
  assertWorkItemTransition,
  recoveryAction,
} from "../../../src/threads/transitions";

describe("thread transitions", () => {
  it("rejects illegal state changes", () => {
    expect(() => assertTurnTransition("completed", "running")).toThrow("cannot transition");
    expect(() => assertWorkItemTransition("completed", "running")).toThrow("cannot transition");
    expect(() => assertAttemptTransition("completed", "started")).toThrow("cannot transition");
    expect(() => assertAttemptTransition("claimed", "failed")).not.toThrow();
    expect(() => assertTurnTransition("indeterminate", "cancelled")).not.toThrow();
    expect(() => assertWorkItemTransition("indeterminate", "cancelled")).not.toThrow();
    expect(() => assertAttemptTransition("indeterminate", "cancelled")).not.toThrow();
  });

  it("distinguishes requeue, bounded retry, and indeterminate recovery", () => {
    expect(recoveryAction({ status: "claimed", started: false, sideEffectClass: "mutating", startedAttempts: 0 })).toBe("requeue");
    expect(recoveryAction({
      status: "started",
      started: true,
      sideEffectClass: "read-only",
      provenance: "declared-enforced",
      startedAttempts: 1,
    })).toBe("retry");
    expect(recoveryAction({
      status: "started",
      started: true,
      sideEffectClass: "read-only",
      provenance: "declared-enforced",
      startedAttempts: 2,
    })).toBe("indeterminate");
    expect(recoveryAction({ status: "started", started: true, sideEffectClass: "mutating", startedAttempts: 1 })).toBe("indeterminate");
  });

  it("aggregates turn status conservatively", () => {
    expect(aggregateTurnStatus(["completed", "completed"])).toBe("completed");
    expect(aggregateTurnStatus(["completed", "queued"])).toBe("running");
    expect(aggregateTurnStatus(["failed", "completed"])).toBe("failed");
    expect(aggregateTurnStatus(["failed", "queued"])).toBe("running");
    expect(aggregateTurnStatus(["cancelled", "completed"])).toBe("completed");
    expect(aggregateTurnStatus(["cancelled", "cancelled"])).toBe("cancelled");
    expect(aggregateTurnStatus(["indeterminate", "completed"])).toBe("indeterminate");
    expect(aggregateTurnStatus(["indeterminate", "queued"])).toBe("running");
  });
});
