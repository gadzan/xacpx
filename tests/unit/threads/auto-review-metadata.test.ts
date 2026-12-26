import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { toRpcInteraction, type InteractionPayload } from "../../../src/threads/plugin/protocol";
import { openThreadServices } from "../../../src/threads";
import { appendEvent } from "../../../src/threads/plugin/store";
import { parseRemoteExecCallPayload } from "../../../packages/relay-protocol/src/remote-validators";

// AUTO-013 PR-2 residual compatibility: the three Tier-2 metadata keys are
// forward-only optional fields across InteractionPayload (local + RPC),
// the SQLite events round-trip, and the Hub remote-validator whitelist.
// Old payloads without the keys stay valid; old validators reject the
// unknown keys by design rather than silently dropping them.

describe("InteractionPayload three-key forward compatibility", () => {
  const base: InteractionPayload = {
    id: "ix-1", kind: "permission", prompt: "Allow?", threadId: "th-1", turnId: "tu-1", workItemId: "wi-1", status: "open",
  };
  it("legacy payload without the keys round-trips unchanged", () => {
    expect(toRpcInteraction(base)).toEqual(base);
  });
  it("payload with all three keys survives toRpcInteraction", () => {
    const full: InteractionPayload = {
      ...base,
      autoReviewReason: "needs a look",
      autoReviewUnavailable: true,
      autoReviewUnavailableReason: "quota_exhausted",
    };
    const rpc = toRpcInteraction(full) as unknown as Record<string, unknown>;
    expect(rpc.autoReviewReason).toBe("needs a look");
    expect(rpc.autoReviewUnavailable).toBe(true);
    expect(rpc.autoReviewUnavailableReason).toBe("quota_exhausted");
  });
  it("unavailable flag without a reason still forwards", () => {
    const rpc = toRpcInteraction({ ...base, autoReviewUnavailable: true }) as unknown as Record<string, unknown>;
    expect(rpc.autoReviewUnavailable).toBe(true);
    expect("autoReviewUnavailableReason" in rpc).toBe(false);
  });
});

describe("SQLite events round-trip of the three keys", () => {
  it("interaction events persist and read back the keys verbatim", () => {
    const dir = mkdtempSync(join(tmpdir(), "auto013-meta-"));
    const services = openThreadServices(":memory:");
    try {
      const created = services.threads.createBundle({
        ownerInstanceId: "i1",
        thread: { kind: "direct", title: "T" },
        workspace: { ensure: { id: "ws", name: "ws", path: dir } },
        members: [{ profile: { ensure: { id: "pf", name: "A", agent: "codex", driver: "codex" } }, role: "lead" }],
      });
      const threadId = created.thread.id;
      const now = new Date().toISOString();
      services.db.transaction((db) => db.run(
        "INSERT INTO turns (id, thread_id, kind, status, request_id, clear_epoch, created_at, updated_at) VALUES ('tu-1', ?, 'chat', 'running', 'req-1', 0, ?, ?)",
        [threadId, now, now],
      ), "immediate");
      const payload: InteractionPayload = {
        id: "ix-1", kind: "permission", prompt: "Allow?", threadId, turnId: "tu-1", workItemId: "wi-1", status: "open",
        autoReviewReason: "quota hit",
        autoReviewUnavailable: true,
        autoReviewUnavailableReason: "quota_exhausted",
      };
      services.db.transaction((db) => appendEvent(db, threadId, { turnId: "tu-1", kind: "interaction", actor: "runtime", payload }), "immediate");
      const row = services.db.transaction((db) => db.get<{ payload_json: string }>(
        "SELECT payload_json FROM events WHERE kind = 'interaction' ORDER BY seq DESC LIMIT 1", [],
      ), "deferred");
      const read = JSON.parse(row!.payload_json) as InteractionPayload;
      expect(read.autoReviewReason).toBe("quota hit");
      expect(read.autoReviewUnavailable).toBe(true);
      expect(read.autoReviewUnavailableReason).toBe("quota_exhausted");
      expect(toRpcInteraction(read)).toEqual(payload);
    } finally { services.threads.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("Hub remote-validator whitelist", () => {
  // parseRemoteExecCallPayload takes the flat {leaseId, callId, runId?,
  // method, params} shape (not the nested relay envelope).
  const call = (params: Record<string, unknown>) => ({
    leaseId: "l1", callId: "c1", runId: "r1",
    method: "resolvePermissionRequest", params,
  });
  const baseParams = {
    logicalSessionId: "lid", sessionKey: "sk", requestId: "rq",
    toolCallId: "tc", policyGeneration: 1, workerGeneration: "wg", interactionId: "ix-1",
  };
  it("accepts the three keys on a permission payload", () => {
    const parsed = parseRemoteExecCallPayload(call({
      ...baseParams,
      autoReviewReason: "r".repeat(240),
      autoReviewUnavailable: true,
      autoReviewUnavailableReason: "timeout",
    }));
    expect(parsed).not.toBeNull();
  });
  it("still rejects unknown keys; reason length is bounded at the RPC schema layer", () => {
    expect(parseRemoteExecCallPayload(call({ ...baseParams, sneaky: "x" }))).toBeNull();
    // The validator whitelist is key-level only: a 241-char reason passes
    // the Hub gate but is rejected by the interaction RPC schema (max 240,
    // pinned in entities.ts) before it can reach a card.
    expect(parseRemoteExecCallPayload(call({ ...baseParams, autoReviewReason: "r".repeat(241) }))).not.toBeNull();
  });
});
