import { randomUUID } from "node:crypto";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { recordValue } from "../../../threads/plugin/store.js";
import { toThread, type ThreadRow } from "../../../threads/rows.js";
import type { Thread } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { McpPlugin } from "../mcp-plugin.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import { CollabStore } from "./collab-store.js";
import {
  COLLAB_BUS_PLUGIN_ID,
  DEFAULT_COLLAB_DEPTH_LIMIT,
  MAX_COLLAB_DEPTH,
  MAX_COLLAB_ROUNDS,
  type CollabEnvelope,
  type CollabMode,
  type CollabThreadKind,
  type CollabVerdict,
} from "./ids.js";

export interface CollabBusPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  stateDir: string;
}

const idField = s.string().min(1).max(200);
const instanceField = s.string().min(1).max(200);
const textField = s.string().min(1).max(100_000);

const envelopeSchema = s.object({
  id: idField,
  sourceThreadId: idField,
  sourceTitle: s.string().max(500),
  sourceKind: s.enum("session", "direct", "group", "topic"),
  targetThreadId: idField,
  targetTitle: s.string().max(500),
  targetKind: s.enum("session", "direct", "group", "topic"),
  mode: s.enum("message", "broadcast", "delegate", "handoff", "review_request", "review_verdict"),
  status: s.enum("sent", "running", "completed", "failed", "cancelled"),
  correlationId: idField,
  parentEnvelopeId: idField.optional(),
  depth: s.number().int().min(0),
  autoReturn: s.boolean(),
  round: s.number().int().min(1).optional(),
  maxRounds: s.number().int().min(1).optional(),
  verdict: s.enum("request", "approve", "request_changes").optional(),
  summary: s.string().max(100_000),
  targetTurnId: idField.optional(),
  replyText: s.string().optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
  settledAt: s.string().optional(),
});

const sendRpc = defineRpc(
  "plugin.collab.send",
  "collab",
  s.object({
    instanceId: instanceField,
    sourceThreadId: idField,
    targetThreadIds: s.array(idField).min(1).max(50),
    text: textField,
    mode: s.enum("message", "broadcast").optional(),
    correlationId: idField.optional(),
    parentEnvelopeId: idField.optional(),
  }),
  s.object({ envelopes: s.array(envelopeSchema).max(50) }),
);

const delegateRpc = defineRpc(
  "plugin.collab.delegate",
  "collab",
  s.object({
    instanceId: instanceField,
    sourceThreadId: idField,
    targetThreadId: idField,
    task: textField,
    expectFormat: s.string().max(4_000).optional(),
    autoReturn: s.boolean().optional(),
    correlationId: idField.optional(),
    parentEnvelopeId: idField.optional(),
    maxDepth: s.number().int().min(0).max(MAX_COLLAB_DEPTH).optional(),
  }),
  s.object({ envelope: envelopeSchema }),
);

const handoffRpc = defineRpc(
  "plugin.collab.handoff",
  "collab",
  s.object({
    instanceId: instanceField,
    sourceThreadId: idField,
    targetThreadId: idField,
    summary: textField,
    includeRecentMessages: s.number().int().min(0).max(20).optional(),
    correlationId: idField.optional(),
  }),
  s.object({ envelope: envelopeSchema }),
);

const reviewLoopRpc = defineRpc(
  "plugin.collab.reviewLoop",
  "collab",
  s.object({
    instanceId: instanceField,
    sourceThreadId: idField,
    targetThreadId: idField,
    prompt: textField,
    round: s.number().int().min(1).optional(),
    maxRounds: s.number().int().min(1).max(MAX_COLLAB_ROUNDS).optional(),
    verdict: s.enum("request", "approve", "request_changes").optional(),
    correlationId: idField.optional(),
    parentEnvelopeId: idField.optional(),
  }),
  s.object({ envelope: envelopeSchema }),
);

const listRpc = defineRpc(
  "plugin.collab.list",
  "collab",
  s.object({
    instanceId: instanceField,
    threadId: idField.optional(),
    direction: s.enum("in", "out", "all").optional(),
    mode: s.enum("message", "broadcast", "delegate", "handoff", "review_request", "review_verdict").optional(),
    status: s.enum("sent", "running", "completed", "failed", "cancelled").optional(),
    correlationId: idField.optional(),
    limit: s.number().int().min(1).max(500).optional(),
  }),
  s.object({ envelopes: s.array(envelopeSchema).max(500) }),
);

