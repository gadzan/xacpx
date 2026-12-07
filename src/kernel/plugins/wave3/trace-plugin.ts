import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { DbService } from "../../../threads/db.js";
import {
  attempts, interactionEvents, listTraceEvents, recordValue, turn, workItems,
} from "../../../threads/plugin/store.js";
import type { Thread, Turn, WorkItem } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { KernelExtensionRegistry, TraceProjectionInput } from "../../extensions.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import { dbOf, instanceOf, requireThread, settingsOf, type Wave3PluginOptions } from "./shared.js";

export interface TracePluginOptions extends Wave3PluginOptions {}

const toolStep = s.object({
  toolCallId: s.string().min(1).max(300),
  parentToolCallId: s.string().max(300).optional(),
  isSubagent: s.boolean(),
  toolName: s.string().max(1_000),
  kind: s.string().max(40),
  status: s.string().max(40),
  summary: s.string().max(4_000).optional(),
  startedAt: s.number().optional(),
  durationMs: s.number().int().min(0).optional(),
  input: s.json().optional(),
  output: s.json().optional(),
});

const detailRpc = defineRpc(
  "plugin.trace.runDetail",
  "trace",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    turnId: s.string().min(1).max(200),
  }),
  s.object({
    detail: s.object({
      turn: s.object({
        id: s.string().min(1).max(200),
        threadId: s.string().min(1).max(200),
        status: s.string().max(40),
        createdAt: s.string().min(1).max(64),
        updatedAt: s.string().min(1).max(64),
        durationMs: s.number().int().min(0).optional(),
      }),
      members: s.array(s.object({
        workItemId: s.string().min(1).max(200),
        memberId: s.string().min(1).max(200),
        name: s.string().max(500),
        role: s.string().max(40),
        round: s.number().int().min(1).max(3),
        status: s.string().max(40),
        durationMs: s.number().int().min(0).optional(),
        attempts: s.array(s.object({
          id: s.string().min(1).max(200),
          status: s.string().max(40),
          generation: s.number().int().min(0),
          durationMs: s.number().int().min(0).optional(),
        })).max(20),
      })).max(200),
      toolSteps: s.array(toolStep).max(500),
      pendingInteractions: s.array(s.object({
        id: s.string().min(1).max(200),
        kind: s.string().max(40),
        prompt: s.string().max(20_000),
        createdAt: s.string().min(1).max(64),
      })).max(200),
      usage: s.json().optional(),
      rounds: s.object({
        roundtable: s.boolean(),
        rounds: s.number().int().min(0).max(3),
        currentRound: s.number().int().min(1).max(3).optional(),
        state: s.string().max(40),
      }).optional(),
    }),
  }),
);

const subagentsRpc = defineRpc(
  "plugin.trace.subagents",
  "trace",
  s.object({
    instanceId: s.string().min(1).max(200),
    threadId: s.string().min(1).max(200),
    turnId: s.string().min(1).max(200).optional(),
  }),
  s.object({
    subagents: s.array(s.object({
      toolCallId: s.string().min(1).max(300),
      parentToolCallId: s.string().max(300).optional(),
      title: s.string().max(1_000),
      status: s.string().max(40),
      depth: s.number().int().min(0).max(20),
      durationMs: s.number().int().min(0).optional(),
      steps: s.array(toolStep).max(200),
    })).max(200),
    sessions: s.array(s.object({
      threadId: s.string().min(1).max(200),
      title: s.string().max(500),
      status: s.string().max(40),
      updatedAt: s.string().min(1).max(64),
    })).max(200),
  }),
);

interface ToolProjection {
  toolCallId: string;
  parentToolCallId?: string;
  isSubagent: boolean;
  toolName: string;
  kind: string;
  status: string;
  summary?: string;
  startedAt?: number;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  firstAt?: string;
  lastAt?: string;
}

