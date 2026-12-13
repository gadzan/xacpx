import { randomUUID } from "node:crypto";

import { defineRpc, RpcError, s } from "@ganglion/xacpx-relay-protocol";

import type { CommandsPlugin, CommandExecutionContext } from "../commands-plugin";
import type { Context } from "../context";
import type { DbService } from "../../threads/db";
import type { KernelPlugin } from "./shared";
import type { KernelPluginDefinition } from "../plugin-host";

export type ScheduleTrigger =
  | { type: "cron"; expression: string }
  | { type: "interval"; ms: number }
  | { type: "once"; at: string };

export interface SchedulerJob {
  id: string;
  name: string;
  threadId: string;
  text: string;
  trigger: ScheduleTrigger;
  nextRunAt: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastDispatchedAt: string | null;
  lastDispatchedTurnId: string | null;
}

export interface SchedulerPluginOptions {
  instanceId?: string;
  /** Resolve the current identity for each dispatch after relay pairing. */
  getInstanceId?: () => string;
  tickMs?: number;
  commands?: boolean;
  now?: () => number;
}

interface JobRow {
  id: string;
  name: string;
  thread_id: string;
  text: string;
  trigger_json: string;
  next_run_at: number;
  enabled: number;
  created_at: string;
  updated_at: string;
  last_dispatched_at?: string | null;
  last_dispatched_turn_id?: string | null;
}

interface CronField {
  values: Set<number>;
  restricted: boolean;
}

interface CronSpec {
  minute: CronField;
  hour: CronField;
  day: CronField;
  month: CronField;
  weekday: CronField;
}

const triggerSchema = s.union(
  s.object({ type: s.literal("cron"), expression: s.string().min(1).max(100) }),
  s.object({ type: s.literal("interval"), ms: s.number().int().min(10).max(86_400_000) }),
  s.object({ type: s.literal("once"), at: s.string().min(1).max(100) }),
);

const jobSchema = s.object({
  id: s.string(),
  name: s.string(),
  threadId: s.string(),
  text: s.string(),
  trigger: triggerSchema,
  nextRunAt: s.number().int().min(0),
  enabled: s.boolean(),
  createdAt: s.string(),
  updatedAt: s.string(),
  lastDispatchedAt: s.string().nullable().optional(),
  lastDispatchedTurnId: s.string().nullable().optional(),
});

const listRpc = defineRpc("plugin.scheduler.list", "scheduler", s.object({}), s.object({ jobs: s.array(jobSchema).max(500) }));
const createRpc = defineRpc("plugin.scheduler.create", "scheduler", s.object({
  threadId: s.string().min(1).max(200),
  text: s.string().min(1).max(100_000),
  trigger: triggerSchema,
  name: s.string().max(200).optional(),
  enabled: s.boolean().optional(),
}), s.object({ job: jobSchema }));
const deleteRpc = defineRpc("plugin.scheduler.delete", "scheduler", s.object({ id: s.string().min(1).max(200) }), s.object({ ok: s.literal(true) }));
const toggleRpc = defineRpc("plugin.scheduler.toggle", "scheduler", s.object({
  id: s.string().min(1).max(200),
  enabled: s.boolean(),
}), s.object({ job: jobSchema }));
const updateRpc = defineRpc("plugin.scheduler.update", "scheduler", s.object({
  id: s.string().min(1).max(200),
  threadId: s.string().min(1).max(200).optional(),
  text: s.string().min(1).max(100_000).optional(),
  trigger: triggerSchema.optional(),
  name: s.string().max(200).optional(),
}), s.object({ job: jobSchema }));
const runNowRpc = defineRpc("plugin.scheduler.runNow", "scheduler", s.object({
  id: s.string().min(1).max(200),
}), s.object({
  job: jobSchema,
  turnId: s.string().nullable(),
}));

