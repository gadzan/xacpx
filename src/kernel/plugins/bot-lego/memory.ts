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
import {
  BOT_MEMORY_CHANGED,
  BOT_MEMORY_FILENAME_RE,
  BOT_MEMORY_TITLE_MAX,
  BOT_MEMORY_TYPES,
  BotMemoryStore,
  normalizeBotMemoryTitle,
  type BotMemoryDetail,
  type BotMemoryMeta,
  type BotMemorySummary,
} from "./bot-memory-store.js";
import { currentInstanceId, type OfficialBotPluginConfig } from "./shared.js";

const MEMORY_CHAR_BUDGET = 8_000;
const BOT_MEMORY_CHAR_BUDGET = 8_000;
const SNAPSHOT_LIMIT = 200;
const MAX_PENDING = 1_000;

interface RpcThread {
  id: string;
  kind: string;
  parentThreadId?: string;
  policy: Record<string, unknown>;
}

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

function coreGetThread(ctx: Context, threadId: string): RpcThread {
  try {
    return (ctx.threads as unknown as { core: { getThread(id: string): RpcThread } }).core.getThread(threadId);
  } catch {
    throw new RpcError("not-found", "thread not found");
  }
}

/**
 * Topic threads keep their own transcript, but they read and write the memory of
 * the direct Bot thread they belong to. Non-Bot threads (plain sessions, groups,
 * or topics without a direct Bot ancestor) do not participate in Bot long-term memory.
 */
function resolveMemoryThread(ctx: Context, threadId: string): RpcThread | undefined {
  const original = coreGetThread(ctx, threadId);
  if (original.kind === "direct") return original;
  let current = original;
  const seen = new Set([current.id]);
  while (current.kind === "topic" && current.parentThreadId) {
    if (seen.has(current.parentThreadId)) break;
    seen.add(current.parentThreadId);
    const parent = coreGetThread(ctx, current.parentThreadId);
    if (parent.kind === "direct") return parent;
    current = parent;
  }
  return undefined;
}

function requireBotMemoryThread(ctx: Context, threadId: string): RpcThread {
  const bot = resolveMemoryThread(ctx, threadId);
  if (!bot) throw new RpcError("bot-memory-unsupported", "long-term memory is only available for Bot threads");
  return bot;
}

interface BotMemoryBlockInput {
  aboutMe: string;
  entries: BotMemorySummary[];
  original: string;
}

function buildBotMemoryText(input: BotMemoryBlockInput): string | undefined {
  const header = "[Bot long-term memory]\n";
  const footer = "\n[End bot long-term memory]\n\n";
  const available = Math.min(BOT_MEMORY_CHAR_BUDGET, MAX_HOOK_INPUT_CHARS - input.original.length)
    - header.length - footer.length;
  if (available <= 0) return undefined;
  const parts: string[] = [];
  let used = 0;
  const about = input.aboutMe.trim();
  if (about) {
    const section = `About owner:\n${about}`;
    if (section.length <= available) {
      parts.push(section);
      used = section.length;
    } else {
      parts.push(section.slice(0, available).trimEnd());
      used = available;
    }
  }
  for (const entry of input.entries) {
    const separator = parts.length > 0 ? "\n\n" : "";
    const block = `${entry.title} (${entry.type}, updated ${entry.updatedAt})\n${entry.preview.trim()}`;
    if (used + separator.length + block.length > available) break;
    parts.push(block);
    used += separator.length + block.length;
  }
  if (parts.length === 0) return undefined;
  return `${header}${parts.join("\n\n")}${footer}`;
}