function durationBetween(start: string, end: string): number | undefined {
  const value = Date.parse(end) - Date.parse(start);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function toolProjection(db: DbService, turnId: string): ToolProjection[] {
  const steps = new Map<string, ToolProjection>();
  const events: Array<{ createdAt: string; payload: unknown }> = [];
  let afterSeq = 0;
  for (;;) {
    const page = db.transaction((session) => listTraceEvents(session, { turnId, afterSeq, limit: 500 }), "deferred");
    events.push(...page.events);
    if (!page.hasMore) break;
    const last = page.events.at(-1)?.seq;
    if (last === undefined || last === afterSeq) break;
    afterSeq = last;
  }
  for (const event of events) {
    const payload = recordValue(event.payload);
    const stream = recordValue(payload.stream);
    if (stream.type === "prompt.tool_event") {
      const raw = recordValue(stream.event);
      if (typeof raw.toolCallId !== "string") continue;
      const previous = steps.get(raw.toolCallId);
      const started = typeof raw.startedAt === "number" ? raw.startedAt : previous?.startedAt;
      const duration = typeof raw.durationMs === "number" ? raw.durationMs : previous?.durationMs;
      steps.set(raw.toolCallId, {
        toolCallId: raw.toolCallId,
        ...(typeof raw.parentToolCallId === "string" ? { parentToolCallId: raw.parentToolCallId } : previous?.parentToolCallId ? { parentToolCallId: previous.parentToolCallId } : {}),
        isSubagent: raw.isSubagent === true || previous?.isSubagent === true,
        toolName: typeof raw.toolName === "string" ? raw.toolName : previous?.toolName ?? "Tool",
        kind: typeof raw.kind === "string" ? raw.kind : previous?.kind ?? "other",
        status: typeof raw.status === "string" ? raw.status : previous?.status ?? "running",
        ...(typeof raw.summary === "string" ? { summary: raw.summary.slice(0, 4_000) } : previous?.summary ? { summary: previous.summary } : {}),
        ...(started !== undefined ? { startedAt: started } : {}),
        ...(duration !== undefined ? { durationMs: duration } : {}),
        ...(raw.rawInput !== undefined ? { input: raw.rawInput } : previous?.input !== undefined ? { input: previous.input } : {}),
        ...(raw.rawOutput !== undefined ? { output: raw.rawOutput } : previous?.output !== undefined ? { output: previous.output } : {}),
        firstAt: previous?.firstAt ?? event.createdAt,
        lastAt: event.createdAt,
      });
    } else if (stream.type === "subagent_update") {
      const id = typeof stream.sessionId === "string" ? stream.sessionId : typeof stream.id === "string" ? stream.id : undefined;
      if (!id) continue;
      const previous = steps.get(id);
      steps.set(id, {
        toolCallId: id,
        isSubagent: true,
        toolName: typeof stream.title === "string" ? stream.title : previous?.toolName ?? "Subagent",
        kind: "other",
        status: typeof stream.status === "string" ? stream.status : previous?.status ?? "running",
        ...(typeof stream.description === "string" ? { summary: stream.description.slice(0, 4_000) } : previous?.summary ? { summary: previous.summary } : {}),
        firstAt: previous?.firstAt ?? event.createdAt,
        lastAt: event.createdAt,
      });
    }
  }
  return [...steps.values()].sort((left, right) => (left.firstAt ?? "").localeCompare(right.firstAt ?? ""));
}

function ancestorChain(step: ToolProjection, byId: Map<string, ToolProjection>): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  let parent = step.parentToolCallId;
  while (parent && !seen.has(parent)) {
    chain.push(parent);
    seen.add(parent);
    parent = byId.get(parent)?.parentToolCallId;
  }
  return chain;
}

function roundSummary(thread: Thread, items: WorkItem[], turnRow: Turn): {
  roundtable: boolean;
  rounds: number;
  currentRound?: number;
  state: string;
} | undefined {
  if (thread.kind !== "group") return undefined;
  const configured = settingsOf(thread);
  const roundsSetting = typeof configured.rounds === "number" ? configured.rounds : 1;
  const maximum = items.reduce((max, item) => Math.max(max, item.round), 0);
  const roundtable = thread.policy.collaboration === "roundtable" || maximum > 1;
  if (!roundtable) return undefined;
  const terminal = new Set(["completed", "failed", "cancelled", "indeterminate"]);
  const current = items.find((item) => !terminal.has(item.status));
  const done = items.length > 0 && items.every((item) => terminal.has(item.status));
  return {
    roundtable: true,
    rounds: Math.min(3, Math.max(roundsSetting, maximum || 1)),
    ...(current ? { currentRound: current.round } : {}),
    state: done
      ? (turnRow.status === "cancelled" ? "cancelled" : turnRow.status === "failed" || turnRow.status === "indeterminate" ? "failed" : "completed")
      : "running",
  };
}

