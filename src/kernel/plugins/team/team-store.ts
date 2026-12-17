import type { PluginSqliteDb } from "../../plugin-storage.js";
import type {
  TeamBatchProgress,
  TeamBatchProgressStatus,
  TeamBatchReportProgressStatus,
  TeamGoal,
  TeamGoalOutcome,
  TeamGoalPlan,
  TeamGoalProgress,
  TeamGoalReport,
  TeamGoalReportStatus,
  TeamGoalTask,
  TeamFlow,
  TeamFlowRole,
  TeamFlowRunReceipt,
  TeamFlowTask,
  TeamTaskRetryReceipt,
  TeamRole,
  TeamRoleExecution,
  TeamTaskRun,
  TeamTaskRunBinding,
  TeamTaskRunStatus,
  TeamTaskProgress,
} from "./ids.js";

interface GoalRow {
  id: string;
  instance_id: string;
  lead_thread_id: string;
  goal_key: string;
  title: string;
  execution_workspace_id: string;
  created_at: string;
  updated_at: string;
}

interface RoleRow {
  id: string;
  goal_id: string;
  role_key: string;
  title: string;
  /** Present only in databases created before responsibility moved to team_plan_roles. */
  responsibility?: string | null;
  member_id: string | null;
  execution_thread_id: string | null;
  execution_json: string | null;
  created_at: string;
  updated_at: string;
}

interface PlanRow {
  goal_id: string;
  source: string;
  status: string;
  turn_id: string | null;
  attempt_id: string | null;
  submitted_at: string;
}

interface PlanBatchRow extends PlanRow {
  batch_seq: number;
  tasks_json: string;
}

interface PlanTaskRow {
  goal_id: string;
  task_id: string;
  title: string;
  role_key: string;
  depends_on_json: string;
  status: string;
}

interface PlanRoleRow {
  goal_id: string;
  role_key: string;
  responsibility: string;
}

interface BatchTaskRow {
  goal_id: string;
  batch_seq: number;
  task_id: string;
  title: string;
  role_key: string;
  depends_on_json: string;
  status: string;
}

interface BatchRoleRow {
  goal_id: string;
  batch_seq: number;
  role_key: string;
  title: string;
  responsibility: string;
}

export interface TeamPlanBatchRole {
  key: string;
  title: string;
  responsibility: string;
}

export interface TeamPlanBatchRecord {
  seq: number;
  plan: TeamGoalPlan;
  tasks: TeamGoalTask[];
  roles: TeamPlanBatchRole[];
}

