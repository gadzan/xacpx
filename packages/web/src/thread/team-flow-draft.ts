import type { FlowBoardRole, TeamFlowDetail } from "./team-flow-model";

export const MAX_FLOW_DRAFT_TASKS = 64;
export const MAX_FLOW_DRAFT_DEPENDENCIES = 32;
export const FLOW_DRAFT_HISTORY_LIMIT = 100;
export const FLOW_DRAFT_TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export interface FlowDraftTask {
  id: string;
  title: string;
  roleId: string;
  dependsOn: string[];
}

/**
 * Editable flow draft. It mirrors the saved flow's `roles`, `tasks` and
 * `version` shape while keeping every edit local; the saved flow detail is
 * never mutated. Task titles/roles/dependencies live on the task itself, and
 * `tasks` array order is the same-role display order (independent tasks keep
 * running in parallel because order is not an execution dependency).
 */
export interface TeamFlowDraft {
  flowId: string | null;
  name: string;
  description: string;
  executionWorkspaceId: string | null;
  roles: FlowBoardRole[];
  tasks: FlowDraftTask[];
  /** Saved flow version this draft was derived from; null for an unsaved draft. */
  baseVersion: number | null;
}

export type FlowDraftErrorCode =
  | "blank-title"
  | "title-too-long"
  | "invalid-id"
  | "duplicate-id"
  | "unknown-role"
  | "unknown-task"
  | "unknown-dependency"
  | "self-dependency"
  | "duplicate-dependency"
  | "dependency-cycle"
  | "too-many-tasks"
  | "too-many-dependencies"
  | "invalid-position";

export interface FlowDraftError {
  code: FlowDraftErrorCode;
  taskId?: string;
  dependencyId?: string;
  roleId?: string;
  cycle?: string[];
  messageKey: string;
  params?: Record<string, string | number>;
}

export type FlowDraftResult =
  | { ok: true; draft: TeamFlowDraft }
  | { ok: false; error: FlowDraftError; draft: TeamFlowDraft };

export interface FlowDraftHistory {
  past: TeamFlowDraft[];
  present: TeamFlowDraft;
  future: TeamFlowDraft[];
}

/** Request payload matching `plugin.team.flow.save` structured saves. */
export interface TeamFlowSaveInput {
  flowId?: string;
  name: string;
  description: string;
  workspaceId: string | null;
  roles: FlowBoardRole[];
  tasks: FlowDraftTask[];
  /** Present for saved-flow updates so the kernel can reject stale writes. */
  expectedVersion?: number;
}

const ERROR_KEYS: Record<FlowDraftErrorCode, string> = {
  "blank-title": "team.flowEditor.error.blankTitle",
  "title-too-long": "team.flowEditor.error.titleTooLong",
  "invalid-id": "team.flowEditor.error.invalidId",
  "duplicate-id": "team.flowEditor.error.duplicateId",
  "unknown-role": "team.flowEditor.error.unknownRole",
  "unknown-task": "team.flowEditor.error.unknownTask",
  "unknown-dependency": "team.flowEditor.error.unknownDependency",
  "self-dependency": "team.flowEditor.error.selfDependency",
  "duplicate-dependency": "team.flowEditor.error.duplicateDependency",
  "dependency-cycle": "team.flowEditor.error.dependencyCycle",
  "too-many-tasks": "team.flowEditor.error.tooManyTasks",
  "too-many-dependencies": "team.flowEditor.error.tooManyDependencies",
  "invalid-position": "team.flowEditor.error.invalidPosition",
};

function failure(
  draft: TeamFlowDraft,
  code: FlowDraftErrorCode,
  extra: Omit<Partial<FlowDraftError>, "code" | "messageKey"> = {},
): FlowDraftResult {
  return {
    ok: false,
    draft,
    error: { code, messageKey: ERROR_KEYS[code], ...extra },
  };
}

function cloneRole(role: FlowBoardRole): FlowBoardRole {
  return {
    key: role.key,
    title: role.title,
    ...(role.responsibility !== undefined ? { responsibility: role.responsibility } : {}),
  };
}

function cloneTask(task: FlowDraftTask): FlowDraftTask {
  return {
    id: task.id,
    title: task.title,
    roleId: task.roleId,
    dependsOn: [...task.dependsOn],
  };
}

