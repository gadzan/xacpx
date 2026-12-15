import { randomBytes } from "node:crypto";

import { Service } from "cordis";

import {
  parseTeamRoster,
  type TeamPlanAuthorization,
  type TeamPlanCaller,
  type TeamPlanHost,
  type TeamPlanReceiptInput,
  type TeamPlanSessionBinding,
  type TeamPlanTurnContext,
  type TeamRosterEntry,
} from "../bridge/engine/runtime/team-plan";
import type { PermissionMode } from "../config/types";
import type { DbService } from "../threads/db";
import {
  resolveThreadPermissionOverride,
  type ActiveExecutionSnapshot,
} from "../threads/plugin/turn-scheduler";
import type { Context } from "./context";
import type { TeamPlanWriter } from "./plugins/team/ids";

/** Host-only input for explicitly designating a team Lead execution. */
export interface TeamPlanLeadInput {
  instanceId: string;
  threadId: string;
  memberId: string;
  memberRole: string;
  threadKind: string;
  turnId: string;
  attemptId: string;
  /** Member profile agent name (not the resolved runtime argv alias). */
  agent: string;
}

/**
 * Host-selected task/project for one explicit team Lead execution. All fields
 * are optional: omitted values use host-owned execution context (current turn
 * as the stable task key, thread title and thread workspace as the project).
 * Tool arguments and model text never reach this selection.
 */
export interface TeamPlanLeadSelection {
  goalKey?: string;
  title?: string;
  workspaceId?: string;
}

export interface TeamPlanHostOptions {
  /**
   * Minimal trusted host entry. Return a selection only for an execution the
   * host explicitly designates as a team Lead; return undefined for ordinary
   * sessions/single chats and every other execution. Not an RPC or config UI.
   */
  selectLead?: (input: TeamPlanLeadInput) => TeamPlanLeadSelection | undefined;
}

/**
 * Minimal host capability/denial vocabulary for the Web project picker. The
 * current project wins whenever the host can use it. A direct Bot whose private
 * workspace is inaccessible may use exactly its saved `teamWorkspaceId`; there
 * is no linked-workspace or directory fallback.
 */
export type TeamPlanWorkspaceAvailability =
  | { available: true; workspaceId: string; source: "current" | "selected" }
  | { available: false; reason: "project-required" | "project-unavailable" };

export function resolveTeamPlanWorkspace(input: {
  threadKind: string;
  currentWorkspaceId: string;
  teamWorkspaceId?: unknown;
  canUseWorkspace: (workspaceId: string) => boolean;
}): TeamPlanWorkspaceAvailability {
  if (input.canUseWorkspace(input.currentWorkspaceId)) {
    return { available: true, workspaceId: input.currentWorkspaceId, source: "current" };
  }
  if (input.threadKind !== "direct") return { available: false, reason: "project-unavailable" };
  if (typeof input.teamWorkspaceId !== "string" || input.teamWorkspaceId.trim().length === 0) {
    return { available: false, reason: "project-required" };
  }
  // Validate the exact saved selection; never infer another public project and
  // never re-use the inaccessible private root.
  if (!input.canUseWorkspace(input.teamWorkspaceId)) {
    return { available: false, reason: "project-unavailable" };
  }
  return { available: true, workspaceId: input.teamWorkspaceId, source: "selected" };
}

interface ThreadsHost {
  getInstanceId?: () => string;
  scheduler?: { activeExecution(sessionKey: string): ActiveExecutionSnapshot | undefined };
  core?: { assertThreadCreatable(input: { kind: "session"; workspaceId: string }): void };
}

interface ThreadStateRow {
  id: string;
  kind: string;
  archived: number;
  clear_epoch: number;
  policy_json: string;
  workspace_id: string;
  title: string;
}

interface MemberStateRow {
  id: string;
  role: string;
  enabled: number;
  removal_phase?: string | null;
}

interface TurnStateRow {
  id: string;
  thread_id: string;
  status: string;
  clear_epoch: number;
}

interface WorkItemStateRow {
  id: string;
  thread_id: string;
  turn_id: string;
  member_id: string;
  status: string;
}

interface AttemptStateRow {
  id: string;
  work_item_id: string;
  status: string;
  generation: number;
}

