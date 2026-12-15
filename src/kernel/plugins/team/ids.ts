export const TEAM_PLUGIN_ID = "plugin-team-mode";

export const OFFICIAL_TEAM_PLUGIN_IDS: ReadonlySet<string> = new Set([TEAM_PLUGIN_ID]);

/** A role is the durable division-of-labor record; execution is attached separately. */
export interface TeamRoleExecution {
  agent?: string;
  model?: string;
  effort?: string;
}

export interface TeamRole {
  id: string;
  goalId: string;
  key: string;
  title: string;
  /** Explicit existing member binding; never resolved from a title or @ mention. */
  memberId?: string;
  /** Internal execution thread created (or attachable) for this role. */
  executionThreadId?: string;
  execution?: TeamRoleExecution;
  createdAt: string;
  updatedAt: string;
}

export interface TeamGoal {
  id: string;
  instanceId: string;
  leadThreadId: string;
  goalKey: string;
  title: string;
  /** Verified project the goal executes in; inherited from the Lead or explicitly chosen. */
  executionWorkspaceId: string;
  roles: TeamRole[];
  createdAt: string;
  updatedAt: string;
}

export interface TeamRoleInput {
  key: string;
  title?: string;
  memberId?: string;
  agent?: string;
  model?: string;
  effort?: string;
}

export const MAX_TEAM_ROLES = 8;
export const TEAM_INTERNAL_USAGE = "team-internal" as const;
