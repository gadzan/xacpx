import { createHash, randomBytes } from "node:crypto";

import { RpcError, defineRpc, s } from "@ganglion/xacpx-relay-protocol";

import { parseTeamPlanInput } from "../../../bridge/engine/runtime/team-plan.js";
import type { PermissionMode } from "../../../config/types.js";
import type { DbService } from "../../../threads/db.js";
import { resolveThreadPermissionOverride } from "../../../threads/plugin/turn-scheduler.js";
import { toThread, type ThreadRow } from "../../../threads/rows.js";
import type { Thread, ThreadDirectedDeliveryPort, ThreadService } from "../../../threads/types.js";
import type { Context } from "../../context.js";
import type { KernelExtensionRegistry } from "../../extensions.js";
import { resolveTeamPlanWorkspace } from "../../team-plan-host.js";
import { assertLocalInstance, type KernelPlugin } from "../shared.js";
import {
  FLOW_ID_PATTERN,
  FLOW_RUN_ID_PATTERN,
  MAX_TEAM_PLAN_ASSIGNMENTS,
  MAX_TEAM_PLAN_DEPENDENCIES,
  MAX_TEAM_ROLES,
  TEAM_FLOW_ID_PREFIX,
  TEAM_FLOW_RUN_ID_PREFIX,
  TEAM_INTERNAL_USAGE,
  TEAM_RETRY_RUN_ID_PREFIX,
  flowPlanSource,
  isFlowPlanSource,
  isRetryPlanSource,
  retryPlanSource,
  type TeamBatchProgressStatus,
  type TeamFlow,
  type TeamFlowRole,
  type TeamFlowTask,
  type TeamGoal,
  type TeamGoalPlan,
  type TeamGoalTask,
  type TeamPlanAssignmentInput,
  type TeamPlanWriter,
  type TeamRole,
  type TeamRoleInput,
  type TrustedTeamPlanExecution,
  type TrustedTeamPlanRecord,
} from "./ids.js";
import { TeamStore } from "./team-store.js";
import { TeamExecutionService } from "./team-execution.js";
import { TEAM_FORMATION_PRESETS, TEAM_ROLE_TEMPLATES } from "./team-templates.js";

export interface TeamPluginOptions {
  instanceId?: string;
  getInstanceId?: () => string;
  /** Start a newly recorded plan batch automatically; persistence-only tests opt out. */
  autoExecute?: boolean;
}

const idField = s.string().min(1).max(200);
const executionSchema = s.object({
  agent: s.string().min(1).max(200).optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
});

const roleSchema = s.object({
  id: idField,
  goalId: idField,
  key: s.string().min(1).max(200),
  title: s.string().min(1).max(200),
  responsibility: s.string().min(1).max(500).optional(),
  memberId: idField.optional(),
  executionThreadId: idField.optional(),
  execution: executionSchema.optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
});

const taskSchema = s.object({
  id: s.string().min(1).max(64),
  title: s.string().min(1).max(200),
  roleId: s.string().min(1).max(64),
  dependsOn: s.array(s.string().min(1).max(64)).max(MAX_TEAM_PLAN_DEPENDENCIES),
  status: s.enum("planned"),
});

const goalPlanSchema = s.object({
  source: s.string().min(1).max(200),
  status: s.enum("planned"),
  turnId: idField.optional(),
  attemptId: idField.optional(),
  submittedAt: s.string(),
});

const goalSchema = s.object({
  id: idField,
  instanceId: idField,
  leadThreadId: idField,
  goalKey: s.string().min(1).max(200),
  title: s.string().min(1).max(500),
  executionWorkspaceId: idField,
  roles: s.array(roleSchema).max(MAX_TEAM_ROLES),
  tasks: s.array(taskSchema).max(MAX_TEAM_PLAN_ASSIGNMENTS * 16),
  plan: goalPlanSchema.optional(),
  plans: s.array(goalPlanSchema).max(1024).optional(),
  createdAt: s.string(),
  updatedAt: s.string(),
});

const roleInputSchema = s.object({
  key: s.string().min(1).max(200),
  title: s.string().min(1).max(200).optional(),
  responsibility: s.string().min(1).max(500).optional(),
  memberId: idField.optional(),
  agent: s.string().min(1).max(200).optional(),
  model: s.string().min(1).max(200).optional(),
  effort: s.string().min(1).max(100).optional(),
});

const ensureRpc = defineRpc(
  "plugin.team.goal.ensure",
  "team",
  s.object({
    instanceId: idField,
    leadThreadId: idField,
    goalKey: s.string().min(1).max(200),
    title: s.string().min(1).max(500).optional(),
    /** Explicit public project for a private Bot Lead; omitted means inherit the Lead workspace. */
    workspaceId: idField.optional(),
    roles: s.array(roleInputSchema).max(MAX_TEAM_ROLES).optional(),
  }),
  s.object({ goal: goalSchema, created: s.boolean() }),
);

const getRpc = defineRpc(
  "plugin.team.goal.get",
  "team",
  s.object({ instanceId: idField, goalId: idField }),
  s.object({ goal: goalSchema }),
);

const listRpc = defineRpc(
  "plugin.team.goal.list",
  "team",
  s.object({
    instanceId: idField,
    leadThreadId: idField.optional(),
    limit: s.number().int().min(1).max(200).optional(),
  }),
  s.object({ goals: s.array(goalSchema).max(200) }),
);

const progressTaskSchema = s.object({
  id: s.string().min(1).max(64),
  title: s.string().min(1).max(200),
  roleId: s.string().min(1).max(64),
  dependsOn: s.array(s.string().min(1).max(64)).max(MAX_TEAM_PLAN_DEPENDENCIES),
  status: s.enum("pending", "dispatching", "dispatched", "succeeded", "failed", "blocked"),
  resultSummary: s.string().max(400).optional(),
  error: s.string().max(300).optional(),
});

const progressBatchSchema = s.object({
  batchSeq: s.number().int().min(1),
  status: s.enum("planned", "running", "completed", "failed"),
  submittedAt: s.string(),
  tasks: s.array(progressTaskSchema).max(MAX_TEAM_PLAN_ASSIGNMENTS),
  reportStatus: s.enum("pending", "reported", "unreturned"),
  reportOutcome: s.enum("completed", "failed").optional(),
  reportReason: s.string().max(300).optional(),
});

const progressSchema = s.object({
  goalId: idField,
  batches: s.array(progressBatchSchema).max(1024),
});

const progressRpc = defineRpc(
  "plugin.team.goal.progress",
  "team",
  s.object({ instanceId: idField, goalId: idField }),
  s.object({ progress: progressSchema }),
);

const localizedTextSchema = s.object({
  zh: s.string().min(1).max(1000),
  en: s.string().min(1).max(1000),
});

const roleTemplateSchema = s.object({
  id: s.string().min(1).max(64),
  name: localizedTextSchema,
  title: localizedTextSchema,
  description: localizedTextSchema,
  responsibility: localizedTextSchema,
  readOnly: s.boolean(),
});

const presetRoleSchema = s.object({
  id: s.string().min(1).max(64),
  templateId: s.string().min(1).max(64),
  title: localizedTextSchema,
  responsibility: localizedTextSchema,
  readOnly: s.boolean(),
});