interface ActiveLeadContext {
  caller: TeamPlanCaller;
  turn: TeamPlanTurnContext;
  selection: TeamPlanLeadSelection;
  workspaceId: string;
  threadTitle: string;
  /** Validated user-composed roster; invalid member bindings are dropped before context/write. */
  roster: TeamRosterEntry[];
}

const REMOVAL_BARRIERS = new Set(["deleting", "indeterminate", "retired"]);

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function policyOf(raw: string): Record<string, unknown> {
  try {
    return recordOf(JSON.parse(raw));
  } catch {
    return {};
  }
}

function rosterCell(value: string): string {
  return value.replace(/\s+/gu, " ").replace(/\|/gu, "\\|").trim();
}

/** Short-lived per-attempt model context; correlation marker plus optional user roster table. */
function attemptContextFor(marker: string, roster: readonly TeamRosterEntry[]): string {
  const lines = [
    "[Team plan delivery context]",
    `Turn marker: ${marker}`,
    "When calling team.submit_plan, set turnMarker to this exact value. This marker only associates the plan call with this turn; it is not a credential or identity and must never be reused from another turn.",
  ];
  if (roster.length > 0) {
    lines.push(
      "[Current team roster]",
      "The user composed this team for the conversation. Prefer these roles and responsibilities for matching plan roles; only add temporary roles when needed, within the 8-role limit.",
      "| id | title | responsibility | templateId | memberId |",
      "| --- | --- | --- | --- | --- |",
      ...roster.map((entry) => `| ${rosterCell(entry.id)} | ${rosterCell(entry.title)} | ${rosterCell(entry.responsibility)} | ${entry.templateId ? rosterCell(entry.templateId) : ""} | ${entry.memberId ? rosterCell(entry.memberId) : ""} |`),
      "[End current team roster]",
    );
  }
  lines.push("[End team plan delivery context]");
  return lines.join("\n");
}

function validSelection(value: unknown): TeamPlanLeadSelection | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const selection: TeamPlanLeadSelection = {};
  if (record.goalKey !== undefined) {
    if (typeof record.goalKey !== "string" || record.goalKey.length === 0 || record.goalKey.length > 200) return undefined;
    selection.goalKey = record.goalKey;
  }
  if (record.title !== undefined) {
    if (typeof record.title !== "string" || record.title.length === 0 || record.title.length > 500) return undefined;
    selection.title = record.title;
  }
  if (record.workspaceId !== undefined) {
    if (typeof record.workspaceId !== "string" || record.workspaceId.length === 0 || record.workspaceId.length > 200) return undefined;
    selection.workspaceId = record.workspaceId;
  }
  return selection;
}

/**
 * Kernel-side team plan host. It bridges the real scheduler execution identity
 * to the restricted ACP plan endpoint, keeps no persistent credential, and
 * records plans only through the enabled team plugin's registered in-process
 * trusted writer (never through a public RPC payload).
 */
export class TeamPlanCoordinator extends Service {
  private planWriter?: TeamPlanWriter;
  private readonly attemptMarkers = new Map<string, { turnId: string; attemptId: string; marker: string }>();

  constructor(ctx: Context, private readonly options: TeamPlanHostOptions = {}) {
    super(ctx, "teamPlanCoordinator");
  }

  /** Called by the enabled team plugin; unloading the plugin removes the writer. */
  registerPlanWriter(writer: TeamPlanWriter): () => void {
    this.planWriter = writer;
    return () => {
      if (this.planWriter === writer) this.planWriter = undefined;
    };
  }

  private localInstance(): string {
    const threads = this.ctx.get("threads", false) as ThreadsHost | undefined;
    return threads?.getInstanceId?.() ?? "local";
  }

  private threadsHost(): ThreadsHost | undefined {
    return this.ctx.get("threads", false) as ThreadsHost | undefined;
  }

  private teamPluginReady(): boolean {
    return this.planWriter !== undefined
      && this.ctx.rpc.has("plugin.team.goal.get")
      && this.ctx.rpc.has("plugin.team.goal.list");
  }

  private effectiveUnrestricted(policy: Record<string, unknown>): boolean {
    const override = resolveThreadPermissionOverride(recordOf(policy.settings));
    if (override?.permissionMode !== undefined) return override.permissionMode === "approve-all";
    const runtime = this.ctx.get("runtimeEngine", false) as {
      engine?: { currentPermissionMode?: () => PermissionMode };
    } | undefined;
    return runtime?.engine?.currentPermissionMode?.() === "approve-all";
  }