interface TaskRunRow {
  goal_id: string;
  plan_source: string;
  task_id: string;
  role_key: string;
  binding_kind: TeamTaskRunBinding;
  request_id: string;
  status: TeamTaskRunStatus;
  target_thread_id: string | null;
  target_member_id: string | null;
  turn_id: string | null;
  work_item_id: string | null;
  result_text: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

interface ReportRow {
  goal_id: string;
  plan_source: string;
  outcome: TeamGoalOutcome;
  status: TeamGoalReportStatus;
  request_id: string;
  turn_id: string | null;
  work_item_id: string | null;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

interface FlowRow {
  flow_id: string;
  instance_id: string;
  name: string;
  description: string;
  execution_workspace_id: string | null;
  roles_json: string;
  tasks_json: string;
  version: number;
  created_at: string;
  updated_at: string;
  last_run_at: string | null;
  last_goal_id: string | null;
  last_batch_seq: number | null;
}

interface FlowRunRow {
  instance_id: string;
  request_id: string;
  flow_id: string;
  lead_thread_id: string;
  requested_workspace_id: string | null;
  workspace_id: string;
  goal_id: string;
  batch_seq: number;
  created_at: string;
}

interface TaskRetryRow {
  instance_id: string;
  request_id: string;
  goal_id: string;
  from_batch_seq: number;
  task_id: string;
  to_batch_seq: number;
  plan_source: string;
  note: string | null;
  created_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS team_goals (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  goal_key TEXT NOT NULL,
  title TEXT NOT NULL,
  execution_workspace_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(instance_id, lead_thread_id, goal_key)
);
CREATE INDEX IF NOT EXISTS idx_team_goals_lead ON team_goals(instance_id, lead_thread_id, updated_at);
CREATE TABLE IF NOT EXISTS team_roles (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  title TEXT NOT NULL,
  member_id TEXT,
  execution_thread_id TEXT,
  execution_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(goal_id, role_key)
);
CREATE INDEX IF NOT EXISTS idx_team_roles_goal ON team_roles(goal_id);
CREATE TABLE IF NOT EXISTS team_plan_roles (
  goal_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  responsibility TEXT NOT NULL,
  PRIMARY KEY(goal_id, role_key)
);
CREATE TABLE IF NOT EXISTS team_plans (
  goal_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  turn_id TEXT,
  attempt_id TEXT,
  submitted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS team_plan_tasks (
  goal_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  title TEXT NOT NULL,
  role_key TEXT NOT NULL,
  depends_on_json TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY(goal_id, task_id)
);
CREATE TABLE IF NOT EXISTS team_plan_batches (
  goal_id TEXT NOT NULL,
  batch_seq INTEGER NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  turn_id TEXT,
  attempt_id TEXT,
  submitted_at TEXT NOT NULL,
  tasks_json TEXT NOT NULL,
  PRIMARY KEY(goal_id, batch_seq)
);
CREATE TABLE IF NOT EXISTS team_plan_batch_tasks (
  goal_id TEXT NOT NULL,
  batch_seq INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  title TEXT NOT NULL,
  role_key TEXT NOT NULL,
  depends_on_json TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY(goal_id, batch_seq, task_id)
);
CREATE TABLE IF NOT EXISTS team_plan_batch_roles (
  goal_id TEXT NOT NULL,
  batch_seq INTEGER NOT NULL,
  role_key TEXT NOT NULL,
  title TEXT NOT NULL,
  responsibility TEXT NOT NULL,
  PRIMARY KEY(goal_id, batch_seq, role_key)
);
CREATE TABLE IF NOT EXISTS team_task_runs (
  goal_id TEXT NOT NULL,
  plan_source TEXT NOT NULL,
  task_id TEXT NOT NULL,
  role_key TEXT NOT NULL,
  binding_kind TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL,
  target_thread_id TEXT,
  target_member_id TEXT,
  turn_id TEXT,
  work_item_id TEXT,
  result_text TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(goal_id, plan_source, task_id)
);
CREATE INDEX IF NOT EXISTS idx_team_task_runs_turn ON team_task_runs(turn_id);
CREATE TABLE IF NOT EXISTS team_goal_reports (
  goal_id TEXT NOT NULL,
  plan_source TEXT NOT NULL,
  outcome TEXT NOT NULL,
  status TEXT NOT NULL,
  request_id TEXT NOT NULL,
  turn_id TEXT,
  work_item_id TEXT,
  reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(goal_id, plan_source)
);
CREATE TABLE IF NOT EXISTS team_flows (
  flow_id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  execution_workspace_id TEXT,
  roles_json TEXT NOT NULL,
  tasks_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_run_at TEXT,
  last_goal_id TEXT,
  last_batch_seq INTEGER
);
CREATE INDEX IF NOT EXISTS idx_team_flows_instance ON team_flows(instance_id, updated_at);
CREATE TABLE IF NOT EXISTS team_flow_runs (
  instance_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  flow_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  requested_workspace_id TEXT,
  workspace_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  batch_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(instance_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_team_flow_runs_flow ON team_flow_runs(instance_id, flow_id);
CREATE TABLE IF NOT EXISTS team_task_retries (
  instance_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  goal_id TEXT NOT NULL,
  from_batch_seq INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  to_batch_seq INTEGER NOT NULL,
  plan_source TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(instance_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_team_task_retries_batch ON team_task_retries(goal_id, plan_source, task_id);
`;

function toPlan(row: PlanRow): TeamGoalPlan {
  return {
    source: row.source,
    status: "planned",
    ...(row.turn_id ? { turnId: row.turn_id } : {}),
    ...(row.attempt_id ? { attemptId: row.attempt_id } : {}),
    submittedAt: row.submitted_at,
  };
}

function parseTasks(raw: string): TeamGoalTask[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is TeamGoalTask =>
      typeof entry === "object" && entry !== null
      && typeof (entry as { id?: unknown }).id === "string"
      && typeof (entry as { title?: unknown }).title === "string"
      && typeof (entry as { roleId?: unknown }).roleId === "string"
      && Array.isArray((entry as { dependsOn?: unknown }).dependsOn)
      && (entry as { status?: unknown }).status === "planned");
  } catch {
    return [];
  }
}

function parseDependsOn(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function parseExecution(raw: string | null): TeamRoleExecution | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const execution: TeamRoleExecution = {};
    if (typeof record.agent === "string" && record.agent) execution.agent = record.agent;
    if (typeof record.model === "string" && record.model) execution.model = record.model;
    if (typeof record.effort === "string" && record.effort) execution.effort = record.effort;
    return Object.keys(execution).length > 0 ? execution : undefined;
  } catch {
    return undefined;
  }
}

function toRole(row: RoleRow): TeamRole {
  const execution = parseExecution(row.execution_json);
  return {
    id: row.id,
    goalId: row.goal_id,
    key: row.role_key,
    title: row.title,
    ...(row.responsibility ? { responsibility: row.responsibility } : {}),
    ...(row.member_id ? { memberId: row.member_id } : {}),
    ...(row.execution_thread_id ? { executionThreadId: row.execution_thread_id } : {}),
    ...(execution ? { execution } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface InsertGoalInput {
  goal: Omit<TeamGoal, "roles" | "tasks" | "plan">;
  roles: readonly TeamRole[];
  plan?: TeamGoalPlan;
  tasks?: readonly TeamGoalTask[];
}

function toTaskRun(row: TaskRunRow): TeamTaskRun {
  return {
    goalId: row.goal_id,
    planSource: row.plan_source,
    taskId: row.task_id,
    roleKey: row.role_key,
    bindingKind: row.binding_kind,
    requestId: row.request_id,
    status: row.status,
    ...(row.target_thread_id ? { targetThreadId: row.target_thread_id } : {}),
    ...(row.target_member_id ? { targetMemberId: row.target_member_id } : {}),
    ...(row.turn_id ? { turnId: row.turn_id } : {}),
    ...(row.work_item_id ? { workItemId: row.work_item_id } : {}),
    ...(row.result_text ? { resultText: row.result_text } : {}),
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toReport(row: ReportRow): TeamGoalReport {
  return {
    goalId: row.goal_id,
    planSource: row.plan_source,
    outcome: row.outcome,
    status: row.status,
    requestId: row.request_id,
    ...(row.turn_id ? { turnId: row.turn_id } : {}),
    ...(row.work_item_id ? { workItemId: row.work_item_id } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseFlowRoles(raw: string): TeamFlowRole[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is TeamFlowRole =>
      typeof entry === "object" && entry !== null
      && typeof (entry as { key?: unknown }).key === "string"
      && typeof (entry as { title?: unknown }).title === "string"
      && typeof (entry as { responsibility?: unknown }).responsibility === "string")
      .map((entry) => ({ key: entry.key, title: entry.title, responsibility: entry.responsibility }));
  } catch {
    return [];
  }
}

function parseFlowTasks(raw: string): TeamFlowTask[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is TeamFlowTask =>
      typeof entry === "object" && entry !== null
      && typeof (entry as { id?: unknown }).id === "string"
      && typeof (entry as { title?: unknown }).title === "string"
      && typeof (entry as { roleId?: unknown }).roleId === "string"
      && Array.isArray((entry as { dependsOn?: unknown }).dependsOn)
      && (entry as { dependsOn: unknown[] }).dependsOn.every((dep) => typeof dep === "string"))
      .map((entry) => ({
        id: entry.id,
        title: entry.title,
        roleId: entry.roleId,
        dependsOn: [...entry.dependsOn],
      }));
  } catch {
    return [];
  }
}

function toFlow(row: FlowRow): TeamFlow {
  return {
    flowId: row.flow_id,
    instanceId: row.instance_id,
    name: row.name,
    description: row.description,
    executionWorkspaceId: row.execution_workspace_id,
    roles: parseFlowRoles(row.roles_json),
    tasks: parseFlowTasks(row.tasks_json),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastRunAt: row.last_run_at,
    lastGoalId: row.last_goal_id,
    lastBatchSeq: row.last_batch_seq,
  };
}

function toFlowRun(row: FlowRunRow): TeamFlowRunReceipt {
  return {
    instanceId: row.instance_id,
    requestId: row.request_id,
    flowId: row.flow_id,
    leadThreadId: row.lead_thread_id,
    requestedWorkspaceId: row.requested_workspace_id,
    workspaceId: row.workspace_id,
    goalId: row.goal_id,
    batchSeq: row.batch_seq,
    createdAt: row.created_at,
  };
}

const PROGRESS_SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/giu,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/giu,
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|secret|token)\s*[:=]\s*[^\s,;]+/giu,
];

const PROGRESS_INTERNAL_PATTERNS: readonly RegExp[] = [
  /\bflow:[A-Za-z0-9][A-Za-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*/gu,
  /\bretry:[^\s]+/gu,
  /\bteam-(?:task|report):[^\s]+/gu,
  /\b(?:th|mb|tu|at|pf|trole|tgoal|tflow|fr)_[A-Za-z0-9_-]{6,}\b/gu,
];

function progressText(raw: string, maxChars: number): string {
  let text = raw;
  for (const pattern of [...PROGRESS_SECRET_PATTERNS, ...PROGRESS_INTERNAL_PATTERNS]) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, "[redacted]");
  }
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text;
}

export type TeamFlowUpdateResult =
  | { ok: true; flow: TeamFlow }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "version-conflict"; flow: TeamFlow };

export class TeamStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
  }

  find(instanceId: string, leadThreadId: string, goalKey: string): TeamGoal | undefined {
    const row = this.db.get<GoalRow>(
      "SELECT * FROM team_goals WHERE instance_id = ? AND lead_thread_id = ? AND goal_key = ?",
      [instanceId, leadThreadId, goalKey],
    );
    return row ? this.withRoles(row) : undefined;
  }

  get(instanceId: string, goalId: string): TeamGoal | undefined {
    const row = this.db.get<GoalRow>(
      "SELECT * FROM team_goals WHERE instance_id = ? AND id = ?",
      [instanceId, goalId],
    );
    return row ? this.withRoles(row) : undefined;
  }

  list(instanceId: string, leadThreadId: string | undefined, limit: number): TeamGoal[] {
    const rows = leadThreadId
      ? this.db.all<GoalRow>(
        "SELECT * FROM team_goals WHERE instance_id = ? AND lead_thread_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
        [instanceId, leadThreadId, limit],
      )
      : this.db.all<GoalRow>(
        "SELECT * FROM team_goals WHERE instance_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
        [instanceId, limit],
      );
    return rows.map((row) => this.withRoles(row));
  }

  insert(input: InsertGoalInput): TeamGoal {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO team_goals(id, instance_id, lead_thread_id, goal_key, title, execution_workspace_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.goal.id,
          input.goal.instanceId,
          input.goal.leadThreadId,
          input.goal.goalKey,
          input.goal.title,
          input.goal.executionWorkspaceId,
          input.goal.createdAt,
          input.goal.updatedAt,
        ],
      );
      for (const role of input.roles) {
        this.db.run(
          `INSERT INTO team_roles(id, goal_id, role_key, title, member_id, execution_thread_id, execution_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            role.id,
            role.goalId,
            role.key,
            role.title,
            role.memberId ?? null,
            role.executionThreadId ?? null,
            role.execution ? JSON.stringify(role.execution) : null,
            role.createdAt,
            role.updatedAt,
          ],
        );
        if (role.responsibility !== undefined) {
          this.db.run(
            "INSERT INTO team_plan_roles(goal_id, role_key, responsibility) VALUES (?, ?, ?)",
            [input.goal.id, role.key, role.responsibility],
          );
        }
      }
      const rolesSnapshot = input.roles.map((role) => ({
        key: role.key,
        title: role.title,
        responsibility: role.responsibility ?? "",
      }));
      this.writePlan(input.goal.id, input.plan, rolesSnapshot, input.tasks ?? []);
    });
    return this.get(input.goal.instanceId, input.goal.id)!;
  }