const presetSchema = s.object({
  id: s.string().min(1).max(64),
  name: localizedTextSchema,
  description: localizedTextSchema,
  roleIds: s.array(s.string().min(1).max(64)).min(1).max(MAX_TEAM_ROLES),
  roles: s.array(presetRoleSchema).min(1).max(MAX_TEAM_ROLES),
});

const listTemplatesRpc = defineRpc(
  "plugin.team.templates.list",
  "team",
  s.object({ instanceId: idField }),
  s.object({
    templates: s.array(roleTemplateSchema).max(MAX_TEAM_ROLES),
    presets: s.array(presetSchema).max(16),
    roles: s.array(roleTemplateSchema).max(MAX_TEAM_ROLES),
    formations: s.array(presetSchema).max(16),
  }),
);

const taskCancelRpc = defineRpc(
  "plugin.team.task.cancel",
  "team",
  s.object({
    instanceId: idField,
    goalId: idField,
    batchSeq: s.number().int().min(1),
    taskId: s.string().min(1).max(64),
  }),
  s.object({
    goalId: idField,
    batchSeq: s.number().int().min(1),
    taskId: s.string().min(1).max(64),
    status: s.enum("dispatching", "dispatched", "succeeded", "failed", "blocked"),
    error: s.string().max(300).optional(),
    cancelled: s.boolean(),
  }),
);

const taskRetryRpc = defineRpc(
  "plugin.team.task.retry",
  "team",
  s.object({
    instanceId: idField,
    goalId: idField,
    batchSeq: s.number().int().min(1),
    taskId: s.string().min(1).max(64),
    note: s.string().max(500).optional(),
    requestId: s.string().min(1).max(200),
  }),
  s.object({
    goalId: idField,
    batchSeq: s.number().int().min(1),
    taskId: s.string().min(1).max(64),
    tasks: s.array(s.string().min(1).max(64)).min(1).max(MAX_TEAM_PLAN_ASSIGNMENTS),
    started: s.literal(true),
  }),
);

const flowRoleInputSchema = s.object({
  key: s.string().min(1).max(64).optional(),
  id: s.string().min(1).max(64).optional(),
  title: s.string().min(1).max(500),
  responsibility: s.string().min(1).max(500),
});

const flowTaskInputSchema = s.object({
  id: s.string().min(1).max(64),
  title: s.string().min(1).max(200),
  roleId: s.string().min(1).max(64),
  dependsOn: s.array(s.string().min(1).max(64)).max(MAX_TEAM_PLAN_DEPENDENCIES),
  status: s.enum("planned").optional(),
});

const flowRoleSchema = s.object({
  key: s.string().min(1).max(200),
  title: s.string().min(1).max(200),
  responsibility: s.string().min(1).max(500),
});

const flowTaskSchema = s.object({
  id: s.string().min(1).max(64),
  title: s.string().min(1).max(200),
  roleId: s.string().min(1).max(64),
  dependsOn: s.array(s.string().min(1).max(64)).max(MAX_TEAM_PLAN_DEPENDENCIES),
});

const flowSchema = s.object({
  flowId: idField,
  instanceId: idField,
  name: s.string().min(1).max(200),
  description: s.string().max(1000),
  executionWorkspaceId: idField.nullable(),
  roles: s.array(flowRoleSchema).max(MAX_TEAM_ROLES),
  tasks: s.array(flowTaskSchema).max(MAX_TEAM_PLAN_ASSIGNMENTS),
  version: s.number().int().min(1),
  createdAt: s.string(),
  updatedAt: s.string(),
  lastRunAt: s.string().nullable(),
  lastGoalId: idField.nullable(),
  lastBatchSeq: s.number().int().min(1).nullable(),
});

const flowSummarySchema = s.object({
  flowId: idField,
  name: s.string().min(1).max(200),
  description: s.string().max(1000),
  roleCount: s.number().int().min(1).max(MAX_TEAM_ROLES),
  taskCount: s.number().int().min(1).max(MAX_TEAM_PLAN_ASSIGNMENTS),
  version: s.number().int().min(1),
  updatedAt: s.string(),
  lastRunAt: s.string().nullable(),
  lastRunStatus: s.enum("planned", "running", "completed", "failed").nullable(),
});

const saveFlowRpc = defineRpc(
  "plugin.team.flow.save",
  "team",
  s.object({
    instanceId: idField,
    flowId: idField.optional(),
    name: s.string().min(1).max(200),
    description: s.string().max(1000).optional(),
    workspaceId: idField.nullable().optional(),
    fromGoalId: idField.optional(),
    batchSeq: s.number().int().min(1).optional(),
    roles: s.array(flowRoleInputSchema).max(MAX_TEAM_ROLES).optional(),
    tasks: s.array(flowTaskInputSchema).max(MAX_TEAM_PLAN_ASSIGNMENTS).optional(),
    expectedVersion: s.number().int().min(1).optional(),
  }),
  s.object({ flow: flowSchema }),
);

const listFlowsRpc = defineRpc(
  "plugin.team.flow.list",
  "team",
  s.object({ instanceId: idField }),
  s.object({ flows: s.array(flowSummarySchema).max(200) }),
);

const getFlowRpc = defineRpc(
  "plugin.team.flow.get",
  "team",
  s.object({ instanceId: idField, flowId: idField }),
  s.object({ flow: flowSchema }),
);

const deleteFlowRpc = defineRpc(
  "plugin.team.flow.delete",
  "team",
  s.object({ instanceId: idField, flowId: idField }),
  s.object({ ok: s.literal(true), deleted: s.boolean() }),
);

const runFlowRpc = defineRpc(
  "plugin.team.flow.run",
  "team",
  s.object({
    instanceId: idField,
    flowId: idField,
    leadThreadId: idField,
    workspaceId: idField.optional(),
    requestId: s.string().min(1).max(200),
  }),
  s.object({
    flowId: idField,
    goalId: idField,
    batchSeq: s.number().int().min(1),
    started: s.literal(true),
  }),
);

interface FlowRoleInput {
  key?: string;
  id?: string;
  title: string;
  responsibility: string;
}

interface FlowTaskInput {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
  status?: "planned";
}

const FLOW_SECRET_PATTERN = /\bsk-[A-Za-z0-9_-]{8,}\b|\bBearer\s+[A-Za-z0-9._~+/=-]+|\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|secret|token)\s*[:=]\s*[^\s,;]+/iu;
const FLOW_INTERNAL_ID_PATTERN = /\b(?:th|mb|tu|at|pf|trole|tgoal|tflow|fr)_[A-Za-z0-9_-]{6,}\b/u;
const REMOVAL_BARRIERS = new Set(["deleting", "indeterminate", "retired"]);

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function parseFlowDag(
  rolesInput: readonly FlowRoleInput[],
  tasksInput: readonly FlowTaskInput[],
): { roles: TeamFlowRole[]; tasks: TeamFlowTask[] } {
  const roles: FlowRoleInput[] = [];
  for (const role of rolesInput) {
    if (role.key !== undefined && role.id !== undefined && role.key !== role.id) {
      throw new RpcError("invalid-plan", "role key and id must match when both are supplied");
    }
    if (role.key === undefined && role.id === undefined) {
      throw new RpcError("invalid-plan", "each role requires a key");
    }
    roles.push(role);
  }
  const parsed = parseTeamPlanInput({
    turnMarker: "flow-validation",
    roles: roles.map((role) => ({
      id: role.key ?? role.id!,
      title: role.title,
      responsibility: role.responsibility,
    })),
    assignments: tasksInput.map((task) => ({
      id: task.id,
      title: task.title,
      roleId: task.roleId,
      dependsOn: [...task.dependsOn],
    })),
  });
  if (!parsed.ok) throw new RpcError("invalid-plan", parsed.message);
  return {
    roles: parsed.plan.roles.map((role) => ({
      key: role.id,
      title: role.title,
      responsibility: role.responsibility,
    })),
    tasks: parsed.plan.assignments.map((task) => ({
      id: task.id,
      title: task.title,
      roleId: task.roleId,
      dependsOn: [...task.dependsOn],
    })),
  };
}

