import type { PluginSqliteDb } from "../../plugin-storage.js";
import type { TeamGoal, TeamRole, TeamRoleExecution } from "./ids.js";

interface GoalRow {
  id: string;
  instance_id: string;
  lead_thread_id: string;
  goal_key: string;
  title: string;
  execution_workspace_id: string | null;
  created_at: string;
  updated_at: string;
}

interface RoleRow {
  id: string;
  goal_id: string;
  role_key: string;
  title: string;
  member_id: string | null;
  execution_thread_id: string | null;
  execution_json: string | null;
  created_at: string;
  updated_at: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS team_goals (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  lead_thread_id TEXT NOT NULL,
  goal_key TEXT NOT NULL,
  title TEXT NOT NULL,
  execution_workspace_id TEXT,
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
`;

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
    ...(row.member_id ? { memberId: row.member_id } : {}),
    ...(row.execution_thread_id ? { executionThreadId: row.execution_thread_id } : {}),
    ...(execution ? { execution } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface InsertGoalInput {
  goal: Omit<TeamGoal, "roles">;
  roles: readonly TeamRole[];
}

export class TeamStore {
  constructor(private readonly db: PluginSqliteDb) {
    db.exec(SCHEMA);
    const columns = db.all<{ name: string }>("PRAGMA table_info(team_goals)");
    if (!columns.some((column) => column.name === "execution_workspace_id")) {
      db.exec("ALTER TABLE team_goals ADD COLUMN execution_workspace_id TEXT");
    }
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
      }
    });
    return this.get(input.goal.instanceId, input.goal.id)!;
  }

  delete(goalId: string): void {
    this.db.transaction(() => {
      this.db.run("DELETE FROM team_roles WHERE goal_id = ?", [goalId]);
      this.db.run("DELETE FROM team_goals WHERE id = ?", [goalId]);
    });
  }

  setExecutionWorkspace(goalId: string, workspaceId: string, now: string): void {
    this.db.run(
      "UPDATE team_goals SET execution_workspace_id = ?, updated_at = ? WHERE id = ?",
      [workspaceId, now, goalId],
    );
  }

  setExecutionThread(goalId: string, roleId: string, threadId: string, now: string): void {
    this.db.run(
      "UPDATE team_roles SET execution_thread_id = ?, updated_at = ? WHERE goal_id = ? AND id = ?",
      [threadId, now, goalId, roleId],
    );
  }

  private withRoles(row: GoalRow): TeamGoal {
    const roles = this.db.all<RoleRow>(
      "SELECT * FROM team_roles WHERE goal_id = ? ORDER BY rowid",
      [row.id],
    ).map(toRole);
    return {
      id: row.id,
      instanceId: row.instance_id,
      leadThreadId: row.lead_thread_id,
      goalKey: row.goal_key,
      title: row.title,
      executionWorkspaceId: row.execution_workspace_id ?? "",
      roles,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
