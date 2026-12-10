import { randomUUID } from "node:crypto";

import { RpcError, defineRpc, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import { recordValue } from "../../../threads/plugin/store.js";
import { MAX_HOOK_INPUT_CHARS } from "../../../threads/plugin/threads-plugin.js";
import { toThread, type ThreadRow } from "../../../threads/rows.js";
import type { Thread } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { McpPlugin } from "../mcp-plugin.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  buildHandoff,
  estimateTokens,
  handoffMessagesFromRows,
  utf8ByteLength,
  type HandoffLedgerEntry,
} from "./handoff-builder.js";
import {
  DEFAULT_SEAMLESS_SWITCH_POLICY,
  SEAMLESS_SWITCH_PLUGIN_ID,
  SEAMLESS_SWITCH_POLICY_LIMITS,
  agentKeyFor,
  logicalSessionIdFor,
  type HandoffMode,
  type HandoffReason,
  type ParkedSessionRecord,
  type SeamlessSwitchPolicy,
} from "./ids.js";
import { SeamlessSwitchStore } from "./seamless-switch-store.js";

export interface SeamlessSwitchPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  stateDir?: string;
  now?: () => Date;
}

const threadField = s.string().min(1).max(200);
const memberField = s.string().min(1).max(200);
const agentField = s.string().min(1).max(200);

const parkedSchema = s.object({
  threadId: threadField,
  memberId: memberField,
  agentKey: s.string().max(500),
  agent: agentField,
  driver: s.string().max(200),
  model: s.string().max(300).optional(),
  executionInstanceId: s.string().max(200).optional(),
  clearEpoch: s.number().int().min(0),
  logicalSessionId: s.string().max(600),
  watermarkSeq: s.number().int().min(0),
  lastTurnId: threadField.optional(),
  estimatedContextTokens: s.number().int().min(0),
  nativeResumeSupported: s.boolean(),
  parkedAt: s.string(),
  updatedAt: s.string(),
});

const historySchema = s.object({
  id: threadField,
  threadId: threadField,
  memberId: memberField,
  fromAgent: agentField.optional(),
  toAgent: agentField,
  mode: s.enum("native", "delta", "full"),
  reason: s.enum("agent-switch", "model-window-switch", "context-overflow", "idle-gap", "manual"),
  fromSeq: s.number().int().min(0),
  toSeq: s.number().int().min(0),
  includedMessages: s.number().int().min(0),
  charCount: s.number().int().min(0),
  utf8Bytes: s.number().int().min(0),
  estimatedTokens: s.number().int().min(0),
  turnId: threadField.optional(),
  status: s.enum("injected", "delivered", "rolled-back"),
  clearEpoch: s.number().int().min(0),
  createdAt: s.string(),
});

const policySchema = s.object({
  contextWindowRatio: s.number(),
  maxCrossEngineTokens: s.number().int(),
  maxUtf8Bytes: s.number().int(),
  idleGapMinutes: s.number().int(),
  autoDeltaOnReturn: s.boolean(),
});

const statusRpc = defineRpc(
  "plugin.seamless_switch.status",
  "seamless_switch",
  s.object({ threadId: threadField, memberId: memberField.optional() }),
  s.object({
    threadId: threadField,
    activeEngine: parkedSchema.nullable(),
    parkedSessions: s.array(parkedSchema).max(500),
    recentHandoffs: s.array(historySchema).max(500),
    policy: policySchema,
  }),
);

const previewRpc = defineRpc(
  "plugin.seamless_switch.preview",
  "seamless_switch",
  s.object({
    threadId: threadField,
    targetAgent: agentField,
    targetModel: s.string().max(300).optional(),
    memberId: memberField.optional(),
  }),
  s.object({
    threadId: threadField,
    fromAgent: agentField.nullable(),
    toAgent: agentField,
    mode: s.enum("native", "delta", "full"),
    reason: s.enum("agent-switch", "model-window-switch", "context-overflow", "idle-gap", "manual"),
    deltaMessages: s.number().int().min(0),
    totalMessages: s.number().int().min(0),
    estimatedTokens: s.number().int().min(0),
    estimatedUtf8Bytes: s.number().int().min(0),
    parkedSession: parkedSchema.nullable(),
    budgetCapped: s.boolean(),
  }),
);

