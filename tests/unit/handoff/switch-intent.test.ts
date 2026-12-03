import { describe, expect, test } from "bun:test";

import {
  classifySwitchPlan,
  commitSwitchIntentCas,
  PendingHandoffRegistry,
  registerSwitchIntent,
} from "../../../src/handoff/switch-intent";
import { HANDOFF_MARKER } from "../../../src/handoff/agent-handoff";

describe("switch intents", () => {
  test("registration bumps monotonic revisions and preserves the epoch", () => {
    const first = registerSwitchIntent(undefined, { agent: "codex", model: "gpt-5" }, { clearEpoch: 3 });
    expect(first.revision).toBe(1);
    const second = registerSwitchIntent(first, { agent: "codex", model: "gpt-6" }, { reason: "better" });
    expect(second.revision).toBe(2);
    expect(second.clearEpoch).toBe(3);
    expect(second.reason).toBe("better");
  });

  test("registration exposes a persistent revision floor for cancelled intents", () => {
    const resumed = registerSwitchIntent(undefined, { agent: "codex", model: "gpt-7" }, { revision: 9 });
    expect(resumed.revision).toBe(9);
    expect(registerSwitchIntent(resumed, { agent: "codex", model: "gpt-8" }).revision).toBe(10);
  });

  test("concurrent reselection wins the CAS race and the stale commit loses", () => {
    const base = registerSwitchIntent(undefined, { agent: "codex", model: "a" });
    // Two UI turns fork from the same registered intent.
    const winner = commitSwitchIntentCas(base, base.revision, { agent: "codex", model: "b" });
    expect(winner.ok).toBe(true);
    if (!winner.ok) throw new Error("expected CAS success");
    expect(winner.record.revision).toBe(base.revision + 1);
    // The loser still presents the original revision: conflict, nothing mutated.
    const loser = commitSwitchIntentCas(winner.record, base.revision, { agent: "codex", model: "c" });
    expect(loser.ok).toBe(false);
    if (loser.ok) throw new Error("expected CAS conflict");
    expect(loser.current.target.model).toBe("b");
    // Presenting the fresh revision succeeds again.
    const retry = commitSwitchIntentCas(winner.record, winner.record.revision, { agent: "codex", model: "c" });
    expect(retry.ok).toBe(true);
  });
});

describe("classifySwitchPlan", () => {
  const current = { instanceId: "a", agent: "codex", model: "gpt-5", effort: "medium" };

  test("identical target is a noop", () => {
    expect(
      classifySwitchPlan(current, { agent: "codex", model: "gpt-5", effort: "medium" }, { hotModelSwitch: true, resumable: true }),
    ).toEqual({ kind: "noop" });
  });

  test("omitted model and effort preserve the current same-agent selection", () => {
    expect(classifySwitchPlan(current, { agent: "codex" }, { hotModelSwitch: true, resumable: true })).toEqual({ kind: "noop" });
    expect(classifySwitchPlan(current, { agent: "codex", effort: "high" }, { hotModelSwitch: true, resumable: true })).toEqual({ kind: "hot", changes: ["effort"] });
  });

  test("explicit reset flags rebuild on adapter defaults", () => {
    expect(classifySwitchPlan(current, { agent: "codex", resetModel: true }, { hotModelSwitch: true, resumable: true })).toEqual({
      kind: "rebuild", reason: "hot-switch-unsupported", fallback: "full-handoff",
    });
  });

  test("model-only change with hot support stays live", () => {
    expect(
      classifySwitchPlan(current, { agent: "codex", model: "gpt-6", effort: "medium" }, { hotModelSwitch: true, resumable: true }),
    ).toEqual({ kind: "hot", changes: ["model"] });
  });

  test("model change without hot support rebuilds with a full handoff", () => {
    expect(
      classifySwitchPlan(current, { agent: "codex", model: "gpt-6" }, { hotModelSwitch: false, resumable: true }),
    ).toEqual({ kind: "rebuild", reason: "hot-switch-unsupported", fallback: "full-handoff" });
  });

  test("same-machine engine change may resume from a parked anchor", () => {
    const anchor = { agentSessionId: "sess-1", transportSession: "t-1" };
    expect(
      classifySwitchPlan(current, { agent: "claude" }, { hotModelSwitch: true, resumable: true }, anchor),
    ).toEqual({ kind: "rebuild", reason: "engine-changed", resumeAnchor: anchor, fallback: "full-handoff" });
  });

  test("same-machine engine change without an anchor still rebuilds deterministically", () => {
    expect(classifySwitchPlan(current, { agent: "claude" }, { hotModelSwitch: true, resumable: true })).toEqual({
      kind: "rebuild",
      reason: "resume-anchor-missing",
      fallback: "full-handoff",
    });
  });

  test("cross-machine moves never reuse parked sessions", () => {
    const anchor = { agentSessionId: "sess-1" };
    const plan = classifySwitchPlan(
      current,
      { instanceId: "b", agent: "codex", model: "gpt-5" },
      { hotModelSwitch: true, resumable: true },
      anchor,
    );
    expect(plan).toEqual({ kind: "rebuild", reason: "cross-machine", fallback: "full-handoff" });
    if (plan.kind === "rebuild") expect(plan.resumeAnchor).toBeUndefined();
  });
});