  attachPlan(goalId: string, plan: TeamGoalPlan, roles: readonly TeamPlanBatchRole[], tasks: readonly TeamGoalTask[]): void {
    this.db.transaction(() => {
      for (const role of roles) {
        this.db.run(
          `INSERT INTO team_plan_roles(goal_id, role_key, responsibility) VALUES (?, ?, ?)
           ON CONFLICT(goal_id, role_key) DO NOTHING`,
          [goalId, role.key, role.responsibility],
        );
      }
      this.writePlan(goalId, plan, roles, tasks);
    });
  }

  /**
   * Append one independent batch under its own plan.source; earlier batches,
   * tasks, dependencies and role bindings are never overwritten. A legacy
   * single-plan goal is materialized as batch #1 before the append.
   */
  appendPlan(
    goalId: string,
    plan: TeamGoalPlan,
    roles: readonly TeamPlanBatchRole[],
    tasks: readonly TeamGoalTask[],
    newRoles: readonly TeamRole[] = [],
  ): void {
    this.db.transaction(() => {
      const previousPlan = this.db.get<PlanRow>("SELECT * FROM team_plans WHERE goal_id = ?", [goalId]);
      const batches = this.db.all<PlanBatchRow>(
        "SELECT * FROM team_plan_batches WHERE goal_id = ? ORDER BY batch_seq",
        [goalId],
      );
      if (batches.length === 0 && previousPlan) {
        const legacyTasks = this.tasksForGoal(goalId);
        this.insertBatch(goalId, 1, toPlan(previousPlan), this.goalRoles(goalId), legacyTasks);
      }
      for (const role of newRoles) {
        this.db.run(
          `INSERT INTO team_roles(id, goal_id, role_key, title, member_id, execution_thread_id, execution_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            role.id,
            role.goalId,
            role.key,
            role.title,
            role.memberId ?? null,
            role.executionThreadId ?? null,
            role.execution ? JSON.stringify(role.execution) : null,
            role.createdAt,
            role.updatedAt,
          ],
        );
        if (role.responsibility !== undefined) {
          this.db.run(
            `INSERT INTO team_plan_roles(goal_id, role_key, responsibility) VALUES (?, ?, ?)
             ON CONFLICT(goal_id, role_key) DO NOTHING`,
            [goalId, role.key, role.responsibility],
          );
        }
      }
      const nextSeq = (batches.at(-1)?.batch_seq ?? (previousPlan ? 1 : 0)) + 1;
      this.insertBatch(goalId, nextSeq, plan, roles, tasks);
      this.db.run(
        `UPDATE team_plans SET source = ?, status = ?, turn_id = ?, attempt_id = ?, submitted_at = ?
         WHERE goal_id = ?`,
        [plan.source, plan.status, plan.turnId ?? null, plan.attemptId ?? null, plan.submittedAt, goalId],
      );
    });
  }

  /** Batches distinguished by plan.source with their own tasks and dependencies. */
  planBatches(goalId: string): Array<{ plan: TeamGoalPlan; tasks: TeamGoalTask[] }> {
    return this.planBatchRecords(goalId).map(({ plan, tasks }) => ({ plan, tasks }));
  }

  /** Full batch records including the roles submitted with that batch, for trusted reuse checks. */
  planBatchRecords(goalId: string): TeamPlanBatchRecord[] {
    const batches = this.db.all<PlanBatchRow>(
      "SELECT * FROM team_plan_batches WHERE goal_id = ? ORDER BY batch_seq",
      [goalId],
    );
    if (batches.length > 0) {
      return batches.map((row) => ({
        seq: row.batch_seq,
        plan: toPlan(row),
        tasks: this.batchTasks(goalId, row.batch_seq, row.tasks_json),
        roles: this.batchRoles(goalId, row.batch_seq),
      }));
    }
    const row = this.db.get<PlanRow>("SELECT * FROM team_plans WHERE goal_id = ?", [goalId]);
    return row
      ? [{ seq: 1, plan: toPlan(row), tasks: this.tasksForGoal(goalId), roles: this.goalRoles(goalId) }]
      : [];
  }

  private tasksForGoal(goalId: string): TeamGoalTask[] {
    return this.db.all<PlanTaskRow>(
      "SELECT * FROM team_plan_tasks WHERE goal_id = ? ORDER BY rowid",
      [goalId],
    ).map((task): TeamGoalTask => ({
      id: task.task_id,
      title: task.title,
      roleId: task.role_key,
      dependsOn: parseDependsOn(task.depends_on_json),
      status: "planned",
    }));
  }

  private goalRoles(goalId: string): TeamPlanBatchRole[] {
    const responsibilities = new Map(this.db.all<PlanRoleRow>(
      "SELECT * FROM team_plan_roles WHERE goal_id = ?",
      [goalId],
    ).map((entry) => [entry.role_key, entry.responsibility] as const));
    return this.db.all<RoleRow>(
      "SELECT * FROM team_roles WHERE goal_id = ? ORDER BY rowid",
      [goalId],
    ).map((role) => ({
      key: role.role_key,
      title: role.title,
      responsibility: responsibilities.get(role.role_key) ?? role.responsibility ?? "",
    }));
  }

  private batchTasks(goalId: string, batchSeq: number, fallbackJson: string): TeamGoalTask[] {
    const rows = this.db.all<BatchTaskRow>(
      "SELECT * FROM team_plan_batch_tasks WHERE goal_id = ? AND batch_seq = ? ORDER BY rowid",
      [goalId, batchSeq],
    );
    if (rows.length === 0) return parseTasks(fallbackJson);
    return rows.map((task): TeamGoalTask => ({
      id: task.task_id,
      title: task.title,
      roleId: task.role_key,
      dependsOn: parseDependsOn(task.depends_on_json),
      status: "planned",
    }));
  }

  private batchRoles(goalId: string, batchSeq: number): TeamPlanBatchRole[] {
    return this.db.all<BatchRoleRow>(
      "SELECT * FROM team_plan_batch_roles WHERE goal_id = ? AND batch_seq = ? ORDER BY rowid",
      [goalId, batchSeq],
    ).map((role) => ({
      key: role.role_key,
      title: role.title,
      responsibility: role.responsibility,
    }));
  }

  private insertBatch(
    goalId: string,
    batchSeq: number,
    plan: TeamGoalPlan,
    roles: readonly TeamPlanBatchRole[],
    tasks: readonly TeamGoalTask[],
  ): void {
    this.db.run(
      `INSERT INTO team_plan_batches(goal_id, batch_seq, source, status, turn_id, attempt_id, submitted_at, tasks_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        goalId,
        batchSeq,
        plan.source,
        plan.status,
        plan.turnId ?? null,
        plan.attemptId ?? null,
        plan.submittedAt,
        JSON.stringify(tasks),
      ],
    );
    for (const role of roles) {
      this.db.run(
        `INSERT INTO team_plan_batch_roles(goal_id, batch_seq, role_key, title, responsibility)
         VALUES (?, ?, ?, ?, ?)`,
        [goalId, batchSeq, role.key, role.title, role.responsibility],
      );
    }
    for (const task of tasks) {
      this.db.run(
        `INSERT INTO team_plan_batch_tasks(goal_id, batch_seq, task_id, title, role_key, depends_on_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [goalId, batchSeq, task.id, task.title, task.roleId, JSON.stringify(task.dependsOn), task.status],
      );
    }
  }

  private writePlan(
    goalId: string,
    plan: TeamGoalPlan | undefined,
    roles: readonly TeamPlanBatchRole[],
    tasks: readonly TeamGoalTask[],
  ): void {
    if (plan) {
      this.db.run(
        `INSERT INTO team_plans(goal_id, source, status, turn_id, attempt_id, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [goalId, plan.source, plan.status, plan.turnId ?? null, plan.attemptId ?? null, plan.submittedAt],
      );
      this.insertBatch(goalId, 1, plan, roles, tasks);
    }
    for (const task of tasks) {
      this.db.run(
        `INSERT INTO team_plan_tasks(goal_id, task_id, title, role_key, depends_on_json, status)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [goalId, task.id, task.title, task.roleId, JSON.stringify(task.dependsOn), task.status],
      );
    }
  }

  delete(goalId: string): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM team_roles WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_plan_roles WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_plans WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_plan_tasks WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_plan_batches WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_plan_batch_tasks WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_plan_batch_roles WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_task_runs WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_goal_reports WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_goals WHERE id = ?", [goalId]);
    });
  }

  setExecutionThread(goalId: string, roleId: string, threadId: string, now: string): void {
    this.db.run(
      "UPDATE team_roles SET execution_thread_id = ?, updated_at = ? WHERE goal_id = ? AND id = ?",
      [threadId, now, goalId, roleId],
    );
  }

  taskRun(goalId: string, planSource: string, taskId: string): TeamTaskRun | undefined {
    const row = this.db.get<TaskRunRow>(
      "SELECT * FROM team_task_runs WHERE goal_id = ? AND plan_source = ? AND task_id = ?",
      [goalId, planSource, taskId],
    );
    return row ? toTaskRun(row) : undefined;
  }

  taskRuns(goalId: string, planSource?: string): TeamTaskRun[] {
    const rows = planSource === undefined
      ? this.db.all<TaskRunRow>(
        "SELECT * FROM team_task_runs WHERE goal_id = ? ORDER BY rowid", [goalId],
      )
      : this.db.all<TaskRunRow>(
        "SELECT * FROM team_task_runs WHERE goal_id = ? AND plan_source = ? ORDER BY rowid",
        [goalId, planSource],
      );
    return rows.map(toTaskRun);
  }

  createTaskRun(input: {
    goalId: string;
    planSource: string;
    taskId: string;
    roleKey: string;
    bindingKind: TeamTaskRunBinding;
    requestId: string;
    status: "dispatching" | "blocked";
    error?: string;
    now: string;
  }): TeamTaskRun {
    this.db.run(
      `INSERT INTO team_task_runs(
        goal_id, plan_source, task_id, role_key, binding_kind, request_id, status, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.goalId, input.planSource, input.taskId, input.roleKey, input.bindingKind, input.requestId,
        input.status, input.error ?? null, input.now, input.now,
      ],
    );
    return this.taskRun(input.goalId, input.planSource, input.taskId)!;
  }

  markTaskDispatched(goalId: string, planSource: string, taskId: string, input: {
    targetThreadId: string;
    targetMemberId: string;
    turnId: string;
    workItemId: string;
    now: string;
  }): void {
    this.db.run(
      `UPDATE team_task_runs SET status = 'dispatched', target_thread_id = ?, target_member_id = ?,
         turn_id = ?, work_item_id = ?, updated_at = ?
       WHERE goal_id = ? AND plan_source = ? AND task_id = ? AND status = 'dispatching'`,
      [input.targetThreadId, input.targetMemberId, input.turnId, input.workItemId, input.now,
        goalId, planSource, taskId],
    );
  }

  settleTaskRun(goalId: string, planSource: string, taskId: string, input: {
    status: "succeeded" | "failed";
    resultText?: string;
    error?: string;
    now: string;
  }): void {
    this.db.run(
      `UPDATE team_task_runs SET status = ?, result_text = ?, error = ?, updated_at = ?
       WHERE goal_id = ? AND plan_source = ? AND task_id = ? AND status IN ('dispatching', 'dispatched')`,
      [input.status, input.resultText ?? null, input.error ?? null, input.now, goalId, planSource, taskId],
    );
  }

  taskRunForExecution(input: {
    turnId: string;
    workItemId: string;
    threadId: string;
    memberId: string;
  }): TeamTaskRun | undefined {
    const row = this.db.get<TaskRunRow>(
      `SELECT * FROM team_task_runs
       WHERE turn_id = ? AND work_item_id = ? AND target_thread_id = ? AND target_member_id = ?
       LIMIT 1`,
      [input.turnId, input.workItemId, input.threadId, input.memberId],
    );
    return row ? toTaskRun(row) : undefined;
  }

  report(goalId: string, planSource: string): TeamGoalReport | undefined {
    const row = this.db.get<ReportRow>(
      "SELECT * FROM team_goal_reports WHERE goal_id = ? AND plan_source = ?",
      [goalId, planSource],
    );
    return row ? toReport(row) : undefined;
  }

  reports(goalId: string): TeamGoalReport[] {
    return this.db.all<ReportRow>(
      "SELECT * FROM team_goal_reports WHERE goal_id = ? ORDER BY rowid", [goalId],
    ).map(toReport);
  }

  recordReport(input: {
    goalId: string;
    planSource: string;
    outcome: TeamGoalOutcome;
    status: TeamGoalReportStatus;
    requestId: string;
    turnId?: string;
    workItemId?: string;
    reason?: string;
    now: string;
  }): TeamGoalReport {
    this.db.run(
      `INSERT INTO team_goal_reports(
        goal_id, plan_source, outcome, status, request_id, turn_id, work_item_id, reason, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.goalId, input.planSource, input.outcome, input.status, input.requestId,
        input.turnId ?? null, input.workItemId ?? null, input.reason ?? null, input.now, input.now,
      ],
    );
    return this.report(input.goalId, input.planSource)!;
  }

  findGoalByTaskTurn(turnId: string): { instanceId: string; goalId: string; planSource: string } | undefined {
    return this.db.get<{ instanceId: string; goalId: string; planSource: string }>(
      `SELECT g.instance_id AS instanceId, g.id AS goalId, tr.plan_source AS planSource
       FROM team_task_runs tr JOIN team_goals g ON g.id = tr.goal_id
       WHERE tr.turn_id = ? LIMIT 1`,
      [turnId],
    );
  }

  flow(instanceId: string, flowId: string): TeamFlow | undefined {
    const row = this.db.get<FlowRow>(
      "SELECT * FROM team_flows WHERE instance_id = ? AND flow_id = ?",
      [instanceId, flowId],
    );
    return row ? toFlow(row) : undefined;
  }

  flows(instanceId: string): TeamFlow[] {
    return this.db.all<FlowRow>(
      "SELECT * FROM team_flows WHERE instance_id = ? ORDER BY updated_at DESC, flow_id ASC LIMIT 200",
      [instanceId],
    ).map(toFlow);
  }

  insertFlow(flow: TeamFlow): TeamFlow {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO team_flows(
          flow_id, instance_id, name, description, execution_workspace_id, roles_json, tasks_json,
          version, created_at, updated_at, last_run_at, last_goal_id, last_batch_seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          flow.flowId, flow.instanceId, flow.name, flow.description, flow.executionWorkspaceId,
          JSON.stringify(flow.roles), JSON.stringify(flow.tasks), flow.version,
          flow.createdAt, flow.updatedAt, flow.lastRunAt, flow.lastGoalId, flow.lastBatchSeq,
        ],
      );
    });
    return this.flow(flow.instanceId, flow.flowId)!;
  }

  /**
   * Updates a flow inside one write transaction. When `expectedVersion` is
   * supplied, the version check, version bump and write commit atomically:
   * a stale editor receives the current flow and no column is overwritten.
   */
  updateFlow(instanceId: string, flowId: string, input: {
    name: string;
    description: string;
    executionWorkspaceId: string | null;
    roles: readonly TeamFlowRole[];
    tasks: readonly TeamFlowTask[];
    updatedAt: string;
  }, expectedVersion?: number): TeamFlowUpdateResult {
    return this.db.transaction(() => {
      const current = this.flow(instanceId, flowId);
      if (!current) return { ok: false as const, reason: "not-found" as const };
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        return { ok: false as const, reason: "version-conflict" as const, flow: current };
      }
      const nextVersion = current.version + 1;
      this.db.run(
        `UPDATE team_flows
         SET name = ?, description = ?, execution_workspace_id = ?, roles_json = ?, tasks_json = ?,
           version = ?, updated_at = ?
         WHERE instance_id = ? AND flow_id = ? AND version = ?`,
        [
          input.name, input.description, input.executionWorkspaceId,
          JSON.stringify(input.roles), JSON.stringify(input.tasks), nextVersion, input.updatedAt,
          instanceId, flowId, current.version,
        ],
      );
      const updated = this.flow(instanceId, flowId);
      if (!updated) return { ok: false as const, reason: "not-found" as const };
      return { ok: true as const, flow: updated };
    });
  }

  deleteFlow(instanceId: string, flowId: string): boolean {
    if (!this.flow(instanceId, flowId)) return false;
    this.db.transaction(() => {
      this.db.run("DELETE FROM team_flow_runs WHERE instance_id = ? AND flow_id = ?", [instanceId, flowId]);
      this.db.run("DELETE FROM team_flows WHERE instance_id = ? AND flow_id = ?", [instanceId, flowId]);
    });
    return true;
  }

  flowRun(instanceId: string, requestId: string): TeamFlowRunReceipt | undefined {
    const row = this.db.get<FlowRunRow>(
      "SELECT * FROM team_flow_runs WHERE instance_id = ? AND request_id = ?",
      [instanceId, requestId],
    );
    return row ? toFlowRun(row) : undefined;
  }

  recordFlowRun(input: {
    instanceId: string;
    requestId: string;
    flowId: string;
    leadThreadId: string;
    requestedWorkspaceId: string | null;
    workspaceId: string;
    goalId: string;
    batchSeq: number;
    now: string;
  }): TeamFlowRunReceipt {
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO team_flow_runs(
          instance_id, request_id, flow_id, lead_thread_id, requested_workspace_id, workspace_id,
          goal_id, batch_seq, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.instanceId, input.requestId, input.flowId, input.leadThreadId, input.requestedWorkspaceId,
          input.workspaceId, input.goalId, input.batchSeq, input.now,
        ],
      );
      this.db.run(
        `UPDATE team_flows SET last_run_at = ?, last_goal_id = ?, last_batch_seq = ?
         WHERE instance_id = ? AND flow_id = ?`,
        [input.now, input.goalId, input.batchSeq, input.instanceId, input.flowId],
      );
    });
    return this.flowRun(input.instanceId, input.requestId)!;
  }

  retryReceipt(instanceId: string, requestId: string): TeamTaskRetryReceipt | undefined {
    const row = this.db.get<TaskRetryRow>(
      "SELECT * FROM team_task_retries WHERE instance_id = ? AND request_id = ?",
      [instanceId, requestId],
    );
    return row ? {
      instanceId: row.instance_id,
      requestId: row.request_id,
      goalId: row.goal_id,
      fromBatchSeq: row.from_batch_seq,
      taskId: row.task_id,
      toBatchSeq: row.to_batch_seq,
      planSource: row.plan_source,
      note: row.note,
      createdAt: row.created_at,
    } : undefined;
  }

  recordRetry(input: {
    instanceId: string;
    requestId: string;
    goalId: string;
    fromBatchSeq: number;
    taskId: string;
    toBatchSeq: number;
    planSource: string;
    note: string | null;
    now: string;
  }): TeamTaskRetryReceipt {
    this.db.run(
      `INSERT INTO team_task_retries(
        instance_id, request_id, goal_id, from_batch_seq, task_id, to_batch_seq, plan_source, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.instanceId, input.requestId, input.goalId, input.fromBatchSeq, input.taskId,
        input.toBatchSeq, input.planSource, input.note, input.now,
      ],
    );
    return this.retryReceipt(input.instanceId, input.requestId)!;
  }

  retryNote(goalId: string, planSource: string, taskId: string): string | undefined {
    const row = this.db.get<{ note: string | null }>(
      "SELECT note FROM team_task_retries WHERE goal_id = ? AND plan_source = ? AND task_id = ? ORDER BY created_at DESC LIMIT 1",
      [goalId, planSource, taskId],
    );
    return row?.note ?? undefined;
  }

  /** Read-only batch-scoped execution projection for Web display; never mutates state. */
  progress(goalId: string): TeamGoalProgress | undefined {
    const goal = this.db.get<GoalRow>("SELECT * FROM team_goals WHERE id = ?", [goalId]);
    if (!goal) return undefined;
    const batches = this.planBatchRecords(goalId);
    const runs = this.taskRuns(goalId);
    const reports = new Map(this.reports(goalId).map((report) => [report.planSource, report] as const));
    const batchProgress: TeamBatchProgress[] = batches.map((batch) => {
      const report = reports.get(batch.plan.source);
      const batchRuns = new Map(runs
        .filter((run) => run.planSource === batch.plan.source)
        .map((run) => [run.taskId, run] as const));
      const tasks: TeamTaskProgress[] = batch.tasks.map((task) => {
        const run = batchRuns.get(task.id);
        const status = run?.status ?? "pending";
        return {
          id: task.id,
          title: task.title,
          roleId: task.roleId,
          dependsOn: [...task.dependsOn],
          status,
          ...(run?.resultText ? { resultSummary: progressText(run.resultText, 400) } : {}),
          ...(run?.error ? { error: progressText(run.error, 300) } : {}),
        };
      });
      const status: TeamBatchProgressStatus = report
        ? report.outcome === "completed" ? "completed" : "failed"
        : runs.some((run) => run.planSource === batch.plan.source) ? "running" : "planned";
      const reportStatus: TeamBatchReportProgressStatus = report?.status ?? "pending";
      return {
        batchSeq: batch.seq,
        status,
        submittedAt: batch.plan.submittedAt,
        tasks,
        reportStatus,
        ...(report ? { reportOutcome: report.outcome } : {}),
        ...(report?.reason ? { reportReason: progressText(report.reason, 300) } : {}),
      };
    });
    return {
      goalId: goal.id,
      batches: batchProgress,
    };
  }

  private withRoles(row: GoalRow): TeamGoal {
    const planRoles = new Map(this.db.all<PlanRoleRow>(
      "SELECT * FROM team_plan_roles WHERE goal_id = ?",
      [row.id],
    ).map((entry) => [entry.role_key, entry.responsibility] as const));
    const roles = this.db.all<RoleRow>(
      "SELECT * FROM team_roles WHERE goal_id = ? ORDER BY rowid",
      [row.id],
    ).map(toRole).map((role) => {
      const responsibility = planRoles.get(role.key);
      return responsibility !== undefined && responsibility !== role.responsibility
        ? { ...role, responsibility }
        : role;
    });
    const planRow = this.db.get<PlanRow>("SELECT * FROM team_plans WHERE goal_id = ?", [row.id]);
    const batches = this.planBatchRecords(row.id);
    const tasks = batches.length > 0 ? batches.flatMap((batch) => batch.tasks) : this.tasksForGoal(row.id);
    return {
      id: row.id,
      instanceId: row.instance_id,
      leadThreadId: row.lead_thread_id,
      goalKey: row.goal_key,
      title: row.title,
      executionWorkspaceId: row.execution_workspace_id,
      roles,
      tasks,
      ...(planRow ? { plan: toPlan(planRow) } : batches.length > 0 ? { plan: batches.at(-1)!.plan } : {}),
      ...(batches.length > 1 ? { plans: batches.map((batch) => batch.plan) } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