async function buildProjection(ctx: Context, db: DbService, options: TracePluginOptions, input: TraceProjectionInput): Promise<{
  detail: Record<string, unknown>;
  subagents: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
}> {
  assertLocalInstance(input.instanceId, instanceOf(ctx, options));
  const thread = requireThread(db, input.instanceId, input.threadId, instanceOf(ctx, options));
  const turnRow = db.transaction((session) => turn(session, input.turnId), "deferred");
  if (!turnRow || turnRow.threadId !== thread.id) throw new RpcError("not-found", "turn not found");
  const items = db.transaction((session) => workItems(session, turnRow.id), "deferred");
  const attemptsForTurn = db.transaction((session) => attempts(session, turnRow.id), "deferred");
  const memberRows = db.transaction((session) => session.all<{ work_item_id: string; member_id: string; name: string; role: string }>(
    `SELECT w.id AS work_item_id, w.member_id, p.name, m.role
     FROM work_items w JOIN members m ON m.id = w.member_id JOIN profiles p ON p.id = m.profile_id
     WHERE w.turn_id = ? ORDER BY w.round, w.created_at, w.id`, [turnRow.id],
  ), "deferred");
  const memberById = new Map(memberRows.map((row) => [row.work_item_id, row]));
  const steps = toolProjection(db, turnRow.id);
  const byId = new Map(steps.map((step) => [step.toolCallId, step]));
  const subagents = steps.filter((step) => step.isSubagent).slice(0, 200).map((step) => {
    const chain = ancestorChain(step, byId);
    const root = chain.find((id) => byId.get(id)?.isSubagent);
    const nested = steps.filter((candidate) => candidate.toolCallId !== step.toolCallId
      && ancestorChain(candidate, byId).includes(step.toolCallId));
    return {
      toolCallId: step.toolCallId,
      ...(root ? { parentToolCallId: root } : {}),
      title: step.toolName,
      status: step.status,
      depth: chain.filter((id) => byId.get(id)?.isSubagent).length,
      ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : durationBetween(step.firstAt ?? "", step.lastAt ?? "") !== undefined
        ? { durationMs: durationBetween(step.firstAt ?? "", step.lastAt ?? "")! } : {}),
      steps: nested.slice(0, 200).map((child) => ({
        toolCallId: child.toolCallId,
        ...(child.parentToolCallId ? { parentToolCallId: child.parentToolCallId } : {}),
        isSubagent: child.isSubagent,
        toolName: child.toolName,
        kind: child.kind,
        status: child.status,
        ...(child.summary ? { summary: child.summary } : {}),
        ...(child.startedAt !== undefined ? { startedAt: child.startedAt } : {}),
        ...(child.durationMs !== undefined ? { durationMs: child.durationMs } : {}),
        ...(child.input !== undefined ? { input: child.input } : {}),
        ...(child.output !== undefined ? { output: child.output } : {}),
      })),
    };
  });
  const sessions = db.transaction((session) => session.all<{ id: string; title: string; archived: number; updated_at: string; policy_json: string }>(
    "SELECT id, title, archived, updated_at, policy_json FROM threads WHERE parent_thread_id = ? ORDER BY updated_at DESC, id", [thread.id],
  ), "deferred").flatMap((row) => {
    try {
      const policy = recordValue(JSON.parse(row.policy_json));
      const markers = [recordValue(policy.subagent), recordValue(policy.settings)];
      if (!markers.some((marker) => marker.turnId === turnRow.id || marker.dispatchedFromTurnId === turnRow.id)) return [];
      return [{
        threadId: row.id, title: row.title,
        status: row.archived === 1 ? "archived" : "active",
        updatedAt: row.updated_at,
      }];
    } catch {
      return [];
    }
  });
  let usage: unknown;
  try {
    usage = (await ctx.rpc.dispatch("plugin.usage.get", { instanceId: input.instanceId, threadId: thread.id, runId: turnRow.id }) as { usage?: unknown }).usage;
  } catch {
    usage = undefined;
  }
  const pending = db.transaction((session) => interactionEvents(session, input.instanceId), "deferred")
    .filter((interaction) => interaction.threadId === thread.id && interaction.turnId === turnRow.id && interaction.status === "open")
    .map((interaction) => ({ id: interaction.id, kind: interaction.kind, prompt: interaction.prompt, createdAt: interaction.createdAt }))
    .slice(0, 200);
  const rounds = roundSummary(thread, items, turnRow);
  return {
    detail: {
      turn: {
        id: turnRow.id, threadId: turnRow.threadId, status: turnRow.status,
        createdAt: turnRow.createdAt, updatedAt: turnRow.updatedAt,
        ...(durationBetween(turnRow.createdAt, turnRow.updatedAt) !== undefined ? { durationMs: durationBetween(turnRow.createdAt, turnRow.updatedAt)! } : {}),
      },
      members: items.slice(0, 200).map((item) => {
        const member = memberById.get(item.id);
        return {
          workItemId: item.id, memberId: item.memberId, name: member?.name ?? item.memberId,
          role: member?.role ?? "member", round: item.round, status: item.status,
          ...(durationBetween(item.createdAt, item.updatedAt) !== undefined ? { durationMs: durationBetween(item.createdAt, item.updatedAt)! } : {}),
          attempts: attemptsForTurn.filter((attempt) => attempt.workItemId === item.id).slice(0, 20).map((attempt) => ({
            id: attempt.id, status: attempt.status, generation: attempt.generation,
            ...(durationBetween(attempt.createdAt, attempt.updatedAt) !== undefined ? { durationMs: durationBetween(attempt.createdAt, attempt.updatedAt)! } : {}),
          })),
        };
      }),
      toolSteps: steps.slice(0, 500).map((step) => ({
        toolCallId: step.toolCallId,
        ...(step.parentToolCallId ? { parentToolCallId: step.parentToolCallId } : {}),
        isSubagent: step.isSubagent, toolName: step.toolName, kind: step.kind, status: step.status,
        ...(step.summary ? { summary: step.summary } : {}),
        ...(step.startedAt !== undefined ? { startedAt: step.startedAt } : {}),
        ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
        ...(step.input !== undefined ? { input: step.input } : {}),
        ...(step.output !== undefined ? { output: step.output } : {}),
      })),
      pendingInteractions: pending,
      ...(usage !== undefined ? { usage } : {}),
      ...(rounds ? { rounds } : {}),
    },
    subagents,
    sessions: sessions.slice(0, 200),
  };
}