function parseField(value: string, min: number, max: number): CronField {
  const values = new Set<number>();
  for (const part of value.split(",")) {
    const [base, stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new RpcError("invalid-cron", `invalid cron step: ${part}`);
    let start = min;
    let end = max;
    if (base === undefined) throw new RpcError("invalid-cron", `invalid cron field: ${value}`);
    if (base !== "*") {
      const range = base.split("-");
      if (range.length > 2 || range.some((part) => part === "")) {
        throw new RpcError("invalid-cron", `invalid cron field: ${value}`);
      }
      start = Number(range[0]);
      end = range.length === 2 ? Number(range[1]) : start;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
      throw new RpcError("invalid-cron", `invalid cron field: ${value}`);
    }
    for (let current = start; current <= end; current += step) values.add(current);
  }
  return { values, restricted: !fullRange(min, max).every((value) => values.has(value)) };
}

function fullRange(min: number, max: number): number[] {
  if (min === 0 && max === 7) return [0, 1, 2, 3, 4, 5, 6];
  return Array.from({ length: max - min + 1 }, (_, index) => min + index);
}

function parseCron(expression: string): CronSpec {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new RpcError("invalid-cron", "cron requires five fields");
  return {
    minute: parseField(fields[0]!, 0, 59),
    hour: parseField(fields[1]!, 0, 23),
    day: parseField(fields[2]!, 1, 31),
    month: parseField(fields[3]!, 1, 12),
    weekday: parseField(fields[4]!, 0, 7),
  };
}

function cronDayMatches(date: Date, cron: CronSpec): boolean {
  if (!cron.month.values.has(date.getMonth() + 1)) return false;
  const dom = cron.day.values.has(date.getDate());
  const dow = cron.weekday.values.has(date.getDay()) || (date.getDay() === 0 && cron.weekday.values.has(7));
  if (cron.day.restricted && cron.weekday.restricted) return dom || dow;
  return dom && dow;
}

function nextCron(expression: string, after: number): number {
  const cron = parseCron(expression);
  const date = new Date(after);
  date.setSeconds(0, 0);
  date.setMinutes(date.getMinutes() + 1);
  for (let days = 0; days < 366 * 5; days += 1) {
    if (cronDayMatches(date, cron)) {
      const firstHour = days === 0 ? date.getHours() : 0;
      for (let hour = firstHour; hour < 24; hour += 1) {
        if (!cron.hour.values.has(hour)) continue;
        const firstMinute = days === 0 && hour === date.getHours() ? date.getMinutes() : 0;
        for (let minute = firstMinute; minute < 60; minute += 1) {
          if (!cron.minute.values.has(minute)) continue;
          return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute).getTime();
        }
      }
    }
    date.setDate(date.getDate() + 1);
    date.setHours(0, 0, 0, 0);
  }
  throw new RpcError("invalid-cron", "cron has no occurrence in the next five years");
}

function nextRun(trigger: ScheduleTrigger, now: number): number {
  if (trigger.type === "interval") return now + trigger.ms;
  if (trigger.type === "once") {
    const at = new Date(trigger.at).getTime();
    if (!Number.isFinite(at)) throw new RpcError("invalid-schedule", "one-shot time is invalid");
    return Math.max(now, at);
  }
  return nextCron(trigger.expression, now);
}

function toJob(row: JobRow): SchedulerJob {
  return {
    id: row.id,
    name: row.name,
    threadId: row.thread_id,
    text: row.text,
    trigger: JSON.parse(row.trigger_json) as ScheduleTrigger,
    nextRunAt: row.next_run_at,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastDispatchedAt: row.last_dispatched_at ?? null,
    lastDispatchedTurnId: row.last_dispatched_turn_id ?? null,
  };
}

