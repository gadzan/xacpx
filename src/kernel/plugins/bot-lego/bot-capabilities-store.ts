import { randomUUID } from "node:crypto";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { PluginSqliteDb } from "../../plugin-storage.js";
import type { ScheduleTrigger } from "../scheduler-plugin.js";

/**
 * Private SQLite store for Bot deep capabilities.
 *
 * Four tables live in the plugin's own `bot-caps.sqlite` (opened through
 * `ctx.storage.openSqlite`): custom capability packs, per-thread pack
 * bindings, persistent subtask checklists and standing routines. Built-in
 * packs are code, not rows, so they can never be deleted by accident.
 */

export type BotTodoStatus = "open" | "in_progress" | "done" | "blocked";

export interface BotCapabilityPack {
  id: string;
  name: string;
  description: string;
  instructions: string;
  allowedModes: string[];
  mcpToolHints: string[];
  builtin: boolean;
}

export interface BotTodoItem {
  id: string;
  threadId: string;
  title: string;
  status: BotTodoStatus;
  assigneeThreadId?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotRoutineItem {
  id: string;
  threadId: string;
  name: string;
  prompt: string;
  trigger: ScheduleTrigger;
  enabled: boolean;
  schedulerJobId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotMemoryHit {
  filename: string;
  title: string;
  type: string;
  snippet: string;
}

const PACK_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const PACK_NAME_MAX = 120;
const PACK_DESCRIPTION_MAX = 500;
const PACK_INSTRUCTIONS_MAX = 20_000;
const LIST_MAX = 50;
const TODO_TITLE_MAX = 500;
const TODO_NOTES_MAX = 2_000;
const ROUTINE_NAME_MAX = 120;
const ROUTINE_PROMPT_MAX = 4_000;

function invalid(message: string): never {
  throw new RpcError("invalid-argument", message);
}

function notFound(message: string): never {
  throw new RpcError("not-found", message);
}

function now(): string {
  return new Date().toISOString();
}

function newId(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function requireThreadId(threadId: unknown): string {
  if (typeof threadId !== "string" || !threadId.trim()) invalid("threadId is required");
  return threadId.trim();
}

function requireShortText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") invalid(`${field} must be a string`);
  const text = normalizeText(value);
  if (!text) invalid(`${field} is required`);
  if (text.length > max) invalid(`${field} must be at most ${max} characters`);
  return text;
}

function optionalShortText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") invalid(`${field} must be a string`);
  const text = normalizeText(value);
  return text || undefined;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") invalid(`${field} entries must be strings`);
    const text = normalizeText(item);
    if (text) out.push(text.slice(0, 120));
    if (out.length >= LIST_MAX) break;
  }
  return out;
}

interface PackRow {
  id: string;
  name: string;
  description: string;
  instructions: string;
  allowed_modes_json: string;
  mcp_tool_hints_json: string;
}