export const tracePlugin: KernelPlugin<TracePluginOptions> = (ctx, options) => {
  const db = dbOf(ctx);
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
  if (extensions) {
    ctx.effect(() => extensions.registerTraceProjection({
      id: "core:trace",
      priority: -1000,
      project: (input) => buildProjection(ctx, db, options, input),
    }), "trace-projection");
  }

  const projection = async (instanceId: string, threadId: string, turnId: string): Promise<{
    detail: Record<string, unknown>;
    subagents: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
  }> => {
    assertLocalInstance(instanceId, instanceOf(ctx, options));
    const thread = requireThread(db, instanceId, threadId, instanceOf(ctx, options));
    const turnRow = db.transaction((session) => turn(session, turnId), "deferred");
    if (!turnRow || turnRow.threadId !== thread.id) throw new RpcError("not-found", "turn not found");
    const result = await extensions?.projectTrace({ instanceId, threadId, turnId });
    if (result && typeof result.detail === "object" && result.detail !== null && Array.isArray(result.subagents) && Array.isArray(result.sessions)) {
      return result as never;
    }
    return buildProjection(ctx, db, options, { instanceId, threadId, turnId });
  };

  ctx.rpc.register(detailRpc, async (input) => {
    const result = await projection(input.instanceId, input.threadId, input.turnId);
    return { detail: result.detail as never };
  });

  ctx.rpc.register(subagentsRpc, async (input) => {
    const thread = requireThread(db, input.instanceId, input.threadId, instanceOf(ctx, options));
    const turnId = input.turnId ?? db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM turns WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1", [thread.id],
    )?.id, "deferred");
    if (!turnId) return { subagents: [], sessions: [] };
    const result = await projection(input.instanceId, thread.id, turnId);
    return { subagents: result.subagents as never, sessions: result.sessions as never };
  });
};

tracePlugin.inject = ["rpc", "db"];