/** Durable cron/interval/one-shot jobs that enqueue ordinary thread turns. */
export const schedulerPlugin: KernelPlugin<SchedulerPluginOptions> = (ctx, options = {}) => {
  const db = ctx.db as unknown as DbService;
  const instanceId = (): string => options.getInstanceId?.() ?? options.instanceId ?? "local";
  const now = options.now ?? Date.now;
  db.transaction((session) => {
    session.exec(`CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      text TEXT NOT NULL,
      trigger_json TEXT NOT NULL,
      next_run_at INTEGER NOT NULL,
      enabled INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_dispatched_at TEXT,
      last_dispatched_turn_id TEXT
    )`);
    const columns = new Set(
      session.all<{ name: string }>("PRAGMA table_info(scheduled_jobs)").map((column) => column.name),
    );
    if (!columns.has("last_dispatched_at")) {
      session.exec("ALTER TABLE scheduled_jobs ADD COLUMN last_dispatched_at TEXT");
    }
    if (!columns.has("last_dispatched_turn_id")) {
      session.exec("ALTER TABLE scheduled_jobs ADD COLUMN last_dispatched_turn_id TEXT");
    }
  }, "immediate");

  const requireJob = (id: string): JobRow => {
    const row = db.transaction((session) => session.get<JobRow>("SELECT * FROM scheduled_jobs WHERE id = ?", [id]), "deferred");
    if (!row) throw new RpcError("not-found", `scheduled job not found: ${id}`);
    return row;
  };
  const jobExists = (id: string): boolean => db.transaction(
    (session) => Boolean(session.get<{ id: string }>("SELECT id FROM scheduled_jobs WHERE id = ?", [id])),
    "deferred",
  );
  const validateTrigger = (trigger: ScheduleTrigger): void => {
    if (trigger.type === "interval" && (!Number.isInteger(trigger.ms) || trigger.ms < 10 || trigger.ms > 86_400_000)) {
      throw new RpcError("invalid-schedule", "interval must be an integer between 10 and 86400000 ms");
    }
  };
  const create = async (input: {
    threadId: string;
    text: string;
    trigger: ScheduleTrigger;
    name?: string;
    enabled?: boolean;
  }) => {
    validateTrigger(input.trigger);
    await ctx.rpc.dispatch("threads.get", { instanceId: instanceId(), threadId: input.threadId });
    const timestamp = new Date(now()).toISOString();
    const id = randomUUID();
    const next = nextRun(input.trigger, now());
    db.transaction((session) => session.run(
      `INSERT INTO scheduled_jobs (id, name, thread_id, text, trigger_json, next_run_at, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.name?.trim() || id, input.threadId, input.text, JSON.stringify(input.trigger), next, input.enabled === false ? 0 : 1, timestamp, timestamp],
    ), "immediate");
    return toJob(requireJob(id));
  };
  const update = async (input: {
    id: string;
    threadId?: string;
    text?: string;
    trigger?: ScheduleTrigger;
    name?: string;
  }) => {
    if (input.threadId === undefined && input.text === undefined && input.trigger === undefined && input.name === undefined) {
      throw new RpcError("invalid-schedule", "at least one field must be updated");
    }
    if (input.text !== undefined && !input.text.trim()) {
      throw new RpcError("invalid-schedule", "scheduled text must not be empty");
    }
    const existing = requireJob(input.id);
    if (input.trigger !== undefined) validateTrigger(input.trigger);
    const nextThreadId = input.threadId ?? existing.thread_id;
    if (nextThreadId !== existing.thread_id) {
      await ctx.rpc.dispatch("threads.get", { instanceId: instanceId(), threadId: nextThreadId });
    }
    const nextTrigger = input.trigger ?? (JSON.parse(existing.trigger_json) as ScheduleTrigger);
    const recalculatedNextRun = input.trigger !== undefined ? nextRun(nextTrigger, now()) : undefined;
    const timestamp = new Date(now()).toISOString();
    db.transaction((session) => {
      const current = session.get<JobRow>("SELECT * FROM scheduled_jobs WHERE id = ?", [input.id]);
      if (!current) throw new RpcError("not-found", `scheduled job not found: ${input.id}`);
      const nextName = input.name !== undefined ? (input.name.trim() || current.id) : current.name;
      const nextText = input.text !== undefined ? input.text : current.text;
      const nextTriggerJson = input.trigger !== undefined ? JSON.stringify(input.trigger) : current.trigger_json;
      const nextRunAt = recalculatedNextRun !== undefined ? recalculatedNextRun : current.next_run_at;
      session.run(
        "UPDATE scheduled_jobs SET name = ?, thread_id = ?, text = ?, trigger_json = ?, next_run_at = ?, updated_at = ? WHERE id = ?",
        [nextName, nextThreadId, nextText, nextTriggerJson, nextRunAt, timestamp, current.id],
      );
    }, "immediate");
    return toJob(requireJob(input.id));
  };

  let ticking = false;
  let disposed = false;

  const runNow = async (id: string): Promise<{ job: SchedulerJob; turnId: string | null }> => {
    if (disposed) throw new RpcError("unavailable", "scheduler plugin is shutting down");
    const row = requireJob(id);
    const execution = {
      instanceId: instanceId(),
      job: toJob(row),
      requestId: `schedule:manual:${row.id}:${randomUUID()}`,
    };
    await ctx.kernelExtensions.validateSchedulerJob(execution);
    if (disposed) throw new RpcError("unavailable", "scheduler plugin is shutting down");
    if (!jobExists(row.id)) throw new RpcError("not-found", `scheduled job not found: ${row.id}`);
    const extResult = await ctx.kernelExtensions.executeSchedulerJob(execution, () => !disposed && jobExists(row.id));
    if (disposed) throw new RpcError("unavailable", "scheduler plugin is shutting down");
    if (extResult.aborted) throw new RpcError("aborted", "scheduled job execution was aborted");
    let dispatchedTurnId: string | null = null;
    if (!extResult.handled) {
      // Like tick()'s stillRunnable re-check: the job may have been deleted
      // while extensions ran, and a manual run must not orphan a turn into
      // a thread for a job that no longer exists.
      if (!jobExists(row.id)) throw new RpcError("not-found", `scheduled job not found: ${row.id}`);
      await ctx.rpc.dispatch("threads.get", { instanceId: execution.instanceId, threadId: row.thread_id });
      if (disposed) throw new RpcError("unavailable", "scheduler plugin is shutting down");
      const sent = await ctx.rpc.dispatch("turns.send", {
        instanceId: execution.instanceId,
        threadId: row.thread_id,
        text: row.text,
        requestId: execution.requestId,
      }) as { turn?: { id?: string } };
      if (typeof sent?.turn?.id === "string" && sent.turn.id.length > 0) {
        dispatchedTurnId = sent.turn.id;
      }
    }
    const dispatchedAt = new Date(now()).toISOString();
    db.transaction((session) => {
      if (dispatchedTurnId !== null) {
        session.run(
          "UPDATE scheduled_jobs SET updated_at = ?, last_dispatched_at = ?, last_dispatched_turn_id = ? WHERE id = ?",
          [dispatchedAt, dispatchedAt, dispatchedTurnId, row.id],
        );
      } else {
        // An extension handled the execution without producing a turn:
        // like tick(), leave last_dispatched_* untouched so the previous
        // dispatch record is not overwritten with a timestamp that
        // points at an older turn.
        session.run(
          "UPDATE scheduled_jobs SET updated_at = ? WHERE id = ?",
          [dispatchedAt, row.id],
        );
      }
    }, "immediate");
    const updatedRow = db.transaction((session) => session.get<JobRow>("SELECT * FROM scheduled_jobs WHERE id = ?", [row.id]), "deferred");
    const job = updatedRow
      ? toJob(updatedRow)
      : {
        ...execution.job,
        updatedAt: dispatchedAt,
        lastDispatchedAt: dispatchedTurnId !== null ? dispatchedAt : execution.job.lastDispatchedAt,
        lastDispatchedTurnId: dispatchedTurnId ?? execution.job.lastDispatchedTurnId,
      };
    return { job, turnId: dispatchedTurnId };
  };

  ctx.rpc.register(listRpc, () => ({ jobs: db.transaction((session) => session.all<JobRow>(
    "SELECT * FROM scheduled_jobs ORDER BY next_run_at, id LIMIT 500",
  ).map(toJob), "deferred") }));
  ctx.rpc.register(createRpc, async (input) => ({ job: await create(input) }));
  ctx.rpc.register(updateRpc, async (input) => ({ job: await update(input) }));
  ctx.rpc.register(runNowRpc, async (input) => await runNow(input.id));
  ctx.rpc.register(deleteRpc, (input) => {
    db.transaction((session) => session.run("DELETE FROM scheduled_jobs WHERE id = ?", [input.id]), "immediate");
    return { ok: true as const };
  });
  ctx.rpc.register(toggleRpc, (input) => {
    const row = requireJob(input.id);
    const next = input.enabled ? nextRun(JSON.parse(row.trigger_json) as ScheduleTrigger, now()) : row.next_run_at;
    db.transaction((session) => session.run(
      "UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?",
      [input.enabled ? 1 : 0, next, new Date(now()).toISOString(), input.id],
    ), "immediate");
    return { job: toJob(requireJob(input.id)) };
  });
  const stillCurrent = (row: JobRow): boolean => {
    const current = db.transaction((session) => session.get<JobRow>(
      "SELECT * FROM scheduled_jobs WHERE id = ?",
      [row.id],
    ), "deferred");
    return current?.enabled === 1 && current.next_run_at === row.next_run_at;
  };
  const stillRunnable = (row: JobRow): boolean => !disposed && stillCurrent(row);
  const tick = async (): Promise<void> => {
    if (ticking || disposed) return;
    ticking = true;
    try {
      const due = db.transaction((session) => session.all<JobRow>(
        "SELECT * FROM scheduled_jobs WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at, id LIMIT 50",
        [now()],
      ), "deferred");
      for (const row of due) {
        if (disposed) return;
        const trigger = JSON.parse(row.trigger_json) as ScheduleTrigger;
        const execution = {
          instanceId: instanceId(),
          job: toJob(row),
          requestId: `schedule:${row.id}:${row.next_run_at}`,
        };
        let dispatchedAt: string | undefined;
        let dispatchedTurnId: string | undefined;
        try {
          await ctx.kernelExtensions.validateSchedulerJob(execution);
          if (!stillRunnable(row)) continue;
          const result = await ctx.kernelExtensions.executeSchedulerJob(execution, () => stillRunnable(row));
          if (disposed) return;
          if (result.aborted) continue;
          if (!stillRunnable(row)) continue;
          if (!result.handled) {
            const sent = await ctx.rpc.dispatch("turns.send", {
              instanceId: execution.instanceId,
              threadId: row.thread_id,
              text: row.text,
              requestId: execution.requestId,
            }) as { turn?: { id?: string } };
            if (typeof sent?.turn?.id === "string" && sent.turn.id.length > 0) {
              dispatchedTurnId = sent.turn.id;
              dispatchedAt = new Date(now()).toISOString();
            }
          }
        } catch (error) {
          ctx.logger.warn(error);
        }
        if (disposed) return;
        const next = trigger.type === "once" ? 0
          : trigger.type === "interval" ? Math.max(row.next_run_at + trigger.ms, now() + trigger.ms)
            : nextCron(trigger.expression, now());
        const updatedAt = new Date(now()).toISOString();
        db.transaction((session) => session.run(
          dispatchedTurnId !== undefined
            ? "UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, updated_at = ?, last_dispatched_at = ?, last_dispatched_turn_id = ? WHERE id = ? AND enabled = 1 AND next_run_at = ?"
            : "UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ? AND enabled = 1 AND next_run_at = ?",
          dispatchedTurnId !== undefined
            ? [trigger.type === "once" ? 0 : 1, next, updatedAt, dispatchedAt!, dispatchedTurnId, row.id, row.next_run_at]
            : [trigger.type === "once" ? 0 : 1, next, updatedAt, row.id, row.next_run_at],
        ), "immediate");
      }
    } finally {
      ticking = false;
    }
  };

  const timer = setInterval(() => void tick().catch((error) => ctx.logger.warn(error)), Math.max(5, options.tickMs ?? 1_000));
  timer.unref?.();
  ctx.effect(() => () => {
    disposed = true;
    clearInterval(timer);
  }, "plugin-scheduler");

  const commands = ctx.get("commands", false) as CommandsPlugin | undefined;
  if (options.commands !== false && commands) {
    commands.register({ name: "/schedule", description: "Manage durable scheduled turns", usage: "/schedule <list|once|every|cron|run|delete|toggle>" }, (command) => scheduleCommand(command, create, runNow, db, now));
  }
};

async function scheduleCommand(
  command: CommandExecutionContext,
  create: (input: { threadId: string; text: string; trigger: ScheduleTrigger; name?: string }) => Promise<ReturnType<typeof toJob>>,
  runNow: (id: string) => Promise<{ job: SchedulerJob; turnId: string | null }>,
  db: DbService,
  now: () => number,
): Promise<string> {
  const action = command.args[0]?.toLowerCase() ?? "list";
  if (action === "list") {
    const jobs = db.transaction((session) => session.all<JobRow>("SELECT * FROM scheduled_jobs ORDER BY next_run_at, id LIMIT 100").map(toJob), "deferred");
    return jobs.length > 0 ? jobs.map((job) => `${job.id}  ${job.enabled ? "on" : "off"}  ${job.trigger.type}  ${job.name}`).join("\n") : "No scheduled jobs.";
  }
  if (action === "run") {
    if (!command.args[1]) throw new RpcError("command-usage", "Usage: /schedule run <id>");
    const { job, turnId } = await runNow(command.args[1]!);
    return turnId ? `Triggered schedule ${job.id} (turn ${turnId}).` : `Triggered schedule ${job.id}.`;
  }
  if (action === "delete") {
    if (!command.args[1]) throw new RpcError("command-usage", "Usage: /schedule delete <id>");
    db.transaction((session) => session.run("DELETE FROM scheduled_jobs WHERE id = ?", [command.args[1]!]), "immediate");
    return `Deleted schedule ${command.args[1]}.`;
  }
  if (action === "toggle") {
    if (!command.args[1] || !command.args[2]) throw new RpcError("command-usage", "Usage: /schedule toggle <id> <on|off>");
    const enabled = command.args[2] === "on";
    if (command.args[2] !== "on" && command.args[2] !== "off") throw new RpcError("command-usage", "Use on or off.");
    const row = db.transaction((session) => session.get<JobRow>("SELECT * FROM scheduled_jobs WHERE id = ?", [command.args[1]!]), "deferred");
    if (!row) throw new RpcError("not-found", "schedule not found");
    const next = enabled ? nextRun(JSON.parse(row.trigger_json) as ScheduleTrigger, now()) : row.next_run_at;
    db.transaction((session) => session.run("UPDATE scheduled_jobs SET enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?", [enabled ? 1 : 0, next, new Date(now()).toISOString(), row.id]), "immediate");
    return `${row.id} ${enabled ? "enabled" : "disabled"}.`;
  }
  if (!command.args[1] || command.args.length < 4) throw new RpcError("command-usage", "Usage: /schedule once|every|cron <threadId> <time|ms|expr> <text>");
  const threadId = command.args[1]!;
  const text = command.args.slice(3).join(" ");
  const trigger: ScheduleTrigger = action === "once" ? { type: "once", at: command.args[2]! }
    : action === "every" ? { type: "interval", ms: Number(command.args[2]) }
      : action === "cron" ? { type: "cron", expression: command.args[2]! }
        : (() => { throw new RpcError("command-usage", "Unknown schedule action"); })();
  if (trigger.type === "interval" && (!Number.isInteger(trigger.ms) || trigger.ms < 10)) {
    throw new RpcError("command-usage", "Interval must be at least 10 ms.");
  }
  const job = await create({ threadId, text, trigger });
  return `Scheduled ${job.id} (${trigger.type}).`;
}

schedulerPlugin.inject = ["db", "rpc", "threads", "kernelExtensions"];

export const SCHEDULER_PLUGIN_ID = "plugin-scheduler";

/** Official Plugin Host definition; disabling its fiber owns every scheduler resource. */
export function officialSchedulerPluginDefinition(options: SchedulerPluginOptions = {}): KernelPluginDefinition {
  const component = Object.assign(
    (ctx: Context) => schedulerPlugin(ctx, options),
    { inject: schedulerPlugin.inject },
  );
  return {
    id: SCHEDULER_PLUGIN_ID,
    name: "Scheduler",
    version: "1.0.0",
    component,
    rpcPrefixes: ["plugin.scheduler."],
  };
}