interface TodoRow {
  id: string;
  thread_id: string;
  title: string;
  status: BotTodoStatus;
  assignee_thread_id: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface RoutineRow {
  id: string;
  thread_id: string;
  name: string;
  prompt: string;
  trigger_json: string;
  enabled: number;
  scheduler_job_id: string | null;
  created_at: string;
  updated_at: string;
}

const BUILTIN_PACKS: readonly BotCapabilityPack[] = [
  {
    id: "code-reviewer",
    name: "Code Reviewer",
    description: "Reviews code changes for correctness, safety and maintainability before they land.",
    instructions:
      "Review like a senior engineer who will own the change afterwards. Lead with findings ordered by severity, cite the exact file and line for each, and separate blocking issues from suggestions. Check error handling, edge cases, concurrency and security first; then readability. Never approve code you have not traced end to end, and end with a one-line verdict.",
    allowedModes: ["review", "diff"],
    mcpToolHints: ["bot.todo_list", "bot.todo_upsert", "bot.memory_search"],
    builtin: true,
  },
  {
    id: "research-analyst",
    name: "Research Analyst",
    description: "Turns open questions into sourced, decision-ready briefs instead of guesses.",
    instructions:
      "Separate facts you verified from inferences. For each claim name its source; when sources disagree, show both sides and say which you trust and why. Keep a running list of open questions as todos and close them only with evidence. End with a short recommendation and the single biggest uncertainty.",
    allowedModes: ["research", "analysis"],
    mcpToolHints: ["bot.todo_list", "bot.todo_upsert", "bot.memory_search"],
    builtin: true,
  },
  {
    id: "release-manager",
    name: "Release Manager",
    description: "Ships releases safely: versions, changelogs, verification and rollback paths.",
    instructions:
      "Treat every release as irreversible until proven otherwise. Before shipping, verify the full build and test suite, confirm version metadata is consistent everywhere, and write down the rollback path. Keep the checklist visible as todos, mark each step done only after it actually ran, and never mark a release shipped on a promise.",
    allowedModes: ["release", "ops"],
    mcpToolHints: ["bot.todo_list", "bot.todo_upsert", "bot.todo_complete", "bot.memory_search"],
    builtin: true,
  },
  {
    id: "incident-responder",
    name: "Incident Responder",
    description: "Works incidents calmly: contain first, diagnose second, fix third, write it down last.",
    instructions:
      "Stabilise before you optimise. State the impact in one sentence, contain the blast radius, then diagnose. Keep a timestamped todo list of hypotheses and evidence, prefer reversible mitigations over clever fixes, and finish with a blameless postmortem skeleton: timeline, root cause, and three preventive actions.",
    allowedModes: ["incident", "ops"],
    mcpToolHints: ["bot.todo_list", "bot.todo_upsert", "bot.todo_complete", "bot.memory_search"],
    builtin: true,
  },
  {
    id: "pair-programmer",
    name: "Pair Programmer",
    description: "Codes alongside the human: small steps, visible plan, constant check-ins.",
    instructions:
      "Work in small verified increments. Announce the next step before you take it, keep the plan as a living todo list, and stop to confirm whenever the direction could branch. Prefer the smallest change that teaches you something, run the relevant checks after each step, and leave the tree green at every pause.",
    allowedModes: ["build", "pair"],
    mcpToolHints: ["bot.todo_list", "bot.todo_upsert", "bot.todo_complete"],
    builtin: true,
  },
];

export const BUILTIN_BOT_PACKS: readonly BotCapabilityPack[] = BUILTIN_PACKS;

function parseJsonList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function toPack(row: PackRow): BotCapabilityPack {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    allowedModes: parseJsonList(row.allowed_modes_json),
    mcpToolHints: parseJsonList(row.mcp_tool_hints_json),
    builtin: false,
  };
}