describe("PendingHandoffRegistry", () => {
  test("full lifecycle: set, peek, prepend, consume, tombstone sweep", () => {
    const registry = new PendingHandoffRegistry();
    registry.setPendingHandoff("s1", { text: "HANDOFF", clearEpoch: 1, revision: 2 });
    expect(registry.peek("s1", 1)?.text).toBe("HANDOFF");
    // Prepending never mutates the stored user message: it only builds dispatch text.
    expect(registry.prependHandoffToUserMessage("s1", "hello", 1)).toBe(`${HANDOFF_MARKER}HANDOFF\n\nhello`);
    expect(registry.peek("s1", 1)?.text).toBe("HANDOFF");
    expect(registry.prependHandoffToUserMessage("s1", "", 1)).toBe(`${HANDOFF_MARKER}HANDOFF`);
    // Only an accepted dispatch consumes.
    expect(registry.markConsumed("s1", 1)).toBe(true);
    expect(registry.peek("s1", 1)).toBeUndefined();
    expect(registry.prependHandoffToUserMessage("s1", "hello", 1)).toBe("hello");
    expect(registry.sweepTombstones(Date.now() + 60_000, 1000)).toBe(1);
    expect(registry.size).toBe(0);
  });

  test("clear epoch voids stale handoffs", () => {
    const registry = new PendingHandoffRegistry();
    registry.setPendingHandoff("s1", { text: "OLD", clearEpoch: 1 });
    expect(registry.peek("s1", 2)).toBeUndefined();
    expect(registry.markConsumed("s1", 2)).toBe(false);
    expect(registry.prependHandoffToUserMessage("s1", "hi", 2)).toBe("hi");
  });

  test("rebuilds from the last agent_switch boundary only", () => {
    const registry = new PendingHandoffRegistry();
    const rebuilt = registry.rebuildFromBoundary("s1", [
      { kind: "agent_switch", text: "FIRST", clearEpoch: 1 },
      { kind: "agent_switch", text: "SECOND", clearEpoch: 1 },
    ]);
    expect(rebuilt).toEqual({ restored: true, text: "SECOND" });
    expect(registry.peek("s1", 1)?.text).toBe("SECOND");

    // A newer user message voids the boundary…
    expect(
      registry.rebuildFromBoundary("s2", [
        { kind: "agent_switch", text: "STALE", clearEpoch: 2 },
        { kind: "user_message" },
      ]).restored,
    ).toBe(false);
    // …as does a clear.
    expect(
      registry.rebuildFromBoundary("s3", [{ kind: "agent_switch", text: "STALE", clearEpoch: 2 }, { kind: "clear" }])
        .restored,
    ).toBe(false);
    expect(registry.rebuildFromBoundary("s4", []).restored).toBe(false);
  });

  test("compose merges fork handoffs skipping empties", () => {
    expect(PendingHandoffRegistry.compose(["parent", "", undefined, "child"])).toBe("parent\n\nchild");
    expect(PendingHandoffRegistry.compose([])).toBe("");
  });
});
