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

const tokenCountSchema = s.number().int().min(0);
const usageRangeSchema = s.enum("today", "7d", "30d", "all");

const historyRpc = defineRpc(
  "plugin.usage.history",
  "usage",
  s.object({
    instanceId: s.string().min(1).max(200),
    range: usageRangeSchema.optional(),
    day: s.string().min(1).max(20).optional(),
    driver: s.string().min(1).max(200).optional(),
    limit: s.number().int().min(1).max(200).optional(),
  }),
  s.object({
    todayKey: s.string().min(1).max(20),
    range: s.enum("today", "7d", "30d", "all", "day"),
    selectedDay: s.string().min(1).max(20).optional(),
    summary: s.object({
      totalTokens: tokenCountSchema,
      inputTokens: tokenCountSchema,
      outputTokens: tokenCountSchema,
      cachedReadTokens: tokenCountSchema,
      cachedWriteTokens: tokenCountSchema,
      thoughtTokens: tokenCountSchema,
      cacheHitRate: s.number().min(0).max(100),
      totalCostUsd: s.number(),
      currencies: s.record(s.number()),
      turnCount: tokenCountSchema,
      threadCount: tokenCountSchema,
      todayTokens: tokenCountSchema,
      todayCostUsd: s.number(),
    }),
    daily: s.array(s.object({
      day: s.string().min(1).max(20),
      totalTokens: tokenCountSchema,
      inputTokens: tokenCountSchema,
      outputTokens: tokenCountSchema,
      cachedReadTokens: tokenCountSchema,
      cachedWriteTokens: tokenCountSchema,
      thoughtTokens: tokenCountSchema,
      costUsd: s.number(),
      turnCount: tokenCountSchema,
    })).max(500),
    byAgent: s.array(s.object({
      driver: s.string().min(1).max(200),
      totalTokens: tokenCountSchema,
      inputTokens: tokenCountSchema,
      outputTokens: tokenCountSchema,
      cachedReadTokens: tokenCountSchema,
      costUsd: s.number(),
      turnCount: tokenCountSchema,
      todayTokens: tokenCountSchema,
    })).max(500),
    byModel: s.array(s.object({
      driver: s.string().min(1).max(200),
      model: s.string().min(1).max(300),
      totalTokens: tokenCountSchema,
      inputTokens: tokenCountSchema,
      outputTokens: tokenCountSchema,
      cachedReadTokens: tokenCountSchema,
      costUsd: s.number(),
      turnCount: tokenCountSchema,
    })).max(500),
    byThread: s.array(s.object({
      threadId: s.string().min(1).max(200),
      title: s.string().max(500),
      kind: s.string().min(1).max(100),
      driver: s.string().min(1).max(200),
      model: s.string().min(1).max(300).optional(),
      totalTokens: tokenCountSchema,
      inputTokens: tokenCountSchema,
      outputTokens: tokenCountSchema,
      cachedReadTokens: tokenCountSchema,
      costUsd: s.number(),
      turnCount: tokenCountSchema,
      lastAt: s.string().min(1).max(64),
    })).max(200),
  }),
);

interface TraceRow {
  seq: number;
  turn_id: string | null;
  payload_json: string;
  created_at: string;
}

/** Token counts feed integer output schemas: non-integer values count as absent. */
function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0 ? value : undefined;
}

