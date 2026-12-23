import { createHash, randomUUID } from "node:crypto";

import {
  RpcError,
  TEAM_REMOTE_CAPABILITY,
  TEAM_TUNNEL,
  type TeamDispatchSource,
  type TeamDispatchStatus,
  type TeamRemoteCallRequest,
  type TeamRemoteEventRequest,
  type TeamRemoteHost as TeamRemoteHostContract,
  type TeamRemoteLinkClosedEvent,
  type TeamRemoteOpenRequest,
  type TeamRemoteSender,
} from "@ganglion/xacpx-relay-protocol";

import type { AppConfig } from "../../config/types";
import { getAgentTemplate } from "../../config/agent-templates";
import type { Context } from "../context";
import type { DbService, DbSession } from "../../threads/db";
import {
  toEvent,
  toThread,
  type EventRow,
  type ThreadRow,
  type WorkspaceRow,
} from "../../threads/rows";
import type { Thread, ThreadTurnBeforeEvent } from "../../threads/types";
import { TEAM_INTERNAL_USAGE } from "../../threads/types";
import { threadHasConversation } from "../../threads/thread-service";
import { firstProfileId } from "../../threads/plugin/store";
import { toRpcEvent, toRpcThread } from "../../threads/plugin/protocol";
import { emitThreadEvent } from "../../threads/plugin/realtime";
import type { ThreadsPlugin } from "../../threads/plugin/threads-plugin";
import type { PluginSqliteDb } from "../plugin-storage";
import { createRoutedTeamDb } from "./team-db";
import { resolveRoleSnapshotForThread } from "./team-roles";

export const TEAM_REMOTE_LINK_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;
const MAX_TEXT = 2_000;
const MAX_LABEL = 500;
const MAX_PROMPT = 8_000;
const MAX_ID = 200;
const MAX_OUTBOX_BACKOFF_MS = 60_000;
const MAX_PAGE = 200;
export const MAX_REMOTE_OUTBOX_ROWS = 1000;

const TERMINAL: ReadonlySet<TeamDispatchStatus> = new Set(["completed", "failed", "stopped"]);

export interface RemoteTeamRoleSnapshot {
  templateId?: string | null;
  name: string;
  prompt: string;
  readOnly: boolean;
  defaultAgent?: string;
  defaultModel?: string;
  defaultEffort?: string;
}

export interface RemoteMemberCreatePayload {
  leadThreadId: string;
  requestId?: string;
  label?: string;
  agent?: string;
  model?: string;
  effort?: string;
  workspaceId?: string;
  role?: RemoteTeamRoleSnapshot | null;
}

export interface RemoteMemberAttachPayload {
  leadThreadId: string;
  memberThreadId: string;
  label?: string;
  role?: RemoteTeamRoleSnapshot | null;
}

export interface RemoteMemberDetachPayload {
  leadThreadId: string;
  memberThreadId: string;
  stopActiveTurn?: boolean;
}

export interface RemoteDispatchPayload {
  dispatchId: string;
  deliveryRequestId: string;
  leadThreadId: string;
  memberThreadId: string;
  requestId: string;
  source: TeamDispatchSource;
  text: string;
}

export interface RemoteMemberReadPayload {
  leadThreadId: string;
  memberThreadId: string;
  afterSeq?: number;
  limit?: number;
}

export interface RemoteReconcilePayload {
  leadThreadId: string;
  memberThreadId?: string;
  dispatchIds?: string[];
}

export interface RemoteAckPayload {
  outboxId: number;
  leadThreadId?: string;
  memberThreadId?: string;
}

export interface RemoteDispatchState {
  dispatchId: string;
  leadThreadId: string;
  memberThreadId: string;
  requestId: string;
  deliveryRequestId: string;
  source: TeamDispatchSource;
  memberTurnId?: string;
  status: TeamDispatchStatus;
  resultSummary?: string;
  error?: string;
  revision: number;
  updatedAt: string;
}

export interface RemoteDispatchStatusEvent {
  dispatchId: string;
  leadThreadId: string;
  memberThreadId: string;
  memberTurnId?: string;
  status: TeamDispatchStatus;
  revision: number;
  resultSummary?: string;
  error?: string;
  outboxId?: number;
}

export interface RemoteMemberUnavailableEvent {
  leadThreadId: string;
  memberThreadId: string;
  reason: string;
  outboxId?: number;
}

interface RemoteLinkRow {
  id: string;
  source_instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  kind: "worker" | "partner";
  label: string;
  role_template_id: string | null;
  role_name: string | null;
  role_prompt: string | null;
  role_read_only: number;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
}

interface RemoteDispatchRow {
  dispatch_id: string;
  source_instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  delivery_request_id: string;
  request_id: string;
  source: TeamDispatchSource;
  member_turn_id: string | null;
  status: TeamDispatchStatus;
  result_summary: string | null;
  error: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface OutboxRow {
  id: number;
  source_instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  kind: "dispatch.status" | "member.unavailable";
  dispatch_id: string | null;
  payload_json: string;
  created_at: string;
  attempts: number;
  next_attempt_at: string;
  acked_at: string | null;
}

export interface TeamRemoteHostOptions {
  ctx: Context;
  db: DbService;
  /** plugin-team's own SQLite file (Wave 2B), shared via the plugin-team
   *  holder because plugin-team-remote owns a different storage identity.
   *  Absent = isolated mounts keep the legacy single-connection behaviour. */
  teamDb?: PluginSqliteDb;
  threads: ThreadsPlugin;
  getInstanceId: () => string;
  enabled?: boolean | (() => boolean);
  config?: AppConfig;
  linkTtlDays?: number;
  now?: () => number;
}

/**
 * Deterministic hub link id shared by both ends of one same-account team link.
 * A opens it with its own identity; B computes the same value to emit outbox
 * events without trusting a client-supplied link id.
 */
export function teamRemoteLinkId(sourceInstanceId: string, leadThreadId: string, targetInstanceId: string): string {
  return `tl_${createHash("sha256")
    .update([sourceInstanceId, leadThreadId, targetInstanceId].join("\0"))
    .digest("hex")
    .slice(0, 32)}`;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function parseRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try { return record(JSON.parse(raw)); } catch { return {}; }
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : "";
}

function invalid(message: string): never {
  throw new RpcError("team-remote-invalid", message);
}

function optionalString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") invalid(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) invalid(`${field} is too long`);
  return trimmed;
}

function requiredString(value: unknown, field: string, max: number): string {
  const text = optionalString(value, field, max);
  if (!text) invalid(`${field} must not be blank`);
  return text;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") invalid(`${field} must be a boolean`);
  return value;
}

function validateRoleSnapshot(value: unknown): RemoteTeamRoleSnapshot | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) invalid("role must be an object or null");
  const raw = value as Record<string, unknown>;
  const name = requiredString(raw.name, "role.name", 100);
  const prompt = requiredString(raw.prompt, "role.prompt", MAX_PROMPT);
  const readOnly = raw.readOnly;
  if (typeof readOnly !== "boolean") invalid("role.readOnly must be a boolean");
  const templateIdRaw = raw.templateId;
  let templateId: string | null = null;
  if (templateIdRaw !== undefined && templateIdRaw !== null) {
    if (typeof templateIdRaw !== "string" || !templateIdRaw.trim() || templateIdRaw.trim().length > MAX_ID) {
      invalid("role.templateId must be a bounded non-empty string");
    }
    templateId = templateIdRaw.trim();
  }
  const defaultAgent = optionalString(raw.defaultAgent, "role.defaultAgent", MAX_ID) || undefined;
  const defaultModel = optionalString(raw.defaultModel, "role.defaultModel", MAX_ID) || undefined;
  const defaultEffort = optionalString(raw.defaultEffort, "role.defaultEffort", 100) || undefined;
  return {
    ...(templateId ? { templateId } : {}),
    name,
    prompt,
    readOnly,
    ...(defaultAgent ? { defaultAgent } : {}),
    ...(defaultModel ? { defaultModel } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
  };
}

