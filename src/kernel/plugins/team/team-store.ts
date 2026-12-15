import type { PluginSqliteDb } from "../../plugin-storage.js";
import type {
  TeamGoal,
  TeamGoalPlan,
  TeamGoalTask,
  TeamRole,
  TeamRoleExecution,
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
      this.writePlan(input.goal.id, input.plan, input.tasks ?? []);
    });
    return this.get(input.goal.instanceId, input.goal.id)!;
  }

  attachPlan(goalId: string, plan: TeamGoalPlan, responsibilities: Record<string, string>, tasks: readonly TeamGoalTask[]): void {
    this.db.transaction(() => {
      for (const [roleKey, responsibility] of Object.entries(responsibilities)) {
        this.db.run(
          `INSERT INTO team_plan_roles(goal_id, role_key, responsibility) VALUES (?, ?, ?)
           ON CONFLICT(goal_id, role_key) DO NOTHING`,
          [goalId, roleKey, responsibility],
        );
      }
      this.writePlan(goalId, plan, tasks);
    });
  }

  /** Append one independent plan batch without overwriting earlier plan metadata or tasks. */
  appendPlan(goalId: string, plan: TeamGoalPlan, tasks: readonly TeamGoalTask[]): void {
    this.db.transaction(() => {
      const previousPlan = this.db.get<PlanRow>("SELECT * FROM team_plans WHERE goal_id = ?", [goalId]);
      const batches = this.db.all<PlanBatchRow>(
        "SELECT * FROM team_plan_batches WHERE goal_id = ? ORDER BY batch_seq",
        [goalId],
      );
      if (batches.length === 0 && previousPlan) {
        this.db.run(
          `INSERT INTO team_plan_batches(goal_id, batch_seq, source, status, turn_id, attempt_id, submitted_at, tasks_json)
           VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
          [
            goalId,
            previousPlan.source,
            previousPlan.status,
            previousPlan.turn_id,
            previousPlan.attempt_id,
            previousPlan.submitted_at,
            JSON.stringify(this.tasksForGoal(goalId)),
          ],
        );
      }
      const nextSeq = (batches.at(-1)?.batch_seq ?? (previousPlan ? 1 : 0)) + 1;
      this.db.run(
        `INSERT INTO team_plan_batches(goal_id, batch_seq, source, status, turn_id, attempt_id, submitted_at, tasks_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          goalId,
          nextSeq,
          plan.source,
          plan.status,
          plan.turnId ?? null,
          plan.attemptId ?? null,
          plan.submittedAt,
          JSON.stringify(tasks),
        ],
      );
      this.db.run(
        `UPDATE team_plans SET source = ?, status = ?, turn_id = ?, attempt_id = ?, submitted_at = ?
         WHERE goal_id = ?`,
        [plan.source, plan.status, plan.turnId ?? null, plan.attemptId ?? null, plan.submittedAt, goalId],
      );
      for (const task of tasks) {
        this.db.run(
          `INSERT INTO team_plan_tasks(goal_id, task_id, title, role_key, depends_on_json, status)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [goalId, task.id, task.title, task.roleId, JSON.stringify(task.dependsOn), task.status],
        );
      }
    });
  }

  /** Batches with their own task sets, for idempotent resubmission checks and read-only inspection. */
  planBatches(goalId: string): Array<{ plan: TeamGoalPlan; tasks: TeamGoalTask[] }> {
    const batches = this.db.all<PlanBatchRow>(
      "SELECT * FROM team_plan_batches WHERE goal_id = ? ORDER BY batch_seq",
      [goalId],
    );
    if (batches.length > 0) {
      return batches.map((row) => ({ plan: toPlan(row), tasks: parseTasks(row.tasks_json) }));
    }
    const row = this.db.get<PlanRow>("SELECT * FROM team_plans WHERE goal_id = ?", [goalId]);
    return row ? [{ plan: toPlan(row), tasks: this.tasksForGoal(goalId) }] : [];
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

  private writePlan(goalId: string, plan: TeamGoalPlan | undefined, tasks: readonly TeamGoalTask[]): void {
    if (plan) {
      this.db.run(
        `INSERT INTO team_plans(goal_id, source, status, turn_id, attempt_id, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [goalId, plan.source, plan.status, plan.turnId ?? null, plan.attemptId ?? null, plan.submittedAt],
      );
      this.db.run(
        `INSERT INTO team_plan_batches(goal_id, batch_seq, source, status, turn_id, attempt_id, submitted_at, tasks_json)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?)`,
        [
          goalId,
          plan.source,
          plan.status,
          plan.turnId ?? null,
          plan.attemptId ?? null,
          plan.submittedAt,
          JSON.stringify(tasks),
        ],
      );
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
      this.db.run("DELETE FROM team_goals WHERE id = ?", [goalId]);
    });
  }

  setExecutionThread(goalId: string, roleId: string, threadId: string, now: string): void {
    this.db.run(
      "UPDATE team_roles SET execution_thread_id = ?, updated_at = ? WHERE goal_id = ? AND id = ?",
      [threadId, now, goalId, roleId],
    );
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
    const batches = this.db.all<PlanBatchRow>(
      "SELECT * FROM team_plan_batches WHERE goal_id = ? ORDER BY batch_seq",
      [row.id],
    );
    const tasks = this.tasksForGoal(row.id);
    return {
      id: row.id,
      instanceId: row.instance_id,
      leadThreadId: row.lead_thread_id,
      goalKey: row.goal_key,
      title: row.title,
      executionWorkspaceId: row.execution_workspace_id,
      roles,
      tasks,
      ...(planRow ? { plan: toPlan(planRow) } : {}),
      ...(batches.length > 1 ? { plans: batches.map((batch) => toPlan(batch)) } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
