import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { MAX_HOOK_INPUT_CHARS } from "../../../threads/plugin/threads-plugin.js";
import type {
  PluginTurnScope,
  ThreadAfterTurnEvent,
  ThreadEvent,
  ThreadMemorySnapshot,
  ThreadTurnBeforeEvent,
} from "../../../threads/types.js";
import { currentInstanceId, type OfficialBotPluginConfig } from "./shared.js";

const MEMORY_CHAR_BUDGET = 8_000;
const SNAPSHOT_LIMIT = 200;
const MAX_PENDING = 1_000;

interface MemoryBound {
  scope: PluginTurnScope;
  expectedCursor: number;
  throughSeq: number;
}

interface RpcMember {
  id: string;
  role: string;
  memoryCursor: string;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function eventLine(event: ThreadEvent): string | undefined {
  const payload = record(event.payload);
  if (event.kind === "turn.settled") {
    const result = record(payload.result);
    const text = typeof result.text === "string" ? result.text : payload.text;
    return typeof text === "string" && text.trim() ? `assistant: ${text.trim()}` : undefined;
  }
  if (event.kind !== "message") return undefined;
  const text = payload.text;
  return typeof text === "string" && text.trim() ? `${event.actor}: ${text.trim()}` : undefined;
}

/** The snapshot also contains the current turn; only earlier events belong in memory. */
function currentTurnStart(events: readonly ThreadEvent[], scope: PluginTurnScope): number {
  let start = Number.MAX_SAFE_INTEGER;
  for (const event of events) {
    if (event.turnId === scope.turnId) start = Math.min(start, event.seq);
  }
  return start;
}

interface MemoryPrefix {
  text: string;
  /** Cursor can advance here only when no older message was skipped for budget. */
  throughSeq: number;
}

function buildMemoryText(
  events: readonly ThreadEvent[],
  scope: PluginTurnScope,
  original: string,
  beforeSeq: number,
  cursor: number,
  boundary: number,
): MemoryPrefix | undefined {
  const header = "[Conversation memory]\n";
  const footer = "\n[End conversation memory]\n\n";
  const available = Math.min(MEMORY_CHAR_BUDGET, MAX_HOOK_INPUT_CHARS - original.length) - header.length - footer.length;
  if (available <= 0) return undefined;
  const lines: string[] = [];
  let used = 0;
  let skipped = false;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.seq >= beforeSeq || event.turnId === scope.turnId) continue;
    const line = eventLine(event);
    if (!line) continue;
    const cost = line.length + (lines.length > 0 ? 1 : 0);
    if (used + cost > available) {
      skipped = true;
      break;
    }
    lines.unshift(line);
    used += cost;
  }
  if (lines.length === 0) return undefined;
  // Events are read newest-first, so a budget break skips older messages. The
  // cursor must not move past them or they could never be replayed.
  const throughSeq = skipped ? cursor : memoryBoundary(events, scope, cursor, boundary, beforeSeq);
  return { text: `${header}${lines.join("\n")}${footer}`, throughSeq };
}

/** Never advance past the current turn's first event, or its message would be lost. */
function memoryBoundary(
  events: readonly ThreadEvent[],
  scope: PluginTurnScope,
  cursor: number,
  throughSeq: number,
  beforeSeq: number,
): number {
  if (beforeSeq === Number.MAX_SAFE_INTEGER) return throughSeq;
  let boundary = cursor;
  for (const event of events) {
    if (event.seq < beforeSeq && event.turnId !== scope.turnId) boundary = event.seq;
  }
  return boundary;
}

const statusRpc = defineRpc(
  "plugin.memory.status",
  "memory",
  s.object({
    threadId: s.string().min(1).max(200),
    memberId: s.string().min(1).max(200).optional(),
  }),
  s.object({
    threadId: s.string(),
    memberId: s.string(),
    memoryCursor: s.number().int().min(0),
    policy: s.enum("on", "off"),
    clearEpoch: s.number().int().min(0),
    pending: s.array(s.object({
      attemptId: s.string(),
      expectedCursor: s.number().int().min(0),
      throughSeq: s.number().int().min(0),
    })).max(MAX_PENDING),
  }),
);

export function pluginMemory(ctx: Context, config: OfficialBotPluginConfig = {}): void {
  const bounds = new Map<string, MemoryBound>();

  const before = async (event: ThreadTurnBeforeEvent): Promise<void> => {
    const thread = (ctx.threads as unknown as { core: { getThread(id: string): { policy: Record<string, unknown> } } }).core.getThread(event.threadId);
    if (thread.policy.memory === "off") return;
    let snapshot: ThreadMemorySnapshot;
    try {
      snapshot = (ctx.threads as unknown as { memory: { snapshot(scope: PluginTurnScope, limit: number): ThreadMemorySnapshot } })
        .memory.snapshot(event, SNAPSHOT_LIMIT);
    } catch {
      return;
    }
    const beforeSeq = currentTurnStart(snapshot.events, event);
    const prefix = buildMemoryText(snapshot.events, event, event.input.text, beforeSeq, snapshot.cursor, snapshot.throughSeq);
    if (!prefix || snapshot.events.length === 0) return;
    event.input.text = prefix.text + event.input.text;
    event.annotations.memoryExpectedCursor = snapshot.cursor;
    event.annotations.memoryThroughSeq = prefix.throughSeq;
    bounds.set(event.attemptId, {
      scope: event,
      expectedCursor: snapshot.cursor,
      throughSeq: prefix.throughSeq,
    });
    while (bounds.size > MAX_PENDING) bounds.delete(bounds.keys().next().value!);
  };

  const after = async (event: ThreadAfterTurnEvent): Promise<void> => {
    const bound = bounds.get(event.attemptId);
    if (!bound) return;
    bounds.delete(event.attemptId);
    if (event.status !== "completed") return;
    try {
      (ctx.threads as unknown as {
        memory: {
          advance(input: { scope: PluginTurnScope; expectedCursor: number; throughSeq: number }): "advanced" | "unchanged" | "stale";
        };
      }).memory.advance({
        scope: bound.scope,
        expectedCursor: bound.expectedCursor,
        throughSeq: bound.throughSeq,
      });
    } catch {
      // Memory maintenance never changes an already-settled turn.
    }
  };

  ctx.on("thread/turn.before", before);
  ctx.on("thread/after-turn", after);
  ctx.rpc.register(statusRpc, async (input) => {
    const thread = (ctx.threads as unknown as { core: { getThread(id: string): { id: string; policy: Record<string, unknown>; clearEpoch: number } } }).core.getThread(input.threadId);
    const listed = await ctx.rpc.dispatch("participants.list", {
      instanceId: currentInstanceId(config),
      threadId: thread.id,
    }) as { members: RpcMember[] };
    const member = input.memberId
      ? listed.members.find((entry) => entry.id === input.memberId)
      : listed.members.find((entry) => entry.role === "lead") ?? listed.members[0];
    if (!member) throw new RpcError("unknown-member", "member not found");
    return {
      threadId: thread.id,
      memberId: member.id,
      memoryCursor: Number(member.memoryCursor),
      policy: thread.policy.memory === "off" ? "off" as const : "on" as const,
      clearEpoch: thread.clearEpoch,
      pending: [...bounds.values()]
        .filter((bound) => bound.scope.threadId === thread.id && bound.scope.memberId === member.id)
        .map((bound) => ({
          attemptId: bound.scope.attemptId,
          expectedCursor: bound.expectedCursor,
          throughSeq: bound.throughSeq,
        })),
    };
  });
}

pluginMemory.inject = ["rpc", "threads"] as const;
