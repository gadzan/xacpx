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
import type { Thread } from "../../threads/types";
import { TEAM_INTERNAL_USAGE } from "../../threads/types";
import { appendEvent, firstProfileId } from "../../threads/plugin/store";
import { toRpcEvent, toRpcThread } from "../../threads/plugin/protocol";
import { emitThreadEvent } from "../../threads/plugin/realtime";
import { resolveThreadPermissionOverride } from "../../threads/plugin/turn-scheduler";
import type { ThreadsPlugin } from "../../threads/plugin/threads-plugin";
import { threadHasConversation } from "../../threads/thread-service";

export interface TeamServiceOptions {
  getInstanceId?: () => string;
  config?: AppConfig;
}

interface TeamMemberRow {
  id: string;
  instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  kind: TeamMember["kind"];
  label: string;
  created_at: string;
  updated_at: string;
}

interface TeamDispatchRow {
  id: string;
  instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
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
  return {
    id: row.id,
    instanceId: row.instance_id,
    leadThreadId: row.lead_thread_id,
    memberThreadId: row.member_thread_id,
    kind: row.kind,
    label: row.label,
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

  constructor(ctx: Context, options: TeamServiceOptions = {}) {
    super(ctx, "team");
    this.db = ctx.db as unknown as DbService;
    this.getInstanceId = options.getInstanceId ?? (() => "local");
    this.config = options.config;
    this.registerRpc();
    this.disposers.push(ctx.on("thread.event", (frame) => this.onRealtimeEvent(frame)));
    this.disposers.push(ctx.on("interaction.updated", (interaction) => this.onInteractionUpdated(interaction)));
    this.disposers.push(ctx.on("thread/work-item.settled", (event) => this.onWorkItemSettled(event)));
    this.disposers.push(ctx.on("thread/after-turn", (event) => this.onAfterTurn(event)));
    ctx.effect(() => () => {
      for (const dispose of this.disposers.splice(0).reverse()) dispose();
      this.replyInFlight.clear();
      this.dispatchLocks.clear();
    }, "team-service");
    const staleTerminal = this.reconcileTerminalDispatchesSync();
    if (staleTerminal.length > 0) {
      void this.deliverTerminalReplies(staleTerminal).catch((error) => this.ctx.logger.debug(error));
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

  private createWorkerRpc(input: CoreRpcInput<"team.members.create">): CoreRpcOutput<"team.members.create"> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    return this.createWorker(instanceId, input.leadThreadId, {
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.agent !== undefined ? { agent: input.agent } : {}),
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.effort !== undefined ? { effort: input.effort } : {}),
    });
  }

  private createWorker(
    instanceId: string,
    leadThreadId: string,
    input: { label?: string; agent?: string; model?: string; effort?: string },
  ): CoreRpcOutput<"team.members.create"> {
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
      let selected: { agent: string; driver: string; model?: string };
      if (input.agent !== undefined) {
        const configured = this.configuredAgent(input.agent);
        if (!configured) throw new RpcError("team-agent-unavailable", `agent is not available: ${input.agent}`);
        selected = { agent: input.agent.trim(), ...configured };
      } else {
        selected = this.defaultAgent(db, row);
      }
      const model = input.model?.trim();
      const effort = input.effort?.trim();
      if (input.model !== undefined && !model) throw new RpcError("team-invalid-options", "model must not be blank");
      if (input.effort !== undefined && !effort) throw new RpcError("team-invalid-options", "effort must not be blank");
      return {
        row,
        label,
        agent: selected.agent,
        driver: selected.driver,
        model: model ?? selected.model,
        effort,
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
    const member = this.withDb((db) => {
      const timestamp = now();
      const memberId = newId("tm");
      db.run(
        `INSERT INTO team_members(id, instance_id, lead_thread_id, member_thread_id, kind, label, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'worker', ?, ?, ?)`,
        [memberId, instanceId, leadThreadId, bundle.thread.id, lead.label, timestamp, timestamp],
      );
      const row = db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [memberId])!;
      return toTeamMember(row);
    }, "immediate");
    const instance = this.normalizeInstance(
      typeof bundle.thread.policy.instanceId === "string" ? bundle.thread.policy.instanceId : this.currentInstanceId(),
    ) ?? this.currentInstanceId();
    emitThreadEvent(this.ctx, instance, toRpcEvent(bundle.event));
    this.emitTeamEvent(leadThreadId, "team.member.added", { member });
    return { member, thread: this.rpcThread(bundle.thread, profileId) };
  }