const getRpc = defineRpc(
  "plugin.collab.get",
  "collab",
  s.object({ instanceId: instanceField, envelopeId: idField }),
  s.object({ envelope: envelopeSchema }),
);

const cancelRpc = defineRpc(
  "plugin.collab.cancel",
  "collab",
  s.object({ instanceId: instanceField, envelopeId: idField }),
  s.object({ envelope: envelopeSchema }),
);

const graphRpc = defineRpc(
  "plugin.collab.graph",
  "collab",
  s.object({
    instanceId: instanceField,
    threadId: idField.optional(),
    limit: s.number().int().min(1).max(500).optional(),
  }),
  s.object({
    nodes: s.array(s.object({
      threadId: idField,
      title: s.string().max(500),
      kind: s.enum("session", "direct", "group", "topic"),
    })).max(500),
    edges: s.array(s.object({
      id: idField,
      sourceThreadId: idField,
      targetThreadId: idField,
      mode: s.enum("message", "broadcast", "delegate", "handoff", "review_request", "review_verdict"),
      status: s.enum("sent", "running", "completed", "failed", "cancelled"),
      updatedAt: s.string(),
    })).max(500),
  }),
);

const stringSchema = (max = 100_000) => s.string().min(1).max(max);

export const collabBusPlugin: KernelPlugin<CollabBusPluginOptions> = (ctx, options) => {
  const db = ctx.db as unknown as DbService;
  const local = () => options.getInstanceId?.() ?? options.instanceId ?? "local";
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "collab bus requires plugin storage");
  const store = new CollabStore(ctx.storage.openSqlite("collab"));
  const pendingTurns = new Map<string, string>();
  const TERMINAL_ENVELOPE_STATUSES = new Set<CollabEnvelope["status"]>(["completed", "failed", "cancelled"]);

  /**
   * `pendingTurns` is a volatile fast path: a normal kernel unload drops it,
   * while the envelope still carries `target_turn_id` in SQLite. Recover that
   * durable link only for this instance and the same target thread, and never
   * return a settled envelope to a late turn hook.
   */
  const envelopeForTurn = (turnId: string, threadId: string): CollabEnvelope | undefined => {
    const instanceId = local();
    const pendingId = pendingTurns.get(turnId);
    if (pendingId) {
      const pending = store.get(instanceId, pendingId);
      if (pending && pending.targetTurnId === turnId && pending.targetThreadId === threadId) return pending;
    }
    return store.byTargetTurn(turnId, instanceId).find((envelope) =>
      envelope.targetThreadId === threadId && !TERMINAL_ENVELOPE_STATUSES.has(envelope.status));
  };

  const readThread = (instanceId: string, threadId: string): Thread => {
    assertLocalInstance(instanceId, local());
    const row = db.transaction((session) => session.get<ThreadRow>(
      "SELECT * FROM threads WHERE id = ?", [threadId],
    ), "deferred");
    if (!row) throw new RpcError("not-found", `thread not found: ${threadId}`);
    const thread = toThread(row);
    const policyInstance = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
    if (policyInstance && policyInstance !== "local" && policyInstance !== instanceId) {
      throw new RpcError("not-found", `thread not found: ${threadId}`);
    }
    return thread;
  };

  const threadKind = (thread: Thread): CollabThreadKind => thread.kind;

  const readRecentMessages = (threadId: string, count: number): Array<{ role: string; text: string }> => {
    if (count <= 0) return [];
    const rows = db.transaction((session) => session.all<{ kind: string; actor: string; payload_json: string }>(
      `SELECT kind, actor, payload_json FROM events
       WHERE thread_id = ? AND kind IN ('message', 'trace') ORDER BY seq DESC LIMIT ?`,
      [threadId, Math.max(count * 4, count)],
    ), "deferred");
    const messages: Array<{ role: string; text: string }> = [];
    for (const row of rows) {
      let payload: Record<string, unknown>;
      try { payload = recordValue(JSON.parse(row.payload_json)); } catch { continue; }
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text.trim()) continue;
      const role = typeof payload.role === "string" && payload.role
        ? payload.role
        : row.actor === "human" ? "user" : "assistant";
      messages.push({ role, text });
      if (messages.length >= count) break;
    }
    return messages.reverse();
  };

  const dispatchSend = async (parts: {
    instanceId: string;
    threadId: string;
    text: string;
    requestId: string;
  }): Promise<{ turnId: string }> => {
    const result = await ctx.rpc.dispatch("turns.send", {
      instanceId: parts.instanceId,
      threadId: parts.threadId,
      text: parts.text,
      requestId: parts.requestId,
    }) as { turn?: { id?: string }; event?: unknown };
    const turnId = result.turn?.id;
    if (!turnId) throw new RpcError("collab-dispatch-failed", "turns.send did not return a turn id");
    return { turnId };
  };

  interface ChainInfo {
    depth: number;
    correlationId: string;
  }

  const resolveChain = (instanceId: string, parentEnvelopeId: string | undefined, correlationId: string | undefined): ChainInfo => {
    if (!parentEnvelopeId) return { depth: 0, correlationId: correlationId ?? randomUUID() };
    const parent = store.get(instanceId, parentEnvelopeId);
    if (!parent) throw new RpcError("not-found", `parent envelope not found: ${parentEnvelopeId}`);
    return { depth: parent.depth + 1, correlationId: correlationId ?? parent.correlationId };
  };

  const assertNoLoop = (instanceId: string, sourceThreadId: string, targetThreadId: string, parentEnvelopeId: string | undefined): void => {
    if (sourceThreadId === targetThreadId) {
      throw new RpcError("collab-self-target", "collab source and target must differ");
    }
    if (!parentEnvelopeId) return;
    const chainEdges = new Set<string>();
    let cursor = store.get(instanceId, parentEnvelopeId);
    const seen = new Set<string>();
    while (cursor) {
      if (seen.has(cursor.id)) break;
      seen.add(cursor.id);
      chainEdges.add(`${cursor.sourceThreadId}->${cursor.targetThreadId}`);
      cursor = cursor.parentEnvelopeId ? store.get(instanceId, cursor.parentEnvelopeId) : undefined;
    }
    const key = `${sourceThreadId}->${targetThreadId}`;
    if (chainEdges.has(key)) {
      throw new RpcError("collab-loop", `collab loop detected: ${key}`);
    }
  };

  const assertWithinDepth = (depth: number, maxDepth: number): void => {
    if (depth > maxDepth) {
      throw new RpcError(
        "collab-depth-exceeded",
        `collab depth ${depth} exceeds limit ${maxDepth}`,
      );
    }
  };

  const now = () => new Date().toISOString();

  const createEnvelope = async (input: {
    instanceId: string;
    source: Thread;
    target: Thread;
    mode: CollabMode;
    summary: string;
    text: string;
    correlationId: string;
    parentEnvelopeId?: string;
    depth: number;
    autoReturn: boolean;
    round?: number;
    maxRounds?: number;
    verdict?: CollabVerdict;
  }): Promise<CollabEnvelope> => {
    const envelope = store.insert({
      id: randomUUID(),
      instanceId: input.instanceId,
      sourceThreadId: input.source.id,
      sourceTitle: input.source.title,
      sourceKind: threadKind(input.source),
      targetThreadId: input.target.id,
      targetTitle: input.target.title,
      targetKind: threadKind(input.target),
      mode: input.mode,
      correlationId: input.correlationId,
      parentEnvelopeId: input.parentEnvelopeId,
      depth: input.depth,
      autoReturn: input.autoReturn,
      round: input.round,
      maxRounds: input.maxRounds,
      verdict: input.verdict,
      summary: input.summary,
      now: now(),
    });
    try {
      const { turnId } = await dispatchSend({
        instanceId: input.instanceId,
        threadId: input.target.id,
        text: input.text,
        requestId: `collab-${envelope.id}`,
      });
      pendingTurns.set(turnId, envelope.id);
      return store.setTargetTurn(input.instanceId, envelope.id, turnId, now()) ?? envelope;
    } catch (error) {
      const failed = store.settle({
        envelopeId: envelope.id,
        instanceId: input.instanceId,
        status: "failed",
        replyText: error instanceof Error ? error.message : String(error),
        now: now(),
      });
      throw failed ? new RpcError("collab-dispatch-failed", failed.replyText ?? "collab dispatch failed") : error;
    }
  };

  const requireEnvelope = (instanceId: string, envelopeId: string): CollabEnvelope => {
    assertLocalInstance(instanceId, local());
    const envelope = store.get(instanceId, envelopeId);
    if (!envelope) throw new RpcError("not-found", `envelope not found: ${envelopeId}`);
    return envelope;
  };

  ctx.rpc.register(sendRpc, async (input) => {
    const source = readThread(input.instanceId, input.sourceThreadId);
    const targets = [...new Set(input.targetThreadIds)];
    const chain = resolveChain(input.instanceId, input.parentEnvelopeId, input.correlationId);
    assertWithinDepth(chain.depth, DEFAULT_COLLAB_DEPTH_LIMIT);
    const envelopes: CollabEnvelope[] = [];
    for (const targetThreadId of targets) {
      assertNoLoop(input.instanceId, source.id, targetThreadId, input.parentEnvelopeId);
      const target = readThread(input.instanceId, targetThreadId);
      envelopes.push(await createEnvelope({
        instanceId: input.instanceId,
        source,
        target,
        mode: input.mode ?? "message",
        summary: input.text,
        text: input.text,
        correlationId: chain.correlationId,
        parentEnvelopeId: input.parentEnvelopeId,
        depth: chain.depth,
        autoReturn: false,
      }));
    }
    return { envelopes };
  });

  ctx.rpc.register(delegateRpc, async (input) => {
    const source = readThread(input.instanceId, input.sourceThreadId);
    const target = readThread(input.instanceId, input.targetThreadId);
    const chain = resolveChain(input.instanceId, input.parentEnvelopeId, input.correlationId);
    const maxDepth = input.maxDepth ?? MAX_COLLAB_DEPTH;
    // A caller-supplied parent may already sit deeper than the caller's own limit.
    assertWithinDepth(chain.depth, Math.min(maxDepth, MAX_COLLAB_DEPTH));
    assertNoLoop(input.instanceId, source.id, input.targetThreadId, input.parentEnvelopeId);
    const expectation = input.expectFormat ? `\nExpected output format: ${input.expectFormat}` : "";
    const text = `[COLLAB DELEGATE]\nFrom: ${source.title} (${source.id})\nTask: ${input.task}${expectation}`;
    const envelope = await createEnvelope({
      instanceId: input.instanceId,
      source,
      target,
      mode: "delegate",
      summary: input.task,
      text,
      correlationId: chain.correlationId,
      parentEnvelopeId: input.parentEnvelopeId,
      depth: chain.depth,
      autoReturn: input.autoReturn ?? true,
    });
    return { envelope };
  });

  ctx.rpc.register(handoffRpc, async (input) => {
    const source = readThread(input.instanceId, input.sourceThreadId);
    assertNoLoop(input.instanceId, source.id, input.targetThreadId, undefined);
    const target = readThread(input.instanceId, input.targetThreadId);
    if (input.summary.length > 100_000) throw new RpcError("invalid-collab", "handoff summary is too large");
    const recent = readRecentMessages(source.id, input.includeRecentMessages ?? 6);
    const history = recent.map((m) => `[${m.role}] ${m.text}`).join("\n\n");
    const text = history
      ? `[COLLAB HANDOFF]\nSummary: ${input.summary}\n\nRecent conversation:\n${history}`
      : `[COLLAB HANDOFF]\nSummary: ${input.summary}`;
    const envelope = await createEnvelope({
      instanceId: input.instanceId,
      source,
      target,
      mode: "handoff",
      summary: input.summary,
      text,
      correlationId: input.correlationId ?? randomUUID(),
      depth: 0,
      autoReturn: false,
    });
    return { envelope };
  });

  ctx.rpc.register(reviewLoopRpc, async (input) => {
    const source = readThread(input.instanceId, input.sourceThreadId);
    assertNoLoop(input.instanceId, source.id, input.targetThreadId, input.parentEnvelopeId);
    const target = readThread(input.instanceId, input.targetThreadId);
    const chain = resolveChain(input.instanceId, input.parentEnvelopeId, input.correlationId);
    assertWithinDepth(chain.depth, DEFAULT_COLLAB_DEPTH_LIMIT);
    const round = input.round ?? 1;
    const maxRounds = input.maxRounds ?? 3;
    if (round > maxRounds) {
      throw new RpcError("invalid-review-round", `review round ${round} exceeds maxRounds ${maxRounds}`);
    }
    const verdict = input.verdict ?? "request";
    const summary = verdict === "request"
      ? `Review round ${round}/${maxRounds}: ${input.prompt}`
      : `Review verdict (${verdict}) round ${round}/${maxRounds}: ${input.prompt}`;
    const text = `[COLLAB REVIEW]\nRound: ${round}/${maxRounds}\nVerdict: ${verdict}\n${input.prompt}`;
    const envelope = await createEnvelope({
      instanceId: input.instanceId,
      source,
      target,
      mode: verdict === "request" ? "review_request" : "review_verdict",
      summary,
      text,
      correlationId: chain.correlationId,
      parentEnvelopeId: input.parentEnvelopeId,
      depth: chain.depth,
      autoReturn: false,
      round,
      maxRounds,
      verdict,
    });
    return { envelope };
  });

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    return {
      envelopes: store.list({
        instanceId: input.instanceId,
        threadId: input.threadId,
        direction: input.direction,
        mode: input.mode,
        status: input.status,
        correlationId: input.correlationId,
        limit: input.limit,
      }),
    };
  });

  ctx.rpc.register(getRpc, async (input) => ({ envelope: requireEnvelope(input.instanceId, input.envelopeId) }));

  ctx.rpc.register(cancelRpc, async (input) => {
    const envelope = requireEnvelope(input.instanceId, input.envelopeId);
    if (["completed", "failed", "cancelled"].includes(envelope.status)) return { envelope };
    if (envelope.targetTurnId) {
      try {
        await ctx.rpc.dispatch("turns.cancel", {
          instanceId: input.instanceId,
          threadId: envelope.targetThreadId,
          runId: envelope.targetTurnId,
        });
      } catch (error) {
        if (error instanceof RpcError && error.code === "not-found") {
          // The turn may already be terminal; the bus state still settles below.
        } else throw error;
      }
    }
    const cancelled = store.settle({
      envelopeId: envelope.id,
      instanceId: input.instanceId,
      status: "cancelled",
      now: now(),
    });
    if (!cancelled) throw new RpcError("not-found", `envelope not found: ${envelope.id}`);
    return { envelope: cancelled };
  });

  ctx.rpc.register(graphRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    return store.graph(input.instanceId, input.threadId, input.limit ?? 100);
  });

  ctx.on("thread/turn.before", (event) => {
    const envelope = envelopeForTurn(event.turnId, event.threadId);
    if (!envelope || TERMINAL_ENVELOPE_STATUSES.has(envelope.status)) return;
    const block = [
      "[COLLAB CONTEXT]",
      `from: ${envelope.sourceTitle} (${envelope.sourceThreadId})`,
      `mode: ${envelope.mode}`,
      `correlation: ${envelope.correlationId}`,
      `depth: ${envelope.depth}`,
      `summary: ${envelope.summary}`,
      "[/COLLAB CONTEXT]",
    ].join("\n");
    const original = event.input.text;
    const budget = 200_000;
    const combined = block.length + 2 + original.length > budget
      ? `${block}\n${original.slice(0, Math.max(0, budget - block.length - 2))}`
      : `${block}\n\n${original}`;
    event.input.text = combined;
    event.annotations.collabEnvelopeId = envelope.id;
  });

  ctx.on("thread/after-turn", async (event) => {
    const envelope = envelopeForTurn(event.turnId, event.threadId);
    pendingTurns.delete(event.turnId);
    if (!envelope || TERMINAL_ENVELOPE_STATUSES.has(envelope.status)) return;
    const status: CollabEnvelope["status"] = event.status === "completed"
      ? "completed"
      : event.status === "cancelled"
        ? "cancelled"
        : "failed";
    const replyText = typeof event.text === "string" && event.text ? event.text.slice(0, 20_000) : undefined;
    const settled = store.settle({
      envelopeId: envelope.id,
      instanceId: local(),
      status,
      replyText,
      now: now(),
    });
    if (!settled || !envelope.autoReturn || status !== "completed") return;
    const childDepth = envelope.depth + 1;
    if (childDepth > MAX_COLLAB_DEPTH) return;
    if (envelope.sourceThreadId === envelope.targetThreadId) return;
    const reply = `[COLLAB RESULT]\nCorrelation: ${envelope.correlationId}\nEnvelope: ${envelope.id}\nStatus: ${status}\n${replyText ?? ""}`.trimEnd();
    let returnEnvelope: CollabEnvelope | undefined;
    try {
      // The return edge is its own envelope, created before dispatch so the turn
      // can be registered against it (never written back to the parent envelope).
      returnEnvelope = store.insert({
        id: randomUUID(),
        instanceId: local(),
        sourceThreadId: envelope.targetThreadId,
        sourceTitle: envelope.targetTitle,
        sourceKind: envelope.targetKind,
        targetThreadId: envelope.sourceThreadId,
        targetTitle: envelope.sourceTitle,
        targetKind: envelope.sourceKind,
        mode: "message",
        correlationId: envelope.correlationId,
        parentEnvelopeId: envelope.id,
        depth: childDepth,
        autoReturn: false,
        summary: replyText?.slice(0, 500) ?? "collab result",
        now: now(),
      });
      const { turnId } = await dispatchSend({
        instanceId: local(),
        threadId: envelope.sourceThreadId,
        text: reply,
        requestId: `collab-return-${envelope.id}`,
      });
      pendingTurns.set(turnId, returnEnvelope.id);
      store.setTargetTurn(local(), returnEnvelope.id, turnId, now());
    } catch (error) {
      // The settled parent keeps the reply even if the return turn cannot
      // start. The child envelope above already exists, though: settle it
      // failed (same shape as createEnvelope's catch) instead of leaving it
      // on its insert-time "sent" status forever. No retry is attempted.
      if (returnEnvelope) store.settle({
        envelopeId: returnEnvelope.id,
        instanceId: local(),
        status: "failed",
        replyText: error instanceof Error ? error.message : String(error),
        now: now(),
      });
    }
  });

  ctx.inject(["mcp"], (subCtx) => {
    const mcp = (subCtx as unknown as { mcp?: McpPlugin }).mcp
      ?? (ctx as unknown as { mcp?: McpPlugin }).mcp;
    if (!mcp) return;
    const currentThread = (context: { threadId?: string }): string => {
      if (!context.threadId) throw new RpcError("missing-thread", "threadId is required when no current thread is available");
      return context.threadId;
    };
    const recordOf = (raw: unknown): Record<string, unknown> =>
      typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const call = async (name: string, input: Record<string, unknown>): Promise<unknown> =>
      ctx.rpc.dispatch(name, input);
    mcp.registerTool({
      name: "collab.list_peers",
      description: "List threads this instance can collaborate with, as graph nodes",
      inputSchema: s.object({}).toJsonSchema(),
    }, async (_raw, context) => {
      const result = await call("plugin.collab.graph", { instanceId: context.instanceId, limit: 500 }) as { nodes: unknown };
      return result.nodes;
    });
    mcp.registerTool({
      name: "collab.send",
      description: "Send a collab message to one or more threads",
      inputSchema: s.object({
        targetThreadIds: s.array(idField).min(1).max(50),
        text: stringSchema(),
        mode: s.enum("message", "broadcast").optional(),
        correlationId: idField.optional(),
        parentEnvelopeId: idField.optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordOf(raw);
      return call("plugin.collab.send", {
        instanceId: context.instanceId,
        sourceThreadId: currentThread(context),
        targetThreadIds: input.targetThreadIds,
        text: input.text,
        ...(typeof input.mode === "string" ? { mode: input.mode } : {}),
        ...(typeof input.correlationId === "string" ? { correlationId: input.correlationId } : {}),
        ...(typeof input.parentEnvelopeId === "string" ? { parentEnvelopeId: input.parentEnvelopeId } : {}),
      });
    });
    mcp.registerTool({
      name: "collab.delegate",
      description: "Delegate a task to another thread and optionally receive the result back",
      inputSchema: s.object({
        targetThreadId: idField,
        task: stringSchema(),
        expectFormat: s.string().max(4_000).optional(),
        autoReturn: s.boolean().optional(),
        correlationId: idField.optional(),
        parentEnvelopeId: idField.optional(),
        maxDepth: s.number().int().min(0).max(MAX_COLLAB_DEPTH).optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordOf(raw);
      return call("plugin.collab.delegate", {
        instanceId: context.instanceId,
        sourceThreadId: currentThread(context),
        targetThreadId: input.targetThreadId,
        task: input.task,
        ...(typeof input.expectFormat === "string" ? { expectFormat: input.expectFormat } : {}),
        ...(typeof input.autoReturn === "boolean" ? { autoReturn: input.autoReturn } : {}),
        ...(typeof input.correlationId === "string" ? { correlationId: input.correlationId } : {}),
        ...(typeof input.parentEnvelopeId === "string" ? { parentEnvelopeId: input.parentEnvelopeId } : {}),
        ...(typeof input.maxDepth === "number" ? { maxDepth: input.maxDepth } : {}),
      });
    });
    mcp.registerTool({
      name: "collab.handoff",
      description: "Hand off context to another thread with a summary and recent messages",
      inputSchema: s.object({
        targetThreadId: idField,
        summary: stringSchema(),
        includeRecentMessages: s.number().int().min(0).max(20).optional(),
        correlationId: idField.optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordOf(raw);
      return call("plugin.collab.handoff", {
        instanceId: context.instanceId,
        sourceThreadId: currentThread(context),
        targetThreadId: input.targetThreadId,
        summary: input.summary,
        ...(typeof input.includeRecentMessages === "number" ? { includeRecentMessages: input.includeRecentMessages } : {}),
        ...(typeof input.correlationId === "string" ? { correlationId: input.correlationId } : {}),
      });
    });
    mcp.registerTool({
      name: "collab.review",
      description: "Send a review request, or a verdict (approve / request_changes), to another thread",
      inputSchema: s.object({
        targetThreadId: idField,
        prompt: stringSchema(),
        round: s.number().int().min(1).optional(),
        maxRounds: s.number().int().min(1).max(MAX_COLLAB_ROUNDS).optional(),
        verdict: s.enum("request", "approve", "request_changes").optional(),
        correlationId: idField.optional(),
        parentEnvelopeId: idField.optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordOf(raw);
      return call("plugin.collab.reviewLoop", {
        instanceId: context.instanceId,
        sourceThreadId: currentThread(context),
        targetThreadId: input.targetThreadId,
        prompt: input.prompt,
        ...(typeof input.round === "number" ? { round: input.round } : {}),
        ...(typeof input.maxRounds === "number" ? { maxRounds: input.maxRounds } : {}),
        ...(typeof input.verdict === "string" ? { verdict: input.verdict } : {}),
        ...(typeof input.correlationId === "string" ? { correlationId: input.correlationId } : {}),
        ...(typeof input.parentEnvelopeId === "string" ? { parentEnvelopeId: input.parentEnvelopeId } : {}),
      });
    });
    mcp.registerTool({
      name: "collab.status",
      description: "Look up one envelope, or list envelopes for the current thread",
      inputSchema: s.object({
        envelopeId: idField.optional(),
        direction: s.enum("in", "out", "all").optional(),
        limit: s.number().int().min(1).max(500).optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordOf(raw);
      if (typeof input.envelopeId === "string") {
        return call("plugin.collab.get", { instanceId: context.instanceId, envelopeId: input.envelopeId });
      }
      return call("plugin.collab.list", {
        instanceId: context.instanceId,
        threadId: currentThread(context),
        ...(typeof input.direction === "string" ? { direction: input.direction } : {}),
        ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
      });
    });
  });
};

// `storage` is provided directly on the scoped context by the plugin host, not by a
// Cordis service, so it stays out of inject (which blocks activation until a service
// with that name appears and never does).
collabBusPlugin.inject = ["rpc", "db", "threads"];
