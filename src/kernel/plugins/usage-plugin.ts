import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import type { KernelExtensionRegistry, UsageExtensionInput, UsageSnapshot } from "../extensions.js";
import type { DbService } from "../../threads/db.js";
import { recordValue } from "../../threads/plugin/store.js";
import type { KernelPlugin } from "./shared.js";
import { assertLocalInstance } from "./shared.js";

export interface UsagePluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
}

const usageSchema = s.object({
  contextTokens: s.number().int().min(0),
  contextWindow: s.number().int().min(0),
  percent: s.number().min(0).max(100).optional(),
  inputTokens: s.number().int().min(0).optional(),
  outputTokens: s.number().int().min(0).optional(),
  cachedReadTokens: s.number().int().min(0).optional(),
  cachedWriteTokens: s.number().int().min(0).optional(),
  thoughtTokens: s.number().int().min(0).optional(),
  totalTokens: s.number().int().min(0).optional(),
  cost: s.object({
    amount: s.number().optional(),
    currency: s.string().min(1).max(20).optional(),
  }).optional(),
  turnId: s.string().min(1).max(200).optional(),
  eventSeq: s.number().int().min(0),
  at: s.string().min(1).max(64),
});

const getRpc = defineRpc(
  "plugin.usage.get",
  "usage",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    runId: s.string().min(1).max(200).optional(),
  }),
  s.object({ usage: usageSchema.optional() }),
);

interface TraceRow {
  seq: number;
  turn_id: string | null;
  payload_json: string;
  created_at: string;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function readLatestUsage(db: DbService, input: UsageExtensionInput): UsageSnapshot | undefined {
  const rows = db.transaction((session) => session.all<TraceRow>(
    `SELECT seq, turn_id, payload_json, created_at FROM events
     WHERE thread_id = ? AND kind = 'trace'${input.runId ? " AND turn_id = ?" : ""}
       AND payload_json LIKE '%prompt.usage%'
     ORDER BY seq DESC LIMIT 100`,
    input.runId ? [input.threadId, input.runId] : [input.threadId],
  ), "deferred");
  for (const row of rows) {
    let stream: Record<string, unknown>;
    try {
      stream = recordValue(recordValue(JSON.parse(row.payload_json)).stream);
    } catch {
      continue;
    }
    if (stream.type !== "prompt.usage") continue;
    const contextTokens = finite(stream.used);
    const contextWindow = finite(stream.size);
    if (contextTokens === undefined || contextWindow === undefined || contextWindow <= 0) continue;
    const breakdown = recordValue(stream.breakdown);
    const rawCost = recordValue(stream.cost);
    const amount = finite(rawCost.amount);
    const currency = typeof rawCost.currency === "string" && rawCost.currency.length <= 20 ? rawCost.currency : undefined;
    return {
      contextTokens,
      contextWindow,
      percent: Math.min(100, Math.max(0, Math.round((contextTokens / contextWindow) * 1000) / 10)),
      ...(finite(breakdown.inputTokens) !== undefined ? { inputTokens: finite(breakdown.inputTokens)! } : {}),
      ...(finite(breakdown.outputTokens) !== undefined ? { outputTokens: finite(breakdown.outputTokens)! } : {}),
      ...(finite(breakdown.cachedReadTokens) !== undefined ? { cachedReadTokens: finite(breakdown.cachedReadTokens)! } : {}),
      ...(finite(breakdown.cachedWriteTokens) !== undefined ? { cachedWriteTokens: finite(breakdown.cachedWriteTokens)! } : {}),
      ...(finite(breakdown.thoughtTokens) !== undefined ? { thoughtTokens: finite(breakdown.thoughtTokens)! } : {}),
      ...(finite(breakdown.totalTokens) !== undefined ? { totalTokens: finite(breakdown.totalTokens)! } : {}),
      ...(amount !== undefined || currency ? { cost: { ...(amount !== undefined ? { amount } : {}), ...(currency ? { currency } : {}) } } : {}),
      ...(row.turn_id ? { turnId: row.turn_id } : {}),
      eventSeq: row.seq,
      at: row.created_at,
    };
  }
  return undefined;
}

export const usagePlugin: KernelPlugin<UsagePluginOptions> = (ctx, options) => {
  const db = ctx.db as unknown as DbService;
  const localInstance = () => options.getInstanceId?.() ?? options.instanceId;
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;

  if (extensions) {
    ctx.effect(() => extensions.registerUsageCalculator({
      id: "core:events",
      priority: -1000,
      calculate: (input) => readLatestUsage(db, input),
    }), "usage-events-calculator");
  }

  ctx.rpc.register(getRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstance());
    const thread = await ctx.rpc.dispatch("threads.get", {
      instanceId: input.instanceId,
      threadId: input.threadId,
    }) as { thread: { id: string } };
    if (input.runId) {
      const runId = input.runId;
      const owned = db.transaction((session) => session.get<{ id: string }>(
        "SELECT id FROM turns WHERE id = ? AND thread_id = ?",
        [runId, thread.thread.id],
      ), "deferred");
      if (!owned) throw new RpcError("not-found", "run does not belong to this thread");
    }
    const extensionInput: UsageExtensionInput = {
      instanceId: input.instanceId,
      threadId: thread.thread.id,
      ...(input.runId ? { runId: input.runId } : {}),
    };
    const usage = extensions
      ? await extensions.calculateUsage(extensionInput)
      : readLatestUsage(db, extensionInput);
    return usage ? { usage } : {};
  });
};

usagePlugin.inject = ["rpc", "db"];