export function cloneFlowDraft(draft: TeamFlowDraft): TeamFlowDraft {
  return {
    flowId: draft.flowId,
    name: draft.name,
    description: draft.description,
    executionWorkspaceId: draft.executionWorkspaceId,
    roles: draft.roles.map(cloneRole),
    tasks: draft.tasks.map(cloneTask),
    baseVersion: draft.baseVersion,
  };
}

export function createFlowDraft(detail?: TeamFlowDetail | null): TeamFlowDraft {
  return {
    flowId: detail?.flowId ?? null,
    name: detail?.name ?? "",
    description: detail?.description ?? "",
    executionWorkspaceId: detail?.executionWorkspaceId ?? null,
    roles: (detail?.roles ?? []).map(cloneRole),
    tasks: (detail?.tasks ?? []).map(cloneTask),
    baseVersion: detail?.version ?? null,
  };
}

export function flowDraftTasksInLane(draft: TeamFlowDraft, roleId: string): FlowDraftTask[] {
  return draft.tasks.filter((task) => task.roleId === roleId);
}

export function nextFlowTaskId(existing: readonly Pick<FlowDraftTask, "id">[], prefix = "task"): string {
  const ids = new Set(existing.map((task) => task.id));
  for (let n = 1; n < 1_000_000; n += 1) {
    const candidate = `${prefix}-${n}`;
    if (!ids.has(candidate)) return candidate;
  }
  throw new Error("flow draft has no free task id");
}

/** Returns a cycle as `[task, dependency, ..., task]` following `dependsOn` edges. */
export function findFlowDraftDependencyCycle(tasks: readonly FlowDraftTask[]): string[] | null {
  const byId = new Map(tasks.map((task) => [task.id, task] as const));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  function visit(id: string): string[] | null {
    if (visiting.has(id)) {
      const start = stack.indexOf(id);
      return [...stack.slice(start), id];
    }
    if (visited.has(id)) return null;
    const task = byId.get(id);
    if (!task) return null;
    visiting.add(id);
    stack.push(id);
    for (const dep of task.dependsOn) {
      if (!byId.has(dep)) continue;
      const cycle = visit(dep);
      if (cycle) return cycle;
    }
    stack.pop();
    visiting.delete(id);
    visited.add(id);
    return null;
  }

  for (const task of tasks) {
    if (visited.has(task.id)) continue;
    const cycle = visit(task.id);
    if (cycle) return cycle;
  }
  return null;
}

function validateTitle(draft: TeamFlowDraft, rawTitle: string): { ok: true; title: string } | { ok: false; result: FlowDraftResult } {
  const title = rawTitle.trim();
  if (!title) return { ok: false, result: failure(draft, "blank-title") };
  if (title.length > 200) {
    return {
      ok: false,
      result: failure(draft, "title-too-long", { params: { max: 200 } }),
    };
  }
  return { ok: true, title };
}

function hasRole(draft: TeamFlowDraft, roleId: string): boolean {
  return draft.roles.some((role) => role.key === roleId);
}

function validateDependencies(
  draft: TeamFlowDraft,
  tasks: readonly FlowDraftTask[],
  taskId: string,
  dependsOn: readonly string[],
): { ok: true; dependsOn: string[] } | { ok: false; result: FlowDraftResult } {
  if (dependsOn.length > MAX_FLOW_DRAFT_DEPENDENCIES) {
    return {
      ok: false,
      result: failure(draft, "too-many-dependencies", {
        taskId,
        params: { max: MAX_FLOW_DRAFT_DEPENDENCIES },
      }),
    };
  }
  const taskIds = new Set(tasks.map((task) => task.id));
  const seen = new Set<string>();
  for (const dep of dependsOn) {
    if (!FLOW_DRAFT_TASK_ID_PATTERN.test(dep)) {
      return { ok: false, result: failure(draft, "invalid-id", { taskId, dependencyId: dep }) };
    }
    if (dep === taskId) {
      return { ok: false, result: failure(draft, "self-dependency", { taskId, dependencyId: dep }) };
    }
    if (!taskIds.has(dep)) {
      return { ok: false, result: failure(draft, "unknown-dependency", { taskId, dependencyId: dep }) };
    }
    if (seen.has(dep)) {
      return { ok: false, result: failure(draft, "duplicate-dependency", { taskId, dependencyId: dep }) };
    }
    seen.add(dep);
  }
  const candidate = tasks.map((task) => (task.id === taskId ? { ...task, dependsOn: [...dependsOn] } : task));
  const cycle = findFlowDraftDependencyCycle(candidate);
  if (cycle) {
    return {
      ok: false,
      result: failure(draft, "dependency-cycle", {
        taskId,
        dependencyId: dependsOn[dependsOn.length - 1],
        cycle,
      }),
    };
  }
  return { ok: true, dependsOn: [...dependsOn] };
}