function assertFlowDataOnly(strings: readonly string[]): void {
  for (const text of strings) {
    if (FLOW_SECRET_PATTERN.test(text) || FLOW_INTERNAL_ID_PATTERN.test(text)) {
      throw new RpcError("invalid-flow", "flow data must not contain credentials or internal identifiers");
    }
  }
}

const MAX_RETRY_NOTE_CHARS = 500;

function normalizeRetryNote(note: string | undefined): string | undefined {
  if (note === undefined) return undefined;
  const normalized = note.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  if (normalized.length > MAX_RETRY_NOTE_CHARS) {
    throw new RpcError("invalid-retry", `retry note exceeds ${MAX_RETRY_NOTE_CHARS} characters`);
  }
  if (FLOW_SECRET_PATTERN.test(normalized)) {
    throw new RpcError("invalid-retry", "retry note must not contain credentials");
  }
  return normalized;
}

const now = (): string => new Date().toISOString();

function digest(...parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

const goalIdFor = (instanceId: string, leadThreadId: string, goalKey: string): string =>
  `tgoal_${digest("goal", instanceId, leadThreadId, goalKey).slice(0, 24)}`;
const roleIdFor = (goalId: string, key: string): string =>
  `trole_${digest("role", goalId, key).slice(0, 24)}`;
const executionThreadIdFor = (roleId: string): string =>
  `th_team_${digest("thread", roleId).slice(0, 24)}`;

const PLAN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

function responsibilitiesFor(roles: readonly TeamRoleInput[]): Record<string, string> {
  const responsibilities: Record<string, string> = {};
  for (const role of roles) {
    if (role.responsibility === undefined) continue;
    const responsibility = role.responsibility.trim();
    if (!responsibility) throw new RpcError("invalid-plan", `role ${role.key} responsibility must not be blank`);
    responsibilities[role.key] = responsibility;
  }
  return responsibilities;
}

function planResponsibilitiesFor(roles: readonly TeamRoleInput[]): Record<string, string> {
  const seen = new Set<string>();
  for (const role of roles) {
    if (seen.has(role.key)) throw new RpcError("invalid-plan", `duplicate role key: ${role.key}`);
    seen.add(role.key);
  }
  const responsibilities = responsibilitiesFor(roles);
  for (const role of roles) {
    if (responsibilities[role.key] === undefined) {
      throw new RpcError("invalid-plan", `role ${role.key} responsibility is required`);
    }
  }
  return responsibilities;
}

function buildPlanTasks(
  assignments: readonly TeamPlanAssignmentInput[],
  roleKeys: readonly string[],
): TeamGoalTask[] {
  if (assignments.length === 0 || assignments.length > MAX_TEAM_PLAN_ASSIGNMENTS) {
    throw new RpcError("invalid-plan", `assignments must contain 1-${MAX_TEAM_PLAN_ASSIGNMENTS} entries`);
  }
  const roles = new Set(roleKeys);
  const ids = new Set<string>();
  const tasks: TeamGoalTask[] = [];
  for (const assignment of assignments) {
    if (!PLAN_ID_PATTERN.test(assignment.id)) throw new RpcError("invalid-plan", `invalid assignment id: ${assignment.id}`);
    if (ids.has(assignment.id)) throw new RpcError("invalid-plan", `duplicate assignment id: ${assignment.id}`);
    if (!roles.has(assignment.roleId)) {
      throw new RpcError("invalid-plan", `assignment ${assignment.id} references unknown role: ${assignment.roleId}`);
    }
    if (assignment.dependsOn.length > MAX_TEAM_PLAN_DEPENDENCIES) {
      throw new RpcError("invalid-plan", `assignment ${assignment.id} has too many dependencies`);
    }
    const title = assignment.title.trim();
    if (!title) throw new RpcError("invalid-plan", `assignment ${assignment.id} title must not be blank`);
    const dependsOn: string[] = [];
    for (const dep of assignment.dependsOn) {
      if (!PLAN_ID_PATTERN.test(dep)) throw new RpcError("invalid-plan", `invalid dependency id: ${dep}`);
      if (dep === assignment.id) throw new RpcError("invalid-plan", `assignment ${assignment.id} cannot depend on itself`);
      if (dependsOn.includes(dep)) throw new RpcError("invalid-plan", `duplicate dependency id: ${dep}`);
      dependsOn.push(dep);
    }
    ids.add(assignment.id);
    tasks.push({
      id: assignment.id,
      title,
      roleId: assignment.roleId,
      dependsOn,
      status: "planned",
    });
  }
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (!ids.has(dep)) throw new RpcError("invalid-plan", `assignment ${task.id} depends on unknown task: ${dep}`);
    }
  }
  const indegree = new Map<string, number>();
  for (const task of tasks) indegree.set(task.id, task.dependsOn.length);
  const queue = tasks.filter((task) => task.dependsOn.length === 0).map((task) => task.id);
  let visited = 0;
  while (queue.length > 0) {
    const id = queue.shift()!;
    visited += 1;
    for (const task of tasks) {
      if (!task.dependsOn.includes(id)) continue;
      const next = (indegree.get(task.id) ?? 0) - 1;
      indegree.set(task.id, next);
      if (next === 0) queue.push(task.id);
    }
  }
  if (visited !== tasks.length) throw new RpcError("invalid-plan", "task dependencies contain a cycle");
  return tasks;
}

function canonicalTasks(tasks: readonly TeamGoalTask[]): string {
  return JSON.stringify(tasks
    .map((task) => ({
      id: task.id,
      title: task.title,
      roleId: task.roleId,
      dependsOn: [...task.dependsOn].sort(),
      status: task.status,
    }))
    .sort((left, right) => left.id.localeCompare(right.id)));
}

function canonicalRoles(roles: readonly { key: string; title: string; responsibility: string }[]): string {
  return JSON.stringify(roles
    .map((role) => ({ key: role.key, title: role.title, responsibility: role.responsibility }))
    .sort((left, right) => left.key.localeCompare(right.key)));
}

function makePlan(execution: TrustedTeamPlanExecution, submittedAt: string): TeamGoalPlan {
  const turnId = execution.turnId.trim();
  const attemptId = execution.attemptId.trim();
  if (!turnId || turnId.length > 190) throw new RpcError("invalid-plan", "plan turn attribution is invalid");
  if (!attemptId || attemptId.length > 200) throw new RpcError("invalid-plan", "plan attempt attribution is invalid");
  return {
    source: `turn:${turnId}`,
    status: "planned",
    turnId,
    attemptId,
    submittedAt,
  };
}

