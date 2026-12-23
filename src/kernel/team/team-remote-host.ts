import { createHash, randomUUID } from "node:crypto";

import {
  RpcError,
  TEAM_TUNNEL,
  isAllowedTeamRemoteMethod,
  type TeamDispatchStatus,
  type TeamMember,
  type TeamRemoteCallRequest,
  type TeamRemoteHost as TeamRemoteHostContract,
  type TeamRemoteLinkClosedEvent,
  type TeamRemoteOpenRequest,
  type TeamRemoteSender,
  type TeamRemoteEventRequest,
  type TeamRemoteMethod,
} from "@ganglion/xacpx-relay-protocol";

import type { AppConfig } from "../../config/types";
import { getAgentTemplate } from "../../config/agent-templates";
import type { Context } from "../context";
import type { DbService, DbSession } from "../../threads/db";
import type { ThreadsPlugin } from "../../threads/plugin/threads-plugin";
import { toRpcEvent, toRpcThread } from "../../threads/plugin/protocol";
import { firstProfileId } from "../../threads/plugin/store";
import { threadHasConversation } from "../../threads/thread-service";
import { resolveRoleSnapshot, type TeamRoleResolutionInput } from "./team-roles";

export interface TeamRemoteHostOptions {
  db: DbService;
  threads: ThreadsPlugin;
  config?: AppConfig;
  getInstanceId: () => string;
  ctx?: Context;
  now?: () => number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  flushIntervalMs?: number;
}

interface TeamRemoteLinkRow {
  id: string;
  link_id: string;
  source_instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  kind: TeamMember["kind"];
  label: string;
  role_template_id: string | null;
  role_name: string | null;
  role_prompt: string | null;
  role_read_only: number;
  request_id: string | null;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
}

interface TeamRemoteDispatchRow {
  id: string;
  link_id: string;
  source_instance_id: string;
  lead_thread_id: string;
  member_thread_id: string;
  member_turn_id: string | null;
  request_id: string;
  delivery_request_id: string;
  request_fingerprint: string;
  source: "user_mention" | "lead_tool";
  prompt_preview: string;
  status: TeamDispatchStatus;
  result_summary: string | null;
  error: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface TeamRemoteOutboxRow {
  id: string;
  dispatch_id: string;
  link_id: string;
  kind: string;
  payload_json: string;
  revision: number;
  attempts: number;
  next_attempt_at: string;
  acked_at: string | null;
  created_at: string;
  updated_at: string;
}

interface OpenedLink {
  sourceInstanceId: string;
  leadThreadId: string;
}

interface WorkingMember {
  memberId: string;
  profileId: string;
  role: string;
  agent: string;
  name: string;
}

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

function isTerminalDispatch(status: TeamDispatchStatus): boolean {
  return TERMINAL_DISPATCH_STATUSES.has(status);
}

function dispatchStatusForTurn(status: string): TeamDispatchStatus | undefined {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "indeterminate") return "failed";
  if (status === "cancelled") return "stopped";
  return undefined;
}

