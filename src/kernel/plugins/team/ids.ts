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
  /** Structured responsibility from a submitted plan or goal role input. */
  responsibility?: string;
  /** Explicit existing member binding; never resolved from a title or @ mention. */
  memberId?: string;
  /** Internal execution thread created (or attachable) for this role. */
  executionThreadId?: string;
  execution?: TeamRoleExecution;
  createdAt: string;
  updatedAt: string;
}

export type TeamGoalTaskStatus = "planned";

/** One planned assignment and its dependencies; never a dispatch record. */
export interface TeamGoalTask {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
  status: TeamGoalTaskStatus;
}

export interface TeamGoalPlan {
  /** Host-authoritative stable source derived only from the authorized active turn. */
  source: string;
  status: "planned";
  turnId?: string;
  attemptId?: string;
  submittedAt: string;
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
  /** Structured work division; empty for a goal without a trusted plan. */
  tasks: TeamGoalTask[];
  /** Latest host-authorized plan batch recorded for this goal. */
  plan?: TeamGoalPlan;
  /** All plan batches in submission order once more than one batch exists. */
  plans?: TeamGoalPlan[];
  createdAt: string;
  updatedAt: string;
}

export interface TeamRoleInput {
  key: string;
  title?: string;
  responsibility?: string;
  memberId?: string;
  agent?: string;
  model?: string;
  effort?: string;
}

export interface TeamPlanAssignmentInput {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
}

/** Host-validated active execution attribution; never accepted from a public RPC payload. */
export interface TrustedTeamPlanExecution {
  turnId: string;
  attemptId: string;
}

/** In-process request only reachable through the team plugin's registered writer. */
export interface TrustedTeamPlanRecord {
  instanceId: string;
  leadThreadId: string;
  goalKey: string;
  title: string;
  workspaceId: string;
  roles: readonly TeamRoleInput[];
  execution: TrustedTeamPlanExecution;
  assignments: readonly TeamPlanAssignmentInput[];
}

export interface TeamPlanWriter {
  recordPlan(input: TrustedTeamPlanRecord): Promise<{ goal: TeamGoal; created: boolean }>;
}

export type TeamTaskRunBinding = "manual" | "auto";

/** Durable execution state for one planned task; terminal states are never retried automatically. */
export type TeamTaskRunStatus = "dispatching" | "dispatched" | "succeeded" | "failed" | "blocked";

export interface TeamTaskRun {
  goalId: string;
  /** Trusted plan batch source (`plan.source`); task ids are local to a batch. */
  planSource: string;
  taskId: string;
  roleKey: string;
  bindingKind: TeamTaskRunBinding;
  requestId: string;
  status: TeamTaskRunStatus;
  targetThreadId?: string;
  targetMemberId?: string;
  turnId?: string;
  workItemId?: string;
  resultText?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export type TeamGoalOutcome = "completed" | "failed";
export type TeamGoalReportStatus = "reported" | "unreturned";

/** Final result report state; the authoritative initiator is resolved from plan.attemptId. */
export interface TeamGoalReport {
  goalId: string;
  /** Trusted plan batch source (`plan.source`) this report belongs to. */
  planSource: string;
  outcome: TeamGoalOutcome;
  status: TeamGoalReportStatus;
  requestId: string;
  turnId?: string;
  workItemId?: string;
  reason?: string;
  createdAt: string;
  updatedAt: string;
}

export type TeamTaskProgressStatus = "pending" | TeamTaskRunStatus;
export type TeamBatchProgressStatus = "planned" | "running" | "completed" | "failed";
export type TeamBatchReportProgressStatus = "pending" | TeamGoalReportStatus;

export interface TeamTaskProgress {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
  status: TeamTaskProgressStatus;
  /** Bounded, credential-redacted summary of the stored task result. */
  resultSummary?: string;
  error?: string;
}

export interface TeamBatchProgress {
  /** Opaque per-goal batch order identifier; internal plan/turn sources stay host-side. */
  batchSeq: number;
  status: TeamBatchProgressStatus;
  submittedAt: string;
  tasks: TeamTaskProgress[];
  reportStatus: TeamBatchReportProgressStatus;
  reportOutcome?: TeamGoalOutcome;
  reportReason?: string;
}

/** Read-only, batch-scoped projection for Web progress display. */
export interface TeamGoalProgress {
  goalId: string;
  batches: TeamBatchProgress[];
}

export const MAX_TEAM_ROLES = 8;
export const MAX_TEAM_PLAN_ASSIGNMENTS = 64;
export const MAX_TEAM_PLAN_DEPENDENCIES = 32;
export const TEAM_INTERNAL_USAGE = "team-internal" as const;