export function addFlowTask(
  draft: TeamFlowDraft,
  input: { id?: string; title: string; roleId: string; dependsOn?: readonly string[] },
): FlowDraftResult {
  if (draft.tasks.length >= MAX_FLOW_DRAFT_TASKS) {
    return failure(draft, "too-many-tasks", { params: { max: MAX_FLOW_DRAFT_TASKS } });
  }
  const id = input.id?.trim() || nextFlowTaskId(draft.tasks);
  if (!FLOW_DRAFT_TASK_ID_PATTERN.test(id)) return failure(draft, "invalid-id", { taskId: id });
  if (draft.tasks.some((task) => task.id === id)) return failure(draft, "duplicate-id", { taskId: id });
  const title = validateTitle(draft, input.title);
  if (!title.ok) return title.result;
  const roleId = input.roleId.trim();
  if (!hasRole(draft, roleId)) return failure(draft, "unknown-role", { roleId });
  const dependsOn = [...(input.dependsOn ?? [])];
  const deps = validateDependencies(draft, draft.tasks, id, dependsOn);
  if (!deps.ok) return deps.result;
  const next = cloneFlowDraft(draft);
  next.tasks.push({ id, title: title.title, roleId, dependsOn: deps.dependsOn });
  return { ok: true, draft: next };
}

export function updateFlowTask(
  draft: TeamFlowDraft,
  taskId: string,
  patch: { title?: string; roleId?: string; dependsOn?: readonly string[] },
): FlowDraftResult {
  const current = draft.tasks.find((task) => task.id === taskId);
  if (!current) return failure(draft, "unknown-task", { taskId });
  let title = current.title;
  if (patch.title !== undefined) {
    const checked = validateTitle(draft, patch.title);
    if (!checked.ok) return checked.result;
    title = checked.title;
  }
  let roleId = current.roleId;
  if (patch.roleId !== undefined) {
    roleId = patch.roleId.trim();
    if (!hasRole(draft, roleId)) return failure(draft, "unknown-role", { taskId, roleId });
  }
  let dependsOn = current.dependsOn;
  if (patch.dependsOn !== undefined) {
    const deps = validateDependencies(draft, draft.tasks, taskId, patch.dependsOn);
    if (!deps.ok) return deps.result;
    dependsOn = deps.dependsOn;
  }
  const next = cloneFlowDraft(draft);
  const target = next.tasks.find((task) => task.id === taskId)!;
  target.title = title;
  target.roleId = roleId;
  target.dependsOn = [...dependsOn];
  return { ok: true, draft: next };
}

export function removeFlowTask(draft: TeamFlowDraft, taskId: string): FlowDraftResult {
  if (!draft.tasks.some((task) => task.id === taskId)) return failure(draft, "unknown-task", { taskId });
  const next = cloneFlowDraft(draft);
  next.tasks = next.tasks
    .filter((task) => task.id !== taskId)
    .map((task) => ({
      ...task,
      dependsOn: task.dependsOn.filter((dep) => dep !== taskId),
    }));
  return { ok: true, draft: next };
}

/** Moves a task to an index within its own role lane; no task fields change. */
export function moveFlowTaskInLane(draft: TeamFlowDraft, taskId: string, targetIndex: number): FlowDraftResult {
  const task = draft.tasks.find((entry) => entry.id === taskId);
  if (!task) return failure(draft, "unknown-task", { taskId });
  const lanePositions: number[] = [];
  for (let index = 0; index < draft.tasks.length; index += 1) {
    if (draft.tasks[index]!.roleId === task.roleId) lanePositions.push(index);
  }
  const lane = lanePositions.map((position) => draft.tasks[position]!);
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= lane.length) {
    return failure(draft, "invalid-position", { taskId });
  }
  const from = lane.findIndex((entry) => entry.id === taskId);
  if (from === targetIndex) return { ok: true, draft: cloneFlowDraft(draft) };
  const ordered = [...lane];
  const [moved] = ordered.splice(from, 1);
  ordered.splice(targetIndex, 0, moved!);
  const next = cloneFlowDraft(draft);
  lanePositions.forEach((position, index) => {
    next.tasks[position] = ordered[index]!;
  });
  return { ok: true, draft: next };
}