function isTerminal(status: TeamDispatchStatus): boolean {
  return TERMINAL.has(status);
}

function canTransition(current: TeamDispatchStatus, next: TeamDispatchStatus): boolean {
  if (isTerminal(current) || isTerminal(next) && current === next) return false;
  if (current === "delivered") return next === "running" || next === "needs_approval" || isTerminal(next);
  if (current === "running") return next === "needs_approval" || isTerminal(next);
  if (current === "needs_approval") return next === "running" || isTerminal(next);
  return false;
}

function statusForTurn(status: string): TeamDispatchStatus | undefined {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "indeterminate") return "failed";
  if (status === "cancelled") return "stopped";
  return undefined;
}

function cleanOutcome(payload: Record<string, unknown>): { resultSummary?: string; error?: string } {
  const result = record(payload.result);
  const text = cleanText(result.text ?? payload.text);
  const error = cleanText(result.error ?? payload.reason ?? result.reason);
  return { ...(text ? { resultSummary: text } : {}), ...(error ? { error } : {}) };
}

/**
 * B-side remote team host. Persists member links, execution snapshots, and a
 * durable outbox so terminal results reach the Lead without a browser, and
 * reuses the shared role injection / read-only permission path.
 */
export class TeamRemoteHost implements TeamRemoteHostContract {
  private readonly ctx: Context;
  private readonly db: DbService;
  private readonly threads: ThreadsPlugin;
  private readonly getInstanceId: () => string;
  private readonly config?: AppConfig;
  private readonly enabled: () => boolean;
  private readonly linkTtlDays: number;
  private readonly nowMs: () => number;
  private readonly disposers: Array<() => void> = [];
  private readonly removeLifecycleHook: () => void;
  private sender?: TeamRemoteSender;
  private timer?: ReturnType<typeof setInterval>;

  constructor(options: TeamRemoteHostOptions) {
    this.ctx = options.ctx;
    this.db = options.teamDb ? createRoutedTeamDb(options.db, options.teamDb) : options.db;
    this.threads = options.threads;
    this.getInstanceId = options.getInstanceId;
    this.config = options.config;
    const configuredEnabled = options.enabled;
    this.enabled = typeof configuredEnabled === "function"
      ? configuredEnabled
      : () => configuredEnabled ?? this.config?.teamRemote?.enabled === true;
    this.linkTtlDays = options.linkTtlDays
      ?? this.config?.teamRemote?.linkTtlDays
      ?? TEAM_REMOTE_LINK_TTL_DAYS;
    this.nowMs = options.now ?? (() => Date.now());
    this.removeLifecycleHook = this.threads.registerLifecycleHook({
      beforeDelete: (threadId, mode) => this.beforeThreadDelete(threadId, mode),
      beforeArchive: (threadId, archived) => this.beforeThreadArchive(threadId, archived),
    });
    this.disposers.push(this.ctx.on("thread.event", (frame) => this.onRealtimeEvent(frame)));
    this.disposers.push(this.ctx.on("interaction.updated", (interaction) => this.onInteractionUpdated(interaction)));
    this.disposers.push(this.ctx.on("thread/after-turn", (event) => this.onAfterTurn(event)));
    this.disposers.push(this.ctx.on("thread/work-item.settled", (event) => this.onWorkItemSettled(event)));
    this.ensureTimer();
  }

  private startTimerIfNeeded(): void {
    if (!this.enabled() || this.timer) return;
    this.timer = setInterval(() => {
      this.sweepExpiredLinks();
      this.flushOutbox();
      this.ensureTimer();
    }, 5_000);
    this.timer.unref?.();
  }

  private ensureTimer(): void {
    if (!this.enabled()) {
      this.stopTimer();
      return;
    }
    const active = this.db.transaction((db) => {
      if (db.get<{ present: number }>("SELECT 1 AS present FROM team_remote_links LIMIT 1")) return true;
      return Boolean(db.get<{ present: number }>(
        "SELECT 1 AS present FROM team_remote_outbox WHERE acked_at IS NULL LIMIT 1",
      ));
    }, "deferred");
    if (active) this.startTimerIfNeeded();
    else this.stopTimer();
  }

