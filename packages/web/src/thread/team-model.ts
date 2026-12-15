import type { PluginManifest, Thread, Workspace } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "./store";

export const TEAM_PLUGIN_ID = "plugin-team-mode";

export interface TeamRoleView {
  id?: string;
  key?: string;
  title?: string;
  responsibility?: string;
  memberId?: string;
  executionThreadId?: string;
  agent?: string;
  model?: string;
  effort?: string;
}

export interface TeamTaskView {
  id: string;
  title?: string;
  roleId?: string;
  dependsOn: string[];
  status?: string;
}

export interface TeamPlanView {
  source?: string;
  status?: string;
  turnId?: string;
  attemptId?: string;
  submittedAt?: string;
  title?: string;
  summary?: string;
  tasks?: TeamTaskView[];
}

export interface TeamRunView {
  id?: string;
  taskId?: string;
  assignmentId?: string;
  roleId?: string;
  status?: string;
  state?: string;
  title?: string;
}

export interface TeamGoalView {
  id: string;
  instanceId?: string;
  leadThreadId?: string;
  goalKey?: string;
  title?: string;
  executionWorkspaceId?: string;
  roles?: TeamRoleView[];
  tasks?: TeamTaskView[];
  plan?: TeamPlanView;
  plans?: TeamPlanView[];
  runs?: unknown;
  reports?: unknown;
  batches?: unknown;
  createdAt?: string;
  updatedAt?: string;
}

export interface TeamWorkspaceOption {
  id: string;
  name: string;
  cwd?: string;
  kind?: string;
}

export type TeamProjectIssue = "none" | "required" | "unavailable";

export interface TeamProjectState {
  privateBot: boolean;
  currentWorkspaceId?: string;
  savedWorkspaceId?: string;
  targetWorkspaceId?: string;
  savedValid: boolean;
  requiresSelection: boolean;
  issue: TeamProjectIssue;
  publicWorkspaces: TeamWorkspaceOption[];
}

export interface TeamBatchReportView {
  id?: string;
  title?: string;
  source?: string;
  status?: string;
  summary?: string;
}

export interface TeamProgressTaskView {
  id: string;
  title?: string;
  roleId?: string;
  dependsOn: string[];
  status?: string;
  resultSummary?: string;
  error?: string;
}

export interface TeamProgressBatchView {
  batchSeq: number;
  status?: string;
  submittedAt?: string;
  reportStatus?: string;
  reportOutcome?: string;
  reportReason?: string;
  tasks: TeamProgressTaskView[];
}

export interface TeamProgressView {
  goalId?: string;
  batches: TeamProgressBatchView[];
}