const policyGetRpc = defineRpc(
  "plugin.seamless_switch.policy.get",
  "seamless_switch",
  s.object({}),
  s.object({ policy: policySchema }),
);

const policySetRpc = defineRpc(
  "plugin.seamless_switch.policy.set",
  "seamless_switch",
  s.object({
    contextWindowRatio: s.number().optional(),
    maxCrossEngineTokens: s.number().int().optional(),
    maxUtf8Bytes: s.number().int().optional(),
    idleGapMinutes: s.number().int().optional(),
    autoDeltaOnReturn: s.boolean().optional(),
  }),
  s.object({ policy: policySchema }),
);

const parkedClearRpc = defineRpc(
  "plugin.seamless_switch.parked.clear",
  "seamless_switch",
  s.object({
    threadId: threadField,
    agent: agentField.optional(),
    memberId: memberField.optional(),
  }),
  s.object({ ok: s.literal(true), removed: s.number().int().min(0) }),
);

const historyRpc = defineRpc(
  "plugin.seamless_switch.history",
  "seamless_switch",
  s.object({ threadId: threadField, limit: s.number().int().min(1).max(500).optional() }),
  s.object({ items: s.array(historySchema).max(500) }),
);

interface EffectiveEngine {
  agent: string;
  driver: string;
  model?: string;
  executionInstanceId?: string;
  agentKey: string;
}

interface Decision {
  mode: HandoffMode;
  reason: HandoffReason;
  fromSeq: number;
  toSeq: number;
  parked: ParkedSessionRecord | null;
  previous: ParkedSessionRecord | null;
}

function validatePolicyPatch(patch: Partial<SeamlessSwitchPolicy>, current: SeamlessSwitchPolicy): SeamlessSwitchPolicy {
  const limits = SEAMLESS_SWITCH_POLICY_LIMITS;
  const next: SeamlessSwitchPolicy = { ...current };
  if (patch.contextWindowRatio !== undefined) {
    const value = patch.contextWindowRatio;
    if (typeof value !== "number" || !Number.isFinite(value) || value < limits.contextWindowRatio.min || value > limits.contextWindowRatio.max) {
      throw new RpcError("invalid-policy", `contextWindowRatio must be between ${limits.contextWindowRatio.min} and ${limits.contextWindowRatio.max}`);
    }
    next.contextWindowRatio = value;
  }
  if (patch.maxCrossEngineTokens !== undefined) {
    const value = patch.maxCrossEngineTokens;
    if (!Number.isInteger(value) || value < limits.maxCrossEngineTokens.min || value > limits.maxCrossEngineTokens.max) {
      throw new RpcError("invalid-policy", `maxCrossEngineTokens must be between ${limits.maxCrossEngineTokens.min} and ${limits.maxCrossEngineTokens.max}`);
    }
    next.maxCrossEngineTokens = value;
  }
  if (patch.maxUtf8Bytes !== undefined) {
    const value = patch.maxUtf8Bytes;
    if (!Number.isInteger(value) || value < limits.maxUtf8Bytes.min || value > limits.maxUtf8Bytes.max) {
      throw new RpcError("invalid-policy", `maxUtf8Bytes must be between ${limits.maxUtf8Bytes.min} and ${limits.maxUtf8Bytes.max}`);
    }
    next.maxUtf8Bytes = value;
  }
  if (patch.idleGapMinutes !== undefined) {
    const value = patch.idleGapMinutes;
    if (!Number.isInteger(value) || value < limits.idleGapMinutes.min || value > limits.idleGapMinutes.max) {
      throw new RpcError("invalid-policy", `idleGapMinutes must be between ${limits.idleGapMinutes.min} and ${limits.idleGapMinutes.max}`);
    }
    next.idleGapMinutes = value;
  }
  if (patch.autoDeltaOnReturn !== undefined) {
    if (typeof patch.autoDeltaOnReturn !== "boolean") {
      throw new RpcError("invalid-policy", "autoDeltaOnReturn must be a boolean");
    }
    next.autoDeltaOnReturn = patch.autoDeltaOnReturn;
  }
  return next;
}