interface TrustedPlanWrite {
  execution?: TrustedTeamPlanExecution;
  source?: string;
  assignments: readonly TeamPlanAssignmentInput[];
}

function makeTrustedPlan(input: TrustedPlanWrite, submittedAt: string): TeamGoalPlan {
  if (input.source !== undefined) {
    if (input.execution !== undefined) throw new RpcError("invalid-plan", "plan attribution is ambiguous");
    if (!isFlowPlanSource(input.source) && !isRetryPlanSource(input.source)) {
      throw new RpcError("invalid-plan", "plan source is invalid");
    }
    return { source: input.source, status: "planned", submittedAt };
  }
  if (!input.execution) throw new RpcError("invalid-plan", "plan attribution is missing");
  return makePlan(input.execution, submittedAt);
}

function executionOf(input: TeamRoleInput): TeamRole["execution"] {
  const execution = {
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
  };
  return Object.keys(execution).length > 0 ? execution : undefined;
}

export const teamPlugin: KernelPlugin<TeamPluginOptions> = (ctx, options) => {
  const db = ctx.db as unknown as DbService;
  const threads = (ctx.threads as unknown as { core: ThreadService }).core;
  const local = (): string => options.getInstanceId?.() ?? options.instanceId ?? "local";
  if (!ctx.storage) throw new RpcError("plugin-storage-unavailable", "team mode requires plugin storage");
  const store = new TeamStore(ctx.storage.openSqlite("team"));
  // Host-only execution port (no public RPC); a host gate advances a recorded plan through it.
  const execution = new TeamExecutionService(ctx, {
    store,
    db,
    threads,
    getDelivery: () => (ctx.get("threads", false) as { directedDelivery?: ThreadDirectedDeliveryPort } | undefined)?.directedDelivery,
    instanceId: local,
  });
  const extensions = ctx.get("kernelExtensions", false) as KernelExtensionRegistry | undefined;
  if (extensions) {
    ctx.effect(() => extensions.registerThreadDispatchGuard({
      id: "team-mode:execution-unrestricted",
      priority: 200,
      validate() {},
      validateMember: (input) => execution.validateMemberDispatch(input),
    }), "team-execution-permission-guard");
  }

  const readLeadThread = (instanceId: string, threadId: string): Thread => {
    assertLocalInstance(instanceId, local());
    const row = db.transaction((session) => session.get<ThreadRow>(
      "SELECT * FROM threads WHERE id = ?", [threadId],
    ), "deferred");
    if (!row) throw new RpcError("not-found", `lead thread not found: ${threadId}`);
    const thread = toThread(row);
    const policyInstance = typeof thread.policy.instanceId === "string" ? thread.policy.instanceId : undefined;
    if (policyInstance && policyInstance !== "local" && policyInstance !== instanceId) {
      throw new RpcError("not-found", `lead thread not found: ${threadId}`);
    }
    if (thread.archived || thread.policy.status === "deleting") {
      throw new RpcError("thread-unavailable", `lead thread is not usable: ${threadId}`);
    }
    return thread;
  };

  const requireGoal = (instanceId: string, goalId: string): TeamGoal => {
    assertLocalInstance(instanceId, local());
    const goal = store.get(instanceId, goalId);
    if (!goal) throw new RpcError("not-found", `team goal not found: ${goalId}`);
    return goal;
  };

  const assertProjectWorkspace = (workspaceId: string): void => {
    try {
      threads.assertThreadCreatable({ kind: "session", workspaceId });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === "string") throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("workspace not found")) {
        throw new RpcError("workspace-not-found", message);
      }
      throw error;
    }
  };

  const assertMember = (leadThreadId: string, memberId: string): void => {
    const member = db.transaction((session) => session.get<{
      id: string;
      role: string;
      enabled: number;
      removal_phase: string;
    }>(
      `SELECT m.id AS id, m.role AS role, m.enabled AS enabled, p.removal_phase AS removal_phase
       FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.id = ? AND m.thread_id = ?`,
      [memberId, leadThreadId],
    ), "deferred");
    if (!member || member.enabled !== 1 || member.role === "observer" || REMOVAL_BARRIERS.has(member.removal_phase)) {
      throw new RpcError(
        "member-not-qualified",
        `member ${memberId} is not an enabled participant of lead thread ${leadThreadId}`,
      );
    }
  };

  const threadExists = (threadId: string): boolean => {
    const row = db.transaction((session) => session.get<{ id: string }>(
      "SELECT id FROM threads WHERE id = ?", [threadId],
    ), "deferred");
    return Boolean(row);
  };

  /**
   * Auto-filled roles get one internal execution session each. The session is
   * deliberately inert: no turn is dispatched here, so this slice only records
   * the team and its division. Later dispatch binds a target and sends a turn
   * through the existing authorized runtime path using this thread id.
   */
  const ensureExecutionThread = (goal: TeamGoal, role: TeamRole, lead: Thread): TeamRole => {
    if (role.memberId || role.executionThreadId) return role;
    const threadId = executionThreadIdFor(role.id);
    if (!threadExists(threadId)) {
      threads.createThread({
        id: threadId,
        kind: "session",
        usage: TEAM_INTERNAL_USAGE,
        title: role.title.slice(0, 500),
        workspaceId: goal.executionWorkspaceId,
        policy: {
          instanceId: local(),
          settings: { teamGoalId: goal.id, teamRoleKey: role.key },
        },
        ...(lead.executionInstanceId ? { executionInstanceId: lead.executionInstanceId } : {}),
      });
    }
    const timestamp = now();
    store.setExecutionThread(goal.id, role.id, threadId, timestamp);
    return { ...role, executionThreadId: threadId, updatedAt: timestamp };
  };

  const redrawExecutionThreads = (goal: TeamGoal): TeamGoal => {
    const lead = readLeadThread(goal.instanceId, goal.leadThreadId);
    const roles = goal.roles.map((role) => ensureExecutionThread(goal, role, lead));
    return store.get(goal.instanceId, goal.id) ?? { ...goal, roles };
  };

  interface EnsureGoalInput {
    instanceId: string;
    leadThreadId: string;
    goalKey: string;
    title?: string;
    workspaceId?: string;
    roles?: readonly TeamRoleInput[];
    /** In-process only: never part of the public goal.ensure RPC schema. */
    plan?: TrustedPlanWrite;
  }

  interface EnsureGoalResult {
    goal: TeamGoal;
    created: boolean;
    /** Set only when this call actually appended/persisted a new plan batch. */
    planBatchWritten?: boolean;
  }

  const ensureGoal = (input: EnsureGoalInput): EnsureGoalResult => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    const lead = readLeadThread(instanceId, input.leadThreadId);

    const reuseGoal = (goal: TeamGoal): EnsureGoalResult => {
      if (input.workspaceId !== undefined && input.workspaceId !== goal.executionWorkspaceId) {
        throw new RpcError(
          "goal-project-conflict",
          `goal ${goal.id} is bound to workspace ${goal.executionWorkspaceId}`,
        );
      }
      // Existing goals keep their stored project. Read-only reuse returns the stored
      // record; only operations that write a plan, create/attach internal execution
      // threads, or explicitly select the project re-check execution access.
      const needsThreadWrite = goal.roles.some((role) => !role.memberId && !role.executionThreadId);
      if (input.plan || needsThreadWrite || input.workspaceId !== undefined) {
        assertProjectWorkspace(goal.executionWorkspaceId);
      }
      if (!input.plan) {
        return { goal: needsThreadWrite ? redrawExecutionThreads(goal) : goal, created: false };
      }

      const planRoles = input.roles ? [...input.roles] : [];
      const responsibilities = planResponsibilitiesFor(planRoles);
      if (planRoles.length === 0 || goal.roles.length === 0) {
        throw new RpcError("goal-plan-conflict", `goal ${goal.id} roles do not match the submitted plan`);
      }
      const roleKeys = goal.roles.map((role) => role.key);
      const existingRoleKeys = new Set(roleKeys);
      const seenPlanRoleKeys = new Set<string>();
      for (const role of planRoles) {
        if (seenPlanRoleKeys.has(role.key)) {
          throw new RpcError("goal-plan-conflict", `goal ${goal.id} repeats role ${role.key}`);
        }
        seenPlanRoleKeys.add(role.key);
      }
      const newRoleSpecs = planRoles.filter((role) => !existingRoleKeys.has(role.key));
      for (const spec of newRoleSpecs) {
        if (spec.memberId) assertMember(lead.id, spec.memberId);
      }
      if (goal.roles.length + newRoleSpecs.length > MAX_TEAM_ROLES) {
        throw new RpcError("goal-plan-conflict", `goal ${goal.id} exceeds the ${MAX_TEAM_ROLES}-role limit`);
      }
      const taskRoleKeys = [...roleKeys, ...newRoleSpecs.map((role) => role.key)];
      const tasks = buildPlanTasks(input.plan.assignments, taskRoleKeys);
      const batchRoles = planRoles.map((role) => ({
        key: role.key,
        title: role.title ?? role.key,
        responsibility: responsibilities[role.key] ?? "",
      }));
      if (goal.plan) {
        const candidate = makeTrustedPlan(input.plan, now());
        const sameTurn = store.planBatchRecords(goal.id).find((batch) => batch.plan.source === candidate.source);
        if (sameTurn) {
          const rolesMatch = sameTurn.roles.length === 0 || canonicalRoles(sameTurn.roles) === canonicalRoles(batchRoles);
          if (canonicalTasks(sameTurn.tasks) !== canonicalTasks(tasks) || !rolesMatch) {
            throw new RpcError("goal-plan-conflict", `goal ${goal.id} already recorded a different plan for this turn`);
          }
          return { goal: redrawExecutionThreads(goal), created: false };
        }
        // A new user turn is an independent batch: same local task ids and helper
        // text are preserved separately, and new specialty roles append as auto roles.
        const timestamp = now();
        const newRoles: TeamRole[] = newRoleSpecs.map((spec) => {
          const execution = executionOf(spec);
          return {
            id: roleIdFor(goal.id, spec.key),
            goalId: goal.id,
            key: spec.key,
            title: spec.title ?? spec.key,
            ...(responsibilities[spec.key] !== undefined ? { responsibility: responsibilities[spec.key] } : {}),
            ...(spec.memberId ? { memberId: spec.memberId } : {}),
            ...(execution ? { execution } : {}),
            createdAt: timestamp,
            updatedAt: timestamp,
          };
        });
        store.appendPlan(goal.id, candidate, batchRoles, tasks, newRoles);
        const appended = store.get(goal.instanceId, goal.id) ?? goal;
        return { goal: redrawExecutionThreads(appended), created: false, planBatchWritten: true };
      }

      const expected = new Map(planRoles.map((role) => [role.key, {
        title: role.title ?? role.key,
        responsibility: responsibilities[role.key],
      }]));
      if (planRoles.length !== goal.roles.length || !goal.roles.every((role) => {
        const spec = expected.get(role.key);
        return spec !== undefined
          && spec.title === role.title
          && (role.responsibility === undefined || role.responsibility === spec.responsibility);
      })) {
        throw new RpcError("goal-plan-conflict", `goal ${goal.id} roles do not match the submitted plan`);
      }
      redrawExecutionThreads(goal);
      const plan = makeTrustedPlan(input.plan, now());
      store.attachPlan(goal.id, plan, batchRoles, tasks);
      return { goal: store.get(goal.instanceId, goal.id) ?? goal, created: false, planBatchWritten: true };
    };

    const existing = store.find(instanceId, lead.id, input.goalKey);
    if (existing) return reuseGoal(existing);

    const seen = new Set<string>();
    const specs = input.roles ?? [];
    for (const spec of specs) {
      if (seen.has(spec.key)) throw new RpcError("duplicate-role-key", `duplicate role key: ${spec.key}`);
      seen.add(spec.key);
      if (spec.memberId) assertMember(lead.id, spec.memberId);
    }
    const responsibilities = input.plan ? planResponsibilitiesFor(specs) : responsibilitiesFor(specs);

    // An explicit project must exist and be usable by a normal session under the
    // original permission rules; otherwise inherit the Lead's own workspace.
    // Auto-filled roles need a creatable session in that same project. Both cases
    // share one preflight; createThread still enforces its own permission check.
    const executionWorkspaceId = input.workspaceId ?? lead.workspaceId;
    if (input.workspaceId !== undefined || specs.some((spec) => !spec.memberId)) {
      assertProjectWorkspace(executionWorkspaceId);
    }

    const goalId = goalIdFor(instanceId, lead.id, input.goalKey);
    const timestamp = now();
    const planDetails = input.plan
      ? {
          plan: makeTrustedPlan(input.plan, timestamp),
          tasks: buildPlanTasks(input.plan.assignments, specs.map((spec) => spec.key)),
        }
      : { plan: undefined, tasks: [] };
    const roles: TeamRole[] = specs.map((spec) => {
      const execution = executionOf(spec);
      const responsibility = responsibilities[spec.key];
      return {
        id: roleIdFor(goalId, spec.key),
        goalId,
        key: spec.key,
        title: spec.title ?? spec.key,
        ...(responsibility !== undefined ? { responsibility } : {}),
        ...(spec.memberId ? { memberId: spec.memberId } : {}),
        ...(execution ? { execution } : {}),
        createdAt: timestamp,
        updatedAt: timestamp,
      };
    });

    let inserted: TeamGoal;
    try {
      inserted = store.insert({
        goal: {
          id: goalId,
          instanceId,
          leadThreadId: lead.id,
          goalKey: input.goalKey,
          title: input.title ?? input.goalKey,
          executionWorkspaceId,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        roles,
        ...(planDetails.plan ? { plan: planDetails.plan } : {}),
        tasks: planDetails.tasks,
      });
    } catch (error) {
      const raced = store.find(instanceId, lead.id, input.goalKey);
      if (!raced) throw error;
      return reuseGoal(raced);
    }
    try {
      return {
        goal: redrawExecutionThreads(inserted),
        created: true,
        ...(planDetails.plan ? { planBatchWritten: true } : {}),
      };
    } catch (error) {
      // Never leave a visible goal whose roles have no execution session.
      store.delete(goalId);
      throw error;
    }
  };

  // Trusted plan writes arrive only through this in-process writer, never as RPC input.
  const coordinator = ctx.get("teamPlanCoordinator", false) as {
    registerPlanWriter?: (writer: TeamPlanWriter) => () => void;
  } | undefined;
  if (coordinator?.registerPlanWriter) {
    const writer: TeamPlanWriter = {
      recordPlan: async (input: TrustedTeamPlanRecord) => {
        const result = ensureGoal({
          instanceId: input.instanceId,
          leadThreadId: input.leadThreadId,
          goalKey: input.goalKey,
          title: input.title,
          workspaceId: input.workspaceId,
          roles: input.roles,
          plan: { execution: input.execution, assignments: input.assignments },
        });
        if (result.planBatchWritten && options.autoExecute !== false) {
          // Host-driven closed loop: start only after the new batch committed;
          // do not hold the MCP submit_plan receipt on task execution.
          void execution.advance(result.goal.id);
        }
        return { goal: result.goal, created: result.created };
      },
    };
    ctx.effect(() => coordinator.registerPlanWriter!(writer), "team-plan-writer");
  }

  ctx.rpc.register(ensureRpc, async (input) => {
    const result = ensureGoal(input);
    return { goal: result.goal, created: result.created };
  });

  ctx.rpc.register(getRpc, async (input) => ({ goal: requireGoal(input.instanceId, input.goalId) }));

  ctx.rpc.register(listRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    return {
      goals: store.list(local(), input.leadThreadId, input.limit ?? 50),
    };
  });

  ctx.rpc.register(progressRpc, async (input) => {
    const goal = requireGoal(input.instanceId, input.goalId);
    const progress = store.progress(goal.id);
    if (!progress) throw new RpcError("not-found", `team goal not found: ${goal.id}`);
    return { progress };
  });

  ctx.rpc.register(listTemplatesRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    return {
      templates: [...TEAM_ROLE_TEMPLATES],
      presets: [...TEAM_FORMATION_PRESETS],
      roles: [...TEAM_ROLE_TEMPLATES],
      formations: [...TEAM_FORMATION_PRESETS],
    };
  });

  ctx.rpc.register(taskCancelRpc, async (input) => {
    const goal = requireGoal(input.instanceId, input.goalId);
    const batch = store.planBatchRecords(goal.id).find((entry) => entry.seq === input.batchSeq);
    if (!batch) throw new RpcError("not-found", `plan batch ${input.batchSeq} not found for goal ${goal.id}`);
    const task = batch.tasks.find((entry) => entry.id === input.taskId);
    if (!task) throw new RpcError("not-found", `task ${input.taskId} not found in plan batch ${input.batchSeq}`);
    const run = store.taskRun(goal.id, batch.plan.source, task.id);
    if (!run) throw new RpcError("task-not-running", `task ${task.id} has not been dispatched`);
    if (run.status === "succeeded" || run.status === "failed" || run.status === "blocked") {
      return {
        goalId: goal.id,
        batchSeq: batch.seq,
        taskId: task.id,
        status: run.status,
        ...(run.error ? { error: run.error.slice(0, 300) } : {}),
        cancelled: false,
      };
    }
    const timestamp = now();
    store.settleTaskRun(goal.id, batch.plan.source, task.id, {
      status: "failed",
      error: "cancelled-by-user",
      now: timestamp,
    });
    let cancelTurnId = run.turnId;
    let cancelThreadId = run.targetThreadId;
    if (!cancelTurnId || !cancelThreadId) {
      const requestId = `team-task:${goal.id}:${batch.plan.source}:${task.id}`;
      const turnRow = db.transaction((session) => session.get<{ id: string; thread_id: string }>(
        "SELECT id, thread_id FROM turns WHERE request_id = ?", [requestId],
      ), "deferred");
      if (turnRow) {
        cancelTurnId = turnRow.id;
        cancelThreadId = turnRow.thread_id;
      }
    }
    if (cancelTurnId && cancelThreadId) {
      try {
        await ctx.rpc.dispatch("turns.cancel", {
          instanceId: local(),
          threadId: cancelThreadId,
          runId: cancelTurnId,
        });
      } catch {
        // The scheduler may already have settled the turn; the durable task
        // failure above still closes downstream work and the batch report.
      }
    }
    await execution.advance(goal.id);
    return {
      goalId: goal.id,
      batchSeq: batch.seq,
      taskId: task.id,
      status: "failed" as const,
      error: "cancelled-by-user",
      cancelled: true,
    };
  });

  ctx.rpc.register(taskRetryRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    if (input.requestId.trim().length === 0) throw new RpcError("invalid-retry", "requestId must not be blank");
    const note = normalizeRetryNote(input.note);
    const existing = store.retryReceipt(instanceId, input.requestId);
    if (existing) {
      if (existing.goalId !== input.goalId
        || existing.fromBatchSeq !== input.batchSeq
        || existing.taskId !== input.taskId
        || (existing.note ?? null) !== (note ?? null)) {
        throw new RpcError("retry-request-conflict", "requestId was already used with different task retry parameters");
      }
      const existingBatch = store.planBatchRecords(existing.goalId).find((entry) => entry.seq === existing.toBatchSeq);
      return {
        goalId: existing.goalId,
        batchSeq: existing.toBatchSeq,
        taskId: existing.taskId,
        tasks: existingBatch?.tasks.map((entry) => entry.id) ?? [existing.taskId],
        started: true as const,
      };
    }
    const goal = requireGoal(instanceId, input.goalId);
    const leadThread = assertFlowLead(instanceId, goal.leadThreadId);
    assertProjectWorkspace(goal.executionWorkspaceId);
    const batch = store.planBatchRecords(goal.id).find((entry) => entry.seq === input.batchSeq);
    if (!batch) throw new RpcError("not-found", `plan batch ${input.batchSeq} not found for goal ${goal.id}`);
    const task = batch.tasks.find((entry) => entry.id === input.taskId);
    if (!task) throw new RpcError("not-found", `task ${input.taskId} not found in plan batch ${input.batchSeq}`);
    const run = store.taskRun(goal.id, batch.plan.source, task.id);
    if (!run) throw new RpcError("task-not-retryable", `task ${task.id} has not been executed yet`);
    if (run.status === "dispatching" || run.status === "dispatched") {
      throw new RpcError("task-running", `task ${task.id} is still running; cancel it before retrying`);
    }
    if (run.status === "blocked") {
      throw new RpcError("task-not-retryable", `blocked task ${task.id} cannot be retried; retry its failed dependency instead`);
    }

    const retryIds = new Set<string>([task.id]);
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const candidate of batch.tasks) {
        if (retryIds.has(candidate.id)) continue;
        if (candidate.dependsOn.some((dep) => retryIds.has(dep))) {
          retryIds.add(candidate.id);
          expanded = true;
        }
      }
    }
    const retryTasks = batch.tasks
      .filter((entry) => retryIds.has(entry.id))
      .map((entry) => ({
        id: entry.id,
        title: entry.title,
        roleId: entry.roleId,
        dependsOn: entry.dependsOn.filter((dep) => retryIds.has(dep)),
      }));
    const seenRoles = new Set<string>();
    const retryRoles: Array<{ key: string; title: string; responsibility: string }> = [];
    for (const entry of retryTasks) {
      if (seenRoles.has(entry.roleId)) continue;
      seenRoles.add(entry.roleId);
      const snapshot = batch.roles.find((role) => role.key === entry.roleId);
      const binding = goal.roles.find((role) => role.key === entry.roleId);
      if (!snapshot && !binding) {
        throw new RpcError("invalid-plan", `role ${entry.roleId} is unavailable for retry`);
      }
      const title = snapshot?.title || binding?.title || entry.roleId;
      const responsibility = snapshot?.responsibility?.trim()
        || binding?.responsibility?.trim()
        || title;
      retryRoles.push({ key: entry.roleId, title, responsibility });
    }

    const runId = `${TEAM_RETRY_RUN_ID_PREFIX}${randomBytes(12).toString("hex")}`;
    const source = retryPlanSource(goal.id, batch.seq, task.id, runId);
    const result = ensureGoal({
      instanceId,
      leadThreadId: leadThread.id,
      goalKey: goal.goalKey,
      title: goal.title,
      workspaceId: goal.executionWorkspaceId,
      roles: retryRoles,
      plan: {
        source,
        assignments: retryTasks,
      },
    });
    const retryBatch = store.planBatchRecords(result.goal.id).find((entry) => entry.plan.source === source);
    if (!retryBatch) throw new RpcError("retry-failed", "retry batch was not recorded");
    const timestamp = now();
    store.recordRetry({
      instanceId,
      requestId: input.requestId,
      goalId: result.goal.id,
      fromBatchSeq: batch.seq,
      taskId: task.id,
      toBatchSeq: retryBatch.seq,
      planSource: source,
      note: note ?? null,
      now: timestamp,
    });
    const response = {
      goalId: result.goal.id,
      batchSeq: retryBatch.seq,
      taskId: task.id,
      tasks: retryTasks.map((entry) => entry.id),
      started: true as const,
    };
    void execution.advance(result.goal.id);
    return response;
  });

  const requireFlow = (instanceId: string, flowId: string): TeamFlow => {
    assertLocalInstance(instanceId, local());
    const flow = store.flow(local(), flowId);
    if (!flow) throw new RpcError("not-found", `team flow not found: ${flowId}`);
    return flow;
  };

  const leadThreadUnrestricted = (thread: Thread): boolean => {
    const override = resolveThreadPermissionOverride(recordOf(recordOf(thread.policy).settings));
    if (override?.permissionMode !== undefined) return override.permissionMode === "approve-all";
    const runtime = ctx.get("runtimeEngine", false) as {
      engine?: { currentPermissionMode?: () => PermissionMode };
    } | undefined;
    return runtime?.engine?.currentPermissionMode?.() === "approve-all";
  };

  const assertLeadLocalExecution = (thread: Thread, instanceId: string): void => {
    const normalize = (value: string): string => value === "local" ? instanceId : value;
    const policy = recordOf(thread.policy);
    if (typeof policy.instanceId === "string" && normalize(policy.instanceId) !== instanceId) {
      throw new RpcError("lead-not-local", "lead thread is not local to this instance");
    }
    if (thread.executionInstanceId !== undefined && normalize(thread.executionInstanceId) !== instanceId) {
      throw new RpcError("lead-not-local", "lead thread execution is not local to this instance");
    }
    const switchTarget = recordOf(thread.switchTarget);
    if (typeof switchTarget.executionInstanceId === "string" && normalize(switchTarget.executionInstanceId) !== instanceId) {
      throw new RpcError("lead-not-local", "lead thread switch target is not local to this instance");
    }
    const workspace = db.transaction((session) => session.get<{ execution_instance_id: string | null }>(
      "SELECT execution_instance_id FROM workspaces WHERE id = ?", [thread.workspaceId],
    ), "deferred");
    if (!workspace) throw new RpcError("workspace-not-found", `workspace not found: ${thread.workspaceId}`);
    if (workspace.execution_instance_id !== null && normalize(workspace.execution_instance_id) !== instanceId) {
      throw new RpcError("lead-not-local", "lead thread workspace is not local to this instance");
    }
  };

  const assertFlowLead = (instanceId: string, leadThreadId: string): Thread => {
    const thread = readLeadThread(instanceId, leadThreadId);
    assertLeadLocalExecution(thread, instanceId);
    const participants = db.transaction((session) => session.all<{
      id: string;
      role: string;
      enabled: number;
      removal_phase: string;
    }>(
      `SELECT m.id AS id, m.role AS role, m.enabled AS enabled, p.removal_phase AS removal_phase
       FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ?`,
      [thread.id],
    ), "deferred");
    const enabledLeads = participants.filter((member) => member.enabled === 1 && member.role === "lead");
    if (enabledLeads.length !== 1) {
      throw new RpcError("lead-unavailable", "lead thread must contain exactly one enabled Lead");
    }
    if (REMOVAL_BARRIERS.has(enabledLeads[0]!.removal_phase)) {
      throw new RpcError("lead-unavailable", "lead profile is not qualified for execution");
    }
    if (!leadThreadUnrestricted(thread)) {
      throw new RpcError("permission-not-unrestricted", "lead thread permission is tighter than unrestricted");
    }
    return thread;
  };

  ctx.rpc.register(saveFlowRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    const hasFromGoal = input.fromGoalId !== undefined;
    const hasStructured = input.roles !== undefined || input.tasks !== undefined;
    if (hasFromGoal && hasStructured) {
      throw new RpcError("flow-source-conflict", "fromGoalId cannot be combined with roles or tasks");
    }
    if (hasFromGoal && input.workspaceId !== undefined) {
      throw new RpcError("flow-source-conflict", "workspaceId cannot be combined with fromGoalId");
    }
    if (!hasFromGoal && input.batchSeq !== undefined) {
      throw new RpcError("flow-source-conflict", "batchSeq requires fromGoalId");
    }
    if (!hasFromGoal && (input.roles === undefined || input.tasks === undefined)) {
      throw new RpcError("invalid-flow", "provide fromGoalId or both roles and tasks");
    }
    const name = input.name.trim();
    if (!name) throw new RpcError("invalid-flow", "flow name must not be blank");

    let existing: TeamFlow | undefined;
    let flowId: string;
    if (input.expectedVersion !== undefined && input.flowId === undefined) {
      throw new RpcError("invalid-flow", "expectedVersion requires flowId");
    }
    if (input.flowId !== undefined) {
      if (!FLOW_ID_PATTERN.test(input.flowId)) throw new RpcError("invalid-flow", "flowId is invalid");
      existing = requireFlow(instanceId, input.flowId);
      flowId = input.flowId;
    } else {
      flowId = `${TEAM_FLOW_ID_PREFIX}${randomBytes(12).toString("hex")}`;
    }

    let rolesInput: readonly FlowRoleInput[];
    let tasksInput: readonly FlowTaskInput[];
    let executionWorkspaceId: string | null;
    if (hasFromGoal) {
      const goal = requireGoal(instanceId, input.fromGoalId!);
      const batches = store.planBatchRecords(goal.id);
      if (batches.length === 0) {
        throw new RpcError("flow-source-unavailable", `goal ${goal.id} has no recorded plan batches`);
      }
      const batch = input.batchSeq === undefined
        ? batches[batches.length - 1]!
        : batches.find((entry) => entry.seq === input.batchSeq);
      if (!batch) throw new RpcError("not-found", `plan batch ${input.batchSeq} not found for goal ${goal.id}`);
      rolesInput = batch.roles.map((role) => ({
        key: role.key,
        title: role.title,
        responsibility: role.responsibility,
      }));
      tasksInput = batch.tasks.map((task) => ({
        id: task.id,
        title: task.title,
        roleId: task.roleId,
        dependsOn: [...task.dependsOn],
      }));
      executionWorkspaceId = goal.executionWorkspaceId;
    } else {
      rolesInput = input.roles!;
      tasksInput = input.tasks!;
      executionWorkspaceId = input.workspaceId !== undefined
        ? input.workspaceId
        : (existing?.executionWorkspaceId ?? null);
    }

    const description = input.description !== undefined ? input.description.trim() : (existing?.description ?? "");
    const dag = parseFlowDag(rolesInput, tasksInput);
    assertFlowDataOnly([
      name,
      description,
      ...dag.roles.flatMap((role) => [role.key, role.title, role.responsibility]),
      ...dag.tasks.flatMap((task) => [task.id, task.title, task.roleId, ...task.dependsOn]),
    ]);
    if (executionWorkspaceId !== null) assertProjectWorkspace(executionWorkspaceId);

    const timestamp = now();
    if (existing) {
      const updated = store.updateFlow(instanceId, flowId, {
        name,
        description,
        executionWorkspaceId,
        roles: dag.roles,
        tasks: dag.tasks,
        updatedAt: timestamp,
      }, input.expectedVersion);
      if (!updated.ok) {
        if (updated.reason === "version-conflict") {
          throw new RpcError(
            "flow-version-conflict",
            `team flow version conflict: expected ${input.expectedVersion}, current ${updated.flow.version}`,
          );
        }
        throw new RpcError("not-found", `team flow not found: ${flowId}`);
      }
      return { flow: updated.flow };
    }
    return {
      flow: store.insertFlow({
        flowId,
        instanceId,
        name,
        description,
        executionWorkspaceId,
        roles: dag.roles,
        tasks: dag.tasks,
        version: 1,
        createdAt: timestamp,
        updatedAt: timestamp,
        lastRunAt: null,
        lastGoalId: null,
        lastBatchSeq: null,
      }),
    };
  });

  ctx.rpc.register(listFlowsRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    const flows = store.flows(instanceId).map((flow) => {
      let lastRunStatus: TeamBatchProgressStatus | null = null;
      if (flow.lastGoalId !== null && flow.lastBatchSeq !== null) {
        const progress = store.progress(flow.lastGoalId);
        lastRunStatus = progress?.batches.find((batch) => batch.batchSeq === flow.lastBatchSeq)?.status ?? null;
      }
      return {
        flowId: flow.flowId,
        name: flow.name,
        description: flow.description,
        roleCount: flow.roles.length,
        taskCount: flow.tasks.length,
        version: flow.version,
        updatedAt: flow.updatedAt,
        lastRunAt: flow.lastRunAt,
        lastRunStatus,
      };
    });
    return { flows };
  });

  ctx.rpc.register(getFlowRpc, async (input) => ({ flow: requireFlow(input.instanceId, input.flowId) }));

  ctx.rpc.register(deleteFlowRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const deleted = store.deleteFlow(local(), input.flowId);
    if (!deleted) throw new RpcError("not-found", `team flow not found: ${input.flowId}`);
    return { ok: true as const, deleted: true };
  });

  ctx.rpc.register(runFlowRpc, async (input) => {
    assertLocalInstance(input.instanceId, local());
    const instanceId = local();
    if (input.requestId.trim().length === 0) throw new RpcError("invalid-flow", "requestId must not be blank");
    const existingRun = store.flowRun(instanceId, input.requestId);
    if (existingRun) {
      if (existingRun.flowId !== input.flowId
        || existingRun.leadThreadId !== input.leadThreadId
        || (existingRun.requestedWorkspaceId ?? null) !== (input.workspaceId ?? null)) {
        throw new RpcError("flow-run-conflict", "requestId was already used with different flow run parameters");
      }
      return {
        flowId: existingRun.flowId,
        goalId: existingRun.goalId,
        batchSeq: existingRun.batchSeq,
        started: true as const,
      };
    }
    const flow = requireFlow(instanceId, input.flowId);

    const leadThread = assertFlowLead(instanceId, input.leadThreadId);
    let executionWorkspaceId: string;
    if (input.workspaceId !== undefined) {
      assertProjectWorkspace(input.workspaceId);
      executionWorkspaceId = input.workspaceId;
    } else if (flow.executionWorkspaceId !== null) {
      assertProjectWorkspace(flow.executionWorkspaceId);
      executionWorkspaceId = flow.executionWorkspaceId;
    } else {
      const settings = recordOf(recordOf(leadThread.policy).settings);
      const workspace = resolveTeamPlanWorkspace({
        threadKind: leadThread.kind,
        currentWorkspaceId: leadThread.workspaceId,
        teamWorkspaceId: settings.teamWorkspaceId,
        canUseWorkspace: (workspaceId) => {
          try {
            threads.assertThreadCreatable({ kind: "session", workspaceId });
            return true;
          } catch {
            return false;
          }
        },
      });
      if (!workspace.available) {
        throw new RpcError(
          workspace.reason,
          workspace.reason === "project-required" ? "team flow run requires a project" : "team flow project is unavailable",
        );
      }
      executionWorkspaceId = workspace.workspaceId;
    }

    const dag = parseFlowDag(flow.roles, flow.tasks);
    const runId = `${TEAM_FLOW_RUN_ID_PREFIX}${randomBytes(12).toString("hex")}`;
    if (!FLOW_RUN_ID_PATTERN.test(runId)) throw new RpcError("invalid-flow", "flow run id is invalid");
    const source = flowPlanSource(flow.flowId, runId);
    const result = ensureGoal({
      instanceId,
      leadThreadId: leadThread.id,
      goalKey: `conversation:${leadThread.id}`.slice(0, 200),
      title: flow.name,
      workspaceId: executionWorkspaceId,
      roles: dag.roles.map((role) => ({
        key: role.key,
        title: role.title,
        responsibility: role.responsibility,
      })),
      plan: {
        source,
        assignments: dag.tasks.map((task) => ({
          id: task.id,
          title: task.title,
          roleId: task.roleId,
          dependsOn: [...task.dependsOn],
        })),
      },
    });
    const batch = store.planBatchRecords(result.goal.id).find((entry) => entry.plan.source === source);
    if (!batch) throw new RpcError("flow-run-failed", "flow batch was not recorded");
    const timestamp = now();
    store.recordFlowRun({
      instanceId,
      requestId: input.requestId,
      flowId: flow.flowId,
      leadThreadId: leadThread.id,
      requestedWorkspaceId: input.workspaceId ?? null,
      workspaceId: executionWorkspaceId,
      goalId: result.goal.id,
      batchSeq: batch.seq,
      now: timestamp,
    });
    const response = {
      flowId: flow.flowId,
      goalId: result.goal.id,
      batchSeq: batch.seq,
      started: true as const,
    };
    void execution.advance(result.goal.id);
    return response;
  });
};

teamPlugin.inject = ["rpc", "db", "threads"];
