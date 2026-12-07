import { join } from "node:path";

import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import type { DbService } from "../../../threads/db.js";
import { toThread, type ThreadRow } from "../../../threads/rows.js";
import type { Thread } from "../../../threads/types.js";

export interface Wave3PluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  stateDir: string;
}

export const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

export function instanceOf(ctx: Context, options: Wave3PluginOptions): string {
  void ctx;
  return options.getInstanceId?.() ?? options.instanceId ?? "local";
}

export function normalizeInstance(value: string, local: string): string {
  return value === "local" ? local : value;
}

export function dbOf(ctx: Context): DbService {
  return ctx.db as unknown as DbService;
}

export function pluginStorageDir(options: Wave3PluginOptions, pluginId: string): string {
  return join(options.stateDir, "plugin-data", pluginId);
}

export function requireThread(db: DbService, instanceId: string, threadId: string, local: string): Thread {
  const row = db.transaction((session) => session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]), "deferred");
  if (!row) throw new RpcError("not-found", "thread not found");
  const thread = toThread(row);
  const policyInstance = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
  if (policyInstance && normalizeInstance(policyInstance, local) !== normalizeInstance(instanceId, local)) {
    throw new RpcError("not-found", "thread not found");
  }
  return thread;
}

export function requireKind(thread: Thread, kind: "direct" | "group" | "topic"): void {
  if (thread.kind !== kind) throw new RpcError("conflict", `thread is not a ${kind}`);
}

export function settingsOf(thread: Thread): Record<string, unknown> {
  const value = thread.policy.settings;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function recordValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function activeTurnCount(db: DbService, threadId: string): number {
  return db.transaction((session) => session.get<{ count: number }>(
    `SELECT COUNT(*) AS count FROM turns
     WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')`,
    [threadId],
  )?.count ?? 0, "deferred");
}

export function childTopicCount(db: DbService, threadId: string): number {
  return db.transaction((session) => session.get<{ count: number }>(
    "SELECT COUNT(*) AS count FROM threads WHERE parent_thread_id = ? AND kind = 'topic'",
    [threadId],
  )?.count ?? 0, "deferred");
}