  /** Production default: ready unless explicitly opted out with `teamMode: false`; host-confirmed project. */
  private defaultSelection(thread: ThreadStateRow, policy: Record<string, unknown>): TeamPlanLeadSelection | undefined {
    const settings = recordOf(policy.settings);
    if (settings.teamMode === false) return undefined;
    if (!parseTeamRoster(settings.teamRoster).ok) return undefined;
    const core = this.threadsHost()?.core;
    if (!core) return undefined;
    const workspace = resolveTeamPlanWorkspace({
      threadKind: thread.kind,
      currentWorkspaceId: thread.workspace_id,
      teamWorkspaceId: settings.teamWorkspaceId,
      canUseWorkspace: (workspaceId) => {
        try {
          core.assertThreadCreatable({ kind: "session", workspaceId });
          return true;
        } catch {
          return false;
        }
      },
    });
    if (!workspace.available) return undefined;
    const workspaceId = workspace.workspaceId;
    const title = thread.title.trim().slice(0, 500);
    return {
      goalKey: `conversation:${thread.id}`.slice(0, 200),
      ...(title ? { title } : {}),
      workspaceId,
    };
  }

  private activeLead(sessionKey: string, runtimeAgent?: string): ActiveLeadContext | undefined {
    if (!this.teamPluginReady()) return undefined;
    const threads = this.threadsHost();
    const snapshot = threads?.scheduler?.activeExecution(sessionKey);
    if (!snapshot) return undefined;
    const localInstance = this.localInstance();
    if (snapshot.instanceId !== localInstance) return undefined;
    if (!snapshot.localExecution || snapshot.effectiveExecutionInstanceId !== localInstance) return undefined;
    if (runtimeAgent !== undefined && snapshot.runtimeAgent !== runtimeAgent) return undefined;

    const db = this.ctx.db as unknown as DbService;
    const state = db.transaction((session) => {
      const thread = session.get<ThreadStateRow>(
        "SELECT id, kind, archived, clear_epoch, policy_json, workspace_id, title FROM threads WHERE id = ?",
        [snapshot.threadId],
      );
      if (!thread) return undefined;
      const members = session.all<MemberStateRow>(
        `SELECT m.id AS id, m.role AS role, m.enabled AS enabled, p.removal_phase AS removal_phase
         FROM members m LEFT JOIN profiles p ON p.id = m.profile_id
         WHERE m.thread_id = ? AND m.enabled = 1`,
        [snapshot.threadId],
      );
      const member = members.find((entry) => entry.id === snapshot.memberId);
      const leads = members.filter((entry) => entry.role === "lead");
      if (!member || member.role !== "lead" || leads.length !== 1) return undefined;
      const turn = session.get<TurnStateRow>(
        "SELECT id, thread_id, status, clear_epoch FROM turns WHERE id = ?",
        [snapshot.turnId],
      );
      if (!turn || turn.thread_id !== snapshot.threadId || turn.status !== "running"
        || turn.clear_epoch !== snapshot.clearEpoch) return undefined;
      const item = session.get<WorkItemStateRow>(
        "SELECT id, thread_id, turn_id, member_id, status FROM work_items WHERE id = ?",
        [snapshot.workItemId],
      );
      if (!item || item.thread_id !== snapshot.threadId || item.turn_id !== snapshot.turnId
        || item.member_id !== snapshot.memberId || item.status !== "running") return undefined;
      const attempt = session.get<AttemptStateRow>(
        "SELECT id, work_item_id, status, generation FROM attempts WHERE id = ?",
        [snapshot.attemptId],
      );
      if (!attempt || attempt.work_item_id !== snapshot.workItemId || attempt.status !== "started"
        || attempt.generation !== snapshot.attemptGeneration) return undefined;
      return { thread, member, turn, attempt, members };
    }, "deferred");
    if (!state) return undefined;

    const { thread, member, turn, attempt, members } = state;
    const policy = policyOf(thread.policy_json);
    const parsedRoster = parseTeamRoster(recordOf(policy.settings).teamRoster);
    if (!parsedRoster.ok) return undefined;
    const validMemberIds = new Set(members
      .filter((entry) => entry.role !== "observer" && !REMOVAL_BARRIERS.has(entry.removal_phase ?? ""))
      .map((entry) => entry.id));
    const roster = parsedRoster.roster.map((entry): TeamRosterEntry => {
      if (!entry.memberId || validMemberIds.has(entry.memberId)) return entry;
      const { memberId: _invalid, ...rest } = entry;
      return rest;
    });
    // A stale tool endpoint may survive a failed warm switch, but turning the
    // conversation toggle off, or an invalidated/missing selected project, must
    // deny every later write from that old tool. A host selectLead callback
    // owns designation until the user explicitly writes teamMode:false.
    if (this.options.selectLead) {
      if (recordOf(policy.settings).teamMode === false) return undefined;
    } else if (!this.defaultSelection(thread, policy)) {
      return undefined;
    }
    const policyInstance = typeof policy.instanceId === "string"
      ? (policy.instanceId === "local" ? localInstance : policy.instanceId)
      : localInstance;
    if (policyInstance !== localInstance) return undefined;
    if (thread.archived !== 0 || policy.status === "deleting") return undefined;
    if (thread.clear_epoch !== snapshot.clearEpoch) return undefined;
    if (!this.effectiveUnrestricted(policy)) return undefined;

    const leadInput: TeamPlanLeadInput = {
      instanceId: localInstance,
      threadId: thread.id,
      memberId: member.id,
      memberRole: member.role,
      threadKind: thread.kind,
      turnId: turn.id,
      attemptId: attempt.id,
      agent: snapshot.agent,
    };
    const selected = this.options.selectLead
      ? this.options.selectLead(leadInput)
      : this.defaultSelection(thread, policy);
    const selection = validSelection(selected);
    if (!selection) return undefined;
    return {
      caller: {
        instanceId: localInstance,
        threadId: thread.id,
        memberId: member.id,
        sessionId: sessionKey,
        role: "lead",
      },
      turn: { turnId: turn.id, attemptId: attempt.id },
      selection,
      workspaceId: selection.workspaceId ?? thread.workspace_id,
      threadTitle: thread.title,
      roster,
    };
  }