  private attachPartnerRpc(input: CoreRpcInput<"team.members.attach">): CoreRpcOutput<"team.members.attach"> {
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
    const result = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, input.leadThreadId);
      const existing = db.get<TeamMemberRow>(
        "SELECT * FROM team_members WHERE member_thread_id = ?",
        [input.memberThreadId],
      );
      if (existing) {
        if (existing.lead_thread_id !== input.leadThreadId) {
          throw new RpcError("team-member-conflict", "member thread already belongs to another lead");
        }
        let member = toTeamMember(existing);
        let updated = false;
        if (trimmedLabel && trimmedLabel !== existing.label) {
          db.run("UPDATE team_members SET label = ?, updated_at = ? WHERE id = ?", [trimmedLabel, now(), existing.id]);
          member = toTeamMember(db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [existing.id])!);
          updated = true;
        }
        return { member, alreadyMember: true, updated };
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
      const title = row.title.trim();
      const label = (trimmedLabel || (title || "Partner")).slice(0, 500);
      const timestamp = now();
      const memberId = newId("tm");
      db.run(
        `INSERT INTO team_members(id, instance_id, lead_thread_id, member_thread_id, kind, label, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'partner', ?, ?, ?)`,
        [memberId, instanceId, input.leadThreadId, input.memberThreadId, label, timestamp, timestamp],
      );
      const member = toTeamMember(db.get<TeamMemberRow>("SELECT * FROM team_members WHERE id = ?", [memberId])!);
      return { member, alreadyMember: false };
    });
    if (!result.alreadyMember) this.emitTeamEvent(input.leadThreadId, "team.member.added", { member: result.member });
    else if (result.updated) this.emitTeamEvent(input.leadThreadId, "team.member.updated", { member: result.member });
    return { member: result.member, alreadyMember: result.alreadyMember };
  }

  private async detachMemberRpc(input: CoreRpcInput<"team.members.detach">): Promise<CoreRpcOutput<"team.members.detach">> {
    const instanceId = this.requireRequestInstance(input.instanceId);
    const existing = this.withDb((db) => {
      this.requireLeadRow(db, instanceId, input.leadThreadId);
      return this.memberRow(db, input.leadThreadId, input.memberThreadId);
    });
    if (!existing) return { detached: false };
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
    const targets = new Map<string, { member: TeamMemberRow; target: WorkingMember }>();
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
        targets.set(memberThreadId, { member, target });
      }
    });

    const dispatchResults: TeamDispatch[] = [];
    for (const memberThreadId of input.memberThreadIds) {
      const existing = existingByMember.get(memberThreadId);
      if (existing && existing.member_turn_id) {
        dispatchResults.push(toTeamDispatch(existing));
        continue;
      }
      const { member, target } = targets.get(memberThreadId)!;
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
                 id, instance_id, lead_thread_id, member_thread_id, source, lead_turn_id, member_turn_id,
                 request_id, request_fingerprint, delivery_request_id, prompt_preview, status, created_at, updated_at
               ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'delivered', ?, ?)`,
              [
                dispatchId, input.instanceId, input.leadThreadId, memberThreadId, input.source,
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
        const delivered = await this.threadsPlugin().directedDelivery.deliver({
          instanceId: input.instanceId,
          threadId: memberThreadId,
          memberId: target.memberId,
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
    const scopeClauses: string[] = [];
    const params: string[] = [];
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
    let row = db.get<TeamDispatchRow>(
      "SELECT * FROM team_dispatches WHERE member_turn_id = ? AND member_thread_id = ?",
      [turnId, threadId],
    );
    if (row) return row;
    const message = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE thread_id = ? AND turn_id = ? AND kind = 'message' ORDER BY seq DESC LIMIT 1",
      [threadId, turnId],
    );
    const dispatchId = recordValue(recordValue(parseJsonRecord(message?.payload_json).metadata).fromLead).dispatchId;
    if (typeof dispatchId !== "string") return undefined;
    const candidate = this.dispatchRow(db, dispatchId);
    if (!candidate || candidate.member_thread_id !== threadId) return undefined;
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
        "SELECT * FROM team_dispatches WHERE member_turn_id = ? AND member_thread_id = ?",
        [event.turnId, event.threadId],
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
        "SELECT * FROM team_dispatches WHERE member_turn_id = ? AND member_thread_id = ?",
        [event.turnId, event.threadId],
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
      });
    }
    if (name === "attach_partner") {
      return this.attachPartnerRpc({
        instanceId,
        leadThreadId: context.leadThreadId,
        memberThreadId: String(args.memberThreadId ?? ""),
        ...(typeof args.label === "string" ? { label: args.label } : {}),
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