export function isRemoteTeamThread(
  thread: Pick<Thread, "executionInstanceId"> | null | undefined,
  scopeInstanceId: string | undefined,
): boolean {
  return Boolean(thread?.executionInstanceId && scopeInstanceId && thread.executionInstanceId !== scopeInstanceId);
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function trimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const next = value.trim();
  return next.length > 0 ? next : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** Thread settings are the existing authorized settings record. */
export function threadSettings(thread: Thread | null | undefined): Record<string, unknown> {
  return recordOf(thread?.settings);
}

/** A directly addressed Bot whose project is its private dedicated root. */
export function isPrivateBotThread(thread: Thread | null | undefined): boolean {
  if (!thread || thread.kind !== "direct") return false;
  return recordOf(threadSettings(thread).botWorkspace).managed === true;
}

/**
 * Team readiness is the production default: an ordinary conversation is ready
 * unless its settings explicitly opt out with `teamMode: false`. A private Bot
 * additionally needs the public project it saves as `teamWorkspaceId` before
 * Team can run; only an explicit `teamMode: false` means the user exited Team.
 */
export function teamModeEnabled(thread: Thread | null | undefined): boolean {
  if (!thread) return false;
  const settings = threadSettings(thread);
  if (settings.teamMode === false) return false;
  if (isPrivateBotThread(thread)) return Boolean(trimmedString(settings.teamWorkspaceId));
  return true;
}

/** True only when the user explicitly exited Team for this conversation. */
export function teamModeExited(thread: Thread | null | undefined): boolean {
  return Boolean(thread) && threadSettings(thread).teamMode === false;
}

const CANCELABLE_TASK_STATUSES = new Set(["dispatching", "dispatched", "running"]);
// `blocked` is not retryable: the kernel rejects it with `task-not-retryable`
// (retry the failed upstream dependency instead), so no dead button is shown.
const RETRYABLE_TASK_STATUSES = new Set(["succeeded", "completed", "failed", "cancelled"]);

/** A dispatched/running task can be stopped; planned work cannot. */
export function taskCanCancel(status: string | undefined): boolean {
  return CANCELABLE_TASK_STATUSES.has((status ?? "").trim().toLowerCase());
}

/** Finished, failed, blocked or cancelled work can be sent back for another pass. */
export function taskCanRetry(status: string | undefined): boolean {
  return RETRYABLE_TASK_STATUSES.has((status ?? "").trim().toLowerCase());
}

/**
 * Probe the same way on desktop and mobile: `plugins.list` is authoritative
 * when it answers (the team plugin must be present and enabled); if the
 * directory cannot be read, a minimal `plugin.team.goal.list` probe remains
 * a fallback. Anything else stays closed instead of showing a dead entry.
 */
export async function probeTeamPlugin(store: ThreadEngine, scope: ThreadScope): Promise<boolean> {
  const routing = store.isConfirmedRelay() ? { instanceId: scope.instanceId } : undefined;
  try {
    const plugins = await store.listPlugins(routing);
    const manifest = plugins.find((plugin) => plugin.id === TEAM_PLUGIN_ID) as (PluginManifest & { enabled?: boolean }) | undefined;
    return Boolean(manifest && manifest.enabled !== false);
  } catch {
    try {
      await store.rpc("plugin.team.goal.list", {
        instanceId: scope.instanceId,
        leadThreadId: scope.threadId,
        limit: 1,
      }, routing);
      return true;
    } catch {
      return false;
    }
  }
}

function workspaceOption(workspace: Workspace): TeamWorkspaceOption {
  return {
    id: workspace.id,
    name: workspace.name?.trim() || workspace.id,
    ...(typeof workspace.cwd === "string" ? { cwd: workspace.cwd } : {}),
    ...(typeof workspace.kind === "string" ? { kind: workspace.kind } : {}),
  };
}

/** Public/registered project options; Bot-private dedicated roots are never offered. */
export function publicTeamWorkspaces(workspaces: readonly Workspace[]): TeamWorkspaceOption[] {
  return workspaces
    .filter((workspace) => workspace.kind !== "dedicated")
    .map(workspaceOption)
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
}

/**
 * Ordinary project conversations keep their current authorized project. A
 * direct Bot whose workspace is private/dedicated needs exactly one saved
 * public `teamWorkspaceId`; there is no fallback to linked workspaces or an
 * inferred directory. When the current workspace is usable it always wins.
 */
export function teamProjectState(thread: Thread | null | undefined, workspaces: readonly Workspace[]): TeamProjectState {
  const settings = threadSettings(thread);
  const publicWorkspaces = publicTeamWorkspaces(workspaces);
  const currentWorkspaceId = trimmedString(thread?.workspaceId);
  const savedWorkspaceId = trimmedString(settings.teamWorkspaceId);
  const currentWorkspace = workspaces.find((workspace) => workspace.id === currentWorkspaceId);
  const managedBotWorkspace = recordOf(settings.botWorkspace).managed === true;
  const privateBot = Boolean(
    thread?.kind === "direct"
    && (currentWorkspace?.kind === "dedicated" || managedBotWorkspace),
  );
  if (!privateBot) {
    return {
      privateBot: false,
      ...(currentWorkspaceId ? { currentWorkspaceId } : {}),
      ...(savedWorkspaceId ? { savedWorkspaceId } : {}),
      ...(currentWorkspaceId ? { targetWorkspaceId: currentWorkspaceId } : {}),
      savedValid: false,
      requiresSelection: false,
      issue: "none",
      publicWorkspaces,
    };
  }
  const savedValid = Boolean(savedWorkspaceId && publicWorkspaces.some((workspace) => workspace.id === savedWorkspaceId));
  return {
    privateBot: true,
    ...(currentWorkspaceId ? { currentWorkspaceId } : {}),
    ...(savedWorkspaceId ? { savedWorkspaceId } : {}),
    ...(savedValid && savedWorkspaceId ? { targetWorkspaceId: savedWorkspaceId } : {}),
    savedValid,
    requiresSelection: !savedValid,
    issue: savedValid ? "none" : savedWorkspaceId ? "unavailable" : "required",
    publicWorkspaces,
  };
}

/** Pick the current conversation's most recently updated goal. */
export function goalForThread(goals: readonly TeamGoalView[], threadId: string): TeamGoalView | null {
  const scoped = goals.filter((goal) => !goal.leadThreadId || goal.leadThreadId === threadId);
  if (!scoped.length) return null;
  return [...scoped].sort((left, right) => {
    const rightTime = right.updatedAt ?? right.createdAt ?? "";
    const leftTime = left.updatedAt ?? left.createdAt ?? "";
    if (rightTime !== leftTime) return rightTime.localeCompare(leftTime);
    return (left.id ?? "").localeCompare(right.id ?? "");
  })[0] ?? null;
}

export function goalRoles(goal: TeamGoalView | null | undefined): TeamRoleView[] {
  if (!goal || !Array.isArray(goal.roles)) return [];
  return goal.roles.filter((role): role is TeamRoleView => Boolean(role && typeof role === "object"));
}

function normalizeTask(raw: unknown, index: number): TeamTaskView | null {
  const record = recordOf(raw);
  const id = trimmedString(record.id) ?? trimmedString(record.key) ?? `task-${index + 1}`;
  if (!id) return null;
  const title = trimmedString(record.title);
  const roleId = trimmedString(record.roleId ?? record.role);
  const status = trimmedString(record.status ?? record.state);
  return {
    id,
    ...(title ? { title } : {}),
    ...(roleId ? { roleId } : {}),
    dependsOn: stringArray(record.dependsOn ?? record.depends_on),
    ...(status ? { status } : {}),
  };
}

function normalizeTasks(raw: unknown): TeamTaskView[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry, index) => {
    const task = normalizeTask(entry, index);
    return task ? [task] : [];
  });
}

