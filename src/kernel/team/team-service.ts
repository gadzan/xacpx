import { createHash, randomUUID } from "node:crypto";

import { Service } from "cordis";
import {
  CORE_RPCS,
  RpcError,
  type CoreRpcInput,
  type CoreRpcName,
  type CoreRpcOutput,
  type RealtimeEvent,
  type TeamDispatch,
  type TeamDispatchSource,
  type TeamDispatchStatus,
  type TeamMember,
  type TeamPreset,
  type TeamPresetSlot,
  type TeamRoleTemplate,
  type TeamRemoteEventRequest,
  type TeamRemoteLinkClosedEvent,
  type TeamRemoteTransport,
} from "@ganglion/xacpx-relay-protocol";

import type { AppConfig } from "../../config/types";
import { getAgentTemplate } from "../../config/agent-templates";
import type {
  TeamToolAuthorization,
  TeamToolContext,
  TeamToolName,
  TeamToolsHost,
  TeamToolsSessionBinding,
} from "../../bridge/engine/runtime/team-tools";
import type { Context } from "../context";
import type { DbService, DbSession } from "../../threads/db";
import { toEvent, toThread, type EventRow, type ThreadRow, type WorkspaceRow } from "../../threads/rows";
import type { Thread, ThreadTurnBeforeEvent } from "../../threads/types";
import { TEAM_INTERNAL_USAGE } from "../../threads/types";
import { MAX_HOOK_INPUT_CHARS } from "../../threads/plugin/limits";
import { appendEvent, firstProfileId } from "../../threads/plugin/store";
import { toRpcEvent, toRpcThread } from "../../threads/plugin/protocol";
import { emitThreadEvent } from "../../threads/plugin/realtime";
import { resolveThreadPermissionOverride } from "../../threads/plugin/turn-scheduler";
import type { ThreadsPlugin } from "../../threads/plugin/threads-plugin";
import { threadHasConversation } from "../../threads/thread-service";
import {
  BUILTIN_TEAM_ROLES,
  builtinTeamRoleIds,
  builtinTeamRoleNames,
  normalizeRoleOptionalText,
  resolveRoleSnapshot,
  resolveRoleSnapshotForThread,
  roleTemplateFromRow,
  type RoleTemplateRow,
  type TeamRoleResolutionInput,
  type TeamRoleSnapshot,
} from "./team-roles";
import { isTeamMemberThread } from "../../threads/team-membership";
import type { TeamRemoteHost } from "./team-remote-host";

export interface TeamServiceOptions {
  getInstanceId?: () => string;
  config?: AppConfig;
  teamRemoteTransport?: TeamRemoteTransport;
  teamRemoteHost?: TeamRemoteHost;
  teamRemoteNow?: () => number;
  teamRemoteFlushIntervalMs?: number;
}

interface TeamMemberRow {
  id: string;
  instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  member_instance_id: string;
  kind: TeamMember["kind"];
  label: string;
  role_template_id: string | null;
  role_name: string | null;
  role_prompt: string | null;
  role_read_only: number;
  request_id: string | null;
  created_at: string;
  updated_at: string;
}

interface TeamPresetRow {
  id: string;
  name: string;
  description: string;
  slots_json: string;
  created_at: string;
  updated_at: string;
}

interface TeamPresetSlotInput {
  label?: string;
  roleTemplateId?: string;
  roleName?: string;
  rolePrompt?: string;
  readOnly?: boolean;
  agent?: string;
  model?: string;
  effort?: string;
  memberInstanceId?: string;
}

interface TeamRemoteCleanupRow {
  id: string;
  kind: string;
  source_instance_id: string;
  target_instance_id: string;
  link_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  payload_json: string;
  attempts: number;
  next_attempt_at: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TeamDispatchRow {
  id: string;
  instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  member_instance_id: string;
  source: TeamDispatchSource;
  lead_turn_id: string | null;
  member_turn_id: string | null;
  request_id: string;
  request_fingerprint: string;
  delivery_request_id: string;
  prompt_preview: string;
  status: TeamDispatchStatus;
  result_summary: string | null;
  error: string | null;
  reply_delivered_at: string | null;
  remote_revision: number;
  created_at: string;
  updated_at: string;
}

interface WorkingMember {
  memberId: string;
  profileId: string;
  role: string;
  agent: string;
  name: string;
}

interface LeadContext {
  instanceId: string;
  threadId: string;
  memberId: string;
  turnId: string;
  attemptId: string;
  sessionKey: string;
}

const now = (): string => new Date().toISOString();
const newId = (prefix: string): string => `${prefix}_${randomUUID()}`;
const TERMINAL_DISPATCH_STATUSES = new Set<TeamDispatchStatus>(["completed", "failed", "stopped"]);
const REMOVAL_BARRIERS = new Set(["deleting", "indeterminate", "retired"]);
const MAX_PREVIEW = 200;
const MAX_TEXT = 2_000;

function recordValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function parseJsonRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    return recordValue(JSON.parse(raw));
  } catch {
    return {};
  }
}

function cleanPreview(value: string): string {
  return value.replace(/\s+/gu, " ").trim().slice(0, MAX_PREVIEW);
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_TEXT) : "";
}

function hashId(prefix: string, parts: readonly string[], length = 32): string {
  return `${prefix}_${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, length)}`;
}

