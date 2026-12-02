import { describe, expect, test } from "bun:test";

import {
  ParkedEngineRegistry,
  parkedEngineKeyOf,
} from "../../../src/handoff/parked-engines";

const KEY = { instanceId: "a", agent: "codex", agentLaunchKey: "codex --v1", cwd: "/tmp/ws" };

describe("ParkedEngineRegistry", () => {
  test("parks, looks up without removing, and evicts on resume failure", () => {
    const registry = new ParkedEngineRegistry();
    const encoded = registry.park({ ...KEY, agentSessionId: "sess-9", anchorSeq: 42 });
    expect(encoded).toBe(parkedEngineKeyOf(KEY));
    expect(registry.lookup(KEY)?.agentSessionId).toBe("sess-9");
    // Lookup is non-destructive: a second lookup still finds the anchor.
    expect(registry.lookup(encoded)?.anchorSeq).toBe(42);
    expect(registry.size).toBe(1);
    expect(registry.evict(KEY)).toBe(true);
    expect(registry.lookup(KEY)).toBeUndefined();
    expect(registry.evict(KEY)).toBe(false);
  });

  test("keys are unambiguous across machines, agents, launch keys, and cwds", () => {
    const registry = new ParkedEngineRegistry();
    registry.park({ ...KEY, agentSessionId: "s1", anchorSeq: 1 });
    registry.park({ ...KEY, instanceId: "b", agentSessionId: "s2", anchorSeq: 1 });
    registry.park({ ...KEY, agent: "claude", agentSessionId: "s3", anchorSeq: 1 });
    registry.park({ ...KEY, cwd: "/tmp/other", agentSessionId: "s4", anchorSeq: 1 });
    expect(registry.size).toBe(4);
    expect(registry.lookup({ ...KEY, instanceId: "b" })?.agentSessionId).toBe("s2");
  });

  test("prunes stale anchors by age or predicate", () => {
    const registry = new ParkedEngineRegistry();
    registry.park({ ...KEY, agentSessionId: "old", anchorSeq: 1 });
    expect(registry.pruneOlderThan(Date.now() + 1000)).toBe(1);
    registry.park({ ...KEY, agentSessionId: "keep", anchorSeq: 2 });
    registry.park({ ...KEY, cwd: "/tmp/drop", agentSessionId: "drop", anchorSeq: 3 });
    expect(registry.prune((anchor) => anchor.cwd === "/tmp/drop")).toBe(1);
    expect(registry.list().map((anchor) => anchor.agentSessionId)).toEqual(["keep"]);
  });
});
