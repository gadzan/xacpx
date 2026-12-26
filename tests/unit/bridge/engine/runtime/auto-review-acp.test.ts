import { describe, expect, it } from "bun:test";

import { AcpAutoReviewer, type AcpReviewerEngine } from "../../../../../src/bridge/engine/runtime/auto-review-acp-reviewer";
import type { EnginePromptInput, EngineSessionInput } from "../../../../../src/bridge/engine/runtime-engine-contract";

// AUTO-013 PR-2 ACP fallback isolation (AUTO-003 K6 + §6 ACP budget): pooled
// read-only sessions only — forced plan gear, deny-all baseline, autoDeny *,
// zero MCP, context discarded around every review, concurrency cap 4,
// 60s/5-failure circuit breaker, abort synced to the reviewed turn.

interface FakeEngine extends AcpReviewerEngine {
  ops: string[];
  ensured: EngineSessionInput[];
  prompts: EnginePromptInput[];
  cancels: EngineSessionInput[];
  removed: EngineSessionInput[];
  handler: (input: EnginePromptInput) => Promise<{ text: string }>;
}

function fakeEngine(handler: FakeEngine["handler"]): FakeEngine {
  const engine: FakeEngine = {
    ops: [], ensured: [], prompts: [], cancels: [], removed: [], handler,
    ensureSession: async (input: EngineSessionInput) => { engine.ops.push("ensure"); engine.ensured.push(input); return {}; },
    prompt: async (input: EnginePromptInput) => { engine.ops.push("prompt"); engine.prompts.push(input); return engine.handler(input); },
    cancel: async (input: EngineSessionInput) => { engine.ops.push("cancel"); engine.cancels.push(input); return {}; },
    removeSession: async (input: EngineSessionInput) => { engine.ops.push("remove"); engine.removed.push(input); return {}; },
  };
  return engine;
}

const neverAbort = new AbortController().signal;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); };

describe("AcpAutoReviewer isolation contract", () => {
  it("ensures a forced read-only zero-MCP reviewer session, discards context around the review", async () => {
    const engine = fakeEngine(async () => ({ text: '{"verdict":"allow"}' }));
    const reviewer = new AcpAutoReviewer({ engine });
    const port = reviewer.portFor("codex", "/repo");
    const reply = await port.review("secret-prompt", neverAbort);
    expect(reply).toBe('{"verdict":"allow"}');
    // Discard-before-reuse + discard-after: remove, ensure, prompt, remove.
    expect(engine.ops).toEqual(["remove", "ensure", "prompt", "remove"]);
    const input = engine.ensured[0]!;
    expect(input.autoReviewSession).toBe(true);
    expect(input.permissionMode).toBe("deny-all");
    expect(input.permissionPolicy).toEqual({ autoDeny: ["*"] });
    expect(input.threadPermissionMode).toBe("plan");
    expect((input as Record<string, unknown>).mcpCoordinatorSession).toBeUndefined();
    expect(input.logicalSessionId).toBe("auto-review:codex");
    // The reviewed prompt travels only on the pooled reviewer logical
    // session — it is never addressed to a user thread.
    expect(engine.prompts[0]?.logicalSessionId).toBe("auto-review:codex");
    expect(engine.prompts[0]?.text).toBe("secret-prompt");
  });

  it("guardPermission hard-rejects reviewer-session tool requests and counts attempts", async () => {
    const engine = fakeEngine(async () => ({ text: "ok" }));
    const reviewer = new AcpAutoReviewer({ engine });
    await reviewer.portFor("codex", "/repo").review("p", neverAbort);
    expect(reviewer.isReviewerSession("auto-review:codex")).toBe(true);
    expect(reviewer.guardPermission("auto-review:codex")).toBe("reject");
    expect(reviewer.reviewerToolAttempts).toBe(1);
    expect(reviewer.guardPermission("some-user-session")).toBeUndefined();
    expect(reviewer.reviewerToolAttempts).toBe(1);
  });

  it("concurrency cap 4: distinct pooled slots, fifth review fails fast", async () => {
    const resolvers: Array<(v: { text: string }) => void> = [];
    const engine = fakeEngine(() => new Promise<{ text: string }>((r) => resolvers.push(r)));
    const reviewer = new AcpAutoReviewer({ engine });
    const port = reviewer.portFor("codex", "/repo");
    const pending = [0, 1, 2, 3].map(() => port.review("p", neverAbort));
    await flush(); await flush();
    expect(engine.prompts).toHaveLength(4);
    const lids = new Set(engine.prompts.map((p) => p.logicalSessionId));
    expect(lids.size).toBe(4);
    await expect(port.review("overflow", neverAbort)).rejects.toThrow(/cap|exhausted/);
    for (const r of resolvers) r({ text: "ok" });
    await Promise.all(pending);
  });

  it("circuit breaker: 5 failures in 60s opens it; after cool-down one probe may succeed", async () => {
    let t = 1_000_000;
    let fail = true;
    const engine = fakeEngine(async () => { if (fail) throw new Error("boom"); return { text: "ok" }; });
    const reviewer = new AcpAutoReviewer({ engine, now: () => t });
    const port = reviewer.portFor("codex", "/repo");
    for (let i = 0; i < 5; i++) await expect(port.review("p", neverAbort)).rejects.toThrow("boom");
    expect(engine.prompts).toHaveLength(5);
    // Open: no new prompt reaches the engine.
    await expect(port.review("p", neverAbort)).rejects.toThrow(/breaker/);
    expect(engine.prompts).toHaveLength(5);
    // Cool-down elapsed: a single half-open probe goes through and closes it.
    t += 61_000;
    fail = false;
    await expect(port.review("p", neverAbort)).resolves.toBe("ok");
    await expect(port.review("p", neverAbort)).resolves.toBe("ok");
  });

  it("outer abort syncs to a reviewer cancel and discards the late reply", async () => {
    let resolvePrompt: ((v: { text: string }) => void) | undefined;
    const engine = fakeEngine(() => new Promise<{ text: string }>((r) => { resolvePrompt = r; }));
    const reviewer = new AcpAutoReviewer({ engine });
    const controller = new AbortController();
    const pending = reviewer.portFor("codex", "/repo").review("p", controller.signal);
    await flush();
    controller.abort();
    expect(engine.cancels).toHaveLength(1);
    expect(engine.cancels[0]?.logicalSessionId).toBe("auto-review:codex");
    resolvePrompt!({ text: '{"verdict":"allow"}' });
    await expect(pending).rejects.toThrow(/abort/i);
  });

  it("concurrent reviews on one agent never share a pooled session", async () => {
    const resolvers: Array<(v: { text: string }) => void> = [];
    const engine = fakeEngine(() => new Promise<{ text: string }>((r) => resolvers.push(r)));
    const reviewer = new AcpAutoReviewer({ engine });
    const port = reviewer.portFor("claude", "/repo");
    const a = port.review("a", neverAbort);
    const b = port.review("b", neverAbort);
    await flush(); await flush();
    const lids = engine.prompts.map((p) => p.logicalSessionId);
    expect(new Set(lids).size).toBe(2);
    for (const r of resolvers) r({ text: "ok" });
    await Promise.all([a, b]);
    // Both slots return to the pool for reuse.
    const c = port.review("c", neverAbort);
    await flush(); await flush();
    expect(engine.prompts).toHaveLength(3);
    resolvers[2]!({ text: "ok" });
    await c;
  });
});