  resolveSessionBinding(input: { sessionKey: string; agent: string }): TeamPlanSessionBinding | undefined {
    const resolved = this.activeLead(input.sessionKey, input.agent);
    if (!resolved) return undefined;
    const expected = resolved.caller;
    // The binding id includes the resolved project/task scope so a project
    // selection change reconfigures the warm session instead of silently
    // keeping the previous target.
    const bindingId = `team-plan:${input.sessionKey}:${resolved.selection.goalKey ?? ""}:${resolved.workspaceId}`;
    const binding: TeamPlanSessionBinding = {
      bindingId,
      authorize: (): TeamPlanAuthorization => {
        const current = this.activeLead(input.sessionKey, input.agent);
        if (!current) return { ok: false, reason: "team plan execution is not active" };
        if (current.caller.instanceId !== expected.instanceId
          || current.caller.threadId !== expected.threadId
          || current.caller.memberId !== expected.memberId) {
          return { ok: false, reason: "team plan execution identity changed" };
        }
        return { ok: true, caller: { ...current.caller }, turn: { ...current.turn } };
      },
      attemptContext: (): string | undefined => {
        const current = this.activeLead(input.sessionKey, input.agent);
        if (!current) {
          this.attemptMarkers.delete(input.sessionKey);
          return undefined;
        }
        const existing = this.attemptMarkers.get(input.sessionKey);
        if (existing && existing.turnId === current.turn.turnId && existing.attemptId === current.turn.attemptId) {
          return attemptContextFor(existing.marker, current.roster);
        }
        const marker = randomBytes(9).toString("base64url");
        this.attemptMarkers.set(input.sessionKey, {
          turnId: current.turn.turnId,
          attemptId: current.turn.attemptId,
          marker,
        });
        return attemptContextFor(marker, current.roster);
      },
      receive: async (receipt: TeamPlanReceiptInput) => {
        if (receipt.bindingId !== bindingId) throw new Error("team_plan_not_recorded:binding");
        const current = this.activeLead(input.sessionKey, input.agent);
        if (!current) throw new Error("team_plan_not_recorded:inactive");
        const receiptCaller = receipt.caller;
        if (receiptCaller.instanceId !== current.caller.instanceId
          || receiptCaller.threadId !== current.caller.threadId
          || receiptCaller.memberId !== current.caller.memberId
          || receiptCaller.sessionId !== current.caller.sessionId
          || receiptCaller.role !== "lead") {
          throw new Error("team_plan_not_recorded:identity");
        }
        if (receipt.turn.turnId !== current.turn.turnId || receipt.turn.attemptId !== current.turn.attemptId) {
          throw new Error("team_plan_not_recorded:turn");
        }
        // Equality only against the marker issued for the current active attempt;
        // the marker never selects turn, identity, or permission.
        const issued = this.attemptMarkers.get(input.sessionKey);
        if (!issued
          || issued.turnId !== current.turn.turnId
          || issued.attemptId !== current.turn.attemptId
          || typeof receipt.turnMarker !== "string"
          || receipt.turnMarker !== issued.marker) {
          throw new Error("team_plan_not_recorded:turn-marker");
        }
        const writer = this.planWriter;
        if (!writer) throw new Error("team_plan_not_recorded:unavailable");
        const goalKey = current.selection.goalKey ?? `turn:${current.turn.turnId}`;
        const title = (current.selection.title ?? current.threadTitle.trim() ?? "").slice(0, 500) || goalKey.slice(0, 500);
        const rosterById = new Map(current.roster.map((entry) => [entry.id, entry] as const));
        const templateCounts = new Map<string, number>();
        for (const entry of current.roster) {
          if (entry.templateId) templateCounts.set(entry.templateId, (templateCounts.get(entry.templateId) ?? 0) + 1);
        }
        const rosterByTemplate = new Map(current.roster
          .filter((entry) => entry.templateId && templateCounts.get(entry.templateId) === 1)
          .map((entry) => [entry.templateId!, entry] as const));
        try {
          const result = await writer.recordPlan({
            instanceId: current.caller.instanceId,
            leadThreadId: current.caller.threadId,
            goalKey,
            title,
            workspaceId: current.workspaceId,
            roles: receipt.plan.roles.map((role) => {
              const binding = rosterById.get(role.id) ?? rosterByTemplate.get(role.id);
              return {
                key: role.id,
                title: role.title,
                responsibility: role.responsibility,
                ...(binding?.memberId ? { memberId: binding.memberId } : {}),
              };
            }),
            execution: { turnId: current.turn.turnId, attemptId: current.turn.attemptId },
            assignments: receipt.plan.assignments.map((assignment) => ({
              id: assignment.id,
              title: assignment.title,
              roleId: assignment.roleId,
              dependsOn: [...assignment.dependsOn],
            })),
          });
          const goalId = result.goal?.id;
          if (typeof goalId !== "string") throw new Error("missing goal id");
          return { accepted: true, goalId, status: "planned" };
        } catch (error) {
          const code = typeof (error as { code?: unknown }).code === "string"
            ? (error as { code: string }).code
            : error instanceof Error && error.message === "missing goal id"
              ? "invalid-result"
              : "unavailable";
          throw new Error(`team_plan_not_recorded:${code}`);
        }
      },
    };
    return binding;
  }

