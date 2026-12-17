import type { RuntimeStatus } from "@ganglion/xacpx-relay-protocol";
import {
  TEAM_ROSTER_ID_PATTERN,
  TEAM_ROSTER_LIMIT,
  TEAM_ROSTER_RESPONSIBILITY_MAX,
  TEAM_ROSTER_TITLE_MAX,
  type TeamRosterEntry,
} from "./team-roster-model";

export const TEAM_ROSTER_DRAFT_STORAGE_PREFIX = "xacpx.teamRosterDraft.v1";
export const TEAM_ROSTER_DRAFT_VERSION = 2;
export const TEAM_ROSTER_DRAFT_LEGACY_VERSION = 1;

export interface StoredRosterDraft {
  roster: TeamRosterEntry[];
  /** Saved roster this draft was derived from; null for legacy snapshots without one. */
  baseline: TeamRosterEntry[] | null;
}

export type TeamRosterEditField = "title" | "responsibility" | "templateId" | "memberId";

export interface TeamRosterDiff {
  added: TeamRosterEntry[];
  removed: TeamRosterEntry[];
  edited: Array<{
    id: string;
    before: TeamRosterEntry;
    after: TeamRosterEntry;
    fields: TeamRosterEditField[];
  }>;
  reordered: boolean;
  total: number;
}

export type TeamRosterDeviceReason = "offline" | "remote-unverified";

