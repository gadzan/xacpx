import { defineRpc, RpcError, s, type JsonValue } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { MAX_HOOK_INPUT_CHARS } from "../../../threads/plugin/threads-plugin.js";
import type { ThreadTurnBeforeEvent } from "../../../threads/types.js";
import type { ScheduleTrigger } from "../scheduler-plugin.js";
import { BotCapabilitiesStore, type BotMemoryHit, type BotTodoStatus } from "./bot-capabilities-store.js";
import { currentInstanceId, type OfficialBotPluginConfig } from "./shared.js";

/**
 * Bot deep capabilities: capability packs, persistent subtask checklists,
 * standing routines bridged to the Scheduler, and cross-topic memory search.
 *
 * Registered by `officialBotPluginDefinitions` as `official.bot-capabilities`.
 * Every RPC is optional-safe: a missing Scheduler or memory plugin degrades
 * to local records instead of failing the turn or the call.
 */

const CAPABILITIES_CHAR_BUDGET = 6_000;
const MEMORY_SNIPPET_CHARS = 240;
const MEMORY_DEFAULT_LIMIT = 10;
const MEMORY_MAX_LIMIT = 50;

const instanceId = s.string().min(1).max(200).optional();
const threadId = s.string().min(1).max(200);
const todoStatus = s.enum("open", "in_progress", "done", "blocked");

const packSchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.string(),
  instructions: s.string(),
  allowedModes: s.array(s.string()).max(50),
  mcpToolHints: s.array(s.string()).max(50),
  builtin: s.boolean(),
});
const todoSchema = s.object({
  id: s.string(),
  threadId: s.string(),
  title: s.string(),
  status: todoStatus,
  assigneeThreadId: s.string().optional(),
  notes: s.string().optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
});
const triggerSchema = s.union(
  s.object({ type: s.literal("cron"), expression: s.string() }),
  s.object({ type: s.literal("interval"), ms: s.number().int() }),
  s.object({ type: s.literal("once"), at: s.string() }),
);
const routineSchema = s.object({
  id: s.string(),
  threadId: s.string(),
  name: s.string(),
  prompt: s.string(),
  trigger: triggerSchema,
  enabled: s.boolean(),
  schedulerJobId: s.string().optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
});
const memoryHitSchema = s.object({
  filename: s.string(),
  title: s.string(),
  type: s.string(),
  snippet: s.string(),
});