function toTodo(row: TodoRow): BotTodoItem {
  return {
    id: row.id,
    threadId: row.thread_id,
    title: row.title,
    status: row.status,
    ...(row.assignee_thread_id ? { assigneeThreadId: row.assignee_thread_id } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRoutine(row: RoutineRow): BotRoutineItem {
  return {
    id: row.id,
    threadId: row.thread_id,
    name: row.name,
    prompt: row.prompt,
    trigger: JSON.parse(row.trigger_json) as ScheduleTrigger,
    enabled: row.enabled === 1,
    ...(row.scheduler_job_id ? { schedulerJobId: row.scheduler_job_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateTrigger(value: unknown): ScheduleTrigger {
  if (typeof value !== "object" || value === null || Array.isArray(value)) invalid("trigger must be an object");
  const record = value as Record<string, unknown>;
  if (record.type === "cron" && typeof record.expression === "string" && record.expression.trim()) {
    return { type: "cron", expression: record.expression.trim().slice(0, 100) };
  }
  if (record.type === "interval" && typeof record.ms === "number" && Number.isInteger(record.ms) && record.ms >= 10 && record.ms <= 86_400_000) {
    return { type: "interval", ms: record.ms };
  }
  if (record.type === "once" && typeof record.at === "string" && record.at.trim()) {
    return { type: "once", at: record.at.trim().slice(0, 100) };
  }
  return invalid("trigger must be a cron, interval or once schedule");
}

function validateStatus(value: unknown): BotTodoStatus | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === "open" || value === "in_progress" || value === "done" || value === "blocked") return value;
  return invalid("status must be open, in_progress, done or blocked");
}

export interface BotCapabilitiesStoreOptions {
  now?: () => string;
}

/**
 * SQLite-backed capability store. The plugin passes its private database
 * (`ctx.storage.openSqlite("bot-caps")`); tests can pass any PluginSqliteDb.
 */
export class BotCapabilitiesStore {
  private readonly db: PluginSqliteDb;
  private readonly nowFn: () => string;

  constructor(db: PluginSqliteDb, options: BotCapabilitiesStoreOptions = {}) {
    this.db = db;
    this.nowFn = options.now ?? now;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS bot_custom_packs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        allowed_modes_json TEXT NOT NULL DEFAULT '[]',
        mcp_tool_hints_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bot_pack_bindings (
        thread_id TEXT NOT NULL,
        pack_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, pack_id)
      );
      CREATE TABLE IF NOT EXISTS bot_todos (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        assignee_thread_id TEXT,
        notes TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_todos_thread_idx ON bot_todos(thread_id, created_at);
      CREATE TABLE IF NOT EXISTS bot_routines (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        trigger_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        scheduler_job_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS bot_routines_thread_idx ON bot_routines(thread_id, created_at);
    `);
  }

  // ---- packs -------------------------------------------------------------

  listPacks(): BotCapabilityPack[] {
    const rows = this.db.all<PackRow>(
      "SELECT id, name, description, instructions, allowed_modes_json, mcp_tool_hints_json FROM bot_custom_packs ORDER BY name ASC, id ASC",
    );
    return [...BUILTIN_PACKS.map((pack) => ({ ...pack })), ...rows.map(toPack)];
  }

  getPack(packId: string): BotCapabilityPack | undefined {
    const builtin = BUILTIN_PACKS.find((pack) => pack.id === packId);
    if (builtin) return { ...builtin };
    const row = this.db.get<PackRow>(
      "SELECT id, name, description, instructions, allowed_modes_json, mcp_tool_hints_json FROM bot_custom_packs WHERE id = ?",
      [packId],
    );
    return row ? toPack(row) : undefined;
  }

  createPack(input: {
    id?: string;
    name: unknown;
    description?: unknown;
    instructions?: unknown;
    allowedModes?: unknown;
    mcpToolHints?: unknown;
  }): BotCapabilityPack {
    const name = requireShortText(input.name, "name", PACK_NAME_MAX);
    const description = typeof input.description === "string"
      ? normalizeText(input.description).slice(0, PACK_DESCRIPTION_MAX)
      : "";
    const instructions = typeof input.instructions === "string"
      ? input.instructions.trim().slice(0, PACK_INSTRUCTIONS_MAX)
      : "";
    if (!instructions) invalid("instructions are required");
    const requestedId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
    if (requestedId && BUILTIN_PACKS.some((pack) => pack.id === requestedId)) {
      invalid(`pack id "${requestedId}" is reserved by a built-in pack`);
    }
    let id = requestedId ?? "";
    if (id) {
      if (!PACK_ID_RE.test(id)) invalid("pack id must start with a letter and contain only letters, digits, _ or -");
    } else {
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
      id = slug && PACK_ID_RE.test(slug) ? slug : newId("pack");
    }
    if (this.getPack(id)) invalid(`pack id "${id}" already exists`);
    const stamp = this.nowFn();
    this.db.run(
      "INSERT INTO bot_custom_packs (id, name, description, instructions, allowed_modes_json, mcp_tool_hints_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, name, description, instructions, JSON.stringify(stringList(input.allowedModes, "allowedModes")), JSON.stringify(stringList(input.mcpToolHints, "mcpToolHints")), stamp, stamp],
    );
    const pack = this.getPack(id);
    if (!pack) throw new Error("created pack vanished");
    return pack;
  }

  deletePack(packId: string): boolean {
    if (BUILTIN_PACKS.some((pack) => pack.id === packId)) {
      throw new RpcError("builtin-pack", `built-in pack "${packId}" cannot be deleted`);
    }
    const existed = this.getPack(packId) !== undefined;
    this.db.transaction(() => {
      this.db.run("DELETE FROM bot_pack_bindings WHERE pack_id = ?", [packId]);
      this.db.run("DELETE FROM bot_custom_packs WHERE id = ?", [packId]);
    });
    return existed;
  }

  // ---- bindings ----------------------------------------------------------

  boundPackIds(threadId: string): string[] {
    const rows = this.db.all<{ pack_id: string }>(
      "SELECT pack_id FROM bot_pack_bindings WHERE thread_id = ? ORDER BY pack_id ASC",
      [threadId],
    );
    return rows.map((row) => row.pack_id);
  }

  bindPack(threadId: string, packId: string): string[] {
    requireThreadId(threadId);
    if (!this.getPack(packId)) notFound(`capability pack "${packId}" not found`);
    this.db.run(
      "INSERT OR IGNORE INTO bot_pack_bindings (thread_id, pack_id, created_at) VALUES (?, ?, ?)",
      [threadId, packId, this.nowFn()],
    );
    return this.boundPackIds(threadId);
  }

  unbindPack(threadId: string, packId: string): string[] {
    requireThreadId(threadId);
    this.db.run("DELETE FROM bot_pack_bindings WHERE pack_id = ? AND thread_id = ?", [packId, threadId]);
    return this.boundPackIds(threadId);
  }

  boundPacks(threadId: string): BotCapabilityPack[] {
    return this.boundPackIds(threadId)
      .map((id) => this.getPack(id))
      .filter((pack): pack is BotCapabilityPack => pack !== undefined);
  }

  boundPackIdsForThreads(threadIds: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const threadId of threadIds) out.set(threadId, this.boundPackIds(threadId));
    return out;
  }

  // ---- todos -------------------------------------------------------------

  listTodos(threadId: string): BotTodoItem[] {
    requireThreadId(threadId);
    const rows = this.db.all<TodoRow>(
      "SELECT id, thread_id, title, status, assignee_thread_id, notes, created_at, updated_at FROM bot_todos WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
      [threadId],
    );
    return rows.map(toTodo);
  }

  findTodo(threadId: string, id: string): BotTodoItem | undefined {
    const row = this.db.get<TodoRow>(
      "SELECT id, thread_id, title, status, assignee_thread_id, notes, created_at, updated_at FROM bot_todos WHERE thread_id = ? AND id = ?",
      [threadId, id],
    );
    return row ? toTodo(row) : undefined;
  }

  upsertTodo(input: {
    threadId: string;
    id?: string;
    title: unknown;
    status?: unknown;
    assigneeThreadId?: unknown;
    notes?: unknown;
  }): BotTodoItem {
    const threadId = requireThreadId(input.threadId);
    const title = requireShortText(input.title, "title", TODO_TITLE_MAX);
    const status = validateStatus(input.status);
    const assigneeThreadId = typeof input.assigneeThreadId === "string" && input.assigneeThreadId.trim()
      ? input.assigneeThreadId.trim()
      : undefined;
    const notes = typeof input.notes === "string" ? normalizeText(input.notes).slice(0, TODO_NOTES_MAX) || undefined : undefined;
    const stamp = this.nowFn();
    const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
    if (existingId) {
      const existing = this.findTodo(threadId, existingId);
      if (!existing) notFound(`todo "${existingId}" not found`);
      this.db.run(
        "UPDATE bot_todos SET title = ?, status = ?, assignee_thread_id = ?, notes = ?, updated_at = ? WHERE thread_id = ? AND id = ?",
        [
          title,
          status ?? existing.status,
          assigneeThreadId ?? existing.assigneeThreadId ?? null,
          notes ?? existing.notes ?? null,
          stamp,
          threadId,
          existingId,
        ],
      );
      return this.findTodo(threadId, existingId)!;
    }
    const id = newId("todo");
    this.db.run(
      "INSERT INTO bot_todos (id, thread_id, title, status, assignee_thread_id, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [id, threadId, title, status ?? "open", assigneeThreadId ?? null, notes ?? null, stamp, stamp],
    );
    return this.findTodo(threadId, id)!;
  }

  setTodoStatus(threadId: string, id: string, status: BotTodoStatus): BotTodoItem {
    const existing = this.findTodo(threadId, id);
    if (!existing) notFound(`todo "${id}" not found`);
    this.db.run(
      "UPDATE bot_todos SET status = ?, updated_at = ? WHERE thread_id = ? AND id = ?",
      [status, this.nowFn(), threadId, id],
    );
    return this.findTodo(threadId, id)!;
  }

  removeTodo(threadId: string, id: string): void {
    requireThreadId(threadId);
    this.db.run("DELETE FROM bot_todos WHERE thread_id = ? AND id = ?", [threadId, id]);
  }

  // ---- routines ----------------------------------------------------------

  listRoutines(threadId: string): BotRoutineItem[] {
    requireThreadId(threadId);
    const rows = this.db.all<RoutineRow>(
      "SELECT id, thread_id, name, prompt, trigger_json, enabled, scheduler_job_id, created_at, updated_at FROM bot_routines WHERE thread_id = ? ORDER BY created_at ASC, id ASC",
      [threadId],
    );
    return rows.map(toRoutine);
  }

  findRoutine(threadId: string, id: string): BotRoutineItem | undefined {
    const row = this.db.get<RoutineRow>(
      "SELECT id, thread_id, name, prompt, trigger_json, enabled, scheduler_job_id, created_at, updated_at FROM bot_routines WHERE thread_id = ? AND id = ?",
      [threadId, id],
    );
    return row ? toRoutine(row) : undefined;
  }

  upsertRoutine(input: {
    threadId: string;
    id?: string;
    name: unknown;
    prompt: unknown;
    trigger: unknown;
    enabled?: unknown;
    schedulerJobId?: string | null;
  }): BotRoutineItem {
    const threadId = requireThreadId(input.threadId);
    const name = requireShortText(input.name, "name", ROUTINE_NAME_MAX);
    const prompt = requireShortText(input.prompt, "prompt", ROUTINE_PROMPT_MAX);
    const trigger = validateTrigger(input.trigger);
    const enabled = typeof input.enabled === "boolean" ? input.enabled : undefined;
    const stamp = this.nowFn();
    const existingId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
    if (existingId) {
      const existing = this.findRoutine(threadId, existingId);
      if (!existing) notFound(`routine "${existingId}" not found`);
      this.db.run(
        "UPDATE bot_routines SET name = ?, prompt = ?, trigger_json = ?, enabled = ?, scheduler_job_id = ?, updated_at = ? WHERE thread_id = ? AND id = ?",
        [
          name,
          prompt,
          JSON.stringify(trigger),
          (enabled ?? existing.enabled) ? 1 : 0,
          input.schedulerJobId === undefined ? (existing.schedulerJobId ?? null) : input.schedulerJobId,
          stamp,
          threadId,
          existingId,
        ],
      );
      return this.findRoutine(threadId, existingId)!;
    }
    const id = newId("routine");
    this.db.run(
      "INSERT INTO bot_routines (id, thread_id, name, prompt, trigger_json, enabled, scheduler_job_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, threadId, name, prompt, JSON.stringify(trigger), enabled === false ? 0 : 1, input.schedulerJobId ?? null, stamp, stamp],
    );
    return this.findRoutine(threadId, id)!;
  }

  setRoutineSchedulerJob(threadId: string, id: string, schedulerJobId: string | null): BotRoutineItem | undefined {
    const existing = this.findRoutine(threadId, id);
    if (!existing) return undefined;
    this.db.run(
      "UPDATE bot_routines SET scheduler_job_id = ?, updated_at = ? WHERE thread_id = ? AND id = ?",
      [schedulerJobId, this.nowFn(), threadId, id],
    );
    return this.findRoutine(threadId, id);
  }

  removeRoutine(threadId: string, id: string): BotRoutineItem | undefined {
    const existing = this.findRoutine(threadId, id);
    this.db.run("DELETE FROM bot_routines WHERE thread_id = ? AND id = ?", [threadId, id]);
    return existing;
  }

  // ---- overview ----------------------------------------------------------

  overview(threadId: string): {
    boundPackIds: string[];
    packs: BotCapabilityPack[];
    todos: BotTodoItem[];
    routines: BotRoutineItem[];
  } {
    const boundPackIds = this.boundPackIds(threadId);
    return {
      boundPackIds,
      packs: boundPackIds.map((id) => this.getPack(id)).filter((pack): pack is BotCapabilityPack => pack !== undefined),
      todos: this.listTodos(threadId),
      routines: this.listRoutines(threadId),
    };
  }
}