/** Changes only the task's role; title, dependencies and array position stay put. */
export function moveFlowTaskToRole(draft: TeamFlowDraft, taskId: string, roleId: string): FlowDraftResult {
  const task = draft.tasks.find((entry) => entry.id === taskId);
  if (!task) return failure(draft, "unknown-task", { taskId });
  if (!hasRole(draft, roleId)) return failure(draft, "unknown-role", { taskId, roleId });
  if (task.roleId === roleId) return { ok: true, draft: cloneFlowDraft(draft) };
  const next = cloneFlowDraft(draft);
  next.tasks.find((entry) => entry.id === taskId)!.roleId = roleId;
  return { ok: true, draft: next };
}

export function addFlowDependency(draft: TeamFlowDraft, taskId: string, dependencyId: string): FlowDraftResult {
  const task = draft.tasks.find((entry) => entry.id === taskId);
  if (!task) return failure(draft, "unknown-task", { taskId });
  if (dependencyId === taskId) return failure(draft, "self-dependency", { taskId, dependencyId });
  if (!draft.tasks.some((entry) => entry.id === dependencyId)) {
    return failure(draft, "unknown-dependency", { taskId, dependencyId });
  }
  if (task.dependsOn.includes(dependencyId)) {
    return failure(draft, "duplicate-dependency", { taskId, dependencyId });
  }
  return setFlowTaskDependencies(draft, taskId, [...task.dependsOn, dependencyId]);
}

export function removeFlowDependency(draft: TeamFlowDraft, taskId: string, dependencyId: string): FlowDraftResult {
  const task = draft.tasks.find((entry) => entry.id === taskId);
  if (!task) return failure(draft, "unknown-task", { taskId });
  if (!task.dependsOn.includes(dependencyId)) {
    return failure(draft, "unknown-dependency", { taskId, dependencyId });
  }
  return setFlowTaskDependencies(draft, taskId, task.dependsOn.filter((dep) => dep !== dependencyId));
}

export function setFlowTaskDependencies(
  draft: TeamFlowDraft,
  taskId: string,
  dependsOn: readonly string[],
): FlowDraftResult {
  const task = draft.tasks.find((entry) => entry.id === taskId);
  if (!task) return failure(draft, "unknown-task", { taskId });
  const deps = validateDependencies(draft, draft.tasks, taskId, dependsOn);
  if (!deps.ok) return deps.result;
  const next = cloneFlowDraft(draft);
  next.tasks.find((entry) => entry.id === taskId)!.dependsOn = deps.dependsOn;
  return { ok: true, draft: next };
}

export function createFlowDraftHistory(initial: TeamFlowDraft): FlowDraftHistory {
  return { past: [], present: cloneFlowDraft(initial), future: [] };
}

function sameDraft(left: TeamFlowDraft, right: TeamFlowDraft): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function commitFlowDraftHistory(history: FlowDraftHistory, next: TeamFlowDraft): FlowDraftHistory {
  if (sameDraft(history.present, next)) return history;
  const past = [...history.past, history.present].slice(-FLOW_DRAFT_HISTORY_LIMIT);
  return { past, present: cloneFlowDraft(next), future: [] };
}

export function canUndoFlowDraft(history: FlowDraftHistory): boolean {
  return history.past.length > 0;
}

export function canRedoFlowDraft(history: FlowDraftHistory): boolean {
  return history.future.length > 0;
}

export function undoFlowDraftHistory(history: FlowDraftHistory): FlowDraftHistory {
  if (!history.past.length) return history;
  const previous = history.past[history.past.length - 1]!;
  return {
    past: history.past.slice(0, -1),
    present: cloneFlowDraft(previous),
    future: [history.present, ...history.future],
  };
}

export function redoFlowDraftHistory(history: FlowDraftHistory): FlowDraftHistory {
  if (!history.future.length) return history;
  const [next, ...rest] = history.future;
  return {
    past: [...history.past, history.present],
    present: cloneFlowDraft(next!),
    future: rest,
  };
}

/** Builds the structured `plugin.team.flow.save` input from the current draft. */
export function flowDraftSaveInput(draft: TeamFlowDraft): TeamFlowSaveInput {
  return {
    ...(draft.flowId ? { flowId: draft.flowId } : {}),
    name: draft.name,
    description: draft.description,
    workspaceId: draft.executionWorkspaceId,
    roles: draft.roles.map(cloneRole),
    tasks: draft.tasks.map(cloneTask),
    ...(draft.flowId && draft.baseVersion !== null ? { expectedVersion: draft.baseVersion } : {}),
  };
}