const packsRpc = defineRpc(
  "plugin.bot_caps.packs",
  "bot-caps",
  s.object({ instanceId }),
  s.object({ packs: s.array(packSchema).max(500) }),
);
const createPackRpc = defineRpc(
  "plugin.bot_caps.createPack",
  "bot-caps",
  s.object({
    instanceId,
    id: s.string().min(1).max(64).optional(),
    name: s.string().min(1).max(120),
    description: s.string().max(500).optional(),
    instructions: s.string().min(1).max(20_000),
    allowedModes: s.array(s.string()).max(50).optional(),
    mcpToolHints: s.array(s.string()).max(50).optional(),
  }),
  s.object({ pack: packSchema }),
);
const deletePackRpc = defineRpc(
  "plugin.bot_caps.deletePack",
  "bot-caps",
  s.object({ instanceId, packId: s.string().min(1).max(200) }),
  s.object({ ok: s.literal(true) }),
);
const bindPackRpc = defineRpc(
  "plugin.bot_caps.bindPack",
  "bot-caps",
  s.object({ instanceId, threadId, packId: s.string().min(1).max(200) }),
  s.object({ boundPackIds: s.array(s.string()).max(500) }),
);
const unbindPackRpc = defineRpc(
  "plugin.bot_caps.unbindPack",
  "bot-caps",
  s.object({ instanceId, threadId, packId: s.string().min(1).max(200) }),
  s.object({ boundPackIds: s.array(s.string()).max(500) }),
);
const todosListRpc = defineRpc(
  "plugin.bot_caps.todos.list",
  "bot-caps",
  s.object({ instanceId, threadId }),
  s.object({ todos: s.array(todoSchema).max(500) }),
);
const todosUpsertRpc = defineRpc(
  "plugin.bot_caps.todos.upsert",
  "bot-caps",
  s.object({
    instanceId,
    threadId,
    id: s.string().min(1).max(200).optional(),
    title: s.string().min(1).max(500),
    status: todoStatus.optional(),
    assigneeThreadId: s.string().max(200).optional(),
    notes: s.string().max(2_000).optional(),
  }),
  s.object({ todo: todoSchema }),
);
const todosRemoveRpc = defineRpc(
  "plugin.bot_caps.todos.remove",
  "bot-caps",
  s.object({ instanceId, threadId, id: s.string().min(1).max(200) }),
  s.object({ ok: s.literal(true) }),
);
const routinesListRpc = defineRpc(
  "plugin.bot_caps.routines.list",
  "bot-caps",
  s.object({ instanceId, threadId }),
  s.object({ routines: s.array(routineSchema).max(500), schedulerAvailable: s.boolean() }),
);
const routinesUpsertRpc = defineRpc(
  "plugin.bot_caps.routines.upsert",
  "bot-caps",
  s.object({
    instanceId,
    threadId,
    id: s.string().min(1).max(200).optional(),
    name: s.string().min(1).max(120),
    prompt: s.string().min(1).max(4_000),
    trigger: triggerSchema,
    enabled: s.boolean().optional(),
  }),
  s.object({ routine: routineSchema, schedulerJobId: s.string().optional(), schedulerAvailable: s.boolean() }),
);
const routinesRemoveRpc = defineRpc(
  "plugin.bot_caps.routines.remove",
  "bot-caps",
  s.object({ instanceId, threadId, id: s.string().min(1).max(200) }),
  s.object({ ok: s.literal(true) }),
);
const overviewRpc = defineRpc(
  "plugin.bot_caps.overview",
  "bot-caps",
  s.object({ instanceId, threadId }),
  s.object({
    threadId: s.string(),
    boundPackIds: s.array(s.string()).max(500),
    packs: s.array(packSchema).max(500),
    todos: s.array(todoSchema).max(500),
    routines: s.array(routineSchema).max(500),
    schedulerAvailable: s.boolean(),
    memoryCount: s.number().int().min(0),
  }),
);
const searchMemoryRpc = defineRpc(
  "plugin.bot_caps.searchMemory",
  "bot-caps",
  s.object({
    instanceId,
    threadId,
    query: s.string().max(500),
    limit: s.number().int().min(1).max(MEMORY_MAX_LIMIT).optional(),
  }),
  s.object({ hits: s.array(memoryHitSchema).max(MEMORY_MAX_LIMIT) }),
);

interface SchedulerJobLike {
  id: string;
}

function isSchedulerAvailable(ctx: Context): boolean {
  try {
    return ctx.rpc.has("plugin.scheduler.create");
  } catch {
    return false;
  }
}

async function schedulerCreate(
  ctx: Context,
  input: { threadId: string; name: string; prompt: string; trigger: ScheduleTrigger; enabled: boolean },
): Promise<string | undefined> {
  const result = await ctx.rpc.dispatch("plugin.scheduler.create", {
    threadId: input.threadId,
    name: input.name,
    text: input.prompt,
    trigger: input.trigger,
    enabled: input.enabled,
  }) as { job?: SchedulerJobLike };
  return result.job?.id;
}

async function schedulerDelete(ctx: Context, jobId: string | undefined): Promise<void> {
  if (!jobId) return;
  try {
    await ctx.rpc.dispatch("plugin.scheduler.delete", { id: jobId });
  } catch {
    // A stale job id must never block routine removal.
  }
}

async function schedulerToggle(ctx: Context, jobId: string | undefined, enabled: boolean): Promise<void> {
  if (!jobId) return;
  try {
    await ctx.rpc.dispatch("plugin.scheduler.toggle", { id: jobId, enabled });
  } catch {
    // Best effort: the local routine record is the source of truth.
  }
}

/** Resolve the Bot (direct) thread a topic belongs to, mirroring memory's walk. */
function resolveBotThreadId(ctx: Context, threadId: string): string | undefined {
  try {
    const getThread = (ctx.threads as unknown as {
      core: { getThread(id: string): { id: string; kind: string; parentThreadId?: string } };
    }).core.getThread;
    let current = getThread(threadId);
    const seen = new Set([current.id]);
    while (current.kind === "topic" && current.parentThreadId) {
      if (seen.has(current.parentThreadId)) break;
      seen.add(current.parentThreadId);
      current = getThread(current.parentThreadId);
    }
    return current.kind === "direct" ? current.id : undefined;
  } catch {
    return undefined;
  }
}