/** Cost amounts are fractional by nature and hit a plain number schema. */
function finiteAmount(value: unknown): number | undefined {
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
    const amount = finiteAmount(rawCost.amount);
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

interface HistoryEventRow {
  seq: number;
  thread_id: string;
  turn_id: string | null;
  work_item_id: string | null;
  payload_json: string;
  created_at: string;
  thread_title: string;
  thread_kind: string;
  thread_execution_driver: string | null;
  thread_switch_target_json: string | null;
  profile_driver: string | null;
  profile_model: string | null;
}

interface UsageFacts {
  day: string;
  threadId: string;
  title: string;
  kind: string;
  driver: string;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  costAmount?: number;
  currency?: string;
  at: string;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isValidDay(day: string): boolean {
  if (!DAY_PATTERN.test(day)) return false;
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

function utcDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addUtcDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function roundCost(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function parseSwitchTarget(raw: string | null): { driver?: string; model?: string } {
  if (!raw) return {};
  try {
    const target = recordValue(JSON.parse(raw));
    const driver = typeof target.driver === "string" && target.driver ? target.driver
      : typeof target.agent === "string" && target.agent ? target.agent : undefined;
    const model = typeof target.model === "string" && target.model ? target.model : undefined;
    return { ...(driver ? { driver } : {}), ...(model ? { model } : {}) };
  } catch {
    return {};
  }
}

const MAX_DRIVER_CHARS = 200;
const MAX_MODEL_CHARS = 300;

/** Fits an attribution label into the output schema; overlong becomes unknown
 *  rather than being truncated into a different agent's name. */
function boundedDriver(value: string | undefined): string {
  return value !== undefined && value.length >= 1 && value.length <= MAX_DRIVER_CHARS ? value : "unknown";
}

function boundedModel(value: string | undefined): string | undefined {
  return value !== undefined && value.length >= 1 && value.length <= MAX_MODEL_CHARS ? value : undefined;
}

function resolveAttribution(row: HistoryEventRow, stream: Record<string, unknown>): { driver: string; model?: string } {
  const streamDriver = nonEmptyString(stream.driver);
  const streamModel = boundedModel(nonEmptyString(stream.model));
  const withModel = (driver: string, preferred?: string): { driver: string; model?: string } => {
    const model = boundedModel(preferred) ?? streamModel;
    return { driver, ...(model ? { model } : {}) };
  };
  if (row.profile_driver) return withModel(boundedDriver(row.profile_driver), row.profile_model ?? undefined);
  const target = parseSwitchTarget(row.thread_switch_target_json);
  if (target.driver) return withModel(boundedDriver(target.driver), target.model);
  if (row.thread_execution_driver) return withModel(boundedDriver(row.thread_execution_driver));
  if (streamDriver) return withModel(boundedDriver(streamDriver));
  return { driver: "unknown", ...(streamModel ? { model: streamModel } : {}) };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readHistoryFacts(db: DbService): UsageFacts[] {
  const rows = db.transaction((session) => session.all<HistoryEventRow>(
    `SELECT e.seq, e.thread_id, e.turn_id, e.work_item_id, e.payload_json, e.created_at,
       t.title AS thread_title, t.kind AS thread_kind,
       t.execution_driver AS thread_execution_driver,
       t.switch_target_json AS thread_switch_target_json,
       p.driver AS profile_driver, p.model AS profile_model
     FROM events e
     JOIN threads t ON t.id = e.thread_id
     LEFT JOIN work_items w ON w.id = e.work_item_id
     LEFT JOIN members m ON m.id = w.member_id
     LEFT JOIN profiles p ON p.id = m.profile_id
     WHERE e.kind = 'trace' AND e.payload_json LIKE '%prompt.usage%'
     ORDER BY e.seq ASC`,
  ), "deferred");
  const latestByTurn = new Map<string, HistoryEventRow & { stream: Record<string, unknown> }>();
  const independent: Array<HistoryEventRow & { stream: Record<string, unknown> }> = [];
  for (const row of rows) {
    let payload: Record<string, unknown>;
    try {
      payload = recordValue(JSON.parse(row.payload_json));
    } catch {
      continue;
    }
    const stream = recordValue(payload.stream);
    if (stream.type !== "prompt.usage") continue;
    // Context-compaction snapshots refresh current usage only; they are not turns.
    if (payload.snapshotOnly === true) continue;
    const parsed = { ...row, stream };
    if (row.turn_id) latestByTurn.set(`${row.thread_id}\u0000${row.turn_id}`, parsed);
    else independent.push(parsed);
  }
  const facts: UsageFacts[] = [];
  for (const row of [...latestByTurn.values(), ...independent]) {
    const { stream } = row;
    const breakdown = recordValue(stream.breakdown);
    const inputTokens = finite(breakdown.inputTokens) ?? 0;
    const outputTokens = finite(breakdown.outputTokens) ?? 0;
    const cachedReadTokens = finite(breakdown.cachedReadTokens) ?? 0;
    const cachedWriteTokens = finite(breakdown.cachedWriteTokens) ?? 0;
    const thoughtTokens = finite(breakdown.thoughtTokens) ?? 0;
    const declaredTotal = finite(breakdown.totalTokens);
    const summed = inputTokens + outputTokens + cachedReadTokens + cachedWriteTokens + thoughtTokens;
    const totalTokens = declaredTotal !== undefined && declaredTotal > 0 ? declaredTotal : summed > 0 ? summed : (finite(stream.used) ?? 0);
    const rawCost = recordValue(stream.cost);
    const amount = finiteAmount(rawCost.amount);
    const currency = typeof rawCost.currency === "string" && rawCost.currency.length > 0 && rawCost.currency.length <= 20 ? rawCost.currency : undefined;
    const attribution = resolveAttribution(row, stream);
    facts.push({
      day: row.created_at.slice(0, 10),
      threadId: row.thread_id,
      title: row.thread_title,
      kind: row.thread_kind,
      driver: attribution.driver,
      ...(attribution.model ? { model: attribution.model } : {}),
      inputTokens,
      outputTokens,
      cachedReadTokens,
      cachedWriteTokens,
      thoughtTokens,
      totalTokens,
      ...(amount !== undefined ? { costAmount: amount } : {}),
      ...(currency ? { currency } : {}),
      at: row.created_at,
    });
  }
  return facts;
}

interface TokenBucket {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
  thoughtTokens: number;
  costUsd: number;
  currencies: Map<string, number>;
  turns: Set<string>;
  threads: Set<string>;
}

function emptyBucket(): TokenBucket {
  return {
    totalTokens: 0, inputTokens: 0, outputTokens: 0,
    cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 0,
    costUsd: 0, currencies: new Map(), turns: new Set(), threads: new Set(),
  };
}

function addFact(bucket: TokenBucket, fact: UsageFacts, turnKey: string): void {
  bucket.totalTokens += fact.totalTokens;
  bucket.inputTokens += fact.inputTokens;
  bucket.outputTokens += fact.outputTokens;
  bucket.cachedReadTokens += fact.cachedReadTokens;
  bucket.cachedWriteTokens += fact.cachedWriteTokens;
  bucket.thoughtTokens += fact.thoughtTokens;
  if (fact.costAmount !== undefined) {
    const currency = fact.currency ?? "USD";
    bucket.currencies.set(currency, (bucket.currencies.get(currency) ?? 0) + fact.costAmount);
    if (currency === "USD") bucket.costUsd += fact.costAmount;
  }
  bucket.turns.add(turnKey);
  bucket.threads.add(fact.threadId);
}

function cacheHitRate(inputTokens: number, cachedReadTokens: number): number {
  const denominator = inputTokens + cachedReadTokens;
  if (denominator <= 0) return 0;
  return Math.round((cachedReadTokens / denominator) * 1000) / 10;
}

function turnKeyOf(fact: UsageFacts, seqFallback: number): string {
  return `${fact.threadId}\u0000${fact.at}\u0000${seqFallback}`;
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

  ctx.rpc.register(historyRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstance());
    const range = input.range ?? "30d";
    const limit = input.limit ?? 50;
    if (input.day !== undefined && !isValidDay(input.day)) {
      throw new RpcError("invalid-day", `day must be a valid YYYY-MM-DD date: ${input.day}`);
    }
    const now = new Date();
    const todayKey = utcDayKey(now);
    const todayStart = new Date(`${todayKey}T00:00:00.000Z`);
    let fromDay: string | null = null;
    if (input.day) fromDay = input.day;
    else if (range === "today") fromDay = todayKey;
    else if (range === "7d") fromDay = utcDayKey(addUtcDays(todayStart, -6));
    else if (range === "30d") fromDay = utcDayKey(addUtcDays(todayStart, -29));
    const inScope = (fact: UsageFacts): boolean =>
      (fromDay === null || fact.day >= fromDay) && (input.day ? fact.day === input.day : true);
    const facts = readHistoryFacts(db).filter((fact) => !input.driver || fact.driver === input.driver);
    const scoped = facts.filter(inScope);
    const todayFacts = facts.filter((fact) => fact.day === todayKey);

    const summaryBucket = emptyBucket();
    const todayBucket = emptyBucket();
    facts.forEach((fact, index) => { if (fact.day === todayKey) addFact(todayBucket, fact, turnKeyOf(fact, index)); });
    scoped.forEach((fact, index) => { addFact(summaryBucket, fact, turnKeyOf(fact, index)); });

    const dailyMap = new Map<string, TokenBucket>();
    facts.forEach((fact, index) => {
      let bucket = dailyMap.get(fact.day);
      if (!bucket) { bucket = emptyBucket(); dailyMap.set(fact.day, bucket); }
      addFact(bucket, fact, turnKeyOf(fact, index));
    });
    const daily = [...dailyMap.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(-365)
      .map(([day, bucket]) => ({
        day,
        totalTokens: bucket.totalTokens,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cachedReadTokens: bucket.cachedReadTokens,
        cachedWriteTokens: bucket.cachedWriteTokens,
        thoughtTokens: bucket.thoughtTokens,
        costUsd: roundCost(bucket.costUsd),
        turnCount: bucket.turns.size,
      }));

    interface AgentBucket extends TokenBucket { driver: string; todayTokens: number }
    const agentMap = new Map<string, AgentBucket>();
    scoped.forEach((fact, index) => {
      let bucket = agentMap.get(fact.driver);
      if (!bucket) { bucket = { ...emptyBucket(), driver: fact.driver, todayTokens: 0 }; agentMap.set(fact.driver, bucket); }
      addFact(bucket, fact, turnKeyOf(fact, index));
    });
    // todayTokens only annotates rows already in scope; a driver with usage
    // today but nothing in the selected range/day must not appear here.
    todayFacts.forEach((fact) => {
      const bucket = agentMap.get(fact.driver);
      if (bucket) bucket.todayTokens += fact.totalTokens;
    });
    const byAgent = [...agentMap.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens || (a.driver < b.driver ? -1 : a.driver > b.driver ? 1 : 0))
      .map((bucket) => ({
        driver: bucket.driver,
        totalTokens: bucket.totalTokens,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cachedReadTokens: bucket.cachedReadTokens,
        costUsd: roundCost(bucket.costUsd),
        turnCount: bucket.turns.size,
        todayTokens: bucket.todayTokens,
      }));

    interface ModelBucket extends TokenBucket { driver: string; model: string }
    const modelMap = new Map<string, ModelBucket>();
    scoped.forEach((fact, index) => {
      const model = fact.model ?? "unknown";
      const key = `${fact.driver}\u0000${model}`;
      let bucket = modelMap.get(key);
      if (!bucket) { bucket = { ...emptyBucket(), driver: fact.driver, model }; modelMap.set(key, bucket); }
      addFact(bucket, fact, turnKeyOf(fact, index));
    });
    const byModel = [...modelMap.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0))
      .map((bucket) => ({
        driver: bucket.driver,
        model: bucket.model,
        totalTokens: bucket.totalTokens,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cachedReadTokens: bucket.cachedReadTokens,
        costUsd: roundCost(bucket.costUsd),
        turnCount: bucket.turns.size,
      }));

    interface ThreadBucket extends TokenBucket { threadId: string; title: string; kind: string; driver: string; model?: string; lastAt: string }
    const threadMap = new Map<string, ThreadBucket>();
    scoped.forEach((fact, index) => {
      let bucket = threadMap.get(fact.threadId);
      if (!bucket) {
        bucket = { ...emptyBucket(), threadId: fact.threadId, title: fact.title, kind: fact.kind, driver: fact.driver, ...(fact.model ? { model: fact.model } : {}), lastAt: fact.at };
        threadMap.set(fact.threadId, bucket);
      }
      bucket.driver = fact.driver;
      if (fact.model) bucket.model = fact.model;
      if (fact.at > bucket.lastAt) bucket.lastAt = fact.at;
      addFact(bucket, fact, turnKeyOf(fact, index));
    });
    const byThread = [...threadMap.values()]
      .sort((a, b) => b.totalTokens - a.totalTokens || (a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0))
      .slice(0, limit)
      .map((bucket) => ({
        threadId: bucket.threadId,
        title: bucket.title,
        kind: bucket.kind,
        driver: bucket.driver,
        ...(bucket.model ? { model: bucket.model } : {}),
        totalTokens: bucket.totalTokens,
        inputTokens: bucket.inputTokens,
        outputTokens: bucket.outputTokens,
        cachedReadTokens: bucket.cachedReadTokens,
        costUsd: roundCost(bucket.costUsd),
        turnCount: bucket.turns.size,
        lastAt: bucket.lastAt,
      }));

    return {
      todayKey,
      range: input.day ? "day" as const : range,
      ...(input.day ? { selectedDay: input.day } : {}),
      summary: {
        totalTokens: summaryBucket.totalTokens,
        inputTokens: summaryBucket.inputTokens,
        outputTokens: summaryBucket.outputTokens,
        cachedReadTokens: summaryBucket.cachedReadTokens,
        cachedWriteTokens: summaryBucket.cachedWriteTokens,
        thoughtTokens: summaryBucket.thoughtTokens,
        cacheHitRate: cacheHitRate(summaryBucket.inputTokens, summaryBucket.cachedReadTokens),
        totalCostUsd: roundCost(summaryBucket.costUsd),
        currencies: Object.fromEntries([...summaryBucket.currencies.entries()].map(([currency, amount]) => [currency, roundCost(amount)])),
        turnCount: summaryBucket.turns.size,
        threadCount: summaryBucket.threads.size,
        todayTokens: todayBucket.totalTokens,
        todayCostUsd: roundCost(todayBucket.costUsd),
      },
      daily,
      byAgent,
      byModel,
      byThread,
    };
  });
};

usagePlugin.inject = ["rpc", "db"];
