import type { ThreadPermissionMode } from "../components/PermissionSelector.vue";

export interface TeamWorkerDraft {
  roleId: string | null;
  task: string;
  label: string;
  agent: string;
  model: string;
  effort: string;
  permissionMode: ThreadPermissionMode;
  advancedOpen: boolean;
}

export interface TeamWorkerPrefs {
  lastRoleId?: string;
  agent?: string;
  model?: string;
  effort?: string;
  order?: string[];
  hiddenTemplateIds?: string[];
}

const PREFS_KEY = "xacpx.team.workerPrefs";
const drafts = new Map<string, TeamWorkerDraft>();

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function teamWorkerScopeKey(instanceId: string, leadThreadId: string): string {
  return `${instanceId}:${leadThreadId}`;
}

export function readTeamWorkerPrefs(): TeamWorkerPrefs {
  const raw = storage()?.getItem(PREFS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as TeamWorkerPrefs;
    if (!parsed || typeof parsed !== "object") return {};
    return {
      ...(typeof parsed.lastRoleId === "string" ? { lastRoleId: parsed.lastRoleId } : {}),
      ...(typeof parsed.agent === "string" ? { agent: parsed.agent } : {}),
      ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
      ...(typeof parsed.effort === "string" ? { effort: parsed.effort } : {}),
      ...(Array.isArray(parsed.order) ? { order: parsed.order.filter((id): id is string => typeof id === "string") } : {}),
      ...(Array.isArray(parsed.hiddenTemplateIds) ? { hiddenTemplateIds: parsed.hiddenTemplateIds.filter((id): id is string => typeof id === "string") } : {}),
    };
  } catch {
    return {};
  }
}

export function writeTeamWorkerPrefs(patch: Partial<TeamWorkerPrefs>): void {
  const next: TeamWorkerPrefs = { ...readTeamWorkerPrefs(), ...patch };
  try {
    storage()?.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // Storage failures only lose preferences, never block creation.
  }
}

export function rememberSuccessfulWorker(input: {
  roleId: string | null;
  order: string[];
  agent: string;
  model: string;
  effort: string;
}): void {
  writeTeamWorkerPrefs({
    lastRoleId: input.roleId ?? "free",
    order: input.order,
    agent: input.agent,
    model: input.model,
    effort: input.effort,
  });
}

export function readTeamWorkerDraft(scopeKey: string): TeamWorkerDraft | null {
  const draft = drafts.get(scopeKey);
  return draft ? { ...draft } : null;
}

export function writeTeamWorkerDraft(scopeKey: string, draft: TeamWorkerDraft): void {
  drafts.set(scopeKey, { ...draft });
}

export function clearTeamWorkerDraft(scopeKey: string): void {
  drafts.delete(scopeKey);
}

/** Test seam: drop in-memory drafts without touching persisted preferences. */
export function clearAllTeamWorkerDrafts(): void {
  drafts.clear();
}

export function readHiddenTemplateIds(): string[] {
  return readTeamWorkerPrefs().hiddenTemplateIds ?? [];
}

export function writeHiddenTemplateIds(ids: readonly string[]): void {
  writeTeamWorkerPrefs({ hiddenTemplateIds: [...ids] });
}