  private stopTimer(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  setSender(sender: TeamRemoteSender): void {
    this.sender = sender;
    this.flushOutbox();
  }

  private localInstanceId(): string {
    return this.getInstanceId();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private normalizeInstance(value: string | undefined | null): string | undefined {
    if (!value) return undefined;
    return value === "local" ? this.localInstanceId() : value;
  }

  private isLocalValue(value: string | undefined | null): boolean {
    return value === undefined || value === null || value === "" || this.normalizeInstance(value) === this.localInstanceId();
  }

  private assertEnabled(): void {
    if (!this.enabled()) {
      throw new RpcError("team-remote-disabled", "Remote team is disabled on this instance");
    }
  }

  private assertSource(sourceInstanceId: unknown): string {
    if (typeof sourceInstanceId !== "string" || !sourceInstanceId.trim() || sourceInstanceId.length > MAX_ID) {
      throw new RpcError("team-remote-invalid", "authenticated source instance is required");
    }
    if (sourceInstanceId === this.localInstanceId()) {
      throw new RpcError("team-instance-mismatch", "a remote team link must come from another instance");
    }
    return sourceInstanceId;
  }

  private rpcThread(db: DbSession, row: ThreadRow) {
    const base = toRpcThread(toThread(row), firstProfileId(db, row.id));
    return { ...base, hasConversation: threadHasConversation(db, row.id) };
  }

  private linkRow(db: DbSession, source: string, leadThreadId: string, memberThreadId: string): RemoteLinkRow | undefined {
    return db.get<RemoteLinkRow>(
      `SELECT * FROM team_remote_links
       WHERE source_instance_id = ? AND lead_thread_id = ? AND member_thread_id = ?`,
      [source, leadThreadId, memberThreadId],
    );
  }

  private requireLink(db: DbSession, source: string, leadThreadId: string, memberThreadId: string): RemoteLinkRow {
    const link = this.linkRow(db, source, leadThreadId, memberThreadId);
    if (!link) throw new RpcError("team-member-not-in-team", "remote member link was not found");
    return link;
  }

  private touchLink(db: DbSession, link: RemoteLinkRow): void {
    db.run("UPDATE team_remote_links SET last_seen_at = ?, updated_at = ? WHERE id = ?", [
      this.nowIso(), this.nowIso(), link.id,
    ]);
  }

  private dispatchRow(db: DbSession, dispatchId: string): RemoteDispatchRow | undefined {
    return db.get<RemoteDispatchRow>("SELECT * FROM team_remote_dispatches WHERE dispatch_id = ?", [dispatchId]);
  }

  private resolveDispatchForTurn(db: DbSession, turnId: string, threadId: string): RemoteDispatchRow | undefined {
    const direct = db.get<RemoteDispatchRow>(
      "SELECT * FROM team_remote_dispatches WHERE member_turn_id = ? AND member_thread_id = ? LIMIT 1",
      [turnId, threadId],
    );
    if (direct) return direct;
    const message = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE thread_id = ? AND turn_id = ? AND kind = 'message' ORDER BY seq DESC LIMIT 1",
      [threadId, turnId],
    );
    const dispatchId = record(record(parseRecord(message?.payload_json).metadata).fromLead).dispatchId;
    if (typeof dispatchId !== "string") return undefined;
    const candidate = this.dispatchRow(db, dispatchId);
    if (!candidate || candidate.member_thread_id !== threadId) return undefined;
    db.run(
      "UPDATE team_remote_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE dispatch_id = ?",
      [turnId, this.nowIso(), candidate.dispatch_id],
    );
    return this.dispatchRow(db, dispatchId);
  }

  private terminalOutcomeFromDb(db: DbSession, turnId: string): { resultSummary?: string; error?: string } {
    const settled = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.settled' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (settled) return cleanOutcome(parseRecord(settled.payload_json));
    const failed = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.failed' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (failed) {
      const reason = cleanText(parseRecord(failed.payload_json).reason);
      return reason ? { error: reason } : {};
    }
    const cancelled = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.cancelled' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (cancelled) {
      const reason = cleanText(parseRecord(cancelled.payload_json).reason);
      return reason ? { error: reason } : {};
    }
    return {};
  }

  private enqueueOutbox(
    db: DbSession,
    input: {
      sourceInstanceId: string;
      leadThreadId: string;
      memberThreadId: string;
      kind: "dispatch.status" | "member.unavailable";
      dispatchId: string;
      payload: Record<string, unknown>;
    },
  ): void {
    const timestamp = this.nowIso();
    db.run(
      `INSERT INTO team_remote_outbox(
         source_instance_id, lead_thread_id, member_thread_id, kind, dispatch_id,
         payload_json, created_at, attempts, next_attempt_at, acked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)
       ON CONFLICT(dispatch_id, kind) DO UPDATE SET
         source_instance_id = excluded.source_instance_id,
         lead_thread_id = excluded.lead_thread_id,
         member_thread_id = excluded.member_thread_id,
         payload_json = excluded.payload_json,
         attempts = 0,
         next_attempt_at = excluded.next_attempt_at,
         acked_at = NULL`,
      [
        input.sourceInstanceId, input.leadThreadId, input.memberThreadId, input.kind, input.dispatchId,
        JSON.stringify(input.payload), timestamp, timestamp,
      ],
    );
    this.pruneOutboxRows(db);
    this.startTimerIfNeeded();
  }

  private pruneOutboxRows(db: DbSession): void {
    db.run("DELETE FROM team_remote_outbox WHERE acked_at IS NOT NULL");
    const count = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_remote_outbox")?.count ?? 0;
    if (count <= MAX_REMOTE_OUTBOX_ROWS) return;
    db.run(
      `DELETE FROM team_remote_outbox WHERE id IN (
         SELECT id FROM team_remote_outbox ORDER BY created_at ASC, id ASC LIMIT ?
       )`,
      [count - MAX_REMOTE_OUTBOX_ROWS],
    );
  }

  private enqueueDispatchStatus(db: DbSession, row: RemoteDispatchRow): void {
    this.enqueueOutbox(db, {
      sourceInstanceId: row.source_instance_id,
      leadThreadId: row.lead_thread_id,
      memberThreadId: row.member_thread_id,
      kind: "dispatch.status",
      dispatchId: row.dispatch_id,
      payload: {
        dispatchId: row.dispatch_id,
        leadThreadId: row.lead_thread_id,
        memberThreadId: row.member_thread_id,
        ...(row.member_turn_id ? { memberTurnId: row.member_turn_id } : {}),
        status: row.status,
        revision: row.revision,
        ...(row.result_summary !== null ? { resultSummary: row.result_summary } : {}),
        ...(row.error !== null ? { error: row.error } : {}),
      },
    });
  }

  private transitionDispatch(
    dispatchId: string,
    nextStatus: TeamDispatchStatus,
    outcome: { resultSummary?: string; error?: string } = {},
  ): RemoteDispatchRow | undefined {
    let updated: RemoteDispatchRow | undefined;
    this.db.transaction((db) => {
      const row = this.dispatchRow(db, dispatchId);
      if (!row || !canTransition(row.status, nextStatus)) return;
      const resultSummary = nextStatus === "completed"
        ? cleanText(outcome.resultSummary ?? row.result_summary ?? "")
        : row.result_summary;
      const error = nextStatus === "failed" || nextStatus === "stopped"
        ? (cleanText(outcome.error ?? row.error ?? (nextStatus === "stopped" ? "member turn stopped" : "member turn failed")) || null)
        : null;
      const changed = db.run(
        `UPDATE team_remote_dispatches
         SET status = ?, result_summary = ?, error = ?, revision = revision + 1, updated_at = ?
         WHERE dispatch_id = ? AND status = ? AND status NOT IN ('completed', 'failed', 'stopped')`,
        [nextStatus, resultSummary, error, this.nowIso(), row.dispatch_id, row.status],
      );
      if (Number(changed.changes) !== 1) return;
      const current = this.dispatchRow(db, dispatchId);
      if (!current) return;
      this.enqueueDispatchStatus(db, current);
      updated = current;
    }, "immediate");
    if (updated) this.flushOutbox();
    return updated;
  }

  private flushOutboxForSource(sourceInstanceId: string): void {
    const sender = this.sender;
    if (!sender) return;
    if (typeof sender.isReady === "function" && !sender.isReady()) return;
    const local = this.localInstanceId();
    const nowIso = this.nowIso();
    const rows = this.db.transaction((db) => db.all<OutboxRow>(
      `SELECT * FROM team_remote_outbox
       WHERE source_instance_id = ? AND acked_at IS NULL AND next_attempt_at <= ?
       ORDER BY next_attempt_at ASC, id ASC LIMIT 50`,
      [sourceInstanceId, nowIso],
    ), "deferred");
    for (const row of rows) {
      const payload = parseRecord(row.payload_json);
      const linkId = teamRemoteLinkId(row.source_instance_id, row.lead_thread_id, local);
      try {
        sender.sendEvent(TEAM_TUNNEL.TEAM_EVENT, {
          linkId,
          event: row.kind,
          payload: { ...payload, outboxId: row.id },
        });
      } catch {
        // The retry timer below owns backoff when the socket is not writable.
      }
      const attempts = row.attempts + 1;
      const delay = Math.min(MAX_OUTBOX_BACKOFF_MS, 1_000 * 2 ** Math.min(6, attempts - 1));
      const nextAttempt = new Date(this.nowMs() + delay).toISOString();
      this.db.transaction((db) => db.run(
        "UPDATE team_remote_outbox SET attempts = ?, next_attempt_at = ? WHERE id = ? AND acked_at IS NULL",
        [attempts, nextAttempt, row.id],
      ), "immediate");
    }
  }

  /** Deliver any due outbox rows now (also called on sender bind and timers). */
  flushOutbox(): void {
    if (!this.enabled()) return;
    const sources = this.db.transaction((db) => {
      this.pruneOutboxRows(db);
      return db.all<{ source_instance_id: string }>(
        `SELECT DISTINCT source_instance_id FROM team_remote_outbox
         WHERE acked_at IS NULL AND next_attempt_at <= ? LIMIT 20`,
        [this.nowIso()],
      );
    }, "immediate");
    for (const row of sources) this.flushOutboxForSource(row.source_instance_id);
  }

  async handleOpen(request: TeamRemoteOpenRequest): Promise<unknown> {
    this.assertEnabled();
    const parsed = record(request);
    const leadThreadId = requiredString(parsed.leadThreadId, "leadThreadId", MAX_ID);
    this.assertSource(parsed.sourceInstanceId);
    if (parsed.targetInstanceId !== undefined && this.normalizeInstance(String(parsed.targetInstanceId)) !== this.localInstanceId()) {
      throw new RpcError("team-instance-mismatch", "remote team link target must be this instance");
    }
    void leadThreadId;
    return { ok: true, instanceId: this.localInstanceId(), capability: TEAM_REMOTE_CAPABILITY };
  }

  async handleCall(request: TeamRemoteCallRequest): Promise<unknown> {
    this.assertEnabled();
    if (!request || typeof request !== "object") throw new RpcError("team-remote-invalid", "call request is required");
    const source = this.assertSource(request.sourceInstanceId);
    const payload = record(request.payload);
    switch (request.method) {
      case "catalog":
        return this.catalog();
      case "member.create":
        return this.createMember(source, payload);
      case "member.attach":
        return this.attachMember(source, payload);
      case "member.detach":
        return this.detachMember(source, payload);
      case "dispatch":
        return this.dispatch(source, payload);
      case "member.read":
        return this.readMember(source, payload);
      case "reconcile":
        return this.reconcile(source, payload);
      case "ack":
        return this.ack(source, payload);
      default:
        throw new RpcError("team-remote-method-denied", `remote team method is not allowed: ${String(request.method)}`);
    }
  }

  private catalog(): { instanceId: string; agents: Array<{ name: string; driver: string; model?: string }>; workspaces: Array<{ id: string; name: string; kind: string }> } {
    const local = this.localInstanceId();
    const agents = Object.entries(this.config?.agents ?? {}).map(([name, agent]) => ({
      name,
      driver: agent.driver,
      ...(agent.model ? { model: agent.model } : {}),
    }));
    const workspaces = this.db.transaction((db) => db.all<{ id: string; name: string; kind: string }>(
      "SELECT id, name, kind FROM workspaces WHERE kind <> 'dedicated' ORDER BY created_at ASC, id ASC",
    ).filter((workspace) => {
      const row = db.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", [workspace.id]);
      return row ? this.isLocalValue(row.execution_instance_id) : false;
    }), "deferred");
    void local;
    return { instanceId: local, agents, workspaces };
  }

  private roleColumns(role: RemoteTeamRoleSnapshot | null | undefined): {
    templateId: string | null;
    name: string | null;
    prompt: string | null;
    readOnly: number;
  } {
    if (!role) return { templateId: null, name: null, prompt: null, readOnly: 0 };
    return {
      templateId: role.templateId ?? null,
      name: role.name,
      prompt: role.prompt,
      readOnly: role.readOnly ? 1 : 0,
    };
  }

  private configuredAgent(agent: string): { driver: string; model?: string } | undefined {
    const trimmed = agent.trim();
    if (!trimmed) return undefined;
    if (this.config) {
      const configured = this.config.agents?.[trimmed];
      if (configured) return { driver: configured.driver, ...(configured.model ? { model: configured.model } : {}) };
      const byDriver = Object.values(this.config.agents ?? {}).find((entry) => entry.driver === trimmed);
      if (byDriver) return { driver: byDriver.driver, ...(byDriver.model ? { model: byDriver.model } : {}) };
      return undefined;
    }
    const template = getAgentTemplate(trimmed);
    return template ? { driver: template.driver } : undefined;
  }

  private defaultWorkerAgent(): { agent: string; driver: string; model?: string } {
    if (this.config) {
      for (const candidate of Object.keys(this.config.agents ?? {})) {
        const configured = this.configuredAgent(candidate);
        if (configured) return { agent: candidate, ...configured };
      }
      throw new RpcError("team-no-agent-available", "no available agent is configured on the target instance");
    }
    const candidate = "codex";
    const template = getAgentTemplate(candidate);
    if (!template) throw new RpcError("team-no-agent-available", "no available agent is configured on the target instance");
    return { agent: candidate, driver: template.driver };
  }

  private resolveWorkerSelection(input: {
    agent?: string;
    model?: string;
    effort?: string;
    role?: RemoteTeamRoleSnapshot | null;
  }): { agent: string; driver: string; model?: string; effort?: string } {
    const requestedAgent = input.agent?.trim() || input.role?.defaultAgent?.trim();
    let selected: { agent: string; driver: string; model?: string };
    if (requestedAgent) {
      const configured = this.configuredAgent(requestedAgent);
      if (!configured) {
        throw new RpcError("team-agent-unavailable", `agent is not available on the target instance: ${requestedAgent}`);
      }
      selected = { agent: requestedAgent, ...configured };
    } else {
      selected = this.defaultWorkerAgent();
    }
    const requestedModel = input.model ?? input.role?.defaultModel;
    const requestedEffort = input.effort ?? input.role?.defaultEffort;
    const model = requestedModel?.trim();
    const effort = requestedEffort?.trim();
    if (requestedModel !== undefined && !model) throw new RpcError("team-invalid-options", "model must not be blank");
    if (requestedEffort !== undefined && !effort) throw new RpcError("team-invalid-options", "effort must not be blank");
    const resolvedModel = model ?? selected.model;
    return {
      agent: selected.agent,
      driver: selected.driver,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(effort ? { effort } : {}),
    };
  }

  private resolveWorkspace(db: DbSession, workspaceId?: string): WorkspaceRow {
    let row: WorkspaceRow | undefined;
    if (workspaceId) {
      row = db.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", [workspaceId]);
      if (!row) throw new RpcError("team-workspace-unavailable", "workspace was not found on the target instance");
    } else {
      const rows = db.all<WorkspaceRow>(
        `SELECT * FROM workspaces
         WHERE kind <> 'dedicated'
         ORDER BY CASE kind WHEN 'registered' THEN 0 ELSE 1 END, created_at ASC, id ASC`,
      );
      row = rows.find((candidate) => this.isLocalValue(candidate.execution_instance_id));
      if (!row) throw new RpcError("team-workspace-unavailable", "no local workspace is available on the target instance");
    }
    if (!this.isLocalValue(row.execution_instance_id)) {
      throw new RpcError("team-remote-unsupported", "workspace does not belong to this instance");
    }
    return row;
  }

  private createMember(source: string, payload: Record<string, unknown>): {
    memberThreadId: string;
    thread: ReturnType<TeamRemoteHost["rpcThread"]>;
    replayed?: boolean;
    linkId: string;
  } {
    const leadThreadId = requiredString(payload.leadThreadId, "leadThreadId", MAX_ID);
    const requestId = optionalString(payload.requestId, "requestId", MAX_ID) || undefined;
    const requestedLabel = optionalString(payload.label, "label", MAX_LABEL);
    if (requestedLabel !== undefined && !requestedLabel) invalid("label must not be blank");
    const agent = optionalString(payload.agent, "agent", MAX_ID) || undefined;
    const model = optionalString(payload.model, "model", MAX_ID) || undefined;
    const effort = optionalString(payload.effort, "effort", 100) || undefined;
    const workspaceId = optionalString(payload.workspaceId, "workspaceId", MAX_ID) || undefined;
    const role = validateRoleSnapshot(payload.role);
    const local = this.localInstanceId();
    const deterministicId = requestId
      ? `th_${createHash("sha256").update([source, leadThreadId, requestId].join("\0")).digest("hex").slice(0, 24)}`
      : undefined;

    if (deterministicId) {
      const existingThread = this.db.transaction((db) => db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [deterministicId]), "deferred");
      if (existingThread) {
        const existing = this.db.transaction((db) => db.get<RemoteLinkRow>(
          "SELECT * FROM team_remote_links WHERE source_instance_id = ? AND lead_thread_id = ? AND member_thread_id = ?",
          [source, leadThreadId, deterministicId],
        ), "deferred");
        if (!existing) throw new RpcError("team-member-conflict", "worker request id conflicts with an existing thread");
        this.db.transaction((db) => this.touchLink(db, existing), "immediate");
        return {
          memberThreadId: deterministicId,
          thread: this.db.transaction((db) => this.rpcThread(db, existingThread), "deferred"),
          replayed: true,
          linkId: existing.id,
        };
      }
    }

    const prepared = this.db.transaction((db) => {
      const workspace = this.resolveWorkspace(db, workspaceId);
      const label = (requestedLabel || `Worker ${db.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_remote_links")?.count as number + 1}`).slice(0, MAX_LABEL);
      const selection = this.resolveWorkerSelection({ ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), role });
      return { workspace, label, selection };
    }, "deferred");

    let bundle: ReturnType<ThreadsPlugin["core"]["createBundle"]>;
    try {
      bundle = this.threads.core.createBundle({
        ownerInstanceId: local,
        thread: {
          ...(deterministicId ? { id: deterministicId } : {}),
          kind: "session",
          title: prepared.label,
          policy: {
            switch: {
              agent: prepared.selection.agent,
              ...(prepared.selection.model ? { model: prepared.selection.model } : {}),
              ...(prepared.selection.effort ? { effort: prepared.selection.effort } : {}),
            },
          },
        },
        workspace: { id: prepared.workspace.id },
        members: [{
          profile: {
            ensure: {
              name: prepared.label,
              agent: prepared.selection.agent,
              driver: prepared.selection.driver,
              ...(prepared.selection.model ? { model: prepared.selection.model } : {}),
              ...(prepared.selection.effort ? { effort: prepared.selection.effort } : {}),
            },
          },
          role: "lead",
        }],
      });
    } catch (error) {
      if (error instanceof RpcError && error.code === "dedicated-workspace-restricted") {
        throw new RpcError("team-workspace-unavailable", "workspace is restricted on the target instance");
      }
      throw error;
    }
    const profileId = bundle.members[0]?.profileId;
    const roleColumns = this.roleColumns(role);
    const linkId = `trl_${randomUUID()}`;
    try {
      this.db.transaction((db) => {
        const timestamp = this.nowIso();
        db.run(
          `INSERT INTO team_remote_links(
             id, source_instance_id, lead_thread_id, member_thread_id, kind, label,
             role_template_id, role_name, role_prompt, role_read_only,
             created_at, updated_at, last_seen_at
           ) VALUES (?, ?, ?, ?, 'worker', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            linkId, source, leadThreadId, bundle.thread.id, prepared.label,
            roleColumns.templateId, roleColumns.name, roleColumns.prompt, roleColumns.readOnly,
            timestamp, timestamp, timestamp,
          ],
        );
      }, "immediate");
    } catch (error) {
      this.db.transaction((db) => {
        db.run("DELETE FROM threads WHERE id = ?", [bundle.thread.id]);
        if (profileId) db.run("DELETE FROM profiles WHERE id = ? AND NOT EXISTS (SELECT 1 FROM members WHERE profile_id = ?)", [profileId, profileId]);
      }, "immediate");
      throw error;
    }
    this.ensureTimer();
    emitThreadEvent(this.ctx, local, toRpcEvent(bundle.event));
    return {
      memberThreadId: bundle.thread.id,
      thread: this.db.transaction((db) => {
        const row = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [bundle.thread.id])!;
        return this.rpcThread(db, row);
      }, "deferred"),
      linkId,
    };
  }

  private assertMemberThreadUsable(db: DbSession, row: ThreadRow): void {
    if (row.usage === TEAM_INTERNAL_USAGE) {
      throw new RpcError("team-member-internal", "internal team threads cannot become members");
    }
    if (row.kind !== "session" && row.kind !== "direct") {
      throw new RpcError("team-member-kind-unsupported", "only session and direct threads can join a team");
    }
    if (row.archived === 1) throw new RpcError("team-member-archived", "member thread is archived");
    if (parseRecord(row.policy_json).status === "deleting") {
      throw new RpcError("team-member-unavailable", "member thread is deleting");
    }
    if (!this.isLocalValue(row.execution_instance_id)) {
      throw new RpcError("team-remote-unsupported", "member execution is limited to this local instance");
    }
    const switchTarget = parseRecord(row.switch_target_json);
    if (switchTarget.executionInstanceId && !this.isLocalValue(String(switchTarget.executionInstanceId))) {
      throw new RpcError("team-remote-unsupported", "member switch target is remote");
    }
    const policy = record(parseRecord(row.policy_json).switch);
    if (policy.executionInstanceId && !this.isLocalValue(String(policy.executionInstanceId))) {
      throw new RpcError("team-remote-unsupported", "member switch target is remote");
    }
    const workspace = db.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", [row.workspace_id]);
    if (workspace?.execution_instance_id && !this.isLocalValue(workspace.execution_instance_id)) {
      throw new RpcError("team-remote-unsupported", "member workspace is remote");
    }
    if (!this.resolveWorkingMember(db, row.id)) {
      throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
    }
  }

  private resolveWorkingMember(db: DbSession, threadId: string): { memberId: string } | undefined {
    const rows = db.all<{ id: string; role: string; removal_phase: string | null; agent: string | null }>(
      `SELECT m.id, m.role, p.removal_phase, p.agent
       FROM members m LEFT JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? AND m.enabled = 1
       ORDER BY CASE m.role WHEN 'lead' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, m.id`,
      [threadId],
    );
    for (const row of rows) {
      if (row.role !== "lead" && row.role !== "member") continue;
      if (row.removal_phase && ["deleting", "indeterminate", "retired"].includes(row.removal_phase)) continue;
      if (!row.agent || row.agent.trim().length === 0) continue;
      return { memberId: row.id };
    }
    return undefined;
  }

  private attachMember(source: string, payload: Record<string, unknown>): {
    memberThreadId: string;
    label: string;
    alreadyLinked: boolean;
    linkId: string;
  } {
    const leadThreadId = requiredString(payload.leadThreadId, "leadThreadId", MAX_ID);
    const memberThreadId = requiredString(payload.memberThreadId, "memberThreadId", MAX_ID);
    const requestedLabel = optionalString(payload.label, "label", MAX_LABEL);
    if (requestedLabel !== undefined && !requestedLabel) invalid("label must not be blank");
    const role = validateRoleSnapshot(payload.role);
    const roleColumns = this.roleColumns(role);
    const local = this.localInstanceId();
    const result = this.db.transaction((db) => {
      const row = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [memberThreadId]);
      if (!row) throw new RpcError("team-member-not-found", "member thread was not found on the target instance");
      this.assertMemberThreadUsable(db, row);
      const existing = db.get<RemoteLinkRow>("SELECT * FROM team_remote_links WHERE member_thread_id = ?", [memberThreadId]);
      if (existing) {
        if (existing.source_instance_id !== source || existing.lead_thread_id !== leadThreadId) {
          throw new RpcError("team-member-conflict", "member thread is already linked to another remote lead");
        }
        const label = requestedLabel || existing.label;
        const timestamp = this.nowIso();
        db.run(
          `UPDATE team_remote_links
           SET label = ?, role_template_id = ?, role_name = ?, role_prompt = ?, role_read_only = ?,
               updated_at = ?, last_seen_at = ?
           WHERE id = ?`,
          [
            label, role ? roleColumns.templateId : existing.role_template_id,
            role ? roleColumns.name : existing.role_name,
            role ? roleColumns.prompt : existing.role_prompt,
            role ? roleColumns.readOnly : existing.role_read_only,
            timestamp, timestamp, existing.id,
          ],
        );
        return { memberThreadId, label, alreadyLinked: true, linkId: existing.id };
      }
      const localTeam = db.get<{ id: string }>("SELECT id FROM team_members WHERE member_thread_id = ? LIMIT 1", [memberThreadId]);
      if (localTeam) throw new RpcError("team-member-conflict", "member thread already belongs to a local team");
      const title = row.title.trim();
      const label = (requestedLabel || (title || "Partner")).slice(0, MAX_LABEL);
      const linkId = `trl_${randomUUID()}`;
      const timestamp = this.nowIso();
      db.run(
        `INSERT INTO team_remote_links(
           id, source_instance_id, lead_thread_id, member_thread_id, kind, label,
           role_template_id, role_name, role_prompt, role_read_only,
           created_at, updated_at, last_seen_at
         ) VALUES (?, ?, ?, ?, 'partner', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          linkId, source, leadThreadId, memberThreadId, label,
          roleColumns.templateId, roleColumns.name, roleColumns.prompt, roleColumns.readOnly,
          timestamp, timestamp, timestamp,
        ],
      );
      return { memberThreadId, label, alreadyLinked: false, linkId };
    }, "immediate");
    void local;
    this.ensureTimer();
    return result;
  }

  private async detachMember(source: string, payload: Record<string, unknown>): Promise<{ detached: boolean; stoppedTurnId?: string }> {
    const leadThreadId = requiredString(payload.leadThreadId, "leadThreadId", MAX_ID);
    const memberThreadId = requiredString(payload.memberThreadId, "memberThreadId", MAX_ID);
    const stopActiveTurn = optionalBoolean(payload.stopActiveTurn, "stopActiveTurn") === true;
    const link = this.db.transaction((db) => this.linkRow(db, source, leadThreadId, memberThreadId), "deferred");
    if (!link) return { detached: false };
    let stoppedTurnId: string | undefined;
    if (stopActiveTurn) {
      const turns = this.db.transaction((db) => db.all<{ id: string }>(
        `SELECT id FROM turns
         WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY created_at ASC, id ASC`,
        [memberThreadId],
      ), "deferred");
      for (const turn of turns) {
        if (this.threads.scheduler) await this.threads.scheduler.cancel(turn.id);
        else this.threads.core.cancel(turn.id, "detached from remote team");
        stoppedTurnId ??= turn.id;
      }
      const pending = this.db.transaction((db) => db.all<RemoteDispatchRow>(
        `SELECT * FROM team_remote_dispatches
         WHERE source_instance_id = ? AND member_thread_id = ?
           AND status NOT IN ('completed', 'failed', 'stopped')`,
        [source, memberThreadId],
      ), "deferred");
      for (const row of pending) {
        if (stoppedTurnId === undefined && row.member_turn_id) stoppedTurnId = row.member_turn_id;
        this.transitionDispatch(row.dispatch_id, "stopped", { error: "member detached from remote team" });
      }
    }
    this.db.transaction((db) => {
      db.run("DELETE FROM team_remote_links WHERE id = ?", [link.id]);
    }, "immediate");
    this.ensureTimer();
    return { detached: true, ...(stoppedTurnId ? { stoppedTurnId } : {}) };
  }

  private async dispatch(source: string, payload: Record<string, unknown>): Promise<{ dispatchId: string; memberTurnId?: string; status: TeamDispatchStatus; revision: number }> {
    const dispatchId = requiredString(payload.dispatchId, "dispatchId", MAX_ID);
    const deliveryRequestId = requiredString(payload.deliveryRequestId, "deliveryRequestId", MAX_ID);
    const leadThreadId = requiredString(payload.leadThreadId, "leadThreadId", MAX_ID);
    const memberThreadId = requiredString(payload.memberThreadId, "memberThreadId", MAX_ID);
    const requestId = requiredString(payload.requestId, "requestId", MAX_ID);
    const sourceKind = payload.source;
    if (sourceKind !== "user_mention" && sourceKind !== "lead_tool") invalid("source must be user_mention or lead_tool");
    const text = typeof payload.text === "string" ? payload.text : invalid("text must be a string");
    if (!text.trim() || text.length > 100_000) invalid("dispatch text must be 1..100000 characters");
    const existingInput = this.db.transaction((db): { row?: RemoteDispatchRow; target?: { memberId: string } } => {
      const link = this.requireLink(db, source, leadThreadId, memberThreadId);
      const row = this.dispatchRow(db, dispatchId)
        ?? db.get<RemoteDispatchRow>("SELECT * FROM team_remote_dispatches WHERE source_instance_id = ? AND delivery_request_id = ?", [source, deliveryRequestId])
        ?? db.get<RemoteDispatchRow>(
          `SELECT * FROM team_remote_dispatches
           WHERE source_instance_id = ? AND lead_thread_id = ? AND request_id = ? AND member_thread_id = ?`,
          [source, leadThreadId, requestId, memberThreadId],
        );
      if (row) {
        if (row.dispatch_id !== dispatchId || row.delivery_request_id !== deliveryRequestId
          || row.lead_thread_id !== leadThreadId || row.member_thread_id !== memberThreadId
          || row.request_id !== requestId || row.source !== sourceKind) {
          throw new RpcError("team-idempotency-conflict", "dispatch id was already used with different parameters");
        }
        this.touchLink(db, link);
        if (row.member_turn_id || isTerminal(row.status)) return { row };
        const thread = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [memberThreadId]);
        if (!thread) throw new RpcError("team-member-not-found", "member thread was not found");
        this.assertMemberThreadUsable(db, thread);
        const target = this.resolveWorkingMember(db, memberThreadId);
        if (!target) throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
        return { row, target };
      }
      const thread = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [memberThreadId]);
      if (!thread) throw new RpcError("team-member-not-found", "member thread was not found");
      this.assertMemberThreadUsable(db, thread);
      const target = this.resolveWorkingMember(db, memberThreadId);
      if (!target) throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
      this.touchLink(db, link);
      return { target };
    }, "deferred");
    if (existingInput.row && !existingInput.target) {
      return {
        dispatchId: existingInput.row.dispatch_id,
        ...(existingInput.row.member_turn_id ? { memberTurnId: existingInput.row.member_turn_id } : {}),
        status: existingInput.row.status,
        revision: existingInput.row.revision,
      };
    }
    const existingRow = existingInput.row;
    const target = existingInput.target!;
    const timestamp = this.nowIso();
    if (!existingRow) {
      try {
        this.db.transaction((db) => {
          db.run(
            `INSERT INTO team_remote_dispatches(
               dispatch_id, source_instance_id, lead_thread_id, member_thread_id,
               delivery_request_id, request_id, source, member_turn_id, status,
               result_summary, error, revision, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'delivered', NULL, NULL, 0, ?, ?)`,
            [dispatchId, source, leadThreadId, memberThreadId, deliveryRequestId, requestId, sourceKind, timestamp, timestamp],
          );
        }, "immediate");
      } catch (error) {
        const replay = this.db.transaction((db) => this.dispatchRow(db, dispatchId), "deferred");
        if (replay && replay.delivery_request_id === deliveryRequestId) {
          return {
            dispatchId: replay.dispatch_id,
            ...(replay.member_turn_id ? { memberTurnId: replay.member_turn_id } : {}),
            status: replay.status,
            revision: replay.revision,
          };
        }
        throw error;
      }
    }
    try {
      const delivered = await this.threads.directedDelivery.deliver({
        instanceId: this.localInstanceId(),
        threadId: memberThreadId,
        memberId: target.memberId,
        text,
        requestId: deliveryRequestId,
        source: "lead",
        metadata: {
          fromLead: {
            leadThreadId,
            dispatchId,
            source: sourceKind,
            fromRemote: true,
          },
        },
      });
      const updated = this.db.transaction((db) => {
        db.run(
          "UPDATE team_remote_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE dispatch_id = ?",
          [delivered.turnId, this.nowIso(), dispatchId],
        );
        return this.dispatchRow(db, dispatchId);
      }, "immediate");
      return {
        dispatchId,
        memberTurnId: delivered.turnId,
        status: updated?.status ?? existingRow?.status ?? "delivered",
        revision: updated?.revision ?? existingRow?.revision ?? 0,
      };
    } catch (error) {
      const row = this.db.transaction((db) => this.dispatchRow(db, dispatchId), "deferred");
      if (!existingRow && row && !row.member_turn_id && row.revision === 0) {
        this.db.transaction((db) => db.run(
          "DELETE FROM team_remote_dispatches WHERE dispatch_id = ? AND member_turn_id IS NULL AND revision = 0",
          [dispatchId],
        ), "immediate");
      }
      throw error;
    }
  }

  private readMember(source: string, payload: Record<string, unknown>): {
    thread: ReturnType<TeamRemoteHost["rpcThread"]>;
    events: ReturnType<typeof toRpcEvent>[];
    hasMore: boolean;
    nextSeq?: number;
    activeTurn?: { id: string; status: string };
  } {
    const leadThreadId = requiredString(payload.leadThreadId, "leadThreadId", MAX_ID);
    const memberThreadId = requiredString(payload.memberThreadId, "memberThreadId", MAX_ID);
    const afterSeqRaw = payload.afterSeq;
    if (afterSeqRaw !== undefined && (typeof afterSeqRaw !== "number" || !Number.isInteger(afterSeqRaw) || afterSeqRaw < 0)) {
      invalid("afterSeq must be a non-negative integer");
    }
    const limitRaw = payload.limit;
    if (limitRaw !== undefined && (typeof limitRaw !== "number" || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > MAX_PAGE)) {
      invalid(`limit must be an integer in 1..${MAX_PAGE}`);
    }
    const afterSeq = typeof afterSeqRaw === "number" ? afterSeqRaw : 0;
    const limit = typeof limitRaw === "number" ? limitRaw : 50;
    return this.db.transaction((db) => {
      const link = this.requireLink(db, source, leadThreadId, memberThreadId);
      const thread = db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [memberThreadId]);
      if (!thread) throw new RpcError("team-member-not-found", "member thread was not found");
      this.assertMemberThreadUsable(db, thread);
      this.touchLink(db, link);
      const rows = db.all<EventRow>(
        "SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
        [memberThreadId, afterSeq, limit + 1],
      );
      const hasMore = rows.length > limit;
      const events = rows.slice(0, limit).map(toEvent).map(toRpcEvent);
      const activeTurn = db.get<{ id: string; status: string }>(
        `SELECT id, status FROM turns
         WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [memberThreadId],
      );
      const lastSeq = events.at(-1)?.seq;
      return {
        thread: this.rpcThread(db, thread),
        events,
        hasMore,
        ...(hasMore && lastSeq !== undefined ? { nextSeq: lastSeq } : {}),
        ...(activeTurn ? { activeTurn } : {}),
      };
    }, "deferred");
  }

  private reconcile(source: string, payload: Record<string, unknown>): { dispatches: RemoteDispatchState[] } {
    const leadThreadId = requiredString(payload.leadThreadId, "leadThreadId", MAX_ID);
    const memberThreadId = payload.memberThreadId === undefined
      ? undefined
      : requiredString(payload.memberThreadId, "memberThreadId", MAX_ID);
    let dispatchIds: string[] | undefined;
    if (payload.dispatchIds !== undefined) {
      if (!Array.isArray(payload.dispatchIds) || payload.dispatchIds.length > 200) invalid("dispatchIds must be an array of at most 200 ids");
      dispatchIds = payload.dispatchIds.map((entry, index) => requiredString(entry, `dispatchIds[${index}]`, MAX_ID));
    }
    return this.db.transaction((db) => {
      const links = memberThreadId
        ? [this.requireLink(db, source, leadThreadId, memberThreadId)]
        : db.all<RemoteLinkRow>(
          "SELECT * FROM team_remote_links WHERE source_instance_id = ? AND lead_thread_id = ?",
          [source, leadThreadId],
        );
      if (links.length === 0) throw new RpcError("team-member-not-in-team", "remote member link was not found");
      for (const link of links) this.touchLink(db, link);
      if (dispatchIds && dispatchIds.length === 0) return { dispatches: [] };
      const conditions = [
        "source_instance_id = ?",
        "lead_thread_id = ?",
        `member_thread_id IN (${links.map(() => "?").join(", ")})`,
      ];
      const params: Array<string | number | null> = [source, leadThreadId, ...links.map((link) => link.member_thread_id)];
      if (dispatchIds) {
        const requested = [...new Set(dispatchIds)];
        conditions.push(`dispatch_id IN (${requested.map(() => "?").join(", ")})`);
        params.push(...requested);
      }
      const rows = db.all<RemoteDispatchRow>(
        `SELECT * FROM team_remote_dispatches
         WHERE ${conditions.join(" AND ")}
         ORDER BY created_at ASC, dispatch_id ASC LIMIT 200`,
        params,
      );
      return {
        dispatches: rows.map((row) => ({
          dispatchId: row.dispatch_id,
          leadThreadId: row.lead_thread_id,
          memberThreadId: row.member_thread_id,
          requestId: row.request_id,
          deliveryRequestId: row.delivery_request_id,
          source: row.source,
          ...(row.member_turn_id ? { memberTurnId: row.member_turn_id } : {}),
          status: row.status,
          ...(row.result_summary !== null ? { resultSummary: row.result_summary } : {}),
          ...(row.error !== null ? { error: row.error } : {}),
          revision: row.revision,
          updatedAt: row.updated_at,
        })),
      };
    }, "deferred");
  }

  private ack(source: string, payload: Record<string, unknown>): { acked: boolean } {
    const outboxId = payload.outboxId;
    if (typeof outboxId !== "number" || !Number.isInteger(outboxId) || outboxId <= 0) {
      invalid("outboxId must be a positive integer");
    }
    const leadThreadId = optionalString(payload.leadThreadId, "leadThreadId", MAX_ID) || undefined;
    const memberThreadId = optionalString(payload.memberThreadId, "memberThreadId", MAX_ID) || undefined;
    const result = this.db.transaction((db) => {
      const row = db.get<OutboxRow>("SELECT * FROM team_remote_outbox WHERE id = ?", [outboxId]);
      if (!row) return { acked: true };
      if (row.source_instance_id !== source) return { acked: false };
      if (leadThreadId && leadThreadId !== row.lead_thread_id) throw new RpcError("team-member-not-in-team", "ack lead does not match outbox");
      if (memberThreadId && memberThreadId !== row.member_thread_id) throw new RpcError("team-member-not-in-team", "ack member does not match outbox");
      const link = this.linkRow(db, source, row.lead_thread_id, row.member_thread_id);
      if (link) this.touchLink(db, link);
      db.run("DELETE FROM team_remote_outbox WHERE id = ?", [outboxId]);
      return { acked: true };
    }, "immediate");
    this.ensureTimer();
    return result;
  }

  /** Remove links whose source has not contacted this member for the retention window. */
  sweepExpiredLinks(): void {
    if (!this.enabled()) return;
    const cutoff = new Date(this.nowMs() - this.linkTtlDays * DAY_MS).toISOString();
    this.db.transaction((db) => {
      const expired = db.all<RemoteLinkRow>(
        "SELECT * FROM team_remote_links WHERE last_seen_at < ? ORDER BY last_seen_at ASC LIMIT 200",
        [cutoff],
      );
      for (const link of expired) {
        this.enqueueOutbox(db, {
          sourceInstanceId: link.source_instance_id,
          leadThreadId: link.lead_thread_id,
          memberThreadId: link.member_thread_id,
          kind: "member.unavailable",
          dispatchId: link.id,
          payload: {
            leadThreadId: link.lead_thread_id,
            memberThreadId: link.member_thread_id,
            reason: "link-expired",
          },
        });
        const pending = db.all<RemoteDispatchRow>(
          `SELECT * FROM team_remote_dispatches
           WHERE source_instance_id = ? AND member_thread_id = ?
             AND status NOT IN ('completed', 'failed', 'stopped')`,
          [link.source_instance_id, link.member_thread_id],
        );
        for (const row of pending) {
          const current = this.dispatchRow(db, row.dispatch_id);
          if (!current) continue;
          db.run(
            `UPDATE team_remote_dispatches
             SET status = 'failed', error = ?, revision = revision + 1, updated_at = ?
             WHERE dispatch_id = ? AND status NOT IN ('completed', 'failed', 'stopped')`,
            ["remote team link expired", this.nowIso(), row.dispatch_id],
          );
          const updated = this.dispatchRow(db, row.dispatch_id);
          if (updated) this.enqueueDispatchStatus(db, updated);
        }
        db.run("DELETE FROM team_remote_links WHERE id = ?", [link.id]);
      }
    }, "immediate");
    this.flushOutbox();
    this.ensureTimer();
  }

  private beforeThreadDelete(threadId: string, mode: "detach" | "delete"): void {
    if (!this.enabled() || mode !== "delete") return;
    this.db.transaction((db) => {
      const links = db.all<RemoteLinkRow>("SELECT * FROM team_remote_links WHERE member_thread_id = ?", [threadId]);
      for (const link of links) {
        this.enqueueOutbox(db, {
          sourceInstanceId: link.source_instance_id,
          leadThreadId: link.lead_thread_id,
          memberThreadId: link.member_thread_id,
          kind: "member.unavailable",
          dispatchId: link.id,
          payload: {
            leadThreadId: link.lead_thread_id,
            memberThreadId: link.member_thread_id,
            reason: "member-thread-deleted",
          },
        });
        const pending = db.all<RemoteDispatchRow>(
          `SELECT * FROM team_remote_dispatches
           WHERE source_instance_id = ? AND member_thread_id = ?
             AND status NOT IN ('completed', 'failed', 'stopped')`,
          [link.source_instance_id, link.member_thread_id],
        );
        for (const row of pending) {
          db.run(
            `UPDATE team_remote_dispatches
             SET status = 'failed', error = ?, revision = revision + 1, updated_at = ?
             WHERE dispatch_id = ? AND status NOT IN ('completed', 'failed', 'stopped')`,
            ["member thread was deleted", this.nowIso(), row.dispatch_id],
          );
          const updated = this.dispatchRow(db, row.dispatch_id);
          if (updated) this.enqueueDispatchStatus(db, updated);
        }
      }
    }, "immediate");
    this.flushOutbox();
  }

  private beforeThreadArchive(threadId: string, archived: boolean): void {
    if (!archived || !this.enabled()) return;
    this.db.transaction((db) => {
      const links = db.all<RemoteLinkRow>("SELECT * FROM team_remote_links WHERE member_thread_id = ?", [threadId]);
      for (const link of links) {
        this.enqueueOutbox(db, {
          sourceInstanceId: link.source_instance_id,
          leadThreadId: link.lead_thread_id,
          memberThreadId: link.member_thread_id,
          kind: "member.unavailable",
          dispatchId: link.id,
          payload: {
            leadThreadId: link.lead_thread_id,
            memberThreadId: link.member_thread_id,
            reason: "member-thread-archived",
          },
        });
      }
    }, "immediate");
    this.flushOutbox();
  }

  private onRealtimeEvent(frame: unknown): void {
    if (!this.enabled()) return;
    const event = record(frame);
    if (event.type !== "thread.event") return;
    const inner = record(event.event);
    const kind = typeof inner.kind === "string" ? inner.kind : "";
    const threadId = typeof inner.threadId === "string" ? inner.threadId : "";
    const turnId = typeof inner.turnId === "string" ? inner.turnId : undefined;
    if (!threadId || !turnId) return;
    const payload = record(inner.payload);
    try {
      if (kind === "message") {
        const fromLead = record(record(payload.metadata).fromLead);
        if (typeof fromLead.dispatchId === "string") {
          this.db.transaction((db) => {
            const row = this.dispatchRow(db, fromLead.dispatchId as string);
            if (!row || row.member_thread_id !== threadId || row.member_turn_id) return;
            db.run(
              "UPDATE team_remote_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE dispatch_id = ?",
              [turnId, this.nowIso(), row.dispatch_id],
            );
          }, "immediate");
        }
        return;
      }
      const dispatch = this.db.transaction((db) => this.resolveDispatchForTurn(db, turnId, threadId), "deferred");
      if (!dispatch) return;
      if (kind === "lifecycle") {
        const action = typeof payload.action === "string" ? payload.action : "";
        if (action === "turn.started") {
          this.transitionDispatch(dispatch.dispatch_id, "running");
        } else if (action === "turn.settled") {
          const status = statusForTurn(String(payload.status ?? payload.turnStatus ?? ""));
          if (status) {
            const direct = cleanOutcome(payload);
            const outcome = Object.keys(direct).length > 0
              ? direct
              : this.db.transaction((db) => this.terminalOutcomeFromDb(db, turnId), "deferred");
            this.transitionDispatch(dispatch.dispatch_id, status, outcome);
          }
        } else if (action === "turn.failed") {
          const reason = cleanText(payload.reason);
          this.transitionDispatch(dispatch.dispatch_id, "failed", reason ? { error: reason } : {});
        } else if (action === "turn.cancelled" || action === "work.cancelled" || action === "turn.queue.cancelled") {
          this.transitionDispatch(dispatch.dispatch_id, "stopped", {});
        }
      } else if (kind === "trace" && (payload.action === "work.cancelled" || payload.action === "turn.queue.cancelled")) {
        this.transitionDispatch(dispatch.dispatch_id, "stopped", {});
      } else if (kind === "interaction") {
        const status = typeof payload.status === "string" ? payload.status : "";
        if (status === "open") this.transitionDispatch(dispatch.dispatch_id, "needs_approval");
        else if (status === "answered" || status === "cancelled" || status === "expired") {
          this.transitionDispatch(dispatch.dispatch_id, "running");
        }
      }
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private onInteractionUpdated(interaction: unknown): void {
    if (!this.enabled()) return;
    const info = record(interaction);
    const threadId = typeof info.threadId === "string" ? info.threadId : "";
    const turnId = typeof info.turnId === "string" ? info.turnId : "";
    const status = typeof info.status === "string" ? info.status : "";
    if (!threadId || !turnId) return;
    try {
      const dispatch = this.db.transaction((db) => this.resolveDispatchForTurn(db, turnId, threadId), "deferred");
      if (!dispatch) return;
      if (status === "open") this.transitionDispatch(dispatch.dispatch_id, "needs_approval");
      else if (status === "answered" || status === "cancelled" || status === "expired") {
        this.transitionDispatch(dispatch.dispatch_id, "running");
      }
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private onAfterTurn(event: unknown): void {
    if (!this.enabled()) return;
    const info = record(event);
    const threadId = typeof info.threadId === "string" ? info.threadId : "";
    const turnId = typeof info.turnId === "string" ? info.turnId : "";
    const status = statusForTurn(typeof info.status === "string" ? info.status : "");
    if (!threadId || !turnId || !status) return;
    try {
      const dispatch = this.db.transaction((db) => db.get<RemoteDispatchRow>(
        "SELECT * FROM team_remote_dispatches WHERE member_turn_id = ? AND member_thread_id = ? LIMIT 1",
        [turnId, threadId],
      ), "deferred");
      if (!dispatch) return;
      const outcome = status === "completed"
        ? (typeof info.text === "string" && info.text.trim() ? { resultSummary: cleanText(info.text) } : this.db.transaction((db) => this.terminalOutcomeFromDb(db, turnId), "deferred"))
        : this.db.transaction((db) => this.terminalOutcomeFromDb(db, turnId), "deferred");
      this.transitionDispatch(dispatch.dispatch_id, status, outcome);
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private onWorkItemSettled(event: unknown): void {
    if (!this.enabled()) return;
    const info = record(event);
    const threadId = typeof info.threadId === "string" ? info.threadId : "";
    const turnId = typeof info.turnId === "string" ? info.turnId : "";
    const status = statusForTurn(typeof info.status === "string" ? info.status : "");
    if (!threadId || !turnId || !status) return;
    try {
      const dispatch = this.db.transaction((db) => db.get<RemoteDispatchRow>(
        "SELECT * FROM team_remote_dispatches WHERE member_turn_id = ? AND member_thread_id = ? LIMIT 1",
        [turnId, threadId],
      ), "deferred");
      if (!dispatch) return;
      const outcome = this.db.transaction((db) => this.terminalOutcomeFromDb(db, turnId), "deferred");
      this.transitionDispatch(dispatch.dispatch_id, status, outcome);
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  /** Used by the B-side role path/tests: a local thread linked remotely is a member. */
  resolveLinkedRole(threadId: string) {
    return this.db.transaction((db) => resolveRoleSnapshotForThread(db, threadId), "deferred");
  }

  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.sender = undefined;
    this.removeLifecycleHook();
    for (const dispose of this.disposers.splice(0).reverse()) dispose();
  }
}