/** Accept both single-plan and multi-batch shapes; `tasks` is the union fallback. */
export function goalTasks(goal: TeamGoalView | null | undefined): TeamTaskView[] {
  if (!goal) return [];
  const direct = normalizeTasks(goal.tasks);
  if (direct.length) return direct;
  const fromPlans = Array.isArray(goal.plans)
    ? goal.plans.flatMap((plan) => normalizeTasks(recordOf(plan).tasks))
    : [];
  if (fromPlans.length) return fromPlans;
  const fromBatches = Array.isArray(goal.batches)
    ? goal.batches.flatMap((batch) => normalizeTasks(recordOf(batch).tasks))
    : [];
  if (fromBatches.length) return fromBatches;
  return normalizeTasks(recordOf(goal.plan).tasks);
}

export function goalPlanSummaries(goal: TeamGoalView | null | undefined): TeamPlanView[] {
  if (!goal) return [];
  const plans = Array.isArray(goal.plans)
    ? goal.plans.map((plan) => recordOf(plan)).map((plan): TeamPlanView => ({
      ...(trimmedString(plan.source) ? { source: trimmedString(plan.source) } : {}),
      ...(trimmedString(plan.status) ? { status: trimmedString(plan.status) } : {}),
      ...(trimmedString(plan.submittedAt) ? { submittedAt: trimmedString(plan.submittedAt) } : {}),
      ...(trimmedString(plan.title) ? { title: trimmedString(plan.title) } : {}),
      ...(trimmedString(plan.summary) ? { summary: trimmedString(plan.summary) } : {}),
    }))
    : [];
  if (plans.length) return plans;
  if (goal.plan && typeof goal.plan === "object") {
    const plan = recordOf(goal.plan);
    return [{
      ...(trimmedString(plan.source) ? { source: trimmedString(plan.source) } : {}),
      ...(trimmedString(plan.status) ? { status: trimmedString(plan.status) } : {}),
      ...(trimmedString(plan.submittedAt) ? { submittedAt: trimmedString(plan.submittedAt) } : {}),
    }];
  }
  return [];
}

function normalizeRuns(raw: unknown): TeamRunView[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((entry, index) => {
      const record = recordOf(entry);
      if (!Object.keys(record).length) return [];
      return [{
        ...(trimmedString(record.id) ? { id: trimmedString(record.id) } : {}),
        ...(trimmedString(record.taskId ?? record.task_id) ? { taskId: trimmedString(record.taskId ?? record.task_id) } : {}),
        ...(trimmedString(record.assignmentId ?? record.assignment_id) ? { assignmentId: trimmedString(record.assignmentId ?? record.assignment_id) } : {}),
        ...(trimmedString(record.roleId ?? record.role_id) ? { roleId: trimmedString(record.roleId ?? record.role_id) } : {}),
        ...(trimmedString(record.status) ? { status: trimmedString(record.status) } : {}),
        ...(trimmedString(record.state) ? { state: trimmedString(record.state) } : {}),
        ...(trimmedString(record.title) ? { title: trimmedString(record.title) } : {}),
      }];
    });
  }
  const record = recordOf(raw);
  return Object.entries(record).flatMap(([key, value]) => {
    if (!value || typeof value !== "object") return [];
    const entry = recordOf(value);
    const taskId = trimmedString(entry.taskId ?? entry.task_id) ?? key;
    return [{
      id: trimmedString(entry.id) ?? key,
      taskId,
      ...(trimmedString(entry.status) ? { status: trimmedString(entry.status) } : {}),
      ...(trimmedString(entry.state) ? { state: trimmedString(entry.state) } : {}),
      ...(trimmedString(entry.title) ? { title: trimmedString(entry.title) } : {}),
    }];
  });
}