async function searchBotMemory(
  ctx: Context,
  threadId: string,
  query: string,
  limit: number,
): Promise<BotMemoryHit[]> {
  const botThreadId = resolveBotThreadId(ctx, threadId);
  if (!botThreadId) return [];
  if (!ctx.rpc.has("plugin.memory.list")) return [];
  let listed: { entries?: Array<{ filename: string; title: string; type: string; preview?: string }> };
  try {
    listed = await ctx.rpc.dispatch("plugin.memory.list", { threadId: botThreadId }) as typeof listed;
  } catch {
    return [];
  }
  const needle = query.trim().toLowerCase();
  const entries = listed.entries ?? [];
  const hits: BotMemoryHit[] = [];
  for (const entry of entries) {
    if (hits.length >= limit) break;
    const title = entry.title ?? "";
    const preview = entry.preview ?? "";
    if (needle) {
      const haystack = `${title}\n${preview}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    const snippetSource = preview || title;
    const snippet = needle
      ? snippetAround(snippetSource, needle)
      : snippetSource.slice(0, MEMORY_SNIPPET_CHARS);
    hits.push({ filename: entry.filename, title, type: entry.type, snippet });
  }
  return hits;
}

function snippetAround(text: string, needleLower: string): string {
  const index = text.toLowerCase().indexOf(needleLower);
  if (index === -1) return text.slice(0, MEMORY_SNIPPET_CHARS);
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, start + MEMORY_SNIPPET_CHARS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

async function memoryCount(ctx: Context, threadId: string): Promise<number> {
  const botThreadId = resolveBotThreadId(ctx, threadId);
  if (!botThreadId || !ctx.rpc.has("plugin.memory.list")) return 0;
  try {
    const listed = await ctx.rpc.dispatch("plugin.memory.list", { threadId: botThreadId }) as { entries?: unknown[] };
    return listed.entries?.length ?? 0;
  } catch {
    return 0;
  }
}

function buildCapabilitiesText(input: {
  packs: Array<{ id: string; name: string; instructions: string }>;
  todos: Array<{ title: string; status: string }>;
  original: string;
}): string | undefined {
  const header = "[BOT CAPABILITIES]\n";
  const footer = "\n[End BOT CAPABILITIES]\n\n";
  const available = Math.min(CAPABILITIES_CHAR_BUDGET, MAX_HOOK_INPUT_CHARS - input.original.length)
    - header.length - footer.length;
  if (available <= 0) return undefined;
  const parts: string[] = [];
  let used = 0;
  for (const pack of input.packs) {
    const block = ` in ${pack.name} (${pack.id}):\n${pack.instructions.trim()}`;
    const heading = parts.length === 0 ? "Bound capability packs:" : "";
    const candidate = `${heading}${block}`;
    const cost = candidate.length + (parts.length > 0 ? 1 : 0);
    if (used + cost > available) break;
    parts.push(candidate);
    used += cost;
  }
  const open = input.todos.filter((todo) => todo.status === "open" || todo.status === "in_progress" || todo.status === "blocked");
  if (open.length > 0) {
    const lines = open.map((todo) => `- [${todo.status}] ${todo.title}`).join("\n");
    const block = `Open subtasks:\n${lines}`;
    if (used + block.length + 1 <= available) parts.push(block);
  }
  if (parts.length === 0) return undefined;
  return `${header}${parts.join("\n")}${footer}`;
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function todoStatusOf(value: unknown, fallback: BotTodoStatus = "open"): BotTodoStatus {
  return value === "open" || value === "in_progress" || value === "done" || value === "blocked"
    ? value
    : fallback;
}

/** Every bot_caps RPC carries an optional instanceId; when supplied it must match. */
function assertInstance(config: OfficialBotPluginConfig, instanceId: string | undefined): void {
  if (instanceId === undefined) return;
  const expected = currentInstanceId(config);
  if (instanceId !== expected) {
    throw new RpcError("instance-mismatch", `instanceId "${instanceId}" does not match this instance "${expected}"`);
  }
}

export function pluginBotCapabilities(ctx: Context, config: OfficialBotPluginConfig = {}): void {
  const store = ctx.storage ? new BotCapabilitiesStore(ctx.storage.openSqlite("bot-caps")) : undefined;
  if (!store) return;

  const before = async (event: ThreadTurnBeforeEvent): Promise<void> => {
    try {
      const packs = store.boundPacks(event.threadId);
      const todos = store.listTodos(event.threadId);
      const hasWork = todos.some((todo) => todo.status === "open" || todo.status === "in_progress" || todo.status === "blocked");
      if (packs.length === 0 && !hasWork) return;
      const block = buildCapabilitiesText({
        packs: packs.map((pack) => ({ id: pack.id, name: pack.name, instructions: pack.instructions })),
        todos: todos.filter((todo) => todo.status !== "done"),
        original: event.input.text,
      });
      if (!block) return;
      event.input.text = block + event.input.text;
      event.annotations.capabilityPacks = packs.map((pack) => pack.id) as unknown as JsonValue;
    } catch {
      // Capability injection must never block a conversation turn.
    }
  };
  ctx.on("thread/turn.before", before);

  ctx.rpc.register(packsRpc, async (input) => { assertInstance(config, input.instanceId); return { packs: store.listPacks() }; });
  ctx.rpc.register(createPackRpc, async (input) => { assertInstance(config, input.instanceId); return { pack: store.createPack(input) }; });
  ctx.rpc.register(deletePackRpc, async (input) => {
    assertInstance(config, input.instanceId);
    store.deletePack(input.packId);
    return { ok: true as const };
  });
  ctx.rpc.register(bindPackRpc, async (input) => { assertInstance(config, input.instanceId); return { boundPackIds: store.bindPack(input.threadId, input.packId) }; });
  ctx.rpc.register(unbindPackRpc, async (input) => { assertInstance(config, input.instanceId); return { boundPackIds: store.unbindPack(input.threadId, input.packId) }; });
  ctx.rpc.register(todosListRpc, async (input) => { assertInstance(config, input.instanceId); return { todos: store.listTodos(input.threadId) }; });
  ctx.rpc.register(todosUpsertRpc, async (input) => { assertInstance(config, input.instanceId); return { todo: store.upsertTodo(input) }; });
  ctx.rpc.register(todosRemoveRpc, async (input) => {
    assertInstance(config, input.instanceId);
    store.removeTodo(input.threadId, input.id);
    return { ok: true as const };
  });
  ctx.rpc.register(routinesListRpc, async (input) => {
    assertInstance(config, input.instanceId);
    return {
      routines: store.listRoutines(input.threadId),
      schedulerAvailable: isSchedulerAvailable(ctx),
    };
  });
  ctx.rpc.register(routinesUpsertRpc, async (input) => {
    assertInstance(config, input.instanceId);
    const schedulerAvailable = isSchedulerAvailable(ctx);
    const enabled = input.enabled ?? true;
    const previous = input.id ? store.findRoutine(input.threadId, input.id) : undefined;
    let routine = store.upsertRoutine({
      threadId: input.threadId,
      id: input.id,
      name: input.name,
      prompt: input.prompt,
      trigger: input.trigger,
      enabled,
    });
    let schedulerJobId: string | undefined;
    if (schedulerAvailable) {
      const onlyEnabledChanged = previous !== undefined
        && previous.schedulerJobId !== undefined
        && previous.name === routine.name
        && previous.prompt === routine.prompt
        && JSON.stringify(previous.trigger) === JSON.stringify(routine.trigger)
        && previous.enabled !== routine.enabled;
      try {
        if (onlyEnabledChanged) {
          await schedulerToggle(ctx, routine.schedulerJobId, routine.enabled);
          schedulerJobId = routine.schedulerJobId;
        } else {
          if (routine.schedulerJobId) await schedulerDelete(ctx, routine.schedulerJobId);
          schedulerJobId = await schedulerCreate(ctx, {
            threadId: input.threadId,
            name: routine.name,
            prompt: routine.prompt,
            trigger: routine.trigger,
            enabled: routine.enabled,
          });
          if (schedulerJobId) {
            routine = store.setRoutineSchedulerJob(input.threadId, routine.id, schedulerJobId) ?? routine;
          } else if (routine.schedulerJobId) {
            // Create failed: drop the dead job id instead of keeping a stale one.
            routine = store.setRoutineSchedulerJob(input.threadId, routine.id, null) ?? routine;
          }
        }
      } catch {
        schedulerJobId = undefined;
        if (routine.schedulerJobId) {
          routine = store.setRoutineSchedulerJob(input.threadId, routine.id, null) ?? routine;
        }
      }
    }
    return {
      routine,
      ...(schedulerJobId ? { schedulerJobId } : {}),
      schedulerAvailable,
    };
  });
  ctx.rpc.register(routinesRemoveRpc, async (input) => {
    assertInstance(config, input.instanceId);
    const removed = store.findRoutine(input.threadId, input.id);
    store.removeRoutine(input.threadId, input.id);
    if (removed?.schedulerJobId) await schedulerDelete(ctx, removed.schedulerJobId);
    return { ok: true as const };
  });
  ctx.rpc.register(overviewRpc, async (input) => {
    assertInstance(config, input.instanceId);
    const overview = store.overview(input.threadId);
    return {
      threadId: input.threadId,
      boundPackIds: overview.boundPackIds,
      packs: overview.packs,
      todos: overview.todos,
      routines: overview.routines,
      schedulerAvailable: isSchedulerAvailable(ctx),
      memoryCount: await memoryCount(ctx, input.threadId),
    };
  });
  ctx.rpc.register(searchMemoryRpc, async (input) => {
    assertInstance(config, input.instanceId);
    return { hits: await searchBotMemory(ctx, input.threadId, input.query, input.limit ?? MEMORY_DEFAULT_LIMIT) };
  });

  // MCP tools for Bots running in a turn. The official bot blocks mount before
  // McpPlugin in bootstrap, so `ctx.mcp` is not reachable synchronously here;
  // a reactive inject runs the callback once the service exists (and never
  // runs it when the kernel has MCP disabled). Cordis disposes the fiber —
  // and with it every registered tool — when this plugin unloads.
  ctx.inject(["mcp"], (sub) => {
    const mcp = (sub as unknown as { mcp: { registerTool: (spec: { name: string; description: string; inputSchema?: Record<string, unknown> }, handler: (input: unknown, context: { threadId?: string }) => unknown) => () => void } }).mcp;
    const threadOf = (context: { threadId?: string }, input: unknown): string => {
      const fromInput = recordOf(input).threadId;
      const id = typeof fromInput === "string" && fromInput ? fromInput : context.threadId;
      if (!id) throw new RpcError("missing-thread", "threadId is required (tool context carries none)");
      return id;
    };
    mcp.registerTool(
      {
        name: "bot.todo_list",
        description: "List the current Bot thread's subtask checklist (open, in_progress, done, blocked).",
        inputSchema: { type: "object", properties: { threadId: { type: "string" } } },
      },
      async (input, context) => ({ todos: store.listTodos(threadOf(context, input)) }),
    );
    mcp.registerTool(
      {
        name: "bot.todo_upsert",
        description: "Create or update a subtask on the Bot's persistent checklist.",
        inputSchema: {
          type: "object",
          properties: {
            threadId: { type: "string" },
            id: { type: "string" },
            title: { type: "string" },
            status: { type: "string", enum: ["open", "in_progress", "done", "blocked"] },
            assigneeThreadId: { type: "string" },
            notes: { type: "string" },
          },
          required: ["title"],
        },
      },
      async (input, context) => {
        const record = recordOf(input);
        return {
          todo: store.upsertTodo({
            threadId: threadOf(context, input),
            id: typeof record.id === "string" ? record.id : undefined,
            title: record.title,
            status: record.status,
            assigneeThreadId: record.assigneeThreadId,
            notes: record.notes,
          }),
        };
      },
    );
    mcp.registerTool(
      {
        name: "bot.todo_complete",
        description: "Mark a subtask on the Bot's checklist as done.",
        inputSchema: { type: "object", properties: { threadId: { type: "string" }, id: { type: "string" } }, required: ["id"] },
      },
      async (input, context) => {
        const record = recordOf(input);
        const id = typeof record.id === "string" ? record.id : "";
        if (!id) throw new RpcError("invalid-argument", "id is required");
        return { todo: store.setTodoStatus(threadOf(context, input), id, "done") };
      },
    );
    mcp.registerTool(
      {
        name: "bot.memory_search",
        description: "Search the Bot's long-term memory (across its topics) by keyword; returns matching entries with snippets.",
        inputSchema: {
          type: "object",
          properties: { threadId: { type: "string" }, query: { type: "string" }, limit: { type: "number" } },
          required: ["query"],
        },
      },
      async (input, context) => {
        const record = recordOf(input);
        const query = typeof record.query === "string" ? record.query : "";
        const rawLimit = typeof record.limit === "number" && Number.isFinite(record.limit) ? Math.floor(record.limit) : MEMORY_DEFAULT_LIMIT;
        const limit = Math.min(MEMORY_MAX_LIMIT, Math.max(1, rawLimit));
        return { hits: await searchBotMemory(ctx, threadOf(context, input), query, limit) };
      },
    );
  });
}

pluginBotCapabilities.inject = ["rpc", "threads"] as const;