function toTeamMember(row: TeamMemberRow): TeamMember {
  const hasRole = row.role_name !== null || row.role_template_id !== null || row.role_prompt !== null;
  return {
    id: row.id,
    instanceId: row.instance_id,
    memberInstanceId: row.member_instance_id || row.instance_id,
    leadThreadId: row.lead_thread_id,
    memberThreadId: row.member_thread_id,
    kind: row.kind,
    label: row.label,
    ...(row.role_template_id ? { roleTemplateId: row.role_template_id } : {}),
    ...(row.role_name ? { roleName: row.role_name } : {}),
    ...(hasRole ? { readOnly: row.role_read_only === 1 } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTeamPreset(row: TeamPresetRow): TeamPreset {
  let slots: TeamPresetSlot[] = [];
  try {
    const parsed = JSON.parse(row.slots_json) as unknown;
    if (Array.isArray(parsed)) slots = parsed as TeamPresetSlot[];
  } catch {
    slots = [];
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    slots,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTeamDispatch(row: TeamDispatchRow): TeamDispatch {
  return {
    id: row.id,
    instanceId: row.instance_id,
    leadThreadId: row.lead_thread_id,
    memberThreadId: row.member_thread_id,
    memberInstanceId: row.member_instance_id || row.instance_id,
    source: row.source,
    ...(row.lead_turn_id ? { leadTurnId: row.lead_turn_id } : {}),
    ...(row.member_turn_id ? { memberTurnId: row.member_turn_id } : {}),
    deliveryRequestId: row.delivery_request_id,
    promptPreview: row.prompt_preview,
    status: row.status,
    ...(row.result_summary !== null ? { resultSummary: row.result_summary } : {}),
    ...(row.error !== null ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function isTerminalDispatch(status: TeamDispatchStatus): boolean {
  return TERMINAL_DISPATCH_STATUSES.has(status);
}

function dispatchStatusForTurn(status: string): TeamDispatchStatus | undefined {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "indeterminate") return "failed";
  if (status === "cancelled") return "stopped";
  return undefined;
}

/**
 * Core transparent-team service: visible member threads of one local Lead,
 * directed task dispatches, receipt state, and Lead-only MCP tools. Every
 * write resolves host identity from persisted rows and a live local execution.
 */
export class TeamService extends Service implements TeamToolsHost {
  static inject = ["db", "rpc", "threads"] as const;
  private readonly db: DbService;
  private readonly getInstanceId: () => string;
  private readonly config?: AppConfig;
  private readonly replyInFlight = new Map<string, Promise<void>>();
  private readonly dispatchLocks = new Map<string, Promise<void>>();
  private readonly disposers: Array<() => void> = [];
  private readonly nowMs: () => number;
  private remoteTransport?: TeamRemoteTransport;
  private readonly remoteHost?: TeamRemoteHost;
  private remoteEventOff?: () => void;
  private remoteCloseOff?: () => void;
  private remoteCleanupTimer: ReturnType<typeof setInterval> | undefined;

  constructor(ctx: Context, options: TeamServiceOptions = {}) {
    super(ctx, "team");
    this.db = ctx.db as unknown as DbService;
    this.getInstanceId = options.getInstanceId ?? (() => "local");
    this.config = options.config;
    this.remoteHost = options.teamRemoteHost;
    this.nowMs = options.teamRemoteNow ?? Date.now;
    this.registerRpc();
    this.disposers.push(ctx.on("thread.event", (frame) => this.onRealtimeEvent(frame)));
    this.disposers.push(ctx.on("interaction.updated", (interaction) => this.onInteractionUpdated(interaction)));
    this.disposers.push(ctx.on("thread/work-item.settled", (event) => this.onWorkItemSettled(event)));
    this.disposers.push(ctx.on("thread/after-turn", (event) => this.onAfterTurn(event)));
    this.disposers.push(ctx.on("thread/turn.before", (event) => this.injectTeamRole(event)));
    const cleanupInterval = options.teamRemoteFlushIntervalMs ?? 5_000;
    if (cleanupInterval > 0) {
      this.remoteCleanupTimer = setInterval(() => {
        void this.processRemoteCleanup(false);
      }, cleanupInterval);
      (this.remoteCleanupTimer as unknown as { unref?: () => void }).unref?.();
    }
    ctx.effect(() => () => {
      for (const dispose of this.disposers.splice(0).reverse()) dispose();
      this.remoteEventOff?.();
      this.remoteCloseOff?.();
      if (this.remoteCleanupTimer) clearInterval(this.remoteCleanupTimer);
      this.replyInFlight.clear();
      this.dispatchLocks.clear();
    }, "team-service");
    if (options.teamRemoteTransport) this.setRemoteTransport(options.teamRemoteTransport);
    const staleTerminal = this.reconcileTerminalDispatchesSync();
    if (staleTerminal.length > 0) {
      void this.deliverTerminalReplies(staleTerminal).catch((error) => this.ctx.logger.debug(error));
    }
  }

  /** Attach/replace the A-side Relay team transport and start consuming peer events. */
  setRemoteTransport(transport: TeamRemoteTransport | undefined): void {
    if (this.remoteTransport === transport) {
      if (transport) void this.processRemoteCleanup(true);
      return;
    }
    this.remoteEventOff?.();
    this.remoteCloseOff?.();
    this.remoteEventOff = undefined;
    this.remoteCloseOff = undefined;
    this.remoteTransport = transport;
    if (transport) {
      this.remoteEventOff = transport.onEvent((event) => {
        void this.onRemoteEvent(event).catch((error) => this.ctx.logger.debug(error));
      });
      this.remoteCloseOff = transport.onLinkClosed((event) => {
        this.onRemoteLinkClosed(event);
      });
      const disconnectOff = (transport as { onDisconnect?: (listener: () => void) => () => void }).onDisconnect?.(
        () => { /* durable cleanup rows stay queued until reconnect */ },
      );
      if (disconnectOff) this.disposers.push(disconnectOff);
      void this.processRemoteCleanup(true);
    }
  }

  private teamRemoteEnabled(): boolean {
    return this.config?.teamRemote?.enabled === true;
  }

  private memberInstanceIdOf(row: Pick<TeamMemberRow, "member_instance_id" | "instance_id">): string {
    const raw = row.member_instance_id?.trim() || row.instance_id?.trim() || this.currentInstanceId();
    return this.normalizeInstance(raw) ?? this.currentInstanceId();
  }

  private isRemoteMember(row: Pick<TeamMemberRow, "member_instance_id" | "instance_id">): boolean {
    return this.memberInstanceIdOf(row) !== this.currentInstanceId();
  }

  private requireRemoteTransport(): TeamRemoteTransport {
    if (!this.teamRemoteEnabled()) {
      throw new RpcError("team-remote-disabled", "team remote is disabled on this instance");
    }
    const transport = this.remoteTransport;
    if (!transport) throw new RpcError("team-remote-unavailable", "remote team transport is unavailable");
    if (!transport.isConnected()) throw new RpcError("team-remote-unavailable", "remote team transport is offline");
    return transport;
  }

  private mapRemoteError(error: unknown, fallback = "team-remote-failed"): RpcError {
    if (error instanceof RpcError) return error;
    const code = typeof (error as { code?: unknown } | null)?.code === "string"
      ? (error as { code: string }).code : undefined;
    const message = error instanceof Error ? error.message : String(error);
    if (code === "TARGET_OFFLINE" || code === "relay-offline" || code === "team-remote-unavailable") {
      return new RpcError("team-remote-unavailable", message || "remote team instance is unavailable");
    }
    if (code === "DELIVERY_DENIED") {
      return new RpcError("team-remote-unavailable", "remote team target is unavailable");
    }
    const pass = new Set([
      "team-remote-disabled", "team-remote-unsupported", "team-remote-method-denied",
      "team-remote-payload-too-large", "team-remote-link-not-found", "team-remote-failed",
      "team-agent-unavailable", "team-invalid-label", "team-invalid-options", "team-invalid-request-id",
      "team-role-invalid", "team-role-template-not-found", "team-role-builtin-immutable",
      "team-member-conflict", "team-member-not-found", "team-member-unavailable",
      "team-member-internal", "team-member-archived", "team-member-kind-unsupported",
      "team-idempotency-conflict", "team-dispatch-invalid", "team-dispatch-failed",
      "team-workspace-unavailable",
    ]);
    if (code && pass.has(code)) return new RpcError(code, message || code);
    return new RpcError(fallback, message || fallback);
  }

  private remoteLinkId(targetInstanceId: string, leadThreadId: string): string {
    return hashId("tl", [this.currentInstanceId(), targetInstanceId, leadThreadId], 32);
  }

  private async ensureRemoteLink(transport: TeamRemoteTransport, targetInstanceId: string, leadThreadId: string): Promise<string> {
    const linkId = this.remoteLinkId(targetInstanceId, leadThreadId);
    try {
      await transport.openLink({ linkId, leadThreadId, targetInstanceId });
    } catch (error) {
      throw this.mapRemoteError(error, "team-remote-unavailable");
    }
    return linkId;
  }

  private async remoteCall<T>(input: {
    targetInstanceId: string;
    leadThreadId: string;
    method: string;
    payload: Record<string, unknown>;
  }): Promise<T> {
    const transport = this.requireRemoteTransport();
    const linkId = await this.ensureRemoteLink(transport, input.targetInstanceId, input.leadThreadId);
    try {
      return await transport.call<T>({
        linkId,
        method: input.method,
        payload: input.payload,
      });
    } catch (error) {
      throw this.mapRemoteError(error, "team-remote-failed");
    }
  }

  private async ackRemoteEvent(linkId: string | undefined, dispatchId: string, kind: string, revision: number): Promise<void> {
    if (!linkId || !this.remoteTransport || !this.remoteTransport.isConnected()) return;
    try {
      await this.remoteTransport.call({
        linkId,
        method: "ack",
        payload: { dispatchId, kind, revision },
      });
    } catch {
      // The peer's outbox retries the event; a later duplicate is idempotent.
    }
  }

  private threadsPlugin(): ThreadsPlugin {
    return this.ctx.threads as unknown as ThreadsPlugin;
  }

  private currentInstanceId(): string {
    return this.getInstanceId();
  }

  private normalizeInstance(instanceId: string | undefined): string | undefined {
    if (!instanceId) return undefined;
    return instanceId === "local" ? this.currentInstanceId() : instanceId;
  }

  private requireRequestInstance(instanceId: string): string {
    const normalized = this.normalizeInstance(instanceId);
    if (normalized !== this.currentInstanceId()) {
      throw new RpcError("team-instance-mismatch", "team operations are local to this instance");
    }
    return this.currentInstanceId();
  }

  private threadRow(db: DbSession, threadId: string): ThreadRow | undefined {
    return db.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]);
  }

  private requireLeadRow(db: DbSession, instanceId: string, leadThreadId: string): ThreadRow {
    const lead = this.threadRow(db, leadThreadId);
    if (!lead) throw new RpcError("team-lead-unavailable", "lead thread not found");
    const policyInstance = this.normalizeInstance(parseJsonRecord(lead.policy_json).instanceId as string | undefined)
      ?? this.currentInstanceId();
    if (policyInstance !== instanceId) {
      throw new RpcError("team-instance-mismatch", "lead thread belongs to another instance");
    }
    if (lead.usage === TEAM_INTERNAL_USAGE) {
      throw new RpcError("team-lead-unavailable", "hidden internal threads cannot lead a team");
    }
    if (lead.archived === 1 || parseJsonRecord(lead.policy_json).status === "deleting") {
      throw new RpcError("team-lead-unavailable", "lead thread is archived or deleting");
    }
    this.assertLocalThread(db, lead);
    return lead;
  }

  private assertLocalThread(db: DbSession, row: ThreadRow): void {
    const instanceId = this.currentInstanceId();
    const policy = parseJsonRecord(row.policy_json);
    const switchTarget = parseJsonRecord(row.switch_target_json);
    for (const value of [row.execution_instance_id, switchTarget.executionInstanceId]) {
      if (typeof value === "string" && value.length > 0 && this.normalizeInstance(value) !== instanceId) {
        throw new RpcError("team-remote-unsupported", "team execution is limited to this local instance");
      }
    }
    if (typeof policy.executionInstanceId === "string" && policy.executionInstanceId.length > 0
      && this.normalizeInstance(policy.executionInstanceId) !== instanceId) {
      throw new RpcError("team-remote-unsupported", "team execution is limited to this local instance");
    }
    const workspace = db.get<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", [row.workspace_id]);
    if (workspace?.execution_instance_id && this.normalizeInstance(workspace.execution_instance_id) !== instanceId) {
      throw new RpcError("team-remote-unsupported", "team workspace is remote");
    }
  }

  private assertMemberThreadUsable(db: DbSession, row: ThreadRow): void {
    if (row.usage === TEAM_INTERNAL_USAGE) {
      throw new RpcError("team-member-internal", "internal team threads cannot become members");
    }
    if (row.kind !== "session" && row.kind !== "direct") {
      throw new RpcError("team-member-kind-unsupported", "only session and direct threads can join a team");
    }
    if (row.archived === 1) {
      throw new RpcError("team-member-archived", "member thread is archived");
    }
    if (parseJsonRecord(row.policy_json).status === "deleting") {
      throw new RpcError("team-member-unavailable", "member thread is deleting");
    }
    this.assertLocalThread(db, row);
  }

  private resolveWorkingMember(db: DbSession, threadId: string): WorkingMember | undefined {
    const rows = db.all<{ id: string; profile_id: string; role: string; name: string; agent: string; removal_phase: string }>(
      `SELECT m.id, m.profile_id, m.role, p.name, p.agent, p.removal_phase
       FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? AND m.enabled = 1
       ORDER BY CASE m.role WHEN 'lead' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, m.id`,
      [threadId],
    );
    for (const row of rows) {
      if (row.role !== "lead" && row.role !== "member") continue;
      if (REMOVAL_BARRIERS.has(row.removal_phase)) continue;
      if (!row.agent || row.agent.trim().length === 0) continue;
      return { memberId: row.id, profileId: row.profile_id, role: row.role, agent: row.agent, name: row.name };
    }
    return undefined;
  }

  private leadProfileAgent(db: DbSession, leadThreadId: string): string | undefined {
    const row = db.get<{ agent: string }>(
      `SELECT p.agent FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? AND m.enabled = 1 AND m.role = 'lead'
       ORDER BY m.id LIMIT 1`,
      [leadThreadId],
    );
    return row?.agent?.trim() || undefined;
  }

  private configuredAgent(agent: string): { driver: string; model?: string } | undefined {
    const trimmed = agent.trim();
    if (!trimmed) return undefined;
    if (this.config) {
      const configured = this.config.agents?.[trimmed];
      if (configured) {
        return { driver: configured.driver, ...(configured.model ? { model: configured.model } : {}) };
      }
      const byDriver = Object.values(this.config.agents ?? {}).find((entry) => entry.driver === trimmed);
      if (byDriver) return { driver: byDriver.driver, ...(byDriver.model ? { model: byDriver.model } : {}) };
      return undefined;
    }
    const template = getAgentTemplate(trimmed);
    return template ? { driver: template.driver } : undefined;
  }

  private defaultAgent(db: DbSession, lead: ThreadRow): { agent: string; driver: string; model?: string } {
    const candidates = [
      this.leadProfileAgent(db, lead.id),
      lead.execution_driver ?? undefined,
      (parseJsonRecord(lead.switch_target_json).agent as string | undefined),
      ...(this.config ? Object.keys(this.config.agents ?? {}) : []),
    ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (!this.config) {
      const agent = candidates[0] ?? "codex";
      const configured = this.configuredAgent(agent);
      return { agent, driver: configured?.driver ?? getAgentTemplate(agent)?.driver ?? agent, ...(configured?.model ? { model: configured.model } : {}) };
    }
    for (const candidate of candidates) {
      const configured = this.configuredAgent(candidate);
      if (configured) return { agent: candidate, ...configured };
    }
    throw new RpcError("team-no-agent-available", "no available agent is configured for a new worker");
  }

  private rpcThreadWithDb(db: DbSession, thread: Thread, profileId?: string) {
    const base = toRpcThread(thread, profileId ?? firstProfileId(db, thread.id));
    return { ...base, hasConversation: threadHasConversation(db, thread.id) };
  }

  private rpcThread(thread: Thread, profileId?: string) {
    return this.withDb((db) => this.rpcThreadWithDb(db, thread, profileId));
  }

  private withDb<T>(fn: (db: DbSession) => T, mode: "deferred" | "immediate" = "deferred"): T {
    return this.db.transaction(fn, mode);
  }

  private memberRows(db: DbSession, leadThreadId: string): TeamMemberRow[] {
    return db.all<TeamMemberRow>(
      "SELECT * FROM team_members WHERE lead_thread_id = ? ORDER BY created_at ASC, id ASC LIMIT 200",
      [leadThreadId],
    );
  }

  private dispatchRows(db: DbSession, leadThreadId: string, limit = 200): TeamDispatchRow[] {
    const rows = db.all<TeamDispatchRow>(
      `SELECT * FROM team_dispatches WHERE lead_thread_id = ?
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      [leadThreadId, Math.min(200, Math.max(1, limit))],
    );
    return rows.reverse();
  }

  private memberRow(db: DbSession, leadThreadId: string, memberThreadId: string): TeamMemberRow | undefined {
    return db.get<TeamMemberRow>(
      "SELECT * FROM team_members WHERE lead_thread_id = ? AND member_thread_id = ?",
      [leadThreadId, memberThreadId],
    );
  }

  private dispatchRow(db: DbSession, id: string): TeamDispatchRow | undefined {
    return db.get<TeamDispatchRow>("SELECT * FROM team_dispatches WHERE id = ?", [id]);
  }

  private registerRpc(): void {
    const register = <K extends CoreRpcName>(name: K, handler: (input: CoreRpcInput<K>) => CoreRpcOutput<K> | Promise<CoreRpcOutput<K>>): void => {
      this.disposers.push(this.ctx.rpc.register(CORE_RPCS[name] as never, handler as never));
    };
    register("team.members.list", (input) => this.listMembersRpc(input));
    register("team.members.create", (input) => this.createWorkerRpc(input));
    register("team.members.attach", (input) => this.attachPartnerRpc(input));
    register("team.members.detach", (input) => this.detachMemberRpc(input));
    register("team.members.dispatch", (input) => this.dispatchRpc(input));
    register("team.dispatches.list", (input) => this.listDispatchesRpc(input));
    register("team.templates.list", (input) => this.listTemplatesRpc(input));
    register("team.templates.mutate", (input) => this.mutateTemplateRpc(input));
    register("team.templates.remove", (input) => this.removeTemplateRpc(input));
  }

  private injectTeamRole(event: ThreadTurnBeforeEvent): void {
    try {
      const role = this.withDb((db) => resolveRoleSnapshotForThread(db, event.threadId));
      if (!role || !role.prompt.trim()) return;
      const original = event.input.text;
      if (typeof original !== "string") return;
      const header = `[TEAM ROLE — ${role.name}${role.readOnly ? " (read-only)" : ""}]\n`;
      const footer = `\n[END TEAM ROLE]\n\n`;
      const budget = MAX_HOOK_INPUT_CHARS - original.length - header.length - footer.length;
      if (budget <= 0) {
        event.annotations.teamRoleSkipped = true;
        return;
      }
      event.input.text = `${header}${role.prompt.slice(0, budget)}${footer}${original}`;
      event.annotations.teamRoleInjected = true;
      event.annotations.teamRole = {
        ...(role.templateId ? { templateId: role.templateId } : {}),
        name: role.name,
        readOnly: role.readOnly,
      };
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private async listMembersRpc(input: CoreRpcInput<"team.members.list">): Promise<CoreRpcOutput<"team.members.list">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    this.withDb((db) => this.requireLeadRow(db, instanceId, input.leadThreadId));
    await this.sweepTerminalDispatches({ leadThreadId: input.leadThreadId });
    return this.withDb((db) => {
      this.requireLeadRow(db, instanceId, input.leadThreadId);
      return {
        members: this.memberRows(db, input.leadThreadId).map(toTeamMember),
        dispatches: this.dispatchRows(db, input.leadThreadId).map(toTeamDispatch),
      };
    });
  }

  private roleInput(input: {
    roleTemplateId?: string;
    roleName?: string;
    rolePrompt?: string;
    readOnly?: boolean;
  }): TeamRoleResolutionInput {
    return {
      ...(input.roleTemplateId !== undefined ? { roleTemplateId: input.roleTemplateId } : {}),
      ...(input.roleName !== undefined ? { roleName: input.roleName } : {}),
      ...(input.rolePrompt !== undefined ? { rolePrompt: input.rolePrompt } : {}),
      ...(input.readOnly !== undefined ? { readOnly: input.readOnly } : {}),
    };
  }

  private createWorkerRpc(input: CoreRpcInput<"team.members.create">): Promise<CoreRpcOutput<"team.members.create">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    return this.createWorker(instanceId, input.leadThreadId, {
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.agent !== undefined ? { agent: input.agent } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
      ...this.roleInput(input),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
      ...(input.memberInstanceId !== undefined ? { memberInstanceId: input.memberInstanceId } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    });
  }

  private async createWorker(
    instanceId: string,
    leadThreadId: string,
    input: {
      label?: string;
      agent?: string;
      model?: string;
      effort?: string;
      roleTemplateId?: string;
      roleName?: string;
      rolePrompt?: string;
      readOnly?: boolean;
      requestId?: string;
      memberInstanceId?: string;
      workspaceId?: string;
    },
  ): Promise<CoreRpcOutput<"team.members.create">> {
    const requestId = input.requestId?.trim();
    if (input.requestId !== undefined && !requestId) {
      throw new RpcError("team-invalid-request-id", "requestId must not be blank");
    }
    const targetInstanceId = input.memberInstanceId !== undefined
      ? this.normalizeInstance(input.memberInstanceId)
      : this.currentInstanceId();
    if (!targetInstanceId) {
      throw new RpcError("team-invalid-options", "memberInstanceId must not be blank");
    }
    const remote = targetInstanceId !== this.currentInstanceId();
    if (!remote && input.workspaceId !== undefined) {
      throw new RpcError("team-invalid-options", "workspaceId is only allowed for a remote memberInstanceId");
    }
    if (requestId) {
      const replay = this.withDb((db) => {
        this.requireLeadRow(db, instanceId, leadThreadId);
        const existing = db.get<TeamMemberRow>(
          "SELECT * FROM team_members WHERE lead_thread_id = ? AND request_id = ?",
          [leadThreadId, requestId],
        );
        if (!existing) return undefined;
        if (this.isRemoteMember(existing) !== remote) {
          throw new RpcError("team-idempotency-conflict", "requestId was already used for a different member instance");
        }
        if (remote) {
          if (this.memberInstanceIdOf(existing) !== targetInstanceId) {
            throw new RpcError("team-idempotency-conflict", "requestId was already used for a different member instance");
          }
          return { local: false as const, member: toTeamMember(existing), memberThreadId: existing.member_thread_id };
        }
        const threadRow = this.threadRow(db, existing.member_thread_id);
        if (!threadRow) throw new RpcError("team-member-unavailable", "idempotent worker thread is unavailable");
        return {
          local: true as const,
          result: {
            member: toTeamMember(existing),
            thread: this.rpcThreadWithDb(db, toThread(threadRow)),
          },
        };
      });
      if (replay) {
        if (replay.local) return replay.result;
        const thread = await this.fetchRemoteThread(targetInstanceId, leadThreadId, replay.memberThreadId);
        return { member: replay.member, thread };
      }
    }
    if (remote) return this.createRemoteWorker(instanceId, leadThreadId, targetInstanceId, input);
    const lead = this.withDb((db) => {
      const row = this.requireLeadRow(db, instanceId, leadThreadId);
      const trimmedLabel = input.label?.trim();
      if (input.label !== undefined && !trimmedLabel) {
        throw new RpcError("team-invalid-label", "member label must not be blank");
      }
      const label = trimmedLabel || `Worker ${db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM team_members WHERE lead_thread_id = ? AND kind = 'worker'",
        [leadThreadId],
      )?.count as number + 1}`;
      if (label.length > 500) throw new RpcError("team-invalid-label", "member label is too long");
      const role = resolveRoleSnapshot(db, this.roleInput(input));
      const requestedAgent = input.agent ?? role?.defaultAgent;
      const requestedModel = input.model ?? role?.defaultModel;
      const requestedEffort = input.effort ?? role?.defaultEffort;
      let selected: { agent: string; driver: string; model?: string };
      if (requestedAgent !== undefined) {
        const configured = this.configuredAgent(requestedAgent);
        if (!configured) throw new RpcError("team-agent-unavailable", `agent is not available: ${requestedAgent}`);
        selected = { agent: requestedAgent.trim(), ...configured };
      } else {
        selected = this.defaultAgent(db, row);
      }
      const model = requestedModel?.trim();
      const effort = requestedEffort?.trim();
      if (requestedModel !== undefined && !model) throw new RpcError("team-invalid-options", "model must not be blank");
      if (requestedEffort !== undefined && !effort) throw new RpcError("team-invalid-options", "effort must not be blank");
      return {
        row,
        label,
        agent: selected.agent,
        driver: selected.driver,
        model: model ?? selected.model,
        effort,
        role,
        requestId: requestId ?? null,
      };
    });
    const target = {
      agent: lead.agent,
      ...(lead.model ? { model: lead.model } : {}),
      ...(lead.effort ? { effort: lead.effort } : {}),
    };
    let bundle: ReturnType<ThreadsPlugin["core"]["createBundle"]>;
    try {
      bundle = this.threadsPlugin().core.createBundle({
        ownerInstanceId: instanceId,
        thread: {
          kind: "session",
          title: lead.label,
          policy: { switch: target },
        },
        workspace: { id: lead.row.workspace_id },
        members: [{
          profile: {
            ensure: {
              name: lead.label,
              agent: lead.agent,
              driver: lead.driver,
              ...(lead.model ? { model: lead.model } : {}),
              ...(lead.effort ? { effort: lead.effort } : {}),
            },
          },
          role: "lead",
        }],
      });
    } catch (error) {
      if (error instanceof RpcError && error.code === "dedicated-workspace-restricted") {
        throw new RpcError("team-workspace-unavailable", "lead workspace cannot host a new worker");
      }
      throw error;
    }
    const profileId = bundle.members[0]?.profileId;
    let member: TeamMember;
    try {
      member = this.withDb((db) => {
        const timestamp = now();
        const memberId = newId("tm");
        const role = lead.role;
        db.run(
          `INSERT INTO team_members(
             id, instance_id, lead_thread_id, member_thread_id, member_instance_id, kind, label,
             role_template_id, role_name, role_prompt, role_read_only, request_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'worker', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            memberId, instanceId, leadThreadId, bundle.thread.id, this.currentInstanceId(), lead.label,
            role?.templateId ?? null, role?.name ?? null, role?.prompt ?? null, role ? (role.readOnly ? 1 : 0) : 0,
            lead.requestId, timestamp, timestamp,
          ],
        );
        const row = db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [memberId])!;
        return toTeamMember(row);
      }, "immediate");
    } catch (insertError) {
      // The bundle committed before team_members was inserted. Remove the
      // just-created thread (cascading its member/event) and profile so a
      // failed create never leaves an orphan conversation behind. If a racing
      // request with the same requestId won the unique index, replay its row.
      const replay = this.withDb((db) => {
        db.run("DELETE FROM threads WHERE id = ?", [bundle.thread.id]);
        if (profileId) {
          db.run(
            "DELETE FROM profiles WHERE id = ? AND NOT EXISTS (SELECT 1 FROM members WHERE profile_id = ?)",
            [profileId, profileId],
          );
        }
        if (!requestId) return undefined;
        const existing = db.get<TeamMemberRow>(
          "SELECT * FROM team_members WHERE lead_thread_id = ? AND request_id = ?",
          [leadThreadId, requestId],
        );
        if (!existing) return undefined;
        const threadRow = this.threadRow(db, existing.member_thread_id);
        if (!threadRow) return undefined;
        return {
          member: toTeamMember(existing),
          thread: this.rpcThreadWithDb(db, toThread(threadRow)),
        };
      }, "immediate");
      if (replay) return replay;
      throw insertError;
    }
    const instance = this.normalizeInstance(
      typeof bundle.thread.policy.instanceId === "string" ? bundle.thread.policy.instanceId : this.currentInstanceId(),
    ) ?? this.currentInstanceId();
    emitThreadEvent(this.ctx, instance, toRpcEvent(bundle.event));
    this.emitTeamEvent(leadThreadId, "team.member.added", { member });
    return { member, thread: this.rpcThread(bundle.thread, profileId) };
  }

  private async fetchRemoteThread(
    targetInstanceId: string,
    leadThreadId: string,
    memberThreadId: string,
  ): Promise<CoreRpcOutput<"team.members.create">["thread"]> {
    const result = await this.remoteCall<{ thread?: unknown }>({
      targetInstanceId,
      leadThreadId,
      method: "member.read",
      payload: { leadThreadId, memberThreadId, afterSeq: 0, limit: 1 },
    });
    if (!result || typeof result !== "object" || !result.thread || typeof result.thread !== "object") {
      throw new RpcError("team-member-unavailable", "remote member thread is unavailable");
    }
    return result.thread as CoreRpcOutput<"team.members.create">["thread"];
  }

  private async createRemoteWorker(
    instanceId: string,
    leadThreadId: string,
    targetInstanceId: string,
    input: {
      label?: string;
      agent?: string;
      model?: string;
      effort?: string;
      roleTemplateId?: string;
      roleName?: string;
      rolePrompt?: string;
      readOnly?: boolean;
      requestId?: string;
      workspaceId?: string;
    },
  ): Promise<CoreRpcOutput<"team.members.create">> {
    const prepared = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, leadThreadId);
      const trimmedLabel = input.label?.trim();
      if (input.label !== undefined && !trimmedLabel) {
        throw new RpcError("team-invalid-label", "member label must not be blank");
      }
      const label = trimmedLabel || `Worker ${db.get<{ count: number }>(
        "SELECT COUNT(*) AS count FROM team_members WHERE lead_thread_id = ? AND kind = 'worker'",
        [leadThreadId],
      )?.count as number + 1}`;
      if (label.length > 500) throw new RpcError("team-invalid-label", "member label is too long");
      const role = resolveRoleSnapshot(db, this.roleInput(input));
      const requestedAgent = input.agent ?? role?.defaultAgent;
      const requestedModel = input.model ?? role?.defaultModel;
      const requestedEffort = input.effort ?? role?.defaultEffort;
      const model = requestedModel?.trim();
      const effort = requestedEffort?.trim();
      if (requestedModel !== undefined && !model) throw new RpcError("team-invalid-options", "model must not be blank");
      if (requestedEffort !== undefined && !effort) throw new RpcError("team-invalid-options", "effort must not be blank");
      const workspaceId = input.workspaceId?.trim();
      if (input.workspaceId !== undefined && !workspaceId) {
        throw new RpcError("team-invalid-options", "workspaceId must not be blank");
      }
      return { label, role, agent: requestedAgent?.trim(), model, effort, workspaceId };
    });
    const payload: Record<string, unknown> = {
      leadThreadId,
      label: prepared.label,
      ...(prepared.agent ? { agent: prepared.agent } : {}),
      ...(prepared.model ? { model: prepared.model } : {}),
      ...(prepared.effort ? { effort: prepared.effort } : {}),
      ...(prepared.workspaceId ? { workspaceId: prepared.workspaceId } : {}),
      ...(input.requestId?.trim() ? { requestId: input.requestId.trim() } : {}),
    };
    if (prepared.role) {
      payload.roleName = prepared.role.name;
      payload.rolePrompt = prepared.role.prompt;
      payload.readOnly = prepared.role.readOnly;
      if (prepared.role.templateId) payload.roleTemplateId = prepared.role.templateId;
    }
    const result = await this.remoteCall<{
      memberThreadId?: unknown;
      label?: unknown;
      thread?: unknown;
    }>({
      targetInstanceId,
      leadThreadId,
      method: "member.create",
      payload,
    });
    if (!result || typeof result !== "object"
      || typeof result.memberThreadId !== "string" || !result.memberThreadId.trim()
      || !result.thread || typeof result.thread !== "object") {
      throw new RpcError("team-remote-failed", "remote member.create returned an invalid response");
    }
    const memberThreadId = result.memberThreadId.trim();
    const label = typeof result.label === "string" && result.label.trim()
      ? result.label.trim().slice(0, 500) : prepared.label;
    const requestId = input.requestId?.trim() ?? null;
    const memberId = newId("tm");
    const timestamp = now();
    let row: TeamMemberRow;
    try {
      row = this.withDb((db) => {
        db.run(
          `INSERT INTO team_members(
             id, instance_id, lead_thread_id, member_thread_id, member_instance_id, kind, label,
             role_template_id, role_name, role_prompt, role_read_only, request_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'worker', ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            memberId, instanceId, leadThreadId, memberThreadId, targetInstanceId, label,
            prepared.role?.templateId ?? null, prepared.role?.name ?? null, prepared.role?.prompt ?? null,
            prepared.role ? (prepared.role.readOnly ? 1 : 0) : 0, requestId, timestamp, timestamp,
          ],
        );
        return db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [memberId])!;
      }, "immediate");
    } catch (insertError) {
      const replay = this.withDb((db) => {
        if (!requestId) return undefined;
        const existing = db.get<TeamMemberRow>(
          "SELECT * FROM team_members WHERE lead_thread_id = ? AND request_id = ?",
          [leadThreadId, requestId],
        );
        if (!existing) return undefined;
        if (!this.isRemoteMember(existing) || this.memberInstanceIdOf(existing) !== targetInstanceId) {
          throw new RpcError("team-idempotency-conflict", "requestId was already used for a different member instance");
        }
        return existing;
      }, "immediate");
      if (!replay) throw insertError;
      row = replay;
    }
    const member = toTeamMember(row);
    this.emitTeamEvent(leadThreadId, "team.member.added", { member });
    return { member, thread: result.thread as CoreRpcOutput<"team.members.create">["thread"] };
  }

  private async attachPartnerRpc(input: CoreRpcInput<"team.members.attach">): Promise<CoreRpcOutput<"team.members.attach">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    if (input.memberThreadId === input.leadThreadId) {
      throw new RpcError("team-self-attach", "the lead thread cannot join itself as a member");
    }
    const trimmedLabel = input.label?.trim();
    if (input.label !== undefined && !trimmedLabel) {
      throw new RpcError("team-invalid-label", "member label must not be blank");
    }
    if (trimmedLabel && trimmedLabel.length > 500) {
      throw new RpcError("team-invalid-label", "member label is too long");
    }
    const roleProvided = input.roleTemplateId !== undefined || input.roleName !== undefined
      || input.rolePrompt !== undefined || input.readOnly !== undefined;
    const targetInstanceId = input.memberInstanceId !== undefined
      ? this.normalizeInstance(input.memberInstanceId)
      : this.currentInstanceId();
    if (targetInstanceId && targetInstanceId !== this.currentInstanceId()) {
      return await this.attachRemotePartner(instanceId, input.leadThreadId, targetInstanceId, input);
    }
    const result = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, input.leadThreadId);
      const remoteLink = db.get<{ id: string }>(
        "SELECT id FROM team_remote_links WHERE member_thread_id = ? LIMIT 1",
        [input.memberThreadId],
      );
      if (remoteLink) {
        throw new RpcError("team-member-conflict", "member thread already belongs to a remote team");
      }
      const existing = db.get<TeamMemberRow>(
        "SELECT * FROM team_members WHERE member_instance_id = ? AND member_thread_id = ?",
        [this.currentInstanceId(), input.memberThreadId],
      );
      if (existing) {
        if (existing.lead_thread_id !== input.leadThreadId) {
          throw new RpcError("team-member-conflict", "member thread already belongs to another lead");
        }
        const nextLabel = trimmedLabel ?? existing.label;
        const snapshot = roleProvided ? resolveRoleSnapshot(db, this.roleInput(input)) : undefined;
        const nextTemplateId = snapshot !== undefined ? snapshot?.templateId ?? null : existing.role_template_id;
        const nextName = snapshot !== undefined ? snapshot?.name ?? null : existing.role_name;
        const nextPrompt = snapshot !== undefined ? snapshot?.prompt ?? null : existing.role_prompt;
        const nextReadOnly = snapshot !== undefined ? (snapshot?.readOnly ? 1 : 0) : existing.role_read_only;
        const changed = nextLabel !== existing.label || nextTemplateId !== existing.role_template_id
          || nextName !== existing.role_name || nextPrompt !== existing.role_prompt
          || nextReadOnly !== existing.role_read_only;
        if (changed) {
          db.run(
            `UPDATE team_members
             SET label = ?, role_template_id = ?, role_name = ?, role_prompt = ?, role_read_only = ?, updated_at = ?
             WHERE id = ?`,
            [nextLabel, nextTemplateId, nextName, nextPrompt, nextReadOnly, now(), existing.id],
          );
        }
        const member = changed
          ? toTeamMember(db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [existing.id])!)
          : toTeamMember(existing);
        return { member, alreadyMember: true, updated: changed };
      }
      const row = this.threadRow(db, input.memberThreadId);
      if (!row) throw new RpcError("team-member-not-found", "member thread not found");
      const policyInstance = this.normalizeInstance(parseJsonRecord(row.policy_json).instanceId as string | undefined)
        ?? this.currentInstanceId();
      if (policyInstance !== instanceId) {
        throw new RpcError("team-instance-mismatch", "member thread belongs to another instance");
      }
      this.assertMemberThreadUsable(db, row);
      if (!this.resolveWorkingMember(db, row.id)) {
        throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
      }
      const role = resolveRoleSnapshot(db, this.roleInput(input));
      const title = row.title.trim();
      const label = (trimmedLabel || (title || "Partner")).slice(0, 500);
      const timestamp = now();
      const memberId = newId("tm");
      db.run(
        `INSERT INTO team_members(
           id, instance_id, lead_thread_id, member_thread_id, member_instance_id, kind, label,
           role_template_id, role_name, role_prompt, role_read_only, request_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'partner', ?, ?, ?, ?, ?, NULL, ?, ?)`,
        [
          memberId, instanceId, input.leadThreadId, input.memberThreadId, this.currentInstanceId(), label,
          role?.templateId ?? null, role?.name ?? null, role?.prompt ?? null, role ? (role.readOnly ? 1 : 0) : 0,
          timestamp, timestamp,
        ],
      );
      const member = toTeamMember(db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [memberId])!);
      return { member, alreadyMember: false };
    }, "immediate");
    if (!result.alreadyMember) this.emitTeamEvent(input.leadThreadId, "team.member.added", { member: result.member });
    else if (result.updated) this.emitTeamEvent(input.leadThreadId, "team.member.updated", { member: result.member });
    return { member: result.member, alreadyMember: result.alreadyMember };
  }

  private async attachRemotePartner(
    instanceId: string,
    leadThreadId: string,
    targetInstanceId: string,
    input: CoreRpcInput<"team.members.attach">,
  ): Promise<CoreRpcOutput<"team.members.attach">> {
    const trimmedLabel = input.label?.trim();
    if (input.label !== undefined && !trimmedLabel) {
      throw new RpcError("team-invalid-label", "member label must not be blank");
    }
    if (trimmedLabel && trimmedLabel.length > 500) {
      throw new RpcError("team-invalid-label", "member label is too long");
    }
    const roleProvided = input.roleTemplateId !== undefined || input.roleName !== undefined
      || input.rolePrompt !== undefined || input.readOnly !== undefined;
    const prepared = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, leadThreadId);
      const existing = db.get<TeamMemberRow>(
        "SELECT * FROM team_members WHERE lead_thread_id = ? AND member_thread_id = ?",
        [leadThreadId, input.memberThreadId],
      );
      if (existing && (!this.isRemoteMember(existing) || this.memberInstanceIdOf(existing) !== targetInstanceId)) {
        throw new RpcError("team-member-conflict", "member thread already belongs to another instance in this team");
      }
      const conflict = db.get<TeamMemberRow>(
        "SELECT * FROM team_members WHERE member_instance_id = ? AND member_thread_id = ?",
        [targetInstanceId, input.memberThreadId],
      );
      if (conflict && conflict.lead_thread_id !== leadThreadId) {
        throw new RpcError("team-member-conflict", "member thread already belongs to another lead");
      }
      const role = roleProvided ? resolveRoleSnapshot(db, this.roleInput(input)) : undefined;
      return { existing, role };
    });
    const payload: Record<string, unknown> = {
      leadThreadId,
      memberThreadId: input.memberThreadId,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
    };
    if (prepared.role) {
      payload.roleName = prepared.role.name;
      payload.rolePrompt = prepared.role.prompt;
      payload.readOnly = prepared.role.readOnly;
      if (prepared.role.templateId) payload.roleTemplateId = prepared.role.templateId;
    }
    const result = await this.remoteCall<{
      alreadyMember?: unknown;
      updated?: unknown;
      label?: unknown;
    }>({
      targetInstanceId,
      leadThreadId,
      method: "member.attach",
      payload,
    });
    if (!result || typeof result !== "object") {
      throw new RpcError("team-remote-failed", "remote member.attach returned an invalid response");
    }
    const remoteAlready = result.alreadyMember === true;
    const remoteLabel = typeof result.label === "string" && result.label.trim()
      ? result.label.trim().slice(0, 500) : trimmedLabel || "Partner";
    const updated = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, leadThreadId);
      const existing = db.get<TeamMemberRow>(
        "SELECT * FROM team_members WHERE lead_thread_id = ? AND member_thread_id = ?",
        [leadThreadId, input.memberThreadId],
      );
      if (existing) {
        if (!this.isRemoteMember(existing) || this.memberInstanceIdOf(existing) !== targetInstanceId) {
          throw new RpcError("team-member-conflict", "member thread already belongs to another instance in this team");
        }
        const nextLabel = trimmedLabel ?? existing.label;
        const snapshot = roleProvided ? prepared.role : undefined;
        const nextTemplateId = snapshot !== undefined ? snapshot?.templateId ?? null : existing.role_template_id;
        const nextName = snapshot !== undefined ? snapshot?.name ?? null : existing.role_name;
        const nextPrompt = snapshot !== undefined ? snapshot?.prompt ?? null : existing.role_prompt;
        const nextReadOnly = snapshot !== undefined ? (snapshot?.readOnly ? 1 : 0) : existing.role_read_only;
        const changed = nextLabel !== existing.label || nextTemplateId !== existing.role_template_id
          || nextName !== existing.role_name || nextPrompt !== existing.role_prompt
          || nextReadOnly !== existing.role_read_only;
        if (changed) {
          db.run(
            `UPDATE team_members
             SET label = ?, role_template_id = ?, role_name = ?, role_prompt = ?, role_read_only = ?, updated_at = ?
             WHERE id = ?`,
            [nextLabel, nextTemplateId, nextName, nextPrompt, nextReadOnly, now(), existing.id],
          );
        }
        const current = changed
          ? db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [existing.id])!
          : existing;
        return { member: toTeamMember(current), alreadyMember: true, updated: changed };
      }
      const timestamp = now();
      const memberId = newId("tm");
      db.run(
        `INSERT INTO team_members(
           id, instance_id, lead_thread_id, member_thread_id, member_instance_id, kind, label,
           role_template_id, role_name, role_prompt, role_read_only, request_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'partner', ?, ?, ?, ?, ?, NULL, ?, ?)`,
        [
          memberId, instanceId, leadThreadId, input.memberThreadId, targetInstanceId, remoteLabel,
          prepared.role?.templateId ?? null, prepared.role?.name ?? null, prepared.role?.prompt ?? null,
          prepared.role ? (prepared.role.readOnly ? 1 : 0) : 0, timestamp, timestamp,
        ],
      );
      return {
        member: toTeamMember(db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [memberId])!),
        alreadyMember: remoteAlready,
        updated: false,
      };
    }, "immediate");
    if (!updated.alreadyMember) this.emitTeamEvent(leadThreadId, "team.member.added", { member: updated.member });
    else if (updated.updated) this.emitTeamEvent(leadThreadId, "team.member.updated", { member: updated.member });
    return { member: updated.member, alreadyMember: updated.alreadyMember };
  }

  private async detachMemberRpc(input: CoreRpcInput<"team.members.detach">): Promise<CoreRpcOutput<"team.members.detach">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    const existing = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, input.leadThreadId);
      return this.memberRow(db, input.leadThreadId, input.memberThreadId);
    });
    if (!existing) return { detached: false };
    if (this.isRemoteMember(existing)) {
      return await this.detachRemoteMember(input, existing);
    }
    let stoppedTurnId: string | undefined;
    if (input.stopActiveTurn) {
      stoppedTurnId = await this.cancelMemberTeamTurns(input.leadThreadId, input.memberThreadId);
    }
    const removed = this.withDb((db) => {
      const row = this.memberRow(db, input.leadThreadId, input.memberThreadId);
      if (!row) return undefined;
      db.run("DELETE FROM team_members WHERE id = ?", [row.id]);
      return toTeamMember(row);
    }, "immediate");
    if (!removed) return { detached: false };
    this.emitTeamEvent(input.leadThreadId, "team.member.removed", {
      memberId: removed.id,
      memberThreadId: removed.memberThreadId,
      member: removed,
    });
    return { detached: true, ...(stoppedTurnId ? { stoppedTurnId } : {}) };
  }

  private async detachRemoteMember(
    input: CoreRpcInput<"team.members.detach">,
    existing: TeamMemberRow,
  ): Promise<CoreRpcOutput<"team.members.detach">> {
    const targetInstanceId = this.memberInstanceIdOf(existing);
    const result = await this.remoteCall<{ detached?: unknown; stoppedTurnId?: unknown }>({
      targetInstanceId,
      leadThreadId: input.leadThreadId,
      method: "member.detach",
      payload: {
        leadThreadId: input.leadThreadId,
        memberThreadId: input.memberThreadId,
        ...(input.stopActiveTurn ? { stopActiveTurn: true } : {}),
      },
    });
    const removed = this.withDb((db) => {
      const row = this.memberRow(db, input.leadThreadId, input.memberThreadId);
      if (!row || !this.isRemoteMember(row)) return undefined;
      db.run("DELETE FROM team_members WHERE id = ?", [row.id]);
      return toTeamMember(row);
    }, "immediate");
    if (!removed) return { detached: false };
    this.emitTeamEvent(input.leadThreadId, "team.member.removed", {
      memberId: removed.id,
      memberThreadId: removed.memberThreadId,
      member: removed,
    });
    const stopped = result && typeof result === "object" && typeof result.stoppedTurnId === "string"
      ? result.stoppedTurnId : undefined;
    return { detached: true, ...(stopped ? { stoppedTurnId: stopped } : {}) };
  }

  private async cancelMemberTeamTurns(leadThreadId: string, memberThreadId: string): Promise<string | undefined> {
    const snapshot = this.withDb((db) => ({
      turns: db.all<{ id: string; status: string }>(
        `SELECT id, status FROM turns
         WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'waiting-human' THEN 1 WHEN 'routing' THEN 2 ELSE 3 END,
                  created_at ASC, id ASC`,
        [memberThreadId],
      ),
      dispatches: db.all<TeamDispatchRow>(
        `SELECT * FROM team_dispatches
         WHERE lead_thread_id = ? AND member_thread_id = ?
           AND status NOT IN ('completed', 'failed', 'stopped')`,
        [leadThreadId, memberThreadId],
      ),
    }));
    if (snapshot.turns.length === 0 && snapshot.dispatches.length === 0) return undefined;
    const dispatchByTurn = new Map<string, TeamDispatchRow>();
    for (const row of snapshot.dispatches) {
      if (row.member_turn_id) dispatchByTurn.set(row.member_turn_id, row);
    }
    const threads = this.threadsPlugin();
    const handledTurns = new Set<string>();
    let stoppedTurnId: string | undefined;
    for (const turn of snapshot.turns) {
      handledTurns.add(turn.id);
      if (threads.scheduler) {
        await threads.scheduler.cancel(turn.id);
      } else {
        threads.core.cancel(turn.id, "detached from team");
      }
      stoppedTurnId ??= turn.id;
      const dispatch = dispatchByTurn.get(turn.id);
      if (dispatch) await this.handleTerminalDispatch(dispatch.id, "stopped", {});
    }
    for (const dispatch of snapshot.dispatches) {
      if (dispatch.member_turn_id && handledTurns.has(dispatch.member_turn_id)) continue;
      await this.handleTerminalDispatch(dispatch.id, "stopped", {});
      if (!stoppedTurnId && dispatch.member_turn_id) stoppedTurnId = dispatch.member_turn_id;
    }
    return stoppedTurnId;
  }

  /** Serialize dispatch RPCs that share one requestId so the Lead bubble and
   *  member receipts are created from a single order of events. */
  private async runDispatchLock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.dispatchLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.then(() => gate);
    this.dispatchLocks.set(key, tail);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (this.dispatchLocks.get(key) === tail) this.dispatchLocks.delete(key);
    }
  }

  private findLeadDispatchMessage(db: DbSession, leadThreadId: string, requestId: string): EventRow | undefined {
    const rows = db.all<EventRow>(
      "SELECT * FROM events WHERE thread_id = ? AND kind = 'message' AND payload_json LIKE '%\"teamDispatchRequestId\"%' ORDER BY seq ASC",
      [leadThreadId],
    );
    return rows.find((row) => {
      const metadata = recordValue(parseJsonRecord(row.payload_json).metadata);
      return metadata.source === "team-dispatch" && metadata.teamDispatchRequestId === requestId;
    });
  }

  private async dispatchRpc(input: CoreRpcInput<"team.members.dispatch">): Promise<CoreRpcOutput<"team.members.dispatch">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    const requestId = input.requestId.trim();
    const lockKey = `${input.leadThreadId}\u0000${requestId}`;
    return this.runDispatchLock(lockKey, async () => {
      const result = await this.dispatchMembers({
        instanceId,
        leadThreadId: input.leadThreadId,
        memberThreadIds: [...input.memberThreadIds],
        text: input.text,
        requestId: input.requestId,
        source: "user_mention",
      });
      if (result.length > 0) {
        try {
          const event = this.withDb((db) => {
            this.requireLeadRow(db, instanceId, input.leadThreadId);
            if (this.findLeadDispatchMessage(db, input.leadThreadId, requestId)) return undefined;
            return appendEvent(db, input.leadThreadId, {
              kind: "message",
              actor: "human",
              payload: {
                text: input.text.trim(),
                metadata: {
                  source: "team-dispatch",
                  teamDispatchRequestId: requestId,
                  teamDispatchIds: result.map((dispatch) => dispatch.id),
                },
              },
            });
          }, "immediate");
          if (event) emitThreadEvent(this.ctx, instanceId, toRpcEvent(event));
        } catch (error) {
          // The receipts are already durable; a retry with the same requestId
          // finds them, sees no Lead bubble, and appends it once.
          this.ctx.logger.debug(error);
        }
      }
      return { dispatches: result };
    });
  }

  private async listDispatchesRpc(input: CoreRpcInput<"team.dispatches.list">): Promise<CoreRpcOutput<"team.dispatches.list">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    this.withDb((db) => this.requireLeadRow(db, instanceId, input.leadThreadId));
    await this.sweepTerminalDispatches({ leadThreadId: input.leadThreadId });
    return this.withDb((db) => {
      this.requireLeadRow(db, instanceId, input.leadThreadId);
      return { dispatches: this.dispatchRows(db, input.leadThreadId, input.limit ?? 50).map(toTeamDispatch) };
    });
  }

  private listTemplatesRpc(input: CoreRpcInput<"team.templates.list">): CoreRpcOutput<"team.templates.list"> {
    this.requireRequestInstance(input.instanceId);
    return this.withDb((db) => ({
      roles: [
        ...BUILTIN_TEAM_ROLES.map((role) => ({ ...role })),
        ...db.all<RoleTemplateRow>(
          "SELECT * FROM team_role_templates ORDER BY created_at ASC, id ASC LIMIT 200",
        ).map(roleTemplateFromRow),
      ],
      presets: db.all<TeamPresetRow>(
        "SELECT * FROM team_presets ORDER BY created_at ASC, id ASC LIMIT 200",
      ).map(toTeamPreset),
    }));
  }

  private mutateTemplateRpc(input: CoreRpcInput<"team.templates.mutate">): CoreRpcOutput<"team.templates.mutate"> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    if (input.kind === "role") {
      return this.withDb((db) => {
        const name = input.name.trim();
        if (name.length < 1 || name.length > 100) {
          throw new RpcError("team-role-invalid", "role name must be 1..100 characters after trimming");
        }
        const description = (input.description ?? "").trim();
        if (description.length > 500) {
          throw new RpcError("team-role-invalid", "role description must be at most 500 characters");
        }
        const prompt = input.prompt.trim();
        if (prompt.length < 1 || prompt.length > 8_000) {
          throw new RpcError("team-role-invalid", "role prompt must be 1..8000 characters after trimming");
        }
        const defaultAgent = normalizeRoleOptionalText(input.defaultAgent, 200, "defaultAgent");
        const defaultModel = normalizeRoleOptionalText(input.defaultModel, 200, "defaultModel");
        const defaultEffort = normalizeRoleOptionalText(input.defaultEffort, 100, "defaultEffort");
        const builtinIds = new Set(builtinTeamRoleIds());
        if (input.id !== undefined) {
          if (builtinIds.has(input.id)) {
            throw new RpcError("team-role-builtin-immutable", "built-in roles cannot be modified");
          }
          const existing = db.get<RoleTemplateRow>("SELECT * FROM team_role_templates WHERE id = ?", [input.id]);
          if (!existing) throw new RpcError("team-role-template-not-found", "role template not found");
          if (this.roleNameConflict(db, name, input.id)) {
            throw new RpcError("team-role-name-conflict", "role name already exists");
          }
          db.run(
            `UPDATE team_role_templates
             SET name = ?, description = ?, prompt = ?, read_only = ?,
                 default_agent = ?, default_model = ?, default_effort = ?, updated_at = ?
             WHERE id = ?`,
            [
              name, description, prompt, input.readOnly ? 1 : 0,
              defaultAgent ?? null, defaultModel ?? null, defaultEffort ?? null, now(), input.id,
            ],
          );
          return { role: roleTemplateFromRow(db.get<RoleTemplateRow>("SELECT * FROM team_role_templates WHERE id = ?", [input.id])!) };
        }
        if (this.roleNameConflict(db, name)) {
          throw new RpcError("team-role-name-conflict", "role name already exists");
        }
        const count = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_role_templates")?.count ?? 0;
        if (count >= 200) throw new RpcError("team-role-limit", "custom role template limit reached");
        const id = `trpl_${randomUUID()}`;
        const timestamp = now();
        db.run(
          `INSERT INTO team_role_templates(
             id, name, description, prompt, read_only, default_agent, default_model, default_effort, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id, name, description, prompt, input.readOnly ? 1 : 0,
            defaultAgent ?? null, defaultModel ?? null, defaultEffort ?? null, timestamp, timestamp,
          ],
        );
        return { role: roleTemplateFromRow(db.get<RoleTemplateRow>("SELECT * FROM team_role_templates WHERE id = ?", [id])!) };
      }, "immediate");
    }
    return this.withDb((db) => {
      const name = input.name.trim();
      if (name.length < 1 || name.length > 100) {
        throw new RpcError("team-preset-invalid", "preset name must be 1..100 characters after trimming");
      }
      const description = (input.description ?? "").trim();
      if (description.length > 500) {
        throw new RpcError("team-preset-invalid", "preset description must be at most 500 characters");
      }
      const slots = this.resolvePresetSlots(db, input.slots);
      if (input.id !== undefined) {
        const existing = db.get<TeamPresetRow>("SELECT * FROM team_presets WHERE id = ?", [input.id]);
        if (!existing) throw new RpcError("team-preset-invalid", "preset not found");
        if (this.presetNameConflict(db, name, input.id)) {
          throw new RpcError("team-preset-invalid", "preset name already exists");
        }
        db.run(
          `UPDATE team_presets SET name = ?, description = ?, slots_json = ?, updated_at = ? WHERE id = ?`,
          [name, description, JSON.stringify(slots), now(), input.id],
        );
        return { preset: toTeamPreset(db.get<TeamPresetRow>("SELECT * FROM team_presets WHERE id = ?", [input.id])!) };
      }
      if (this.presetNameConflict(db, name)) {
        throw new RpcError("team-preset-invalid", "preset name already exists");
      }
      const count = db.get<{ count: number }>("SELECT COUNT(*) AS count FROM team_presets")?.count ?? 0;
      if (count >= 200) throw new RpcError("team-preset-limit", "team preset limit reached");
      const id = `tprs_${randomUUID()}`;
      const timestamp = now();
      db.run(
        `INSERT INTO team_presets(id, name, description, slots_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, name, description, JSON.stringify(slots), timestamp, timestamp],
      );
      return { preset: toTeamPreset(db.get<TeamPresetRow>("SELECT * FROM team_presets WHERE id = ?", [id])!) };
    }, "immediate");
  }

  private removeTemplateRpc(input: CoreRpcInput<"team.templates.remove">): CoreRpcOutput<"team.templates.remove"> {
    this.requireRequestInstance(input.instanceId);
    if (input.kind === "role" && builtinTeamRoleIds().includes(input.id)) {
      throw new RpcError("team-role-builtin-immutable", "built-in roles cannot be removed");
    }
    return this.withDb((db) => {
      const table = input.kind === "role" ? "team_role_templates" : "team_presets";
      const result = db.run(`DELETE FROM ${table} WHERE id = ?`, [input.id]);
      return { removed: Number(result.changes) > 0 };
    }, "immediate");
  }

  private roleNameConflict(db: DbSession, name: string, exceptId?: string): boolean {
    const normalized = name.trim().toLowerCase();
    if (builtinTeamRoleNames().includes(normalized)) return true;
    const rows = db.all<{ id: string; name: string }>("SELECT id, name FROM team_role_templates");
    return rows.some((row) => row.id !== exceptId && row.name.trim().toLowerCase() === normalized);
  }

  private presetNameConflict(db: DbSession, name: string, exceptId?: string): boolean {
    const normalized = name.trim().toLowerCase();
    const rows = db.all<{ id: string; name: string }>("SELECT id, name FROM team_presets");
    return rows.some((row) => row.id !== exceptId && row.name.trim().toLowerCase() === normalized);
  }

  private resolvePresetSlots(db: DbSession, slots: readonly TeamPresetSlotInput[]): TeamPresetSlot[] {
    if (slots.length < 1 || slots.length > 20) {
      throw new RpcError("team-preset-invalid", "preset requires 1..20 slots");
    }
    const optional = (value: string | undefined, max: number, field: string): string | undefined => {
      if (value === undefined) return undefined;
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > max) {
        throw new RpcError("team-preset-invalid", `${field} must be 1..${max} characters after trimming`);
      }
      return trimmed;
    };
    return slots.map((slot) => {
      const label = slot.label !== undefined ? slot.label.trim() : undefined;
      if (slot.label !== undefined && (!label || label.length > 500)) {
        throw new RpcError("team-preset-invalid", "slot label must be 1..500 characters after trimming");
      }
      const requestedAgent = optional(slot.agent, 200, "agent");
      const requestedModel = optional(slot.model, 200, "model");
      const requestedEffort = optional(slot.effort, 100, "effort");
      const memberInstanceId = optional(slot.memberInstanceId, 200, "memberInstanceId");
      const role = resolveRoleSnapshot(db, this.roleInput(slot), { includeLiveDefaultsForInline: true });
      if (!role) throw new RpcError("team-preset-invalid", "each preset slot must resolve a role");
      const agent = requestedAgent ?? role.defaultAgent;
      const model = requestedModel ?? role.defaultModel;
      const effort = requestedEffort ?? role.defaultEffort;
      return {
        ...(label ? { label } : {}),
        ...(role.templateId ? { roleTemplateId: role.templateId } : {}),
        roleName: role.name,
        rolePrompt: role.prompt,
        readOnly: role.readOnly,
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(memberInstanceId ? { memberInstanceId } : {}),
      };
    });
  }

  private dispatchFingerprint(leadThreadId: string, text: string, memberThreadIds: readonly string[]): string {
    return createHash("sha256").update(JSON.stringify({
      leadThreadId,
      text,
      members: [...memberThreadIds].sort(),
    })).digest("hex");
  }

  private async dispatchMembers(input: {
    instanceId: string;
    leadThreadId: string;
    memberThreadIds: string[];
    text: string;
    requestId: string;
    source: TeamDispatchSource;
    leadTurnId?: string;
  }): Promise<TeamDispatch[]> {
    const text = input.text.trim();
    const requestId = input.requestId.trim();
    if (text.length === 0) throw new RpcError("team-dispatch-invalid", "dispatch text must not be blank");
    if (!requestId) throw new RpcError("team-dispatch-invalid", "requestId must not be blank");
    if (input.memberThreadIds.length === 0) throw new RpcError("team-dispatch-invalid", "at least one member is required");
    if (new Set(input.memberThreadIds).size !== input.memberThreadIds.length) {
      throw new RpcError("team-dispatch-invalid", "member threads must be unique");
    }
    const fingerprint = this.dispatchFingerprint(input.leadThreadId, text, input.memberThreadIds);
    const targets = new Map<string, {
      member: TeamMemberRow;
      remote: boolean;
      targetInstanceId: string;
      target?: WorkingMember;
    }>();
    const existingByMember = new Map<string, TeamDispatchRow>();
    this.withDb((db) => {
      this.requireLeadRow(db, input.instanceId, input.leadThreadId);
      const existingRows = db.all<TeamDispatchRow>(
        "SELECT * FROM team_dispatches WHERE lead_thread_id = ? AND request_id = ? ORDER BY created_at ASC, id ASC",
        [input.leadThreadId, requestId],
      );
      if (existingRows.length > 0 && existingRows.some((row) => row.request_fingerprint !== fingerprint)) {
        throw new RpcError("team-idempotency-conflict", "requestId was already used with different dispatch parameters");
      }
      for (const row of existingRows) existingByMember.set(row.member_thread_id, row);
      for (const memberThreadId of input.memberThreadIds) {
        const member = this.memberRow(db, input.leadThreadId, memberThreadId);
        if (!member) throw new RpcError("team-member-not-in-team", `thread is not a member of this lead: ${memberThreadId}`);
        const targetInstanceId = this.memberInstanceIdOf(member);
        if (targetInstanceId !== this.currentInstanceId()) {
          targets.set(memberThreadId, { member, remote: true, targetInstanceId });
          continue;
        }
        const row = this.threadRow(db, memberThreadId);
        if (!row) throw new RpcError("team-member-unavailable", "member thread is unavailable");
        const policyInstance = this.normalizeInstance(parseJsonRecord(row.policy_json).instanceId as string | undefined)
          ?? this.currentInstanceId();
        if (policyInstance !== input.instanceId) {
          throw new RpcError("team-instance-mismatch", "member thread belongs to another instance");
        }
        this.assertMemberThreadUsable(db, row);
        const target = this.resolveWorkingMember(db, memberThreadId);
        if (!target) throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
        targets.set(memberThreadId, { member, remote: false, targetInstanceId, target });
      }
    });

    const dispatchResults: TeamDispatch[] = [];
    for (const memberThreadId of input.memberThreadIds) {
      const existing = existingByMember.get(memberThreadId);
      if (existing && existing.member_turn_id) {
        dispatchResults.push(toTeamDispatch(existing));
        continue;
      }
      const { member, target, remote, targetInstanceId } = targets.get(memberThreadId)!;
      const dispatchId = hashId("tdp", [input.instanceId, input.leadThreadId, requestId, memberThreadId], 32);
      const deliveryRequestId = hashId("td", [input.instanceId, input.leadThreadId, requestId, memberThreadId], 40);
      let row = existing;
      let created = false;
      if (!row) {
        const timestamp = now();
        try {
          this.withDb((db) => {
            db.run(
              `INSERT INTO team_dispatches(
                 id, instance_id, lead_thread_id, member_thread_id, member_instance_id, source, lead_turn_id, member_turn_id,
                 request_id, request_fingerprint, delivery_request_id, prompt_preview, status, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'delivered', ?, ?)`,
              [
                dispatchId, input.instanceId, input.leadThreadId, memberThreadId, targetInstanceId, input.source,
                input.leadTurnId ?? null, requestId, fingerprint, deliveryRequestId,
                cleanPreview(text), timestamp, timestamp,
              ],
            );
          }, "immediate");
          row = this.withDb((db) => this.dispatchRow(db, dispatchId));
          created = true;
        } catch (error) {
          row = this.withDb((db) => db.get<TeamDispatchRow>(
            "SELECT * FROM team_dispatches WHERE delivery_request_id = ?", [deliveryRequestId],
          ));
          if (!row) throw error;
        }
      }
      if (!row) throw new RpcError("team-dispatch-failed", "dispatch record was not persisted");
      try {
        if (remote) {
          const delivered = await this.remoteCall<{
            memberTurnId?: unknown;
            revision?: unknown;
          }>({
            targetInstanceId,
            leadThreadId: input.leadThreadId,
            method: "dispatch",
            payload: {
              leadThreadId: input.leadThreadId,
              memberThreadId,
              dispatchId: row.id,
              deliveryRequestId,
              requestId,
              text,
              source: input.source,
              ...(input.leadTurnId ? { leadTurnId: input.leadTurnId } : {}),
              promptPreview: row.prompt_preview,
            },
          });
          if (!delivered || typeof delivered !== "object"
            || typeof delivered.memberTurnId !== "string" || !delivered.memberTurnId) {
            throw new RpcError("team-remote-failed", "remote dispatch returned an invalid response");
          }
          const memberTurnId = delivered.memberTurnId;
          const remoteRevision = typeof delivered.revision === "number" && Number.isFinite(delivered.revision)
            ? Math.max(0, Math.floor(delivered.revision)) : 0;
          const updated = this.withDb((db) => {
            db.run(
              `UPDATE team_dispatches
               SET member_turn_id = COALESCE(member_turn_id, ?),
                   remote_revision = MAX(remote_revision, ?), updated_at = ?
               WHERE id = ?`,
              [memberTurnId, remoteRevision, now(), row!.id],
            );
            return this.dispatchRow(db, row!.id)!;
          }, "immediate");
          row = updated;
          if (created || !existing?.member_turn_id) {
            this.emitTeamEvent(input.leadThreadId, "team.dispatch.updated", { dispatch: toTeamDispatch(row) });
          }
          dispatchResults.push(toTeamDispatch(row));
          continue;
        }
        const delivered = await this.threadsPlugin().directedDelivery.deliver({
          instanceId: input.instanceId,
          threadId: memberThreadId,
          memberId: target!.memberId,
          text,
          requestId: deliveryRequestId,
          source: "lead",
          metadata: {
            fromLead: {
              leadThreadId: input.leadThreadId,
              dispatchId: row.id,
              source: input.source,
            },
          },
        });
        const updated = this.withDb((db) => {
          db.run(
            "UPDATE team_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE id = ?",
            [delivered.turnId, now(), row!.id],
          );
          return this.dispatchRow(db, row!.id)!;
        }, "immediate");
        row = updated;
        if (created || !existing?.member_turn_id) {
          this.emitTeamEvent(input.leadThreadId, "team.dispatch.updated", { dispatch: toTeamDispatch(row) });
        }
        dispatchResults.push(toTeamDispatch(row));
      } catch (error) {
        if (!row.member_turn_id) {
          this.withDb((db) => db.run("DELETE FROM team_dispatches WHERE id = ? AND member_turn_id IS NULL", [row!.id]), "immediate");
        }
        if (error instanceof RpcError) throw error;
        throw new RpcError("team-dispatch-failed", error instanceof Error ? error.message : "dispatch failed");
      }
    }
    return dispatchResults;
  }

  private updateDispatchStatus(id: string, status: TeamDispatchStatus, allowed: readonly TeamDispatchStatus[]): void {
    let updated: TeamDispatchRow | undefined;
    this.withDb((db) => {
      const row = this.dispatchRow(db, id);
      if (!row || isTerminalDispatch(row.status) || row.status === status) return;
      if (!allowed.includes(row.status)) return;
      const changed = db.run(
        "UPDATE team_dispatches SET status = ?, updated_at = ? WHERE id = ? AND status = ?",
        [status, now(), id, row.status],
      );
      if (Number(changed.changes) !== 1) return;
      updated = this.dispatchRow(db, id);
    }, "immediate");
    if (updated) this.emitTeamEvent(updated.lead_thread_id, "team.dispatch.updated", { dispatch: toTeamDispatch(updated) });
  }

  private transitionDispatchInDb(
    db: DbSession,
    dispatchId: string,
    dispatchStatus: TeamDispatchStatus,
    outcome: { resultSummary?: string; error?: string } = {},
  ): { row?: TeamDispatchRow; changed: boolean } {
    const row = this.dispatchRow(db, dispatchId);
    if (!row) return { changed: false };
    if (isTerminalDispatch(row.status)) return { row, changed: false };
    const resultSummary = dispatchStatus === "completed" ? outcome.resultSummary : undefined;
    const errorText = dispatchStatus === "failed" || dispatchStatus === "stopped"
      ? (outcome.error ?? (dispatchStatus === "stopped" ? "member turn stopped" : "member turn failed"))
      : undefined;
    const updated = db.run(
      `UPDATE team_dispatches SET status = ?, result_summary = ?, error = ?, updated_at = ?
       WHERE id = ? AND status NOT IN ('completed', 'failed', 'stopped')`,
      [dispatchStatus, resultSummary ?? null, errorText ?? null, now(), row.id],
    );
    return { row: this.dispatchRow(db, row.id), changed: Number(updated.changes) === 1 };
  }

  /**
   * Authoritative DB reconciliation: settle dispatches whose member turn is
   * already terminal, and re-surface terminal Lead-tool dispatches whose reply
   * was never marked delivered (e.g. crash or transient delivery failure).
   */
  private reconcileTerminalDispatchesSync(scope: { leadThreadId?: string; memberThreadId?: string } = {}): TeamDispatchRow[] {
    const localInstance = this.currentInstanceId();
    const scopeClauses: string[] = ["d.member_instance_id = ?"];
    const params: string[] = [localInstance];
    if (scope.leadThreadId) { scopeClauses.push("d.lead_thread_id = ?"); params.push(scope.leadThreadId); }
    if (scope.memberThreadId) { scopeClauses.push("d.member_thread_id = ?"); params.push(scope.memberThreadId); }
    const scopeSql = scopeClauses.length > 0 ? ` AND ${scopeClauses.join(" AND ")}` : "";
    const changed: TeamDispatchRow[] = [];
    const terminal: TeamDispatchRow[] = [];
    this.withDb((db) => {
      const rows = db.all<TeamDispatchRow & { turn_status: string | null }>(
        `SELECT d.*, t.status AS turn_status FROM team_dispatches d
         LEFT JOIN turns t ON t.id = d.member_turn_id
         WHERE (
           (d.member_turn_id IS NOT NULL
             AND t.status IN ('completed', 'failed', 'cancelled', 'indeterminate')
             AND d.status NOT IN ('completed', 'failed', 'stopped'))
           OR
           (d.status IN ('completed', 'failed', 'stopped')
             AND d.source = 'lead_tool'
             AND d.reply_delivered_at IS NULL)
         )${scopeSql}
         ORDER BY d.created_at ASC, d.id ASC`, params,
      );
      for (const row of rows) {
        let current: TeamDispatchRow = row;
        if (!isTerminalDispatch(row.status) && row.turn_status) {
          const status = dispatchStatusForTurn(row.turn_status);
          if (!status) continue;
          const outcome = this.terminalOutcomeFromDb(db, row.member_turn_id!);
          const transitioned = this.transitionDispatchInDb(db, row.id, status, outcome);
          if (!transitioned.row) continue;
          current = transitioned.row;
          if (transitioned.changed) changed.push(current);
        }
        if (isTerminalDispatch(current.status)) terminal.push(current);
      }
    }, "immediate");
    for (const row of changed) this.emitTeamEvent(row.lead_thread_id, "team.dispatch.updated", { dispatch: toTeamDispatch(row) });
    return terminal;
  }

  private async sweepTerminalDispatches(scope: { leadThreadId?: string; memberThreadId?: string } = {}): Promise<void> {
    await this.deliverTerminalReplies(this.reconcileTerminalDispatchesSync(scope));
  }

  private async deliverTerminalReplies(rows: readonly TeamDispatchRow[]): Promise<void> {
    for (const row of rows) {
      if (row.source !== "lead_tool" || row.reply_delivered_at) continue;
      await this.ensureReplyDelivery(row);
    }
  }

  private ensureReplyDelivery(row: TeamDispatchRow): Promise<void> {
    const existing = this.replyInFlight.get(row.id);
    if (existing) return existing;
    const task = this.deliverMemberReply(row).finally(() => {
      if (this.replyInFlight.get(row.id) === task) this.replyInFlight.delete(row.id);
    });
    this.replyInFlight.set(row.id, task);
    return task;
  }

  private resolveDispatchForTurn(db: DbSession, turnId: string, threadId: string): TeamDispatchRow | undefined {
    const localInstance = this.currentInstanceId();
    let row = db.get<TeamDispatchRow>(
      "SELECT * FROM team_dispatches WHERE member_turn_id = ? AND member_thread_id = ? AND member_instance_id = ?",
      [turnId, threadId, localInstance],
    );
    if (row) return row;
    const message = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE thread_id = ? AND turn_id = ? AND kind = 'message' ORDER BY seq DESC LIMIT 1",
      [threadId, turnId],
    );
    const dispatchId = recordValue(recordValue(parseJsonRecord(message?.payload_json).metadata).fromLead).dispatchId;
    if (typeof dispatchId !== "string") return undefined;
    const candidate = this.dispatchRow(db, dispatchId);
    if (!candidate || candidate.member_thread_id !== threadId || candidate.member_instance_id !== localInstance) return undefined;
    db.run(
      "UPDATE team_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE id = ?",
      [turnId, now(), candidate.id],
    );
    row = this.dispatchRow(db, candidate.id);
    return row;
  }

  private outcomeFromSettledPayload(payload: Record<string, unknown>): { resultSummary?: string; error?: string } {
    const result = recordValue(payload.result);
    const text = cleanText(result.text ?? payload.text);
    const error = cleanText(result.error ?? payload.reason ?? result.reason);
    return {
      ...(text ? { resultSummary: text } : {}),
      ...(error ? { error } : {}),
    };
  }

  private terminalOutcomeFromDb(db: DbSession, turnId: string): { resultSummary?: string; error?: string } {
    const settled = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.settled' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (settled) {
      const payload = parseJsonRecord(settled.payload_json);
      return this.outcomeFromSettledPayload(payload);
    }
    const failed = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.failed' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (failed) {
      const payload = parseJsonRecord(failed.payload_json);
      const reason = cleanText(payload.reason);
      return reason ? { error: reason } : {};
    }
    const cancelled = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.cancelled' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (cancelled) {
      const reason = cleanText(parseJsonRecord(cancelled.payload_json).reason);
      return reason ? { error: reason } : {};
    }
    return {};
  }

  private async handleTerminalDispatch(
    dispatchId: string,
    dispatchStatus: TeamDispatchStatus,
    outcome: { resultSummary?: string; error?: string } = {},
  ): Promise<void> {
    const transitioned = this.withDb(
      (db) => this.transitionDispatchInDb(db, dispatchId, dispatchStatus, outcome),
      "immediate",
    );
    if (!transitioned.row) return;
    if (transitioned.changed) {
      this.emitTeamEvent(transitioned.row.lead_thread_id, "team.dispatch.updated", { dispatch: toTeamDispatch(transitioned.row) });
    }
    if (transitioned.row.source === "lead_tool" && !transitioned.row.reply_delivered_at) {
      await this.ensureReplyDelivery(transitioned.row);
    }
  }

  private async deliverMemberReply(row: TeamDispatchRow): Promise<void> {
    try {
      const dbRow = this.withDb((db) => this.dispatchRow(db, row.id));
      if (!dbRow || dbRow.reply_delivered_at) return;
      const lead = this.withDb((db) => {
        const lead = this.threadRow(db, dbRow.lead_thread_id);
        if (!lead) return undefined;
        const policyInstance = this.normalizeInstance(parseJsonRecord(lead.policy_json).instanceId as string | undefined)
          ?? this.currentInstanceId();
        if (policyInstance !== this.currentInstanceId()) return undefined;
        if (lead.archived === 1 || parseJsonRecord(lead.policy_json).status === "deleting") return undefined;
        if (lead.usage === TEAM_INTERNAL_USAGE) return undefined;
        try {
          this.assertLocalThread(db, lead);
        } catch {
          return undefined;
        }
        const recipient = this.resolveWorkingMember(db, lead.id);
        if (!recipient) return undefined;
        const memberRow = db.get<TeamMemberRow>(
          "SELECT * FROM team_members WHERE lead_thread_id = ? AND member_thread_id = ?",
          [lead.id, dbRow.member_thread_id],
        );
        const memberThread = this.threadRow(db, dbRow.member_thread_id);
        const label = memberRow?.label ?? memberThread?.title?.trim() ?? "Member";
        return { recipient, label, memberRow };
      });
      if (!lead) return;
      const status = dbRow.status;
      const text = status === "completed"
        ? (dbRow.result_summary || "(no output)")
        : status === "failed"
          ? `Task failed: ${dbRow.error || "member turn failed"}`
          : `Task stopped: ${dbRow.error || "member turn stopped"}`;
      const speaker = {
        kind: "member",
        memberThreadId: dbRow.member_thread_id,
        ...(lead.memberRow ? { teamMemberId: lead.memberRow.id, memberKind: lead.memberRow.kind } : {}),
        label: lead.label,
        dispatchId: dbRow.id,
        status,
      };
      await this.threadsPlugin().directedDelivery.deliver({
        instanceId: this.currentInstanceId(),
        threadId: dbRow.lead_thread_id,
        memberId: lead.recipient.memberId,
        text,
        requestId: hashId("tdr", [dbRow.id], 40),
        source: "team-member",
        metadata: { speaker },
      });
      this.withDb((db) => db.run(
        "UPDATE team_dispatches SET reply_delivered_at = ? WHERE id = ? AND reply_delivered_at IS NULL",
        [now(), dbRow.id],
      ), "immediate");
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private async onRealtimeEvent(frame: RealtimeEvent): Promise<void> {
    if (frame.type !== "thread.event") return;
    const event = frame.event;
    const threadId = event.threadId;
    const payload = recordValue(event.payload);
    if (!event.turnId) return;
    try {
      if (event.kind === "message") {
        const fromLead = recordValue(recordValue(payload.metadata).fromLead);
        if (typeof fromLead.dispatchId === "string") {
          this.withDb((db) => {
            const row = this.dispatchRow(db, fromLead.dispatchId as string);
            if (!row || row.member_thread_id !== threadId || row.member_turn_id) return;
            db.run(
              "UPDATE team_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE id = ?",
              [event.turnId!, now(), row.id],
            );
          }, "immediate");
        }
        return;
      }
      const dispatch = this.withDb((db) => this.resolveDispatchForTurn(db, event.turnId!, threadId));
      if (!dispatch) return;
      if (event.kind === "lifecycle") {
        const action = typeof payload.action === "string" ? payload.action : "";
        if (action === "turn.started") {
          this.updateDispatchStatus(dispatch.id, "running", ["delivered"]);
        } else if (action === "turn.settled") {
          const status = dispatchStatusForTurn(String(payload.status ?? payload.turnStatus ?? ""));
          if (status) {
            const direct = this.outcomeFromSettledPayload(payload);
            const outcome = Object.keys(direct).length > 0
              ? direct
              : this.withDb((db) => this.terminalOutcomeFromDb(db, event.turnId!));
            await this.handleTerminalDispatch(dispatch.id, status, outcome);
          }
        } else if (action === "turn.failed") {
          const reason = cleanText(payload.reason);
          await this.handleTerminalDispatch(dispatch.id, "failed", reason ? { error: reason } : {});
        } else if (action === "turn.cancelled" || action === "work.cancelled" || action === "turn.queue.cancelled") {
          await this.handleTerminalDispatch(dispatch.id, "stopped", {});
        }
      } else if (event.kind === "trace" && (payload.action === "work.cancelled" || payload.action === "turn.queue.cancelled")) {
        await this.handleTerminalDispatch(dispatch.id, "stopped", {});
      } else if (event.kind === "interaction") {
        const status = typeof payload.status === "string" ? payload.status : "";
        if (status === "open") {
          this.updateDispatchStatus(dispatch.id, "needs_approval", ["delivered", "running"]);
        } else if (status === "answered" || status === "cancelled" || status === "expired") {
          this.updateDispatchStatus(dispatch.id, "running", ["needs_approval"]);
        }
      }
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private onInteractionUpdated(interaction: {
    threadId?: string; turnId?: string; status?: string;
  }): void {
    try {
      if (!interaction.threadId || !interaction.turnId) return;
      const dispatch = this.withDb((db) => this.resolveDispatchForTurn(db, interaction.turnId!, interaction.threadId!));
      if (!dispatch) return;
      if (interaction.status === "open") {
        this.updateDispatchStatus(dispatch.id, "needs_approval", ["delivered", "running"]);
      } else if (interaction.status === "answered" || interaction.status === "cancelled" || interaction.status === "expired") {
        this.updateDispatchStatus(dispatch.id, "running", ["needs_approval"]);
      }
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private async onAfterTurn(event: {
    threadId: string; turnId: string; status: "completed" | "cancelled" | "failed" | "indeterminate"; text?: string;
  }): Promise<void> {
    try {
      const dispatch = this.withDb((db) => db.get<TeamDispatchRow>(
        "SELECT * FROM team_dispatches WHERE member_turn_id = ? AND member_thread_id = ? AND member_instance_id = ?",
        [event.turnId, event.threadId, this.currentInstanceId()],
      ));
      if (!dispatch) return;
      const status = dispatchStatusForTurn(event.status);
      if (!status) return;
      const outcome = status === "completed"
        ? { ...(event.text ? { resultSummary: cleanText(event.text) } : {}) }
        : this.withDb((db) => this.terminalOutcomeFromDb(db, event.turnId));
      await this.handleTerminalDispatch(dispatch.id, status, outcome);
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private async onWorkItemSettled(event: {
    threadId: string; turnId: string; status: "completed" | "cancelled" | "failed" | "indeterminate";
  }): Promise<void> {
    try {
      const dispatch = this.withDb((db) => db.get<TeamDispatchRow>(
        "SELECT * FROM team_dispatches WHERE member_turn_id = ? AND member_thread_id = ? AND member_instance_id = ?",
        [event.turnId, event.threadId, this.currentInstanceId()],
      ));
      if (!dispatch) return;
      const status = dispatchStatusForTurn(event.status);
      if (!status) return;
      const outcome = this.withDb((db) => this.terminalOutcomeFromDb(db, event.turnId));
      await this.handleTerminalDispatch(dispatch.id, status, outcome);
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  /**
   * Snapshot remote team state before the local thread row is deleted.
   * A-side Lead deletion queues remote detach calls; B-side member deletion
   * snapshots the link and queues `member.unavailable` for the source.
   */
  onThreadDeleting(threadId: string, reason = "thread_deleted"): void {
    const localInstance = this.currentInstanceId();
    try {
      // Explicitly clean only local membership rows. Remote rows for the same
      // thread id on another instance must never be touched by this delete.
      this.withDb((db) => db.run(
        "DELETE FROM team_members WHERE member_thread_id = ? AND member_instance_id = ?",
        [threadId, localInstance],
      ), "immediate");
      if (!this.teamRemoteEnabled()) return;
      this.remoteHost?.enqueueMemberUnavailableForThread(threadId, reason);
      if (reason !== "thread_deleted") return;
      const rows = this.withDb((db) => db.all<TeamMemberRow>(
        `SELECT * FROM team_members
         WHERE lead_thread_id = ? AND member_instance_id <> ?`,
        [threadId, localInstance],
      ));
      for (const row of rows) {
        const targetInstanceId = this.memberInstanceIdOf(row);
        const id = hashId("trc", [localInstance, targetInstanceId, threadId, row.member_thread_id], 32);
        const timestamp = now();
        const payload = {
          leadThreadId: threadId,
          memberThreadId: row.member_thread_id,
          stopActiveTurn: true,
        };
        this.withDb((db) => db.run(
          `INSERT INTO team_remote_cleanup(
             id, kind, source_instance_id, target_instance_id, link_id, lead_thread_id,
             member_thread_id, payload_json, attempts, next_attempt_at, completed_at, created_at, updated_at
           ) VALUES (?, 'detach', ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             payload_json = excluded.payload_json, completed_at = NULL,
             attempts = 0, next_attempt_at = excluded.next_attempt_at, updated_at = excluded.updated_at`,
          [
            id, localInstance, targetInstanceId, this.remoteLinkId(targetInstanceId, threadId),
            threadId, row.member_thread_id, JSON.stringify(payload), timestamp, timestamp, timestamp,
          ],
        ), "immediate");
      }
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  /** Retry durable remote detach notifications; safe to call repeatedly. */
  private async processRemoteCleanup(force = false): Promise<void> {
    if (!this.teamRemoteEnabled()) return;
    const transport = this.remoteTransport;
    if (!transport || !transport.isConnected()) return;
    const timestamp = new Date(this.nowMs()).toISOString();
    const rows = this.withDb((db) => db.all<TeamRemoteCleanupRow>(
      `SELECT * FROM team_remote_cleanup
       WHERE completed_at IS NULL${force ? "" : " AND next_attempt_at <= ?"}
       ORDER BY created_at ASC, id ASC LIMIT 100`,
      force ? [] : [timestamp],
    ));
    for (const row of rows) {
      try {
        let payload: Record<string, unknown> = {};
        try {
          payload = recordValue(JSON.parse(row.payload_json));
        } catch {
          payload = {};
        }
        await transport.call({
          linkId: row.link_id,
          method: "member.detach",
          payload: {
            leadThreadId: row.lead_thread_id,
            memberThreadId: row.member_thread_id,
            ...(payload.stopActiveTurn === true ? { stopActiveTurn: true } : {}),
          },
        });
        this.withDb((db) => db.run(
          "UPDATE team_remote_cleanup SET completed_at = ?, updated_at = ? WHERE id = ?",
          [new Date(this.nowMs()).toISOString(), new Date(this.nowMs()).toISOString(), row.id],
        ), "immediate");
      } catch (error) {
        const attempts = row.attempts + 1;
        const delay = Math.min(60 * 60_000, 1_000 * 3 ** Math.min(attempts, 10));
        const next = new Date(this.nowMs() + delay).toISOString();
        this.withDb((db) => db.run(
          "UPDATE team_remote_cleanup SET attempts = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
          [attempts, next, new Date(this.nowMs()).toISOString(), row.id],
        ), "immediate");
        this.ctx.logger.debug(error);
      }
    }
  }

  private async onRemoteEvent(event: TeamRemoteEventRequest): Promise<void> {
    const payload = recordValue(event.payload);
    if (event.event === "dispatch.status") {
      const dispatchId = typeof payload.dispatchId === "string" ? payload.dispatchId.trim() : "";
      const status = typeof payload.status === "string" ? payload.status : "";
      if (!dispatchId || !["delivered", "running", "needs_approval", "completed", "failed", "stopped"].includes(status)) {
        return;
      }
      const revisionRaw = typeof payload.revision === "number" ? payload.revision : 0;
      const revision = Number.isFinite(revisionRaw) ? Math.max(0, Math.floor(revisionRaw)) : 0;
      let updated: TeamDispatchRow | undefined;
      this.withDb((db) => {
        const row = this.dispatchRow(db, dispatchId);
        if (!row || row.member_instance_id !== event.sourceInstanceId) return;
        if (revision <= row.remote_revision) return;
        if (isTerminalDispatch(row.status) && !isTerminalDispatch(status as TeamDispatchStatus)) return;
        const resultSummary = status === "completed" && typeof payload.resultSummary === "string"
          ? cleanText(payload.resultSummary) : null;
        const errorText = (status === "failed" || status === "stopped") && typeof payload.error === "string"
          ? cleanText(payload.error) : null;
        db.run(
          `UPDATE team_dispatches
           SET status = ?, result_summary = ?, error = ?, remote_revision = ?, updated_at = ?
           WHERE id = ?`,
          [status, resultSummary, errorText, revision, now(), row.id],
        );
        updated = this.dispatchRow(db, row.id);
      }, "immediate");
      if (updated) {
        this.emitTeamEvent(updated.lead_thread_id, "team.dispatch.updated", { dispatch: toTeamDispatch(updated) });
        if (updated.source === "lead_tool" && isTerminalDispatch(updated.status) && !updated.reply_delivered_at) {
          await this.ensureReplyDelivery(updated);
        }
      }
      await this.ackRemoteEvent(event.linkId, dispatchId, "dispatch.status", revision);
      return;
    }
    if (event.event === "member.unavailable") {
      const memberThreadId = typeof payload.memberThreadId === "string" ? payload.memberThreadId.trim() : "";
      if (!memberThreadId) return;
      const revision = typeof payload.revision === "number" ? Math.max(0, Math.floor(payload.revision)) : 0;
      const reason = typeof payload.reason === "string" ? payload.reason : "member_unavailable";
      let removed: TeamMember | undefined;
      const changedDispatches: TeamDispatchRow[] = [];
      this.withDb((db) => {
        const row = db.get<TeamMemberRow>(
          "SELECT * FROM team_members WHERE lead_thread_id = ? AND member_thread_id = ?",
          [typeof payload.leadThreadId === "string" ? payload.leadThreadId : "", memberThreadId],
        );
        if (!row || row.member_instance_id !== event.sourceInstanceId) return;
        db.run("DELETE FROM team_members WHERE id = ?", [row.id]);
        removed = toTeamMember(row);
        const active = db.all<TeamDispatchRow>(
          `SELECT * FROM team_dispatches
           WHERE lead_thread_id = ? AND member_thread_id = ? AND member_instance_id = ?
             AND status NOT IN ('completed', 'failed', 'stopped')`,
          [row.lead_thread_id, memberThreadId, event.sourceInstanceId],
        );
        for (const dispatch of active) {
          db.run(
            `UPDATE team_dispatches
             SET status = 'failed', error = ?, remote_revision = MAX(remote_revision, ?), updated_at = ?
             WHERE id = ?`,
            [`member unavailable: ${reason}`, revision, now(), dispatch.id],
          );
          const next = this.dispatchRow(db, dispatch.id);
          if (next) changedDispatches.push(next);
        }
      }, "immediate");
      if (removed) {
        this.emitTeamEvent(removed.leadThreadId, "team.member.removed", {
          memberId: removed.id,
          memberThreadId: removed.memberThreadId,
          member: removed,
        });
      }
      for (const dispatch of changedDispatches) {
        this.emitTeamEvent(dispatch.lead_thread_id, "team.dispatch.updated", { dispatch: toTeamDispatch(dispatch) });
      }
      await this.ackRemoteEvent(
        event.linkId,
        memberThreadId,
        "member.unavailable",
        revision,
      );
    }
  }

  private onRemoteLinkClosed(event: TeamRemoteLinkClosedEvent): void {
    this.ctx.logger.debug(`remote team link closed: ${event.linkId} (${event.reason})`);
  }

  private emitTeamEvent(leadThreadId: string, action: string, detail: Record<string, unknown>): void {
    try {
      const event = this.withDb((db) => {
        const thread = this.threadRow(db, leadThreadId);
        if (!thread) return undefined;
        return appendEvent(db, leadThreadId, {
          kind: "lifecycle",
          actor: "system",
          payload: { action, ...detail },
        });
      }, "immediate");
      if (!event) return;
      const thread = this.withDb((db) => this.threadRow(db, leadThreadId));
      const instanceId = this.normalizeInstance(parseJsonRecord(thread?.policy_json).instanceId as string | undefined)
        ?? this.currentInstanceId();
      emitThreadEvent(this.ctx, instanceId, toRpcEvent(event));
    } catch (error) {
      this.ctx.logger.debug(error);
    }
  }

  private effectiveUnrestricted(policy: Record<string, unknown>): boolean {
    const override = resolveThreadPermissionOverride(recordValue(policy.settings));
    if (override?.permissionMode !== undefined) return override.permissionMode === "approve-all";
    const runtime = this.ctx.get("runtimeEngine", false) as {
      engine?: { currentPermissionMode?: () => string };
    } | undefined;
    return runtime?.engine?.currentPermissionMode?.() === "approve-all";
  }

  private activeLead(sessionKey: string, runtimeAgent?: string): LeadContext | undefined {
    const snapshot = this.threadsPlugin().scheduler?.activeExecution(sessionKey);
    if (!snapshot) return undefined;
    const localInstance = this.currentInstanceId();
    if (snapshot.instanceId !== localInstance) return undefined;
    if (!snapshot.localExecution || snapshot.effectiveExecutionInstanceId !== localInstance) return undefined;
    if (runtimeAgent !== undefined && snapshot.runtimeAgent !== runtimeAgent) return undefined;
    const state = this.withDb((db) => {
      const thread = this.threadRow(db, snapshot.threadId);
      if (!thread) return undefined;
      if (thread.archived === 1 || parseJsonRecord(thread.policy_json).status === "deleting") return undefined;
      if (thread.usage === TEAM_INTERNAL_USAGE) return undefined;
      if (db.get<{ id: string }>("SELECT id FROM team_members WHERE member_thread_id = ? LIMIT 1", [thread.id])) return undefined;
      if (db.get<{ id: string }>("SELECT id FROM team_remote_links WHERE member_thread_id = ? LIMIT 1", [thread.id])) return undefined;
      const policy = parseJsonRecord(thread.policy_json);
      if (recordValue(policy.settings).teamMode === false) return undefined;
      const policyInstance = this.normalizeInstance(typeof policy.instanceId === "string" ? policy.instanceId : undefined)
        ?? localInstance;
      if (policyInstance !== localInstance) return undefined;
      try {
        this.assertLocalThread(db, thread);
      } catch {
        return undefined;
      }
      const members = db.all<{ id: string; role: string; removal_phase: string | null }>(
        `SELECT m.id, m.role, p.removal_phase FROM members m LEFT JOIN profiles p ON p.id = m.profile_id
         WHERE m.thread_id = ? AND m.enabled = 1`,
        [thread.id],
      );
      const leadMembers = members.filter((entry) => entry.role === "lead");
      if (leadMembers.length !== 1 || leadMembers[0]!.id !== snapshot.memberId) return undefined;
      if (REMOVAL_BARRIERS.has(leadMembers[0]!.removal_phase ?? "")) return undefined;
      const turn = db.get<{ id: string; thread_id: string; status: string; clear_epoch: number }>(
        "SELECT id, thread_id, status, clear_epoch FROM turns WHERE id = ?", [snapshot.turnId],
      );
      if (!turn || turn.thread_id !== thread.id || turn.status !== "running" || turn.clear_epoch !== snapshot.clearEpoch) return undefined;
      const item = db.get<{ id: string; thread_id: string; turn_id: string; member_id: string; status: string }>(
        "SELECT id, thread_id, turn_id, member_id, status FROM work_items WHERE id = ?", [snapshot.workItemId],
      );
      if (!item || item.thread_id !== thread.id || item.turn_id !== snapshot.turnId
        || item.member_id !== snapshot.memberId || item.status !== "running") return undefined;
      const attempt = db.get<{ id: string; work_item_id: string; status: string; generation: number }>(
        "SELECT id, work_item_id, status, generation FROM attempts WHERE id = ?", [snapshot.attemptId],
      );
      if (!attempt || attempt.work_item_id !== snapshot.workItemId || attempt.status !== "started"
        || attempt.generation !== snapshot.attemptGeneration) return undefined;
      if (!this.effectiveUnrestricted(policy)) return undefined;
      return { thread, memberId: leadMembers[0]!.id, turnId: turn.id, attemptId: attempt.id };
    });
    if (!state) return undefined;
    return {
      instanceId: localInstance,
      threadId: state.thread.id,
      memberId: state.memberId,
      turnId: state.turnId,
      attemptId: state.attemptId,
      sessionKey,
    };
  }

  resolveSessionBinding(input: { sessionKey: string; agent: string }): TeamToolsSessionBinding | undefined {
    const initial = this.activeLead(input.sessionKey, input.agent);
    if (!initial) return undefined;
    const bindingId = `team-tools:${input.sessionKey}`;
    return {
      bindingId,
      authorize: (): TeamToolAuthorization => {
        const current = this.activeLead(input.sessionKey, input.agent);
        if (!current) return { ok: false, reason: "team tools are only available to the active local unrestricted Lead" };
        return {
          ok: true,
          context: {
            instanceId: current.instanceId,
            leadThreadId: current.threadId,
            leadMemberId: current.memberId,
            leadTurnId: current.turnId,
            leadAttemptId: current.attemptId,
            sessionKey: current.sessionKey,
          },
        };
      },
      callTool: async (name, args, context) => {
        const current = this.activeLead(input.sessionKey, input.agent);
        if (!current
          || current.instanceId !== context.instanceId
          || current.threadId !== context.leadThreadId
          || current.memberId !== context.leadMemberId
          || current.turnId !== context.leadTurnId
          || current.attemptId !== context.leadAttemptId
          || current.sessionKey !== context.sessionKey) {
          throw new RpcError("team-tool-denied", "team tool caller is no longer the active Lead turn");
        }
        return await this.executeTool(name, args as never, context);
      },
    };
  }

  sessionBindingRetained(input: { sessionKey: string; agent: string }): boolean {
    const [threadId, memberId] = input.sessionKey.split(":");
    if (!threadId) return false;
    try {
      return this.withDb((db) => {
        const row = this.threadRow(db, threadId);
        if (!row) return false;
        if (row.archived === 1 || parseJsonRecord(row.policy_json).status === "deleting") return false;
        if (row.usage === TEAM_INTERNAL_USAGE) return false;
        if (db.get<{ id: string }>("SELECT id FROM team_members WHERE member_thread_id = ? LIMIT 1", [row.id])) return false;
        if (db.get<{ id: string }>("SELECT id FROM team_remote_links WHERE member_thread_id = ? LIMIT 1", [row.id])) return false;
        const policy = parseJsonRecord(row.policy_json);
        if (recordValue(policy.settings).teamMode === false) return false;
        const policyInstance = this.normalizeInstance(typeof policy.instanceId === "string" ? policy.instanceId : undefined)
          ?? this.currentInstanceId();
        if (policyInstance !== this.currentInstanceId()) return false;
        try {
          this.assertLocalThread(db, row);
        } catch {
          return false;
        }
        const members = db.all<{ id: string; role: string }>(
          "SELECT id, role FROM members WHERE thread_id = ? AND enabled = 1", [threadId],
        );
        if (memberId) {
          return members.some((entry) => entry.id === memberId && entry.role === "lead");
        }
        return members.some((entry) => entry.role === "lead");
      });
    } catch {
      return false;
    }
  }

  private async executeTool(
    name: TeamToolName,
    args: { [key: string]: unknown },
    context: TeamToolContext,
  ): Promise<unknown> {
    const instanceId = context.instanceId;
    if (name === "list_members") {
      const listed = await this.listMembersRpc({ instanceId, leadThreadId: context.leadThreadId });
      return { leadThreadId: context.leadThreadId, ...listed };
    }
    if (name === "create_worker") {
      return this.createWorker(instanceId, context.leadThreadId, {
        ...(typeof args.label === "string" ? { label: args.label } : {}),
        ...(typeof args.agent === "string" ? { agent: args.agent } : {}),
        ...(typeof args.model === "string" ? { model: args.model } : {}),
        ...(typeof args.effort === "string" ? { effort: args.effort } : {}),
        ...(typeof args.roleTemplateId === "string" ? { roleTemplateId: args.roleTemplateId } : {}),
        ...(typeof args.roleName === "string" ? { roleName: args.roleName } : {}),
        ...(typeof args.rolePrompt === "string" ? { rolePrompt: args.rolePrompt } : {}),
        ...(typeof args.readOnly === "boolean" ? { readOnly: args.readOnly } : {}),
      });
    }
    if (name === "attach_partner") {
      return this.attachPartnerRpc({
        instanceId,
        leadThreadId: context.leadThreadId,
        memberThreadId: String(args.memberThreadId ?? ""),
        ...(typeof args.label === "string" ? { label: args.label } : {}),
        ...(typeof args.roleTemplateId === "string" ? { roleTemplateId: args.roleTemplateId } : {}),
        ...(typeof args.roleName === "string" ? { roleName: args.roleName } : {}),
        ...(typeof args.rolePrompt === "string" ? { rolePrompt: args.rolePrompt } : {}),
        ...(typeof args.readOnly === "boolean" ? { readOnly: args.readOnly } : {}),
      });
    }
    if (name === "send_to_member") {
      const memberThreadId = String(args.memberThreadId ?? "");
      const text = String(args.text ?? "");
      if (!memberThreadId || !text.trim()) {
        throw new RpcError("team-dispatch-invalid", "memberThreadId and non-blank text are required");
      }
      const requestId = hashId("tm", [
        context.leadThreadId, context.leadTurnId, context.leadAttemptId, memberThreadId, text.trim(),
      ], 40);
      const dispatches = await this.dispatchMembers({
        instanceId,
        leadThreadId: context.leadThreadId,
        memberThreadIds: [memberThreadId],
        text,
        requestId,
        source: "lead_tool",
        leadTurnId: context.leadTurnId,
      });
      return { dispatches };
    }
    if (name === "read_member") {
      return await this.readMember(context, args);
    }
    throw new RpcError("team-tool-denied", `unknown team tool: ${String(name)}`);
  }

  private async readMember(
    context: TeamToolContext,
    args: { [key: string]: unknown },
  ): Promise<Record<string, unknown>> {
    const memberThreadId = String(args.memberThreadId ?? "");
    const afterSeq = typeof args.afterSeq === "number" ? args.afterSeq : 0;
    const limit = typeof args.limit === "number" ? args.limit : 50;
    this.withDb((db) => {
      this.requireLeadRow(db, context.instanceId, context.leadThreadId);
      if (!this.memberRow(db, context.leadThreadId, memberThreadId)) {
        throw new RpcError("team-member-not-in-team", "thread is not a member of this lead");
      }
    });
    await this.sweepTerminalDispatches({ leadThreadId: context.leadThreadId, memberThreadId });
    return this.withDb((db) => {
      this.requireLeadRow(db, context.instanceId, context.leadThreadId);
      const member = this.memberRow(db, context.leadThreadId, memberThreadId);
      if (!member) throw new RpcError("team-member-not-in-team", "thread is not a member of this lead");
      const row = this.threadRow(db, memberThreadId);
      if (!row) throw new RpcError("team-member-unavailable", "member thread is unavailable");
      const policyInstance = this.normalizeInstance(parseJsonRecord(row.policy_json).instanceId as string | undefined)
        ?? this.currentInstanceId();
      if (policyInstance !== context.instanceId) {
        throw new RpcError("team-instance-mismatch", "member thread belongs to another instance");
      }
      this.assertMemberThreadUsable(db, row);
      const boundedLimit = Math.min(200, Math.max(1, limit));
      const rows = db.all<EventRow>(
        "SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
        [memberThreadId, afterSeq, boundedLimit + 1],
      );
      const hasMore = rows.length > boundedLimit;
      const events = rows.slice(0, boundedLimit).map(toEvent);
      const dispatches = db.all<TeamDispatchRow>(
        `SELECT * FROM team_dispatches WHERE lead_thread_id = ? AND member_thread_id = ?
         ORDER BY created_at DESC, id DESC LIMIT 20`,
        [context.leadThreadId, memberThreadId],
      ).reverse();
      const activeTurn = db.get<{ id: string; status: string }>(
        `SELECT id, status FROM turns WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [memberThreadId],
      );
      return {
        member: toTeamMember(member),
        thread: this.rpcThreadWithDb(db, toThread(row)),
        events: events.map(toRpcEvent),
        ...(hasMore && events.at(-1) ? { nextSeq: events.at(-1)!.seq } : {}),
        hasMore,
        ...(activeTurn ? { activeTurn } : {}),
        dispatches: dispatches.map(toTeamDispatch),
      };
    });
  }
}