export interface TeamRosterDevice {
  id: string;
  name: string;
  current: boolean;
  online: boolean;
  available: boolean;
  reason?: TeamRosterDeviceReason;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A local draft may temporarily hold an empty responsibility while someone edits it. */
function normalizeDraftEntry(raw: unknown): TeamRosterEntry | null {
  const record = recordOf(raw);
  if (!record) return null;
  const id = textOf(record.id);
  if (!id || !TEAM_ROSTER_ID_PATTERN.test(id)) return null;
  const title = textOf(record.title);
  if (!title || title.length > TEAM_ROSTER_TITLE_MAX) return null;
  if (typeof record.responsibility !== "string") return null;
  const responsibility = record.responsibility;
  if (responsibility.length > TEAM_ROSTER_RESPONSIBILITY_MAX) return null;
  const templateId = textOf(record.templateId);
  const memberId = textOf(record.memberId);
  return {
    id,
    title,
    responsibility,
    ...(templateId && TEAM_ROSTER_ID_PATTERN.test(templateId) ? { templateId } : {}),
    ...(memberId && TEAM_ROSTER_ID_PATTERN.test(memberId) ? { memberId } : {}),
  };
}

/**
 * Strict storage boundary for a saved draft: any malformed entry rejects the
 * whole snapshot instead of silently turning it into a cleared team.
 */
export function normalizeRosterDraft(raw: unknown): TeamRosterEntry[] | null {
  if (!Array.isArray(raw) || raw.length > TEAM_ROSTER_LIMIT) return null;
  const seen = new Set<string>();
  const roster: TeamRosterEntry[] = [];
  for (const entry of raw) {
    const normalized = normalizeDraftEntry(entry);
    if (!normalized || seen.has(normalized.id)) return null;
    seen.add(normalized.id);
    roster.push(normalized);
  }
  return roster;
}

export function rosterDraftStorageKey(
  account: string | null | undefined,
  instanceId: string,
  threadId: string,
): string | null {
  const namespace = typeof account === "string" && account.trim() ? account : null;
  if (!namespace) return null;
  return `${TEAM_ROSTER_DRAFT_STORAGE_PREFIX}.${encodeURIComponent(namespace)}.${encodeURIComponent(instanceId)}.${encodeURIComponent(threadId)}`;
}

export function parseRosterDraft(raw: string | null): StoredRosterDraft | null {
  if (!raw) return null;
  try {
    const record = recordOf(JSON.parse(raw) as unknown);
    if (!record) return null;
    if (record.version === TEAM_ROSTER_DRAFT_LEGACY_VERSION) {
      const roster = normalizeRosterDraft(record.roster);
      return roster ? { roster, baseline: null } : null;
    }
    if (record.version !== TEAM_ROSTER_DRAFT_VERSION) return null;
    const roster = normalizeRosterDraft(record.roster);
    if (!roster) return null;
    if (record.baseline !== null && record.baseline !== undefined && !Array.isArray(record.baseline)) return null;
    const baseline = record.baseline === null || record.baseline === undefined
      ? null
      : normalizeRosterDraft(record.baseline);
    if (record.baseline !== null && record.baseline !== undefined && !baseline) return null;
    return { roster, baseline };
  } catch {
    return null;
  }
}

export function serializeRosterDraft(
  roster: readonly TeamRosterEntry[],
  baseline: readonly TeamRosterEntry[] | null = null,
): string {
  return JSON.stringify({
    version: TEAM_ROSTER_DRAFT_VERSION,
    roster: roster.map(cloneRosterEntry),
    baseline: baseline ? baseline.map(cloneRosterEntry) : null,
  });
}

export function cloneRosterEntry(entry: TeamRosterEntry): TeamRosterEntry {
  return {
    id: entry.id,
    title: entry.title,
    responsibility: entry.responsibility,
    ...(entry.templateId ? { templateId: entry.templateId } : {}),
    ...(entry.memberId ? { memberId: entry.memberId } : {}),
  };
}

export function cloneRoster(entries: readonly TeamRosterEntry[]): TeamRosterEntry[] {
  return entries.map(cloneRosterEntry);
}

function sameEntryValue(left: TeamRosterEntry, right: TeamRosterEntry, field: TeamRosterEditField): boolean {
  if (field === "title" || field === "responsibility") {
    return left[field].trim() === right[field].trim();
  }
  return (left[field] ?? "").trim() === (right[field] ?? "").trim();
}

/** User-visible difference between the saved roster and the local draft. */
export function diffRoster(saved: readonly TeamRosterEntry[], draft: readonly TeamRosterEntry[]): TeamRosterDiff {
  const savedById = new Map(saved.map((entry) => [entry.id, entry]));
  const draftById = new Map(draft.map((entry) => [entry.id, entry]));
  const added = draft.filter((entry) => !savedById.has(entry.id)).map(cloneRosterEntry);
  const removed = saved.filter((entry) => !draftById.has(entry.id)).map(cloneRosterEntry);
  const edited: TeamRosterDiff["edited"] = [];
  for (const after of draft) {
    const before = savedById.get(after.id);
    if (!before) continue;
    const fields: TeamRosterEditField[] = [];
    for (const field of ["title", "responsibility", "templateId", "memberId"] as const) {
      if (!sameEntryValue(before, after, field)) fields.push(field);
    }
    if (fields.length) edited.push({ id: after.id, before: cloneRosterEntry(before), after: cloneRosterEntry(after), fields });
  }
  const savedCommon = saved.filter((entry) => draftById.has(entry.id)).map((entry) => entry.id);
  const draftCommon = draft.filter((entry) => savedById.has(entry.id)).map((entry) => entry.id);
  const reordered = savedCommon.length > 1 && savedCommon.some((id, index) => id !== draftCommon[index]);
  return {
    added,
    removed,
    edited,
    reordered,
    total: added.length + removed.length + edited.length + (reordered ? 1 : 0),
  };
}

/** Move one role into a slot measured after removing it from the list. */
export function moveRosterEntryToSlot(
  entries: readonly TeamRosterEntry[],
  id: string,
  slot: number,
): TeamRosterEntry[] {
  const moved = entries.find((entry) => entry.id === id);
  if (!moved) return cloneRoster(entries);
  const remaining = entries.filter((entry) => entry.id !== id);
  const target = Math.max(0, Math.min(Math.trunc(slot), remaining.length));
  const next = remaining.map(cloneRosterEntry);
  next.splice(target, 0, cloneRosterEntry(moved));
  return next;
}

export function shiftRosterEntry(
  entries: readonly TeamRosterEntry[],
  id: string,
  delta: -1 | 1,
): TeamRosterEntry[] {
  const from = entries.findIndex((entry) => entry.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= entries.length) return cloneRoster(entries);
  const next = cloneRoster(entries);
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/**
 * Device groups always put this conversation's instance first. Other listed
 * instances stay visible as disabled targets: being online does not establish
 * a dispatch grant for this conversation yet.
 */
export function buildRosterDevices(
  instances: readonly RuntimeStatus[],
  currentId: string,
  currentName?: string,
): TeamRosterDevice[] {
  const current = currentName?.trim() || currentId;
  const devices: TeamRosterDevice[] = [{
    id: currentId,
    name: current,
    current: true,
    online: true,
    available: true,
  }];
  const seen = new Set([currentId]);
  for (const instance of instances) {
    if (!instance.instanceId || seen.has(instance.instanceId)) continue;
    seen.add(instance.instanceId);
    const online = instance.online === true;
    devices.push({
      id: instance.instanceId,
      name: instance.name?.trim() || instance.instanceId,
      current: false,
      online,
      available: false,
      reason: online ? "remote-unverified" : "offline",
    });
  }
  return devices;
}