/** Optional execution runs can mark a planned task as queued/running/completed. */
export function taskDisplayStatus(goal: TeamGoalView | null | undefined, task: TeamTaskView): string | undefined {
  if (!goal) return task.status;
  const runs = normalizeRuns(goal.runs);
  const run = runs.find((entry) => (
    entry.taskId === task.id
    || entry.assignmentId === task.id
    || entry.id === task.id
  ));
  return trimmedString(run?.status ?? run?.state) ?? trimmedString(task.status);
}

function normalizeReport(raw: unknown, index: number): TeamBatchReportView | null {
  if (typeof raw === "string") {
    const summary = raw.trim();
    return summary ? { summary } : null;
  }
  const record = recordOf(raw);
  if (!Object.keys(record).length) return null;
  const id = trimmedString(record.id) ?? `batch-${index + 1}`;
  const title = trimmedString(record.title ?? record.name);
  const source = trimmedString(record.source ?? record.turnId ?? record.batchId);
  const status = trimmedString(record.status ?? record.state);
  const summary = trimmedString(record.summary ?? record.report ?? record.message ?? record.text)
    ?? (typeof record.report === "object" && record.report !== null
      ? trimmedString(recordOf(record.report).summary ?? recordOf(record.report).text)
      : undefined);
  return {
    id,
    ...(title ? { title } : {}),
    ...(source ? { source } : {}),
    ...(status ? { status } : {}),
    ...(summary ? { summary } : {}),
  };
}

function normalizeReportCollection(raw: unknown): TeamBatchReportView[] {
  if (Array.isArray(raw)) {
    return raw.flatMap((entry, index) => {
      const report = normalizeReport(entry, index);
      return report ? [report] : [];
    });
  }
  const record = recordOf(raw);
  return Object.entries(record).flatMap(([key, value], index) => {
    const report = normalizeReport(value, index);
    if (!report) return [];
    return [{ ...report, id: report.id && report.id !== `batch-${index + 1}` ? report.id : key, ...(report.source ? {} : { source: key }) }];
  });
}

/** Forward-compatible batch reports/summaries from `reports` and `batches`. */
export function goalBatchReports(goal: TeamGoalView | null | undefined): TeamBatchReportView[] {
  if (!goal) return [];
  return [
    ...normalizeReportCollection(goal.reports),
    ...normalizeReportCollection(goal.batches),
  ];
}

function normalizeProgressTask(raw: unknown): TeamProgressTaskView | null {
  const record = recordOf(raw);
  const id = trimmedString(record.id) ?? trimmedString(record.key);
  if (!id) return null;
  return {
    id,
    ...(trimmedString(record.title) ? { title: trimmedString(record.title) } : {}),
    ...(trimmedString(record.roleId ?? record.role) ? { roleId: trimmedString(record.roleId ?? record.role) } : {}),
    dependsOn: stringArray(record.dependsOn ?? record.depends_on),
    ...(trimmedString(record.status ?? record.state) ? { status: trimmedString(record.status ?? record.state) } : {}),
    ...(trimmedString(record.resultSummary ?? record.result_summary) ? { resultSummary: trimmedString(record.resultSummary ?? record.result_summary) } : {}),
    ...(trimmedString(record.error) ? { error: trimmedString(record.error) } : {}),
  };
}

/** Normalize the finalized read-only `plugin.team.goal.progress` shape (batchSeq only). */
export function normalizeTeamProgress(raw: unknown): TeamProgressView | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = recordOf(raw);
  const batchesRaw = Array.isArray(record.batches) ? record.batches : [];
  const batches = batchesRaw.flatMap((entry, index) => {
    const batch = recordOf(entry);
    const batchSeq = typeof batch.batchSeq === "number" && Number.isFinite(batch.batchSeq)
      ? batch.batchSeq
      : index + 1;
    const tasks = Array.isArray(batch.tasks)
      ? batch.tasks.flatMap((task) => {
        const normalized = normalizeProgressTask(task);
        return normalized ? [normalized] : [];
      })
      : [];
    return [{
      batchSeq,
      ...(trimmedString(batch.status) ? { status: trimmedString(batch.status) } : {}),
      ...(trimmedString(batch.submittedAt) ? { submittedAt: trimmedString(batch.submittedAt) } : {}),
      ...(trimmedString(batch.reportStatus) ? { reportStatus: trimmedString(batch.reportStatus) } : {}),
      ...(trimmedString(batch.reportOutcome) ? { reportOutcome: trimmedString(batch.reportOutcome) } : {}),
      ...(trimmedString(batch.reportReason) ? { reportReason: trimmedString(batch.reportReason) } : {}),
      tasks,
    }];
  });
  return {
    ...(trimmedString(record.goalId) ? { goalId: trimmedString(record.goalId) } : {}),
    batches,
  };
}

export function goalProgressIsActive(progress: TeamProgressView | null | undefined): boolean {
  return Boolean(progress?.batches.some((batch) => (
    batch.status === "planned"
    || batch.status === "running"
    || batch.reportStatus === "pending"
  )));
}