export const seamlessSwitchPlugin: KernelPlugin<SeamlessSwitchPluginOptions> = (ctx, options = {}) => {
  const db = ctx.db as unknown as DbService;
  const local = () => options.getInstanceId?.() ?? options.instanceId ?? "local";
  const nowIso = () => (options.now?.() ?? new Date()).toISOString();
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "seamless switch requires plugin storage");
  const store = new SeamlessSwitchStore(ctx.storage.openSqlite("seamless-switch"));
  /** In-flight injections keyed by turn id, settled by thread/after-turn. */
  const pending = new Map<string, { historyId: string; engine: EffectiveEngine; memberId: string; threadId: string; clearEpoch: number; mode: HandoffMode; baseTokens: number; handoffTokens: number; promptTokens: number; skippedWatermarkSeq?: number }>();

  const readThread = (threadId: string): Thread => {
    const row = db.transaction((session) => session.get<ThreadRow>(
      "SELECT * FROM threads WHERE id = ?", [threadId],
    ), "deferred");
    if (!row) throw new RpcError("not-found", `thread not found: ${threadId}`);
    return toThread(row);
  };

  const currentSeq = (threadId: string): number => {
    const row = db.transaction((session) => session.get<{ seq: number }>(
      "SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE thread_id = ?", [threadId],
    ), "deferred");
    return row?.seq ?? 0;
  };

  /** Real turns are persisted before turn.before fires; synthetic emits (tests,
   *  other plugins driving the hook manually) carry unpersisted turn ids and
   *  must observe an untouched event. */
  const turnExists = (turnId: string): boolean => db.transaction((session) => session.get<{ id: string }>(
    "SELECT id FROM turns WHERE id = ?", [turnId],
  ), "deferred") !== undefined;

  const messageRows = (threadId: string, afterSeq: number, throughSeq: number, excludeTurnId?: string) => db.transaction((session) => session.all<{ seq: number; actor: string; payload_json: string; turn_id: string | null }>(
    "SELECT seq, actor, payload_json, turn_id FROM events WHERE thread_id = ? AND kind = 'message' AND seq > ? AND seq <= ? AND (? IS NULL OR turn_id IS NULL OR turn_id <> ?) AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE thread_id = ? AND kind = 'thread.cleared'), 0) ORDER BY seq",
    [threadId, afterSeq, throughSeq, excludeTurnId ?? null, excludeTurnId ?? null, threadId],
  ), "deferred");

  const latestHistorySeq = (threadId: string, excludeTurnId?: string): number => {
    const row = db.transaction((session) => session.get<{ seq: number }>(
      "SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE thread_id = ? AND kind = 'message' AND (? IS NULL OR turn_id IS NULL OR turn_id <> ?) AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE thread_id = ? AND kind = 'thread.cleared'), 0)",
      [threadId, excludeTurnId ?? null, excludeTurnId ?? null, threadId],
    ), "deferred");
    return row?.seq ?? 0;
  };

  const ledgerRows = (threadId: string): HandoffLedgerEntry[] => db.transaction((session) => session.all<{ seq: number; kind: string; payload_json: string }>(
    "SELECT seq, kind, payload_json FROM events WHERE thread_id = ? AND kind IN ('trace', 'switch.set') AND seq > COALESCE((SELECT MAX(seq) FROM events WHERE thread_id = ? AND kind = 'thread.cleared'), 0) ORDER BY seq DESC LIMIT 10",
    [threadId, threadId],
  ), "deferred").reverse().flatMap((row) => {
    try {
      const payload = recordValue(JSON.parse(row.payload_json));
      const summary = typeof payload.text === "string" && payload.text
        ? payload.text.slice(0, 200)
        : row.kind === "switch.set" ? "engine switch" : "tool activity";
      return [{ seq: row.seq, kind: row.kind, summary }];
    } catch {
      return [];
    }
  });

  const memberProfileOf = (memberId: string): { agent: string; driver: string; model?: string } => {
    const row = db.transaction((session) => session.get<{ agent: string; driver: string; model: string | null }>(
      "SELECT p.agent AS agent, p.driver AS driver, p.model AS model FROM members m JOIN profiles p ON p.id = m.profile_id WHERE m.id = ?",
      [memberId],
    ), "deferred");
    if (!row) throw new RpcError("not-found", `member not found: ${memberId}`);
    return { agent: row.agent, driver: row.driver, ...(row.model ? { model: row.model } : {}) };
  };

  const effectiveEngine = (thread: Thread, memberId: string | undefined, override?: { agent?: string; model?: string; executionInstanceId?: string }): EffectiveEngine => {
    const profile = memberId ? memberProfileOf(memberId) : undefined;
    const target = recordValue(thread.switchTarget);
    const agent = override?.agent ?? (typeof target.agent === "string" && target.agent ? target.agent : profile?.agent);
    if (!agent) {
      const latest = store.listParked(thread.id, undefined, thread.clearEpoch)[0];
      if (latest) {
        return {
          agent: latest.agent,
          driver: latest.driver,
          ...(latest.model ? { model: latest.model } : {}),
          ...(latest.executionInstanceId ? { executionInstanceId: latest.executionInstanceId } : {}),
          agentKey: latest.agentKey,
        };
      }
      throw new RpcError("not-found", `thread has no members: ${thread.id}`);
    }
    const model = override?.model ?? (typeof target.model === "string" ? target.model : profile?.model);
    const executionInstanceId = override?.executionInstanceId
      ?? (typeof target.executionInstanceId === "string" ? target.executionInstanceId : thread.executionInstanceId);
    const driver = profile && agent === profile.agent ? profile.driver : thread.executionDriver ?? profile?.driver ?? agent;
    return {
      agent,
      driver: driver || agent,
      ...(model ? { model } : {}),
      ...(executionInstanceId ? { executionInstanceId } : {}),
      agentKey: agentKeyFor(agent, model, executionInstanceId),
    };
  };

  const baseSessionId = (threadId: string, memberId: string, clearEpoch: number): string =>
    clearEpoch > 0 ? `${threadId}:${memberId}:clear:${clearEpoch}` : `${threadId}:${memberId}`;

  const assertLocal = (instanceId: string | undefined) => assertLocalInstance(instanceId, local());

  const decide = (thread: Thread, target: EffectiveEngine, excludeTurnId?: string): Decision => {
    const policy = store.getPolicy();
    const toSeq = currentSeq(thread.id);
    // All thread kinds are tracked thread-scoped: sendMember creates a fresh
    // lead member per agent on switch, so member filtering would hide peer
    // engines' parked rows. The optional memberId input stays accepted for
    // client compatibility but never narrows the lookup.
    const parked = store.getParkedForEngine(thread.id, target.agentKey, thread.clearEpoch) ?? null;
    const all = store.listParked(thread.id, undefined, thread.clearEpoch);
    const latestHistory = latestHistorySeq(thread.id, excludeTurnId);
    const previous = all.find((entry) => entry.agentKey !== target.agentKey) ?? null;

    // No history at all (first turn, or right after clear): nothing to replay.
    if (latestHistory === 0 && !parked) {
      return { mode: "native", reason: "manual", fromSeq: toSeq, toSeq, parked: null, previous: null };
    }

    let reason: HandoffReason = "agent-switch";
    const previousRef = previous ?? parked;
    const idleGapMs = previousRef ? Date.now() - new Date(previousRef.updatedAt).getTime() : 0;
    if (previous && previous.agent === target.agent && previous.model !== target.model) reason = "model-window-switch";
    else if (previousRef && idleGapMs > policy.idleGapMinutes * 60_000) reason = "idle-gap";
    else if (parked && parked.estimatedContextTokens > policy.maxCrossEngineTokens) reason = "context-overflow";

    // No new history since this engine last completed a turn: resume natively.
    if (parked && parked.watermarkSeq >= latestHistory && reason !== "idle-gap" && reason !== "context-overflow") {
      return { mode: "native", reason: "manual", fromSeq: parked.watermarkSeq, toSeq, parked, previous };
    }

    // Returning after a peer engine produced new messages: delta replay only.
    if (parked && parked.watermarkSeq < latestHistory && parked.nativeResumeSupported && policy.autoDeltaOnReturn) {
      return { mode: "delta", reason, fromSeq: parked.watermarkSeq, toSeq, parked, previous };
    }

    return { mode: "full", reason, fromSeq: 0, toSeq, parked, previous };
  };

  const previewFor = (thread: Thread, memberId: string | undefined, targetAgent: string, targetModel?: string, excludeTurnId?: string, maxBlockChars?: number): Decision & { target: EffectiveEngine; built: ReturnType<typeof buildHandoff> | null; deltaMessages: number; totalMessages: number } => {
    const target = effectiveEngine(thread, memberId, {
      agent: targetAgent,
      ...(targetModel ? { model: targetModel } : {}),
    });
    const decision = decide(thread, target, excludeTurnId);
    const policy = store.getPolicy();
    const totalRows = handoffMessagesFromRows(messageRows(thread.id, 0, decision.toSeq, excludeTurnId));
    if (decision.mode === "native" || totalRows.length === 0) {
      return { ...decision, target, built: null, deltaMessages: 0, totalMessages: totalRows.length };
    }
    const rows = handoffMessagesFromRows(messageRows(thread.id, decision.fromSeq, decision.toSeq, excludeTurnId));
    const build = (mode: Exclude<HandoffMode, "native">, fromSeq: number, msgs: typeof rows): ReturnType<typeof buildHandoff> => buildHandoff({
      mode,
      fromSeq,
      toSeq: decision.toSeq,
      messages: msgs,
      policy,
      ...(decision.previous ? { fromAgent: decision.previous.agent } : {}),
      toAgent: target.agent,
      workLedger: ledgerRows(thread.id),
      ...(maxBlockChars !== undefined ? { maxBlockChars } : {}),
    });
    const built = build(decision.mode, decision.fromSeq, rows);
    // Delta that blows the budget degrades to a full rebuild, still inside the
    // reserved character room; if even that does not fit, emit nothing.
    const effectiveMode: HandoffMode = decision.mode === "delta" && built.budgetCapped && rows.length > built.includedMessages
      ? "full"
      : decision.mode;
    if (effectiveMode === "full" && decision.mode === "delta") {
      const fullRows = handoffMessagesFromRows(messageRows(thread.id, 0, decision.toSeq, excludeTurnId));
      const fullBuilt = build("full", 0, fullRows);
      return {
        ...decision,
        mode: "full",
        fromSeq: 0,
        target,
        built: fullBuilt,
        deltaMessages: fullRows.length,
        totalMessages: totalRows.length,
      };
    }
    return {
      ...decision,
      target,
      built: built.block ? built : null,
      deltaMessages: rows.length,
      totalMessages: totalRows.length,
    };
  };

  ctx.rpc.register(statusRpc, async (input) => {
    assertLocal(undefined);
    const thread = readThread(input.threadId);
    const parkedSessions = store.listParked(thread.id, undefined, thread.clearEpoch);
    // Active engine = newest parked record by deterministic store ordering.
    const active = parkedSessions[0] ?? null;
    return {
      threadId: thread.id,
      activeEngine: active,
      parkedSessions,
      recentHandoffs: store.listHistory(thread.id, 50, thread.clearEpoch),
      policy: store.getPolicy(),
    };
  });

  ctx.rpc.register(previewRpc, async (input) => {
    assertLocal(undefined);
    const thread = readThread(input.threadId);
    const preview = previewFor(thread, input.memberId, input.targetAgent, input.targetModel);
    // Preview sources the handoff from the thread's current engine; when the
    // target IS the current engine there is no source (native resume).
    const current = (() => {
      try {
        return effectiveEngine(thread, input.memberId);
      } catch {
        return null;
      }
    })();
    const fromAgent = current && current.agentKey !== preview.target.agentKey ? current.agent : null;
    return {
      threadId: thread.id,
      fromAgent,
      toAgent: preview.target.agent,
      mode: preview.mode,
      reason: preview.reason,
      deltaMessages: preview.deltaMessages,
      totalMessages: preview.totalMessages,
      estimatedTokens: preview.built?.estimatedTokens ?? 0,
      estimatedUtf8Bytes: preview.built?.utf8Bytes ?? 0,
      parkedSession: preview.parked,
      budgetCapped: preview.built?.budgetCapped ?? false,
    };
  });

  ctx.rpc.register(policyGetRpc, async () => ({ policy: store.getPolicy() }));

  ctx.rpc.register(policySetRpc, async (input) => {
    const next = validatePolicyPatch(input as Partial<SeamlessSwitchPolicy>, store.getPolicy());
    return { policy: store.setPolicy(next) };
  });

  ctx.rpc.register(parkedClearRpc, async (input) => {
    assertLocal(undefined);
    const removed = store.clearParked({
      threadId: input.threadId,
      ...(input.agent ? { agent: input.agent } : {}),
      ...(input.memberId ? { memberId: input.memberId } : {}),
    });
    return { ok: true as const, removed };
  });

  ctx.rpc.register(historyRpc, async (input) => {
    assertLocal(undefined);
    const thread = readThread(input.threadId);
    return { items: store.listHistory(input.threadId, input.limit ?? 50, thread.clearEpoch) };
  });

  ctx.on("thread/turn.before", (event) => {
    try {
      if (!turnExists(event.turnId)) return;
      const thread = readThread(event.threadId);
      const target = effectiveEngine(thread, event.memberId);
      const logicalSessionId = logicalSessionIdFor(
        baseSessionId(thread.id, event.memberId, event.clearEpoch),
        target.agentKey,
      );
      // Exclude this turn's own persisted user message by turn_id so memory
      // rewrites of event.input.text cannot duplicate it inside the fences.
      const maxHandoffChars = Math.max(0, MAX_HOOK_INPUT_CHARS - event.input.text.length - 4);
      const decision = previewFor(thread, event.memberId, target.agent, target.model, event.turnId, maxHandoffChars);
      // Every real turn stamps this engine's stable identity, whatever the mode:
      // the first turn must already land on the engine's own physical session,
      // otherwise returning to it later would open a fresh empty session and
      // lose everything it said before switching away.
      event.annotations.logicalSessionId = logicalSessionId;
      event.annotations.seamlessSwitch = {
        mode: decision.mode,
        reason: decision.reason,
        agentKey: target.agentKey,
        logicalSessionId,
      } as unknown as JsonValue;

      if (decision.mode === "native" || !decision.built || !decision.built.block) {
        // Park this engine and remember the turn so after-turn can advance its
        // watermark; without this the first completed turn never moves the
        // watermark and a later return would wrongly replay from seq 0.
        // When a delta/full handoff was skipped for budget room, keep the old
        // watermark: the skipped range is NOT digested, so the next turn must
        // still see it as undelivered rather than mistaking it for synced.
        const skipped = decision.mode !== "native";
        store.upsertParked({
          threadId: thread.id,
          memberId: event.memberId,
          agentKey: target.agentKey,
          agent: target.agent,
          driver: target.driver,
          ...(target.model ? { model: target.model } : {}),
          ...(target.executionInstanceId ? { executionInstanceId: target.executionInstanceId } : {}),
          clearEpoch: thread.clearEpoch,
          logicalSessionId,
          watermarkSeq: decision.parked?.watermarkSeq ?? decision.fromSeq,
          lastTurnId: decision.parked?.lastTurnId,
          estimatedContextTokens: decision.parked?.estimatedContextTokens ?? 0,
          nativeResumeSupported: decision.mode === "native" ? true : decision.parked?.nativeResumeSupported ?? true,
          now: nowIso(),
        });
        pending.set(event.turnId, {
          historyId: "",
          engine: target,
          memberId: event.memberId,
          threadId: thread.id,
          clearEpoch: thread.clearEpoch,
          mode: "native",
          baseTokens: decision.parked?.estimatedContextTokens ?? 0,
          handoffTokens: 0,
          promptTokens: estimateTokens(event.input.text),
          ...(skipped ? { skippedWatermarkSeq: decision.parked?.watermarkSeq ?? 0 } : {}),
        });
        return;
      }

      const history = store.insertHistory({
        id: randomUUID(),
        threadId: thread.id,
        memberId: event.memberId,
        clearEpoch: thread.clearEpoch,
        ...(decision.previous ? { fromAgent: decision.previous.agent } : {}),
        toAgent: target.agent,
        mode: decision.mode,
        reason: decision.reason,
        fromSeq: decision.fromSeq,
        toSeq: decision.toSeq,
        includedMessages: decision.built.includedMessages,
        charCount: decision.built.charCount,
        utf8Bytes: decision.built.utf8Bytes,
        estimatedTokens: decision.built.estimatedTokens,
        turnId: event.turnId,
        status: "injected",
        now: nowIso(),
      });
      pending.set(event.turnId, {
        historyId: history.id,
        engine: target,
        memberId: event.memberId,
        threadId: thread.id,
        clearEpoch: thread.clearEpoch,
        mode: decision.mode,
        baseTokens: decision.mode === "full" ? 0 : (decision.parked?.estimatedContextTokens ?? 0),
        handoffTokens: decision.built.estimatedTokens,
        promptTokens: estimateTokens(event.input.text),
      });
      store.upsertParked({
        threadId: thread.id,
        memberId: event.memberId,
        agentKey: target.agentKey,
        agent: target.agent,
        driver: target.driver,
        ...(target.model ? { model: target.model } : {}),
        ...(target.executionInstanceId ? { executionInstanceId: target.executionInstanceId } : {}),
        clearEpoch: thread.clearEpoch,
        logicalSessionId,
        watermarkSeq: decision.parked?.watermarkSeq ?? 0,
        estimatedContextTokens: (decision.mode === "full" ? 0 : (decision.parked?.estimatedContextTokens ?? 0)) + decision.built.estimatedTokens,
        nativeResumeSupported: decision.parked?.nativeResumeSupported ?? decision.mode !== "full",
        now: nowIso(),
      });

      const original = event.input.text;
      // The builder already reserved room beside the live prompt; never slice a
      // composed string, or the handoff header would be amputated.
      event.input.text = `${decision.built.block}\n\n${original}`;
      (event.annotations.seamlessSwitch as Record<string, JsonValue>).historyId = history.id;
    } catch (error) {
      // Seamless switching must never break a turn: log and let it run unannotated.
      ctx.logger?.warn?.(error);
    }
  });

  ctx.on("thread/after-turn", (event) => {
    const attempt = pending.get(event.turnId);
    if (!attempt) return;
    pending.delete(event.turnId);
    const toSeq = currentSeq(event.threadId);
    if (event.status === "completed") {
      // Full resets the estimate at the handoff; native/delta accumulate the
      // reply (and still-live handoff) so context-overflow stays reachable.
      // The live user prompt counts too, or a thread that only ever asks
      // questions never grows its estimate.
      store.advanceWatermark({
        threadId: attempt.threadId,
        memberId: attempt.memberId,
        agentKey: attempt.engine.agentKey,
        clearEpoch: attempt.clearEpoch,
        // A budget-skipped handoff delivered nothing: keep the watermark at
        // the pre-skip value so the range is replayed next time.
        watermarkSeq: attempt.skippedWatermarkSeq ?? toSeq,
        lastTurnId: event.turnId,
        estimatedContextTokens: attempt.baseTokens + attempt.handoffTokens + attempt.promptTokens + estimateTokens(event.text ?? ""),
        now: nowIso(),
      });
      if (attempt.historyId) store.setHistoryStatus(attempt.historyId, "delivered");
    } else if (attempt.historyId) {
      store.setHistoryStatus(attempt.historyId, "rolled-back");
    }
  });

  ctx.inject(["mcp"], (subCtx) => {
    const mcp = (subCtx as unknown as { mcp?: McpPlugin }).mcp
      ?? (ctx as unknown as { mcp?: McpPlugin }).mcp;
    if (!mcp) return;
    const currentThreadId = (context: { threadId?: string }): string => {
      if (!context.threadId) throw new RpcError("missing-thread", "threadId is required when no current thread is available");
      return context.threadId;
    };
    mcp.registerTool({
      name: "switch.status",
      description: "Show parked engine sessions, recent handoffs, and switch policy for a thread",
      inputSchema: s.object({ memberId: memberField.optional() }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordValue(raw);
      return ctx.rpc.dispatch("plugin.seamless_switch.status", {
        threadId: currentThreadId(context),
        ...(typeof input.memberId === "string" ? { memberId: input.memberId } : {}),
      });
    });
    mcp.registerTool({
      name: "switch.preview",
      description: "Preview the native/delta/full handoff a switch to another agent would inject",
      inputSchema: s.object({
        targetAgent: agentField,
        targetModel: s.string().max(300).optional(),
        memberId: memberField.optional(),
      }).toJsonSchema(),
    }, async (raw, context) => {
      const input = recordValue(raw);
      return ctx.rpc.dispatch("plugin.seamless_switch.preview", {
        threadId: currentThreadId(context),
        targetAgent: input.targetAgent,
        ...(typeof input.targetModel === "string" ? { targetModel: input.targetModel } : {}),
        ...(typeof input.memberId === "string" ? { memberId: input.memberId } : {}),
      });
    });
  });
};

// `storage` is provided directly on the scoped context by the plugin host, not by a
// Cordis service, so it stays out of inject (which blocks activation until a service
// with that name appears and never does).
seamlessSwitchPlugin.inject = ["rpc", "db", "threads"];

export { SEAMLESS_SWITCH_PLUGIN_ID };
export { DEFAULT_SEAMLESS_SWITCH_POLICY };