  /** Whether the conversation still opts in to keeping its warm team binding. */
  sessionBindingRetained(input: { sessionKey: string; agent: string }): boolean {
    const snapshot = this.threadsHost()?.scheduler?.activeExecution(input.sessionKey);
    if (!snapshot) return false;
    if (snapshot.instanceId !== this.localInstance()
      || !snapshot.localExecution
      || snapshot.effectiveExecutionInstanceId !== this.localInstance()) return false;
    const db = this.ctx.db as unknown as DbService;
    const row = db.transaction((session) => session.get<ThreadStateRow>(
      "SELECT id, kind, archived, clear_epoch, policy_json, workspace_id, title FROM threads WHERE id = ?",
      [snapshot.threadId],
    ), "deferred");
    if (!row) return false;
    const policy = policyOf(row.policy_json);
    // A host-provided selectLead owns authorization; an invalid selected project
    // on the default host must not keep serving the previous target.
    return this.options.selectLead
      ? recordOf(policy.settings).teamMode !== false
      : this.defaultSelection(row, policy) !== undefined;
  }

  /** Host resolution used by RuntimeService's default TeamPlanHost. */
  readonly host: TeamPlanHost = {
    resolveSessionBinding: (input) => this.resolveSessionBinding(input),
    sessionBindingRetained: (input) => this.sessionBindingRetained(input),
  };
}
