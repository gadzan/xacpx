import type { ThreadPermissionMode } from "../components/PermissionSelector.vue";

export interface TeamWorkerDraft {
  roleId: string | null;
  task: string;
  label: string;
  agent: string;
  model: string;
  effort: string;
  /** AUTO-017/D-U1: absent = inherit the new-session default (`auto`);
   *  only an explicit pick is persisted. */
  permissionMode?: ThreadPermissionMode;
  advancedOpen: boolean;
  /** Target machine selected when the draft was written (remote workers). */
  targetInstanceId?: string;
  /** Remote workspace chosen on the target machine. */
  remoteWorkspaceId?: string;
}

export interface TeamRolePrefs {
  agent?: string;
  model?: string;
  effort?: string;
  permissionMode?: ThreadPermissionMode;
}

export interface TeamWorkerPrefs {
  lastRoleId?: string;
  /** Legacy scalar fallback; retained for migration and older readers. */
  agent?: string;
  model?: string;
  effort?: string;
  order?: string[];
  hiddenTemplateIds?: string[];
  /** Per-role creation preferences. Phase 1 keys by roleId; Phase 2 reserves `${instanceId}:${roleId}`. */
  byRole?: Record<string, TeamRolePrefs>;
}

const PREFS_KEY = "xacpx.team.workerPrefs";
const PERMISSION_MODES: readonly ThreadPermissionMode[] = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"];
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

/** Phase 1 keys role memory by roleId. Passing an instanceId reserves the Phase 2 target-machine dimension. */
export function teamRolePrefsKey(roleId: string, instanceId?: string): string {
  const id = roleId.trim();
  const instance = instanceId?.trim() ?? "";
  return instance ? `${instance}:${id}` : id;
}

function isPermissionMode(value: unknown): value is ThreadPermissionMode {
  return typeof value === "string" && PERMISSION_MODES.includes(value as ThreadPermissionMode);
}

function normalizeRolePrefs(value: unknown): TeamRolePrefs {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  return {
    ...(typeof record.agent === "string" ? { agent: record.agent } : {}),
    ...(typeof record.model === "string" ? { model: record.model } : {}),
    ...(typeof record.effort === "string" ? { effort: record.effort } : {}),
    ...(isPermissionMode(record.permissionMode) ? { permissionMode: record.permissionMode } : {}),
  };
}

function normalizeByRole(value: unknown): Record<string, TeamRolePrefs> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const byRole: Record<string, TeamRolePrefs> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const id = key.trim();
    if (!id) continue;
    byRole[id] = normalizeRolePrefs(entry);
  }
  return byRole;
}

export function readTeamWorkerPrefs(): TeamWorkerPrefs {
  const raw = storage()?.getItem(PREFS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as TeamWorkerPrefs;
    if (!parsed || typeof parsed !== "object") return {};
    const byRole = normalizeByRole(parsed.byRole);
    return {
      ...(typeof parsed.lastRoleId === "string" ? { lastRoleId: parsed.lastRoleId } : {}),
      ...(typeof parsed.agent === "string" ? { agent: parsed.agent } : {}),
      ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
      ...(typeof parsed.effort === "string" ? { effort: parsed.effort } : {}),
      ...(Array.isArray(parsed.order) ? { order: parsed.order.filter((id): id is string => typeof id === "string") } : {}),
      ...(Array.isArray(parsed.hiddenTemplateIds) ? { hiddenTemplateIds: parsed.hiddenTemplateIds.filter((id): id is string => typeof id === "string") } : {}),
      ...(Object.keys(byRole).length > 0 ? { byRole } : {}),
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

/** Read one role's remembered prefs; legacy scalar prefs migrate as the last role's fallback. */
export function readTeamRolePrefs(roleId: string, instanceId?: string): TeamRolePrefs {
  const prefs = readTeamWorkerPrefs();
  const key = teamRolePrefsKey(roleId, instanceId);
  const entry = prefs.byRole?.[key];
  if (entry) return { ...entry };
  if (!instanceId && prefs.lastRoleId === roleId) {
    return {
      ...(typeof prefs.agent === "string" ? { agent: prefs.agent } : {}),
      ...(typeof prefs.model === "string" ? { model: prefs.model } : {}),
      ...(typeof prefs.effort === "string" ? { effort: prefs.effort } : {}),
    };
  }
  return {};
}

export function rememberSuccessfulWorker(input: {
  roleId: string | null;
  order: string[];
  agent: string;
  model: string;
  effort: string;
  permissionMode?: ThreadPermissionMode | null;
  instanceId?: string;
  /** Keep the legacy bare-role alias in sync for the local machine only. */
  legacy?: boolean;
}): void {
  const roleId = input.roleId ?? "free";
  const prefs = readTeamWorkerPrefs();
  const key = teamRolePrefsKey(roleId, input.instanceId);
  const prefsValue: TeamRolePrefs = {
    agent: input.agent,
    model: input.model,
    effort: input.effort,
    ...(input.permissionMode && isPermissionMode(input.permissionMode) && input.permissionMode !== "default"
      ? { permissionMode: input.permissionMode }
      : {}),
  };
  const byRole: Record<string, TeamRolePrefs> = {
    ...(prefs.byRole ?? {}),
    [key]: prefsValue,
    ...(input.instanceId && input.legacy ? { [roleId]: prefsValue } : {}),
  };
  const legacySync = !input.instanceId || input.legacy === true;
  writeTeamWorkerPrefs({
    ...(legacySync
      ? {
          lastRoleId: roleId,
          agent: input.agent,
          model: input.model,
          effort: input.effort,
        }
      : {}),
    order: input.order,
    byRole,
  });
}

/** Drop a stored permission override after the user chooses to follow the default again. */
export function clearRolePermissionPreference(roleId: string, instanceId?: string, legacy = false): void {
  const prefs = readTeamWorkerPrefs();
  const keys = [teamRolePrefsKey(roleId, instanceId), ...(instanceId && legacy ? [roleId] : [])];
  const byRole: Record<string, TeamRolePrefs> = { ...(prefs.byRole ?? {}) };
  let changed = false;
  for (const key of keys) {
    const existing = byRole[key];
    if (!existing || existing.permissionMode === undefined) continue;
    const next: TeamRolePrefs = { ...existing };
    delete next.permissionMode;
    byRole[key] = next;
    changed = true;
  }
  if (changed) writeTeamWorkerPrefs({ byRole });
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
