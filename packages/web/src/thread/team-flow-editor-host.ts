import {
  MAX_FLOW_DRAFT_DEPENDENCIES,
  MAX_FLOW_DRAFT_TASKS,
  cloneFlowDraft,
  createFlowDraft,
  findFlowDraftDependencyCycle,
  type FlowDraftTask,
  type TeamFlowDraft,
} from "./team-flow-draft";
import type { FlowBoardRole, TeamFlowDetail } from "./team-flow-model";

export const TEAM_FLOW_DRAFT_STORAGE_PREFIX = "xacpx.teamFlowDraft.v1";
export const TEAM_FLOW_DRAFT_VERSION = 1;
const MAX_FLOW_DRAFT_ROLES = 8;
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function normalizeRole(raw: unknown): FlowBoardRole | null {
  const record = recordOf(raw);
  if (!record) return null;
  if (typeof record.key !== "string" || !record.key.trim() || record.key.length > 200) return null;
  const key = record.key;
  const title = textOf(record.title, 500);
  if (!title) return null;
  if (record.responsibility !== undefined && typeof record.responsibility !== "string") return null;
  const responsibility = typeof record.responsibility === "string" && record.responsibility.length > 500
    ? null
    : record.responsibility;
  if (responsibility === null) return null;
  return {
    key,
    title,
    ...(typeof responsibility === "string" && responsibility.trim() ? { responsibility } : {}),
  };
}

function normalizeTask(raw: unknown, roleKeys: ReadonlySet<string>): FlowDraftTask | null {
  const record = recordOf(raw);
  if (!record) return null;
  const id = textOf(record.id, 64);
  if (!id || !TASK_ID_PATTERN.test(id)) return null;
  const title = textOf(record.title, 200);
  if (!title) return null;
  const roleId = textOf(record.roleId, 64);
  if (!roleId || !roleKeys.has(roleId)) return null;
  if (!Array.isArray(record.dependsOn) || record.dependsOn.length > MAX_FLOW_DRAFT_DEPENDENCIES) return null;
  const dependsOn: string[] = [];
  for (const dependency of record.dependsOn) {
    const dep = textOf(dependency, 64);
    if (!dep || !TASK_ID_PATTERN.test(dep) || dep === id || dependsOn.includes(dep)) return null;
    dependsOn.push(dep);
  }
  return { id, title, roleId, dependsOn };
}

/**
 * Strict storage boundary for a saved-flow draft: malformed data or a draft
 * belonging to another flow identity rejects the whole snapshot.
 */
export function normalizeFlowDraft(
  raw: unknown,
  expectedFlowId: string,
): TeamFlowDraft | null {
  const record = recordOf(raw);
  if (!record) return null;
  const flowId = textOf(record.flowId, 200);
  if (!flowId || flowId !== expectedFlowId) return null;
  if (typeof record.name !== "string" || record.name.trim().length > 200) return null;
  const name = record.name.trim();
  if (!name) return null;
  if (typeof record.description !== "string" || record.description.length > 1000) return null;
  if (record.executionWorkspaceId !== null && typeof record.executionWorkspaceId !== "string") return null;
  const executionWorkspaceId = record.executionWorkspaceId === null ? null : record.executionWorkspaceId.trim();
  if (executionWorkspaceId !== null && (!executionWorkspaceId || executionWorkspaceId.length > 200)) return null;
  if (!Array.isArray(record.roles) || record.roles.length > MAX_FLOW_DRAFT_ROLES) return null;
  const roles: FlowBoardRole[] = [];
  const roleKeys = new Set<string>();
  for (const entry of record.roles) {
    const role = normalizeRole(entry);
    if (!role || roleKeys.has(role.key)) return null;
    roleKeys.add(role.key);
    roles.push(role);
  }
  if (!Array.isArray(record.tasks) || record.tasks.length > MAX_FLOW_DRAFT_TASKS) return null;
  const tasks: FlowDraftTask[] = [];
  const taskIds = new Set<string>();
  for (const entry of record.tasks) {
    const task = normalizeTask(entry, roleKeys);
    if (!task || taskIds.has(task.id)) return null;
    taskIds.add(task.id);
    tasks.push(task);
  }
  for (const task of tasks) {
    if (task.dependsOn.some((dependency) => !taskIds.has(dependency))) return null;
  }
  if (findFlowDraftDependencyCycle(tasks)) return null;
  if (typeof record.baseVersion !== "number" || !Number.isInteger(record.baseVersion) || record.baseVersion < 1) return null;
  return cloneFlowDraft({
    flowId,
    name,
    description: record.description,
    executionWorkspaceId,
    roles,
    tasks,
    baseVersion: record.baseVersion,
  });
}

export function flowEditorDraftStorageKey(
  account: string | null | undefined,
  scopeKeyValue: string,
  flowId: string,
): string | null {
  const namespace = typeof account === "string" && account.trim() ? account : null;
  if (!namespace || !scopeKeyValue || !flowId) return null;
  return `${TEAM_FLOW_DRAFT_STORAGE_PREFIX}.${encodeURIComponent(namespace)}.${encodeURIComponent(scopeKeyValue)}.${encodeURIComponent(flowId)}`;
}

export function parseFlowDraftSnapshot(
  raw: string | null,
  expectedFlowId: string,
): TeamFlowDraft | null {
  if (!raw) return null;
  try {
    const record = recordOf(JSON.parse(raw) as unknown);
    if (!record || record.version !== TEAM_FLOW_DRAFT_VERSION) return null;
    return normalizeFlowDraft(record.draft, expectedFlowId);
  } catch {
    return null;
  }
}

export function serializeFlowDraftSnapshot(draft: TeamFlowDraft): string {
  return JSON.stringify({
    version: TEAM_FLOW_DRAFT_VERSION,
    draft: cloneFlowDraft(draft),
  });
}

export function flowDraftContentSignature(draft: TeamFlowDraft): string {
  return JSON.stringify({
    flowId: draft.flowId,
    name: draft.name,
    description: draft.description,
    executionWorkspaceId: draft.executionWorkspaceId,
    roles: draft.roles.map((role) => ({
      key: role.key,
      title: role.title,
      ...(role.responsibility !== undefined ? { responsibility: role.responsibility } : {}),
    })),
    tasks: draft.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      roleId: task.roleId,
      dependsOn: [...task.dependsOn],
    })),
  });
}

/** Dirty content comparison; baseVersion is bookkeeping, not an edit. */
export function flowDraftMatchesDetail(
  draft: TeamFlowDraft,
  detail: TeamFlowDetail | null,
): boolean {
  if (!detail || draft.flowId !== detail.flowId) return false;
  return flowDraftContentSignature(draft) === flowDraftContentSignature(createFlowDraft(detail));
}