function validStatus(value: unknown): TeamDispatchStatus | undefined {
  return value === "delivered" || value === "running" || value === "needs_approval"
    || value === "completed" || value === "failed" || value === "stopped"
    ? value : undefined;
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID()}`;
}

function dispatchFingerprint(leadThreadId: string, text: string, memberThreadIds: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify({
    leadThreadId,
    text,
    members: [...memberThreadIds].sort(),
  })).digest("hex");
}

function toRemoteMemberDto(row: TeamRemoteLinkRow, memberInstanceId: string): TeamMember {
  const hasRole = row.role_name !== null || row.role_template_id !== null || row.role_prompt !== null;
  return {
    id: row.id,
    instanceId: row.source_instance_id,
    memberInstanceId,
    leadThreadId: row.lead_thread_id,
    memberThreadId: row.member_thread_id,
    kind: row.kind,
    label: row.label,
    ...(row.role_template_id ? { roleTemplateId: row.role_template_id } : {}),
    ...(row.role_name ? { roleName: row.role_name } : {}),
    ...(hasRole ? { readOnly: row.role_read_only === 1 } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  } as TeamMember;
}

/**
 * B-side remote team host.
 *
 * Every method trusts only the Hub-stamped `sourceInstanceId` on the request
 * envelope, never an identity claimed inside the payload. All remote members
 * live in `team_remote_links`, never in the local `team_members` table.
 */
export class TeamRemoteHost implements TeamRemoteHostContract {
  private readonly db: DbService;
  private readonly threads: ThreadsPlugin;
  private readonly config?: AppConfig;
  private readonly getInstanceId: () => string;
  private readonly nowMs: () => number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
  private readonly openedLinks = new Map<string, OpenedLink>();
  private readonly disposers: Array<() => void> = [];
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private sender: TeamRemoteSender | null = null;
  private disposed = false;

  constructor(options: TeamRemoteHostOptions) {
    this.db = options.db;
    this.threads = options.threads;
    this.config = options.config;
    this.getInstanceId = options.getInstanceId;
    this.nowMs = options.now ?? Date.now;
    this.retryBaseMs = options.retryBaseMs ?? 1_000;
    this.retryMaxMs = options.retryMaxMs ?? 60_000;
    const ctx = options.ctx;
    if (ctx) {
      this.disposers.push(ctx.on("thread.event", (frame: { type?: string; event?: { threadId?: string; turnId?: string; kind?: string; payload?: unknown } }) => {
        if (frame?.type !== "thread.event" || !frame.event) return;
        const event = frame.event;
        if (!event.threadId || !event.turnId) return;
        void this.applyLocalEvent(event.threadId, event.turnId, event.kind ?? "", event.payload);
      }));
      this.disposers.push(ctx.on("thread/after-turn", (event: {
        threadId: string; turnId: string; status: "completed" | "cancelled" | "failed" | "indeterminate"; text?: string;
      }) => {
        void this.onAfterTurn(event);
      }));
      this.disposers.push(ctx.on("thread/work-item.settled", (event: {
        threadId: string; turnId: string; status: "completed" | "cancelled" | "failed" | "indeterminate";
      }) => {
        void this.onWorkItemSettled(event);
      }));
    }
    const flushInterval = options.flushIntervalMs ?? 5_000;
    if (flushInterval > 0) {
      this.timer = setInterval(() => {
        if (this.disposed) return;
        this.sweepExpiredLinks();
        void this.flushOutbox(undefined, false);
      }, flushInterval);
      (this.timer as unknown as { unref?: () => void }).unref?.();
    }
  }

  private instanceId(): string {
    return this.getInstanceId();
  }

  private enabled(): boolean {
    return this.config?.teamRemote?.enabled === true;
  }

  private ensureEnabled(): void {
    if (!this.enabled()) {
      throw new RpcError("team-remote-disabled", "remote team is disabled on this instance");
    }
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private requireObject(payload: unknown): Record<string, unknown> {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new RpcError("invalid-payload", "team remote payload must be an object");
    }
    return payload as Record<string, unknown>;
  }

  private requiredString(payload: Record<string, unknown>, field: string, max = 500): string {
    const value = payload[field];
    if (typeof value !== "string" || !value.trim() || value.length > max) {
      throw new RpcError("invalid-payload", `${field} must be a non-empty string`);
    }
    return value.trim();
  }

  private optionalString(payload: Record<string, unknown>, field: string, max = 500): string | undefined {
    const value = payload[field];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim() || value.length > max) {
      throw new RpcError("invalid-payload", `${field} must be a non-empty string`);
    }
    return value.trim();
  }

  private linkRows(linkId: string): TeamRemoteLinkRow[] {
    return this.db.transaction((db) => db.all<TeamRemoteLinkRow>(
      "SELECT * FROM team_remote_links WHERE link_id = ? ORDER BY created_at ASC, id ASC",
      [linkId],
    ), "deferred");
  }

  private assertTrustedSource(linkId: string, sourceInstanceId: string, leadThreadId?: string): void {
    if (!linkId || !sourceInstanceId) {
      throw new RpcError("invalid-payload", "linkId and Hub-stamped sourceInstanceId are required");
    }
    const opened = this.openedLinks.get(linkId);
    if (opened && (opened.sourceInstanceId !== sourceInstanceId
      || (leadThreadId !== undefined && opened.leadThreadId !== leadThreadId))) {
      throw new RpcError("DELIVERY_DENIED", "team link is already bound to different identities");
    }
    const rows = this.linkRows(linkId);
    if (rows.some((row) => row.source_instance_id !== sourceInstanceId)) {
      throw new RpcError("DELIVERY_DENIED", "team link belongs to a different source instance");
    }
    if (leadThreadId !== undefined && rows.some((row) => row.lead_thread_id !== leadThreadId)) {
      throw new RpcError("DELIVERY_DENIED", "team link belongs to a different lead thread");
    }
  }

  private requireLinkMember(
    linkId: string,
    sourceInstanceId: string,
    leadThreadId: string,
    memberThreadId: string,
  ): TeamRemoteLinkRow {
    this.assertTrustedSource(linkId, sourceInstanceId, leadThreadId);
    const row = this.db.transaction((db) => db.get<TeamRemoteLinkRow>(
      "SELECT * FROM team_remote_links WHERE link_id = ? AND source_instance_id = ? AND lead_thread_id = ? AND member_thread_id = ?",
      [linkId, sourceInstanceId, leadThreadId, memberThreadId],
    ), "deferred");
    if (!row) throw new RpcError("team-member-not-found", "remote member link not found");
    return row;
  }

  private touchLinks(linkId: string): void {
    if (!linkId) return;
    const timestamp = this.nowIso();
    this.db.transaction((db) => {
      db.run("UPDATE team_remote_links SET last_seen_at = ?, updated_at = ? WHERE link_id = ?", [timestamp, timestamp, linkId]);
    }, "immediate");
    const opened = this.openedLinks.get(linkId);
    if (opened) this.openedLinks.set(linkId, opened);
  }

  private rpcThreadDto(threadId: string): Record<string, unknown> | undefined {
    const thread = this.threads.core.getThread(threadId);
    if (!thread) return undefined;
    return this.db.transaction((db) => ({
      ...toRpcThread(thread, firstProfileId(db, thread.id)),
      hasConversation: threadHasConversation(db, thread.id),
    }), "deferred");
  }

  private configuredAgent(agentName: string): { agent: string; driver: string; model?: string } | undefined {
    const configured = this.config?.agents ?? {};
    const exact = configured[agentName];
    if (exact) return { agent: agentName, driver: exact.driver, ...(exact.model ? { model: exact.model } : {}) };
    const byDriver = Object.entries(configured).find(([, entry]) => entry.driver === agentName);
    if (byDriver) {
      const [name, entry] = byDriver;
      return { agent: name, driver: entry.driver, ...(entry.model ? { model: entry.model } : {}) };
    }
    const template = getAgentTemplate(agentName);
    if (template) return { agent: agentName, driver: template.driver };
    return undefined;
  }

  private defaultAgent(): { agent: string; driver: string; model?: string } {
    const configured = this.config?.agents ?? {};
    const first = Object.entries(configured)[0];
    if (first) {
      const [name, entry] = first;
      return { agent: name, driver: entry.driver, ...(entry.model ? { model: entry.model } : {}) };
    }
    throw new RpcError("team-agent-unavailable", "no agent is configured on the remote instance");
  }

  private selectWorkspace(payload: Record<string, unknown>): string {
    const requested = typeof payload.workspaceId === "string" ? payload.workspaceId.trim() : undefined;
    if (payload.workspaceId !== undefined && !requested) {
      throw new RpcError("team-remote-unavailable", "workspaceId must not be blank");
    }
    const row = this.db.transaction((db) => {
      if (requested) {
        return db.get<{ id: string }>("SELECT id FROM workspaces WHERE id = ?", [requested]);
      }
      return db.get<{ id: string }>(
        `SELECT id FROM workspaces WHERE kind <> 'dedicated'
         ORDER BY CASE kind WHEN 'registered' THEN 0 ELSE 1 END, created_at ASC, id ASC LIMIT 1`,
      );
    }, "deferred");
    if (!row) throw new RpcError("team-remote-unavailable", "no usable workspace is available on the remote instance");
    return row.id;
  }

  private roleInputFromPayload(payload: Record<string, unknown>): TeamRoleResolutionInput {
    const input: TeamRoleResolutionInput = {};
    if (payload.roleTemplateId !== undefined) {
      if (typeof payload.roleTemplateId !== "string") throw new RpcError("team-role-invalid", "roleTemplateId must be a string");
      input.roleTemplateId = payload.roleTemplateId;
    }
    if (payload.roleName !== undefined) {
      if (typeof payload.roleName !== "string") throw new RpcError("team-role-invalid", "roleName must be a string");
      input.roleName = payload.roleName;
    }
    if (payload.rolePrompt !== undefined) {
      if (typeof payload.rolePrompt !== "string") throw new RpcError("team-role-invalid", "rolePrompt must be a string");
      input.rolePrompt = payload.rolePrompt;
    }
    if (payload.readOnly !== undefined) {
      if (typeof payload.readOnly !== "boolean") throw new RpcError("team-role-invalid", "readOnly must be a boolean");
      input.readOnly = payload.readOnly;
    }
    return input;
  }

  private resolveRoleForRemote(payload: Record<string, unknown>) {
    return this.db.transaction((db) => resolveRoleSnapshot(db, this.roleInputFromPayload(payload)), "deferred");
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

  private threadUsable(threadId: string): { title: string } {
    const thread = this.threads.core.getThread(threadId);
    if (!thread) throw new RpcError("team-member-not-found", "member thread not found");
    if (thread.usage === "team-internal") {
      throw new RpcError("team-member-internal", "internal team threads cannot become members");
    }
    if (thread.kind !== "session" && thread.kind !== "direct") {
      throw new RpcError("team-member-kind-unsupported", "only session and direct threads can join a team");
    }
    if (thread.archived) throw new RpcError("team-member-archived", "member thread is archived");
    if (recordValue(thread.policy).status === "deleting") {
      throw new RpcError("team-member-unavailable", "member thread is deleting");
    }
    const localMember = this.db.transaction((db) => db.get<{ id: string }>(
      "SELECT id FROM team_members WHERE member_thread_id = ? LIMIT 1", [threadId],
    ), "deferred");
    if (localMember) {
      throw new RpcError("team-member-conflict", "member thread already belongs to a local team");
    }
    return { title: thread.title?.trim() ?? "" };
  }

  setSender(sender: TeamRemoteSender): void {
    this.sender = sender;
    if (sender.isReady ? sender.isReady() : true) void this.flushOutbox(undefined, true);
  }

  onTransportReady(): void {
    if (this.disposed) return;
    this.sweepExpiredLinks();
    void this.flushOutbox(undefined, true);
  }

  async handleOpen(request: TeamRemoteOpenRequest): Promise<unknown> {
    this.ensureEnabled();
    if (!request || typeof request.linkId !== "string" || !request.linkId
      || typeof request.leadThreadId !== "string" || !request.leadThreadId
      || typeof request.sourceInstanceId !== "string" || !request.sourceInstanceId) {
      throw new RpcError("invalid-payload", "team open requires linkId, leadThreadId, and sourceInstanceId");
    }
    const rows = this.linkRows(request.linkId);
    if (rows.some((row) => row.source_instance_id !== request.sourceInstanceId
      || row.lead_thread_id !== request.leadThreadId)) {
      throw new RpcError("DELIVERY_DENIED", "team linkId is already bound to different identities");
    }
    const opened = this.openedLinks.get(request.linkId);
    if (opened && (opened.sourceInstanceId !== request.sourceInstanceId || opened.leadThreadId !== request.leadThreadId)) {
      throw new RpcError("DELIVERY_DENIED", "team linkId is already bound to different identities");
    }
    this.openedLinks.set(request.linkId, {
      sourceInstanceId: request.sourceInstanceId,
      leadThreadId: request.leadThreadId,
    });
    this.touchLinks(request.linkId);
    void this.flushOutbox(request.linkId, true);
    return { ok: true, linkId: request.linkId, instanceId: this.instanceId() };
  }

  async handleCall(request: TeamRemoteCallRequest): Promise<unknown> {
    this.ensureEnabled();
    if (!isAllowedTeamRemoteMethod(request.method)) {
      throw new RpcError("team-remote-method-denied", `team remote method is not allowed: ${String(request.method)}`);
    }
    if (!request || typeof request.linkId !== "string" || !request.linkId
      || typeof request.sourceInstanceId !== "string" || !request.sourceInstanceId) {
      throw new RpcError("invalid-payload", "team call requires linkId and Hub-stamped sourceInstanceId");
    }
    const method = request.method as TeamRemoteMethod;
    const payload = request.payload === undefined ? {} : this.requireObject(request.payload);
    switch (method) {
      case "catalog": {
        this.assertTrustedSource(request.linkId, request.sourceInstanceId);
        this.touchLinks(request.linkId);
        const workspaces = this.db.transaction((db) => db.all<{ id: string; name: string; path: string }>(
          `SELECT id, name, path FROM workspaces WHERE kind <> 'dedicated' ORDER BY created_at ASC, id ASC LIMIT 200`,
        ), "deferred");
        return {
          instanceId: this.instanceId(),
          agents: Object.keys(this.config?.agents ?? {}),
          workspaces,
        };
      }
      case "member.create":
        return this.memberCreate(request.linkId, request.sourceInstanceId, payload);
      case "member.attach":
        return this.memberAttach(request.linkId, request.sourceInstanceId, payload);
      case "member.detach":
        return this.memberDetach(request.linkId, request.sourceInstanceId, payload);
      case "dispatch":
        return this.dispatch(request.linkId, request.sourceInstanceId, payload);
      case "member.read":
        return this.memberRead(request.linkId, request.sourceInstanceId, payload);
      case "reconcile":
        return this.reconcile(request.linkId, request.sourceInstanceId, payload);
      case "ack":
        return this.ack(request.linkId, request.sourceInstanceId, payload);
      default:
        throw new RpcError("team-remote-method-denied", `team remote method is not allowed: ${method}`);
    }
  }

  private memberCreate(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): unknown {
    const leadThreadId = this.requiredString(payload, "leadThreadId", 200);
    this.assertTrustedSource(linkId, sourceInstanceId, leadThreadId);
    const requestId = this.optionalString(payload, "requestId", 200);
    if (requestId) {
      const replay = this.db.transaction((db) => db.get<TeamRemoteLinkRow>(
        `SELECT * FROM team_remote_links
         WHERE source_instance_id = ? AND lead_thread_id = ? AND request_id = ? LIMIT 1`,
        [sourceInstanceId, leadThreadId, requestId],
      ), "deferred");
      if (replay) {
        return {
          alreadyMember: true,
          memberThreadId: replay.member_thread_id,
          label: replay.label,
          memberInstanceId: this.instanceId(),
          linkId,
          thread: this.rpcThreadDto(replay.member_thread_id),
        };
      }
    }
    const role = this.resolveRoleForRemote(payload);
    const labelRaw = typeof payload.label === "string" ? payload.label.trim() : "";
    if (payload.label !== undefined && (typeof payload.label !== "string" || !labelRaw || labelRaw.length > 500)) {
      throw new RpcError("team-invalid-label", "member label must be 1..500 characters");
    }
    const label = labelRaw || "Worker";
    const requestedAgent = typeof payload.agent === "string" ? payload.agent.trim() : "";
    const selected = requestedAgent ? this.configuredAgent(requestedAgent) : this.defaultAgent();
    if (!selected) throw new RpcError("team-agent-unavailable", `agent is not available: ${requestedAgent}`);
    const requestedModel = typeof payload.model === "string" ? payload.model.trim() : undefined;
    const requestedEffort = typeof payload.effort === "string" ? payload.effort.trim() : undefined;
    if (payload.model !== undefined && (!requestedModel || requestedModel.length > 200)) {
      throw new RpcError("team-invalid-options", "model must not be blank");
    }
    if (payload.effort !== undefined && (!requestedEffort || requestedEffort.length > 100)) {
      throw new RpcError("team-invalid-options", "effort must not be blank");
    }
    const model = requestedModel ?? selected.model;
    const workspaceId = this.selectWorkspace(payload);
    const target = {
      agent: selected.agent,
      ...(model ? { model } : {}),
      ...(requestedEffort ? { effort: requestedEffort } : {}),
    };
    let bundle: ReturnType<ThreadsPlugin["core"]["createBundle"]>;
    try {
      bundle = this.threads.core.createBundle({
        ownerInstanceId: this.instanceId(),
        thread: {
          kind: "session",
          title: label,
          policy: { switch: target },
        },
        workspace: { id: workspaceId },
        members: [{
          profile: {
            ensure: {
              name: label,
              agent: selected.agent,
              driver: selected.driver,
              ...(model ? { model } : {}),
              ...(requestedEffort ? { effort: requestedEffort } : {}),
            },
          },
          role: "lead",
        }],
      });
    } catch (error) {
      if (error instanceof RpcError && error.code === "dedicated-workspace-restricted") {
        throw new RpcError("team-remote-unavailable", "remote workspace cannot host a new member");
      }
      throw error;
    }
    const profileId = bundle.members[0]?.profileId;
    try {
      const timestamp = this.nowIso();
      const rowId = newId("trl");
      const created = this.db.transaction((db) => {
        db.run(
          `INSERT INTO team_remote_links(
             id, link_id, source_instance_id, lead_thread_id, member_thread_id, kind, label,
             role_template_id, role_name, role_prompt, role_read_only, request_id,
             created_at, updated_at, last_seen_at
           ) VALUES (?, ?, ?, ?, ?, 'worker', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            rowId, linkId, sourceInstanceId, leadThreadId, bundle.thread.id, label,
            role?.templateId ?? null, role?.name ?? null, role?.prompt ?? null, role ? (role.readOnly ? 1 : 0) : 0,
            requestId ?? null, timestamp, timestamp, timestamp,
          ],
        );
        return db.get<TeamRemoteLinkRow>("SELECT * FROM team_remote_links WHERE id = ?", [rowId])!;
      }, "immediate");
      return {
        alreadyMember: false,
        memberThreadId: created.member_thread_id,
        label: created.label,
        memberInstanceId: this.instanceId(),
        linkId,
        member: toRemoteMemberDto(created, this.instanceId()),
        thread: this.rpcThreadDto(created.member_thread_id),
      };
    } catch (insertError) {
      const replay = this.db.transaction((db) => {
        db.run("DELETE FROM threads WHERE id = ?", [bundle.thread.id]);
        if (profileId) {
          db.run(
            "DELETE FROM profiles WHERE id = ? AND NOT EXISTS (SELECT 1 FROM members WHERE profile_id = ?)",
            [profileId, profileId],
          );
        }
        if (!requestId) return undefined;
        return db.get<TeamRemoteLinkRow>(
          `SELECT * FROM team_remote_links
           WHERE source_instance_id = ? AND lead_thread_id = ? AND request_id = ? LIMIT 1`,
          [sourceInstanceId, leadThreadId, requestId],
        );
      }, "immediate");
      if (replay) {
        return {
          alreadyMember: true,
          memberThreadId: replay.member_thread_id,
          label: replay.label,
          memberInstanceId: this.instanceId(),
          linkId,
          thread: this.rpcThreadDto(replay.member_thread_id),
        };
      }
      throw insertError;
    }
  }

  private memberAttach(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): unknown {
    const leadThreadId = this.requiredString(payload, "leadThreadId", 200);
    const memberThreadId = this.requiredString(payload, "memberThreadId", 200);
    this.assertTrustedSource(linkId, sourceInstanceId, leadThreadId);
    const labelRaw = typeof payload.label === "string" ? payload.label.trim() : undefined;
    if (payload.label !== undefined && (typeof payload.label !== "string" || !labelRaw || labelRaw.length > 500)) {
      throw new RpcError("team-invalid-label", "member label must be 1..500 characters");
    }
    const roleProvided = payload.roleTemplateId !== undefined || payload.roleName !== undefined
      || payload.rolePrompt !== undefined || payload.readOnly !== undefined;
    const existing = this.db.transaction((db) => db.get<TeamRemoteLinkRow>(
      "SELECT * FROM team_remote_links WHERE member_thread_id = ? LIMIT 1",
      [memberThreadId],
    ), "deferred");
    if (existing) {
      if (existing.source_instance_id !== sourceInstanceId || existing.lead_thread_id !== leadThreadId) {
        throw new RpcError("team-member-conflict", "member thread already belongs to another team");
      }
      const nextLabel = labelRaw ?? existing.label;
      const snapshot = roleProvided ? this.resolveRoleForRemote(payload) : undefined;
      const nextTemplate = snapshot !== undefined ? snapshot?.templateId ?? null : existing.role_template_id;
      const nextName = snapshot !== undefined ? snapshot?.name ?? null : existing.role_name;
      const nextPrompt = snapshot !== undefined ? snapshot?.prompt ?? null : existing.role_prompt;
      const nextReadOnly = snapshot !== undefined ? (snapshot?.readOnly ? 1 : 0) : existing.role_read_only;
      const changed = nextLabel !== existing.label || nextTemplate !== existing.role_template_id
        || nextName !== existing.role_name || nextPrompt !== existing.role_prompt
        || nextReadOnly !== existing.role_read_only || existing.link_id !== linkId;
      if (changed) {
        this.db.transaction((db) => db.run(
          `UPDATE team_remote_links
           SET link_id = ?, label = ?, role_template_id = ?, role_name = ?, role_prompt = ?,
               role_read_only = ?, updated_at = ?, last_seen_at = ?
           WHERE id = ?`,
          [linkId, nextLabel, nextTemplate, nextName, nextPrompt, nextReadOnly, this.nowIso(), this.nowIso(), existing.id],
        ), "immediate");
      }
      return {
        alreadyMember: true,
        updated: changed,
        memberThreadId,
        label: nextLabel,
        memberInstanceId: this.instanceId(),
        linkId,
        thread: this.rpcThreadDto(memberThreadId),
      };
    }
    const usable = this.threadUsable(memberThreadId);
    const target = this.db.transaction((db) => this.resolveWorkingMember(db, memberThreadId), "deferred");
    if (!target) throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
    const role = this.resolveRoleForRemote(payload);
    const label = (labelRaw || usable.title || "Partner").slice(0, 500);
    const timestamp = this.nowIso();
    const rowId = newId("trl");
    const created = this.db.transaction((db) => {
      db.run(
        `INSERT INTO team_remote_links(
           id, link_id, source_instance_id, lead_thread_id, member_thread_id, kind, label,
           role_template_id, role_name, role_prompt, role_read_only, request_id,
           created_at, updated_at, last_seen_at
         ) VALUES (?, ?, ?, ?, ?, 'partner', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        [
          rowId, linkId, sourceInstanceId, leadThreadId, memberThreadId, label,
          role?.templateId ?? null, role?.name ?? null, role?.prompt ?? null, role ? (role.readOnly ? 1 : 0) : 0,
          timestamp, timestamp, timestamp,
        ],
      );
      return db.get<TeamRemoteLinkRow>("SELECT * FROM team_remote_links WHERE id = ?", [rowId])!;
    }, "immediate");
    return {
      alreadyMember: false,
      updated: false,
      memberThreadId: created.member_thread_id,
      label: created.label,
      memberInstanceId: this.instanceId(),
      linkId,
      member: toRemoteMemberDto(created, this.instanceId()),
      thread: this.rpcThreadDto(memberThreadId),
    };
  }

  private async memberDetach(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): Promise<unknown> {
    const leadThreadId = this.requiredString(payload, "leadThreadId", 200);
    const memberThreadId = this.requiredString(payload, "memberThreadId", 200);
    const row = this.requireLinkMember(linkId, sourceInstanceId, leadThreadId, memberThreadId);
    this.touchLinks(linkId);
    let stoppedTurnId: string | undefined;
    if (payload.stopActiveTurn === true) {
      const turns = this.db.transaction((db) => db.all<{ id: string; status: string }>(
        `SELECT id, status FROM turns
         WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY created_at ASC, id ASC`,
        [memberThreadId],
      ), "deferred");
      for (const turn of turns) {
        if (this.threads.scheduler) await this.threads.scheduler.cancel(turn.id);
        else this.threads.core.cancel(turn.id, "detached from team");
        stoppedTurnId ??= turn.id;
      }
    }
    const timestamp = this.nowIso();
    const removed = this.db.transaction((db) => {
      const result = db.run("DELETE FROM team_remote_links WHERE id = ?", [row.id]);
      db.run(
        `UPDATE team_remote_outbox SET acked_at = ?, updated_at = ?
         WHERE acked_at IS NULL AND link_id = ? AND dispatch_id IN (
           SELECT id FROM team_remote_dispatches WHERE member_thread_id = ? AND link_id = ?
         )`,
        [timestamp, timestamp, linkId, memberThreadId, linkId],
      );
      return Number(result.changes) > 0;
    }, "immediate");
    return { detached: removed, ...(stoppedTurnId ? { stoppedTurnId } : {}) };
  }

  private async dispatch(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): Promise<unknown> {
    const leadThreadId = this.requiredString(payload, "leadThreadId", 200);
    const memberThreadId = this.requiredString(payload, "memberThreadId", 200);
    const dispatchId = this.requiredString(payload, "dispatchId", 200);
    const deliveryRequestId = this.requiredString(payload, "deliveryRequestId", 200);
    const requestId = this.requiredString(payload, "requestId", 200);
    const text = typeof payload.text === "string" ? payload.text : "";
    if (!text.trim()) throw new RpcError("team-dispatch-invalid", "dispatch text must not be blank");
    const source = payload.source === "user_mention" || payload.source === "lead_tool" ? payload.source : "lead_tool";
    const promptPreview = cleanPreview(text);
    this.requireLinkMember(linkId, sourceInstanceId, leadThreadId, memberThreadId);
    this.touchLinks(linkId);
    const fingerprint = dispatchFingerprint(leadThreadId, text, [memberThreadId]);
    const target = this.db.transaction((db) => this.resolveWorkingMember(db, memberThreadId), "deferred");
    if (!target) throw new RpcError("team-member-unavailable", "member thread has no usable working profile");
    const existing = this.db.transaction((db) => db.get<TeamRemoteDispatchRow>(
      `SELECT * FROM team_remote_dispatches
       WHERE delivery_request_id = ? OR (member_thread_id = ? AND request_id = ?) LIMIT 1`,
      [deliveryRequestId, memberThreadId, requestId],
    ), "deferred");
    let row: TeamRemoteDispatchRow;
    let created = false;
    if (existing) {
      if (existing.source_instance_id !== sourceInstanceId || existing.lead_thread_id !== leadThreadId
        || existing.member_thread_id !== memberThreadId || existing.request_fingerprint !== fingerprint
        || existing.delivery_request_id !== deliveryRequestId) {
        throw new RpcError("team-idempotency-conflict", "dispatch request conflicts with an existing delivery");
      }
      row = existing;
      if (row.member_turn_id) {
        return {
          dispatchId: row.id,
          memberTurnId: row.member_turn_id,
          status: row.status,
          revision: row.revision,
          memberInstanceId: this.instanceId(),
          memberThreadId: row.member_thread_id,
          leadThreadId: row.lead_thread_id,
        };
      }
    } else {
      const timestamp = this.nowIso();
      const rowId = dispatchId || newId("trd");
      try {
        row = this.db.transaction((db) => {
          db.run(
            `INSERT INTO team_remote_dispatches(
               id, link_id, source_instance_id, lead_thread_id, member_thread_id, member_turn_id,
               request_id, delivery_request_id, request_fingerprint, source, prompt_preview,
               status, revision, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 'delivered', 1, ?, ?)`,
            [
              rowId, linkId, sourceInstanceId, leadThreadId, memberThreadId,
              requestId, deliveryRequestId, fingerprint, source, promptPreview, timestamp, timestamp,
            ],
          );
          return db.get<TeamRemoteDispatchRow>("SELECT * FROM team_remote_dispatches WHERE id = ?", [rowId])!;
        }, "immediate");
        created = true;
      } catch (error) {
        const raced = this.db.transaction((db) => db.get<TeamRemoteDispatchRow>(
          `SELECT * FROM team_remote_dispatches
           WHERE delivery_request_id = ? OR (member_thread_id = ? AND request_id = ?) LIMIT 1`,
          [deliveryRequestId, memberThreadId, requestId],
        ), "deferred");
        if (!raced) throw error;
        row = raced;
        if (row.member_turn_id) {
          return {
            dispatchId: row.id,
            memberTurnId: row.member_turn_id,
            status: row.status,
            revision: row.revision,
            memberInstanceId: this.instanceId(),
            memberThreadId: row.member_thread_id,
            leadThreadId: row.lead_thread_id,
          };
        }
      }
    }
    try {
      const delivered = await this.threads.directedDelivery.deliver({
        instanceId: this.instanceId(),
        threadId: memberThreadId,
        memberId: target.memberId,
        text,
        requestId: deliveryRequestId,
        source: "lead",
        metadata: {
          fromLead: {
            leadThreadId,
            dispatchId: row.id,
            source,
            remote: true,
            sourceInstanceId,
          },
        },
      });
      const updated = this.db.transaction((db) => {
        db.run(
          "UPDATE team_remote_dispatches SET member_turn_id = COALESCE(member_turn_id, ?), updated_at = ? WHERE id = ?",
          [delivered.turnId, this.nowIso(), row.id],
        );
        return db.get<TeamRemoteDispatchRow>("SELECT * FROM team_remote_dispatches WHERE id = ?", [row.id])!;
      }, "immediate");
      row = updated;
      return {
        dispatchId: row.id,
        memberTurnId: row.member_turn_id ?? delivered.turnId,
        status: row.status,
        revision: row.revision,
        memberInstanceId: this.instanceId(),
        memberThreadId: row.member_thread_id,
        leadThreadId: row.lead_thread_id,
        replayed: !created || delivered.replayed,
      };
    } catch (error) {
      if (created || !existing) {
        this.db.transaction((db) => db.run(
          "DELETE FROM team_remote_dispatches WHERE id = ? AND member_turn_id IS NULL",
          [row.id],
        ), "immediate");
      }
      if (error instanceof RpcError) throw error;
      throw new RpcError("team-dispatch-failed", error instanceof Error ? error.message : "dispatch failed");
    }
  }

  private memberRead(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): unknown {
    const leadThreadId = this.requiredString(payload, "leadThreadId", 200);
    const memberThreadId = this.requiredString(payload, "memberThreadId", 200);
    const link = this.requireLinkMember(linkId, sourceInstanceId, leadThreadId, memberThreadId);
    this.touchLinks(linkId);
    const afterSeq = typeof payload.afterSeq === "number" && Number.isFinite(payload.afterSeq) && payload.afterSeq >= 0
      ? Math.floor(payload.afterSeq) : 0;
    const limit = typeof payload.limit === "number" && Number.isFinite(payload.limit)
      ? Math.min(200, Math.max(1, Math.floor(payload.limit))) : 50;
    const data = this.db.transaction((db) => {
      const rows = db.all<{
        id: number; seq: number; thread_id: string; turn_id: string | null; work_item_id: string | null;
        kind: string; actor: string; payload_json: string; created_at: string;
      }>(
        "SELECT * FROM events WHERE thread_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
        [memberThreadId, afterSeq, limit + 1],
      );
      const hasMore = rows.length > limit;
      const events = rows.slice(0, limit).map((row) => toRpcEvent({
        id: row.id, seq: row.seq, threadId: row.thread_id, turnId: row.turn_id ?? undefined,
        workItemId: row.work_item_id ?? undefined, kind: row.kind, actor: row.actor,
        payload: parseJsonRecord(row.payload_json), createdAt: row.created_at,
      } as never));
      const dispatches = db.all<TeamRemoteDispatchRow>(
        `SELECT * FROM team_remote_dispatches
         WHERE link_id = ? AND lead_thread_id = ? AND member_thread_id = ?
         ORDER BY created_at DESC, id DESC LIMIT 20`,
        [linkId, leadThreadId, memberThreadId],
      ).reverse();
      const activeTurn = db.get<{ id: string; status: string }>(
        `SELECT id, status FROM turns WHERE thread_id = ? AND status NOT IN ('completed', 'failed', 'cancelled', 'indeterminate')
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [memberThreadId],
      );
      return {
        linkId,
        memberThreadId,
        label: link.label,
        events,
        ...(hasMore && events.at(-1) ? { nextSeq: events.at(-1)!.seq } : {}),
        hasMore,
        ...(activeTurn ? { activeTurn } : {}),
        dispatches: dispatches.map((row) => this.remoteDispatchState(row)),
        thread: this.rpcThreadDto(memberThreadId),
        memberInstanceId: this.instanceId(),
      };
    }, "deferred");
    return data;
  }

  private reconcile(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): unknown {
    const leadThreadId = this.requiredString(payload, "leadThreadId", 200);
    const memberThreadId = typeof payload.memberThreadId === "string" && payload.memberThreadId.trim()
      ? payload.memberThreadId.trim() : undefined;
    this.assertTrustedSource(linkId, sourceInstanceId, leadThreadId);
    this.touchLinks(linkId);
    const data = this.db.transaction((db) => {
      const links = memberThreadId
        ? db.all<TeamRemoteLinkRow>(
            `SELECT * FROM team_remote_links
             WHERE link_id = ? AND source_instance_id = ? AND lead_thread_id = ? AND member_thread_id = ?`,
            [linkId, sourceInstanceId, leadThreadId, memberThreadId],
          )
        : db.all<TeamRemoteLinkRow>(
            `SELECT * FROM team_remote_links
             WHERE link_id = ? AND source_instance_id = ? AND lead_thread_id = ?`,
            [linkId, sourceInstanceId, leadThreadId],
          );
      const dispatches = db.all<TeamRemoteDispatchRow>(
        `SELECT * FROM team_remote_dispatches
         WHERE link_id = ? AND source_instance_id = ? AND lead_thread_id = ?
           ${memberThreadId ? "AND member_thread_id = ?" : ""}
         ORDER BY created_at ASC, id ASC LIMIT 500`,
        memberThreadId
          ? [linkId, sourceInstanceId, leadThreadId, memberThreadId]
          : [linkId, sourceInstanceId, leadThreadId],
      );
      return {
        instanceId: this.instanceId(),
        linkId,
        links: links.map((row) => ({
          memberThreadId: row.member_thread_id,
          leadThreadId: row.lead_thread_id,
          label: row.label,
          kind: row.kind,
          updatedAt: row.updated_at,
        })),
        dispatches: dispatches.map((row) => this.remoteDispatchState(row)),
      };
    }, "deferred");
    void this.flushOutbox(linkId, true);
    return data;
  }

  private ack(linkId: string, sourceInstanceId: string, payload: Record<string, unknown>): unknown {
    const dispatchId = this.requiredString(payload, "dispatchId", 200);
    const kind = typeof payload.kind === "string" && payload.kind.trim() ? payload.kind.trim() : "dispatch.status";
    const revision = typeof payload.revision === "number" && Number.isFinite(payload.revision)
      ? Math.max(0, Math.floor(payload.revision)) : Number.MAX_SAFE_INTEGER;
    this.assertTrustedSource(linkId, sourceInstanceId);
    this.touchLinks(linkId);
    const timestamp = this.nowIso();
    const changed = this.db.transaction((db) => {
      const result = db.run(
        `UPDATE team_remote_outbox SET acked_at = ?, updated_at = ?
         WHERE dispatch_id = ? AND kind = ? AND acked_at IS NULL AND revision <= ?`,
        [timestamp, timestamp, dispatchId, kind, revision],
      );
      return Number(result.changes);
    }, "immediate");
    return { acked: true, changed };
  }

  async handleEvent(request: TeamRemoteEventRequest): Promise<void> {
    if (!request || typeof request.linkId !== "string" || typeof request.sourceInstanceId !== "string") return;
    try {
      this.ensureEnabled();
      this.assertTrustedSource(request.linkId, request.sourceInstanceId);
      this.touchLinks(request.linkId);
    } catch {
      // Drop untrusted or disabled event frames.
    }
  }

  async onLinkClosed(event: TeamRemoteLinkClosedEvent): Promise<void> {
    if (!event?.linkId) return;
    this.openedLinks.delete(event.linkId);
  }

  async onDisconnected(): Promise<void> {
    // Rows stay durable; reconnect/transport-ready forces the outbox to flush.
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    for (const dispose of this.disposers.splice(0).reverse()) dispose();
    this.openedLinks.clear();
    this.sender = null;
  }

  private remoteDispatchState(row: TeamRemoteDispatchRow): Record<string, unknown> {
    return {
      id: row.id,
      dispatchId: row.id,
      instanceId: row.source_instance_id,
      leadThreadId: row.lead_thread_id,
      memberThreadId: row.member_thread_id,
      memberInstanceId: this.instanceId(),
      requestId: row.request_id,
      deliveryRequestId: row.delivery_request_id,
      source: row.source,
      promptPreview: row.prompt_preview,
      ...(row.member_turn_id ? { memberTurnId: row.member_turn_id } : {}),
      status: row.status,
      ...(row.result_summary !== null ? { resultSummary: row.result_summary } : {}),
      ...(row.error !== null ? { error: row.error } : {}),
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private dispatchEventPayload(row: TeamRemoteDispatchRow): Record<string, unknown> {
    return {
      dispatchId: row.id,
      leadThreadId: row.lead_thread_id,
      memberThreadId: row.member_thread_id,
      requestId: row.request_id,
      deliveryRequestId: row.delivery_request_id,
      ...(row.member_turn_id ? { memberTurnId: row.member_turn_id } : {}),
      status: row.status,
      ...(row.result_summary !== null ? { resultSummary: row.result_summary } : {}),
      ...(row.error !== null ? { error: row.error } : {}),
      revision: row.revision,
      memberInstanceId: this.instanceId(),
    };
  }

  private enqueueOutbox(input: {
    dispatchId: string; linkId: string; kind: string; payload: Record<string, unknown>; revision: number;
  }): void {
    const timestamp = this.nowIso();
    const nextAttempt = new Date(this.nowMs()).toISOString();
    this.db.transaction((db) => {
      db.run(
        `INSERT INTO team_remote_outbox(
           id, dispatch_id, link_id, kind, payload_json, revision, attempts, next_attempt_at, acked_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)
         ON CONFLICT(dispatch_id, kind) DO UPDATE SET
           link_id = excluded.link_id,
           payload_json = excluded.payload_json,
           revision = excluded.revision,
           attempts = 0,
           next_attempt_at = excluded.next_attempt_at,
           acked_at = NULL,
           updated_at = excluded.updated_at`,
        [
          newId("tro"), input.dispatchId, input.linkId, input.kind, JSON.stringify(input.payload),
          input.revision, nextAttempt, timestamp, timestamp,
        ],
      );
    }, "immediate");
  }

  async flushOutbox(linkId?: string, force = false): Promise<void> {
    if (this.disposed || !this.enabled()) return;
    const sender = this.sender;
    if (!sender) return;
    if (sender.isReady && !sender.isReady()) return;
    const now = this.nowMs();
    const nowIso = new Date(now).toISOString();
    const rows = this.db.transaction((db) => {
      const rows = linkId
        ? db.all<TeamRemoteOutboxRow>(
            `SELECT * FROM team_remote_outbox
             WHERE acked_at IS NULL AND link_id = ? ${force ? "" : "AND next_attempt_at <= ?"}
             ORDER BY created_at ASC, id ASC LIMIT 200`,
            force ? [linkId] : [linkId, nowIso],
          )
        : db.all<TeamRemoteOutboxRow>(
            `SELECT * FROM team_remote_outbox
             WHERE acked_at IS NULL ${force ? "" : "AND next_attempt_at <= ?"}
             ORDER BY created_at ASC, id ASC LIMIT 200`,
            force ? [] : [nowIso],
          );
      return rows;
    }, "deferred");
    for (const row of rows) {
      const payload = parseJsonRecord(row.payload_json);
      let failed = false;
      try {
        sender.sendEvent(TEAM_TUNNEL.TEAM_EVENT, {
          linkId: row.link_id,
          event: row.kind,
          payload,
        });
      } catch {
        failed = true;
      }
      const attempts = row.attempts + 1;
      const delay = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** Math.min(attempts - 1, 16)));
      const nextAttempt = new Date(now + delay).toISOString();
      this.db.transaction((db) => {
        db.run(
          `UPDATE team_remote_outbox
           SET attempts = ?, next_attempt_at = ?, updated_at = ?
           WHERE id = ? AND acked_at IS NULL`,
          [attempts, nextAttempt, new Date(this.nowMs()).toISOString(), row.id],
        );
      }, "immediate");
      if (failed) continue;
    }
  }

  private async updateRemoteDispatchStatus(
    dispatchId: string,
    status: TeamDispatchStatus,
    outcome: { resultSummary?: string; error?: string } = {},
  ): Promise<void> {
    let changed: TeamRemoteDispatchRow | undefined;
    this.db.transaction((db) => {
      const row = db.get<TeamRemoteDispatchRow>("SELECT * FROM team_remote_dispatches WHERE id = ?", [dispatchId]);
      if (!row) return;
      if (isTerminalDispatch(row.status)) return;
      const resultSummary = status === "completed" ? outcome.resultSummary : undefined;
      const errorText = status === "failed" || status === "stopped"
        ? (outcome.error ?? (status === "stopped" ? "member turn stopped" : "member turn failed"))
        : undefined;
      if (row.status === status) {
        const nextSummary = resultSummary ?? row.result_summary;
        const nextError = errorText ?? row.error;
        if (nextSummary === row.result_summary && nextError === row.error) return;
        db.run(
          `UPDATE team_remote_dispatches
           SET result_summary = ?, error = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND status NOT IN ('completed', 'failed', 'stopped')`,
          [nextSummary, nextError, this.nowIso(), row.id],
        );
      } else {
        db.run(
          `UPDATE team_remote_dispatches
           SET status = ?, result_summary = ?, error = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND status NOT IN ('completed', 'failed', 'stopped')`,
          [status, resultSummary ?? null, errorText ?? null, this.nowIso(), row.id],
        );
      }
      changed = db.get<TeamRemoteDispatchRow>("SELECT * FROM team_remote_dispatches WHERE id = ?", [row.id]);
    }, "immediate");
    if (!changed) return;
    const row = changed as TeamRemoteDispatchRow;
    this.enqueueOutbox({
      dispatchId: row.id,
      linkId: row.link_id,
      kind: "dispatch.status",
      payload: this.dispatchEventPayload(row),
      revision: row.revision,
    });
    await this.flushOutbox(row.link_id, false);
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
    if (settled) return this.outcomeFromSettledPayload(parseJsonRecord(settled.payload_json));
    const failed = db.get<{ payload_json: string }>(
      "SELECT payload_json FROM events WHERE turn_id = ? AND kind = 'turn.failed' ORDER BY seq DESC LIMIT 1",
      [turnId],
    );
    if (failed) {
      const reason = cleanText(parseJsonRecord(failed.payload_json).reason);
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

  private remoteDispatchForTurn(threadId: string, turnId: string): TeamRemoteDispatchRow | undefined {
    return this.db.transaction((db) => db.get<TeamRemoteDispatchRow>(
      "SELECT * FROM team_remote_dispatches WHERE member_turn_id = ? AND member_thread_id = ? ORDER BY created_at ASC, id ASC LIMIT 1",
      [turnId, threadId],
    ), "deferred");
  }

  private async applyLocalEvent(threadId: string, turnId: string, kind: string, payloadRaw: unknown): Promise<void> {
    try {
      const payload = recordValue(payloadRaw);
      if (kind === "message") return;
      const dispatch = this.remoteDispatchForTurn(threadId, turnId);
      if (!dispatch) return;
      if (kind === "lifecycle") {
        const action = typeof payload.action === "string" ? payload.action : "";
        if (action === "turn.started") {
          if (dispatch.status === "delivered") await this.updateRemoteDispatchStatus(dispatch.id, "running", {});
        } else if (action === "turn.settled") {
          const status = dispatchStatusForTurn(String(payload.status ?? payload.turnStatus ?? ""));
          if (status) {
            const direct = this.outcomeFromSettledPayload(payload);
            const outcome = Object.keys(direct).length > 0
              ? direct
              : this.db.transaction((db) => this.terminalOutcomeFromDb(db, turnId), "deferred");
            await this.updateRemoteDispatchStatus(dispatch.id, status, outcome);
          }
        } else if (action === "turn.failed") {
          const reason = cleanText(payload.reason);
          await this.updateRemoteDispatchStatus(dispatch.id, "failed", reason ? { error: reason } : {});
        } else if (action === "turn.cancelled" || action === "work.cancelled" || action === "turn.queue.cancelled") {
          await this.updateRemoteDispatchStatus(dispatch.id, "stopped", {});
        }
      } else if (kind === "trace" && (payload.action === "work.cancelled" || payload.action === "turn.queue.cancelled")) {
        await this.updateRemoteDispatchStatus(dispatch.id, "stopped", {});
      } else if (kind === "interaction") {
        const status = typeof payload.status === "string" ? payload.status : "";
        if (status === "open" && (dispatch.status === "delivered" || dispatch.status === "running")) {
          await this.updateRemoteDispatchStatus(dispatch.id, "needs_approval", {});
        } else if ((status === "answered" || status === "cancelled" || status === "expired") && dispatch.status === "needs_approval") {
          await this.updateRemoteDispatchStatus(dispatch.id, "running", {});
        }
      }
    } catch {
      // Event observers must never damage the local turn pipeline.
    }
  }

  private async onAfterTurn(event: {
    threadId: string; turnId: string; status: "completed" | "cancelled" | "failed" | "indeterminate"; text?: string;
  }): Promise<void> {
    try {
      const dispatch = this.remoteDispatchForTurn(event.threadId, event.turnId);
      if (!dispatch) return;
      const status = dispatchStatusForTurn(event.status);
      if (!status) return;
      const outcome = status === "completed"
        ? { ...(event.text ? { resultSummary: cleanText(event.text) } : {}) }
        : this.db.transaction((db) => this.terminalOutcomeFromDb(db, event.turnId), "deferred");
      await this.updateRemoteDispatchStatus(dispatch.id, status, outcome);
    } catch {
      // ignore
    }
  }

  private async onWorkItemSettled(event: {
    threadId: string; turnId: string; status: "completed" | "cancelled" | "failed" | "indeterminate";
  }): Promise<void> {
    try {
      const dispatch = this.remoteDispatchForTurn(event.threadId, event.turnId);
      if (!dispatch) return;
      const status = dispatchStatusForTurn(event.status);
      if (!status) return;
      const outcome = this.db.transaction((db) => this.terminalOutcomeFromDb(db, event.turnId), "deferred");
      await this.updateRemoteDispatchStatus(dispatch.id, status, outcome);
    } catch {
      // ignore
    }
  }

  /** Remove links idle past `teamRemote.linkTtlDays`, notifying their source. */
  sweepExpiredLinks(): number {
    if (this.disposed || !this.enabled()) return 0;
    const ttlDays = this.config?.teamRemote?.linkTtlDays ?? 7;
    const cutoff = new Date(this.nowMs() - ttlDays * 86_400_000).toISOString();
    const rows = this.db.transaction((db) => db.all<TeamRemoteLinkRow>(
      "SELECT * FROM team_remote_links WHERE last_seen_at < ? ORDER BY last_seen_at ASC, id ASC LIMIT 200",
      [cutoff],
    ), "deferred");
    let removed = 0;
    for (const row of rows) {
      const timestamp = this.nowIso();
      this.db.transaction((db) => {
        const current = db.get<TeamRemoteLinkRow>("SELECT * FROM team_remote_links WHERE id = ?", [row.id]);
        if (!current) return;
        db.run("DELETE FROM team_remote_links WHERE id = ?", [row.id]);
        const payload = {
          linkId: current.link_id,
          memberThreadId: current.member_thread_id,
          leadThreadId: current.lead_thread_id,
          reason: "link_expired",
          revision: 1,
          memberInstanceId: this.instanceId(),
        };
        db.run(
          `INSERT INTO team_remote_outbox(
             id, dispatch_id, link_id, kind, payload_json, revision, attempts, next_attempt_at, acked_at, created_at, updated_at
           ) VALUES (?, ?, ?, 'member.unavailable', ?, 1, 0, ?, NULL, ?, ?)
           ON CONFLICT(dispatch_id, kind) DO UPDATE SET
             link_id = excluded.link_id,
             payload_json = excluded.payload_json,
             revision = excluded.revision,
             attempts = 0,
             next_attempt_at = excluded.next_attempt_at,
             acked_at = NULL,
             updated_at = excluded.updated_at`,
          [
            newId("tro"), current.member_thread_id, current.link_id, JSON.stringify(payload),
            timestamp, timestamp, timestamp,
          ],
        );
      }, "immediate");
      removed += 1;
    }
    if (removed > 0) void this.flushOutbox(undefined, true);
    return removed;
  }

  /**
   * Snapshot a remote link before its B-side thread is deleted or archived and
   * enqueue one compressed `member.unavailable` outbox event.
   */
  enqueueMemberUnavailableForThread(threadId: string, reason: string): number {
    if (!this.enabled()) return 0;
    const rows = this.db.transaction((db) => db.all<TeamRemoteLinkRow>(
      "SELECT * FROM team_remote_links WHERE member_thread_id = ? ORDER BY id ASC",
      [threadId],
    ), "deferred");
    if (rows.length === 0) return 0;
    const timestamp = this.nowIso();
    this.db.transaction((db) => {
      for (const row of rows) {
        const payload = {
          linkId: row.link_id,
          memberThreadId: row.member_thread_id,
          leadThreadId: row.lead_thread_id,
          reason,
          revision: 1,
          memberInstanceId: this.instanceId(),
        };
        db.run(
          `INSERT INTO team_remote_outbox(
             id, dispatch_id, link_id, kind, payload_json, revision, attempts, next_attempt_at, acked_at, created_at, updated_at
           ) VALUES (?, ?, ?, 'member.unavailable', ?, 1, 0, ?, NULL, ?, ?)
           ON CONFLICT(dispatch_id, kind) DO UPDATE SET
             link_id = excluded.link_id,
             payload_json = excluded.payload_json,
             revision = excluded.revision,
             attempts = 0,
             next_attempt_at = excluded.next_attempt_at,
             acked_at = NULL,
             updated_at = excluded.updated_at`,
          [
            newId("tro"), row.member_thread_id, row.link_id, JSON.stringify(payload),
            timestamp, timestamp, timestamp,
          ],
        );
        db.run("DELETE FROM team_remote_links WHERE id = ?", [row.id]);
      }
    }, "immediate");
    void this.flushOutbox(undefined, true);
    return rows.length;
  }
}