async function injectBotMemory(
  ctx: Context,
  event: ThreadTurnBeforeEvent,
  thread: RpcThread,
  store: BotMemoryStore | undefined,
): Promise<void> {
  if (!store || thread.policy.memory === "off") return;
  try {
    const bot = resolveMemoryThread(ctx, thread.id);
    if (!bot) return;
    const { entries, config } = await store.listDetails(bot.id);
    if (config.enabled === false) return;
    if (!config.aboutMe.trim() && entries.length === 0) return;
    const block = buildBotMemoryText({
      aboutMe: config.aboutMe,
      entries: entries.map((entry) => ({
        filename: entry.filename,
        type: entry.type,
        title: entry.title,
        preview: entry.body,
        updatedAt: entry.updatedAt,
      })),
      original: event.input.text,
    });
    if (block) event.input.text = block + event.input.text;
  } catch {
    // Persistent Bot memory must never block a conversation turn.
  }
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

const botThreadId = s.string().min(1).max(200);
const botFilename = s.string().min(1).max(100).pattern(BOT_MEMORY_FILENAME_RE);
const botEntryFields = {
  title: s.string().min(1).max(BOT_MEMORY_TITLE_MAX),
  body: s.string().min(1).max(100_000),
};
const botSummarySchema = s.object({
  filename: s.string(),
  type: s.enum(...BOT_MEMORY_TYPES),
  title: s.string(),
  preview: s.string(),
  updatedAt: s.string(),
});
const botDetailSchema = s.object({
  filename: s.string(),
  type: s.enum(...BOT_MEMORY_TYPES),
  title: s.string(),
  body: s.string(),
  updatedAt: s.string(),
});

const listRpc = defineRpc(
  "plugin.memory.list",
  "memory",
  s.object({ threadId: botThreadId, query: s.string().max(500).optional() }),
  s.object({
    threadId: s.string(),
    enabled: s.boolean(),
    aboutMe: s.string(),
    entries: s.array(botSummarySchema).max(10_000),
  }),
);
const readRpc = defineRpc(
  "plugin.memory.read",
  "memory",
  s.object({ threadId: botThreadId, filename: botFilename }),
  botDetailSchema,
);
const createRpc = defineRpc(
  "plugin.memory.create",
  "memory",
  s.object({ threadId: botThreadId, type: s.enum(...BOT_MEMORY_TYPES), ...botEntryFields }),
  botDetailSchema,
);
const updateRpc = defineRpc(
  "plugin.memory.update",
  "memory",
  s.object({
    threadId: botThreadId,
    filename: botFilename,
    expectedUpdatedAt: s.string().min(1).max(100),
    ...botEntryFields,
  }),
  botDetailSchema,
);
const deleteRpc = defineRpc(
  "plugin.memory.delete",
  "memory",
  s.object({
    threadId: botThreadId,
    filename: botFilename,
    expectedUpdatedAt: s.string().min(1).max(100),
  }),
  s.object({ deleted: s.boolean() }),
);
const setConfigRpc = defineRpc(
  "plugin.memory.set_config",
  "memory",
  s.object({
    threadId: botThreadId,
    enabled: s.boolean().optional(),
    aboutMe: s.string().max(10_000).optional(),
  }),
  s.object({ enabled: s.boolean(), aboutMe: s.string() }),
);

export function pluginMemory(ctx: Context, config: OfficialBotPluginConfig = {}): void {
  const bounds = new Map<string, MemoryBound>();
  const store = ctx.storage ? new BotMemoryStore(ctx.storage) : undefined;

  const before = async (event: ThreadTurnBeforeEvent): Promise<void> => {
    const thread = (ctx.threads as unknown as { core: { getThread(id: string): RpcThread } }).core.getThread(event.threadId);
    if (thread.policy.memory === "off") return;
    await injectBotMemory(ctx, event, thread, store);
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
    const thread = (ctx.threads as unknown as { core: { getThread(id: string): RpcThread & { clearEpoch: number } } }).core.getThread(input.threadId);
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

  if (store) {
    ctx.rpc.register(listRpc, async (input) => {
      const bot = requireBotMemoryThread(ctx, input.threadId);
      const listed = await store.listWithMeta(bot.id, input.query ?? "");
      return { threadId: bot.id, enabled: listed.enabled, aboutMe: listed.aboutMe, entries: listed.entries };
    });
    ctx.rpc.register(readRpc, async (input) => {
      const bot = requireBotMemoryThread(ctx, input.threadId);
      return store.read(bot.id, input.filename);
    });
    ctx.rpc.register(createRpc, async (input) => {
      const bot = requireBotMemoryThread(ctx, input.threadId);
      return store.create(bot.id, input.type, input.title, input.body);
    });
    ctx.rpc.register(updateRpc, async (input) => {
      const bot = requireBotMemoryThread(ctx, input.threadId);
      return store.update(bot.id, input.filename, input.title, input.body, input.expectedUpdatedAt);
    });
    ctx.rpc.register(deleteRpc, async (input) => {
      const bot = requireBotMemoryThread(ctx, input.threadId);
      return store.delete(bot.id, input.filename, input.expectedUpdatedAt);
    });
    ctx.rpc.register(setConfigRpc, async (input) => {
      const bot = requireBotMemoryThread(ctx, input.threadId);
      return store.setConfig(bot.id, { enabled: input.enabled, aboutMe: input.aboutMe });
    });
  }
}

pluginMemory.inject = ["rpc", "threads"] as const;
