import { ref } from "vue";
import type { Interaction, Thread, ThreadEvent, Turn, WorkItem } from "@ganglion/xacpx-relay-protocol";
import { copyBotAvatar, parseStoredBotAvatar, type BotAvatarConfig } from "./bot-avatar/types";

export type BotAvatarState = "idle" | "queued" | "working" | "streaming" | "waiting" | "completed" | "failed" | "cancelled" | "indeterminate" | "offline" | "retired";
export type AvatarTerminalState = "completed" | "failed" | "cancelled" | "indeterminate";

function isTerminalTask(state: string | undefined): state is AvatarTerminalState {
  return state === "completed" || state === "failed" || state === "cancelled" || state === "indeterminate";
}

export function botAvatarState(input: {
  retired?: boolean;
  online?: boolean;
  runState?: Turn["state"];
  memberState?: WorkItem["state"];
  outcome?: AvatarTerminalState;
  liveStatus?: "working" | "streaming";
  waiting?: boolean;
}): BotAvatarState {
  if (input.retired) return "retired";
  if (input.online === false) return "offline";
  if (isTerminalTask(input.outcome)) return input.outcome;
  if (isTerminalTask(input.memberState)) return input.memberState;
  if (isTerminalTask(input.runState)) return input.runState;
  const state = input.memberState ?? input.runState;
  if (input.waiting || state === "waiting-human") return "waiting";
  if (state === "running") return input.liveStatus === "streaming" ? "streaming" : "working";
  if (state === "queued" || state === "blocked" || state === "accepted" || state === "routing") return "queued";
  return "idle";
}

export function avatarHasOpenInteraction(
  interaction: Pick<Interaction, "instanceId" | "threadId" | "turnId" | "workItemId" | "status"> | null | undefined,
  scope: { instanceId: string; threadId: string; runId?: string; memberTurnId?: string },
): boolean {
  if (!interaction || interaction.status !== "open") return false;
  if (interaction.instanceId !== scope.instanceId || interaction.threadId !== scope.threadId) return false;
  if (scope.runId && interaction.turnId && interaction.turnId !== scope.runId) return false;
  if (scope.memberTurnId && interaction.workItemId && interaction.workItemId !== scope.memberTurnId) return false;
  return true;
}

type ThreadAvatarSource = {
  id: string;
  kind?: string;
  parentThreadId?: string;
  revision?: number;
  settings?: unknown;
  policy?: unknown;
};

export interface ThreadMemberAvatar {
  id: string;
  name?: string;
  avatar?: BotAvatarConfig;
  driver?: string | null;
  enabled?: boolean;
  retired?: boolean;
}

type MemberSource = {
  id?: unknown;
  memberId?: unknown;
  profileId?: unknown;
  name?: unknown;
  avatar?: unknown;
  driver?: unknown;
  enabled?: unknown;
  retired?: unknown;
  status?: unknown;
};

type AvatarSetting = { present: boolean; avatar?: BotAvatarConfig };
type CachedAvatar = { avatar?: BotAvatarConfig; revision: number };

function settingsRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function textValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function avatarSetting(value: unknown): AvatarSetting {
  const settings = settingsRecord(value);
  if (!settings || !Object.prototype.hasOwnProperty.call(settings, "avatar")) return { present: false };
  return { present: true, avatar: parseStoredBotAvatar(settings.avatar) ?? undefined };
}

function lifecycleSettings(payload: unknown): unknown {
  const record = settingsRecord(payload);
  if (!record) return undefined;
  return settingsRecord(record.detail)?.settings ?? record.settings;
}

const avatarRevision = ref(0);
const avatarCache = new Map<string, CachedAvatar>();

function cachedAvatar(threadId: string): CachedAvatar | undefined {
  return avatarCache.get(threadId);
}

/** Keep avatar edits reactive across the sidebar, header and transcript without
 *  widening the Thread RPC contract. The server remains the source of truth;
 *  this cache only bridges the current session's settings update response. */
export function rememberThreadAvatar(threadId: string, avatar: BotAvatarConfig | undefined, revision = 0): void {
  const previous = cachedAvatar(threadId);
  if (previous && revision < previous.revision) return;
  avatarCache.set(threadId, { avatar: copyBotAvatar(avatar), revision });
  avatarRevision.value++;
}

/**
 * SSOT entry (TOPIC-008): a topic inherits its parent Bot's avatar identity.
 * Walks the parentThreadId chain through the supplied index (absent index =
 * self only, so existing callers keep today's behaviour) and returns the
 * nearest ancestor that resolves settings of its own. Group ancestry is
 * never walked into: a group topic's avatar face stays the group stack,
 * which callers already gate on kind. */
export function resolveThreadBotIdentity(
  thread: ThreadAvatarSource,
  threadsById?: ReadonlyMap<string, ThreadAvatarSource> | ((id: string) => ThreadAvatarSource | undefined),
  events: readonly ThreadEvent[] = [],
): { thread: ThreadAvatarSource; avatar?: BotAvatarConfig } {
  const lookup = typeof threadsById === "function"
    ? threadsById
    : threadsById
      ? (id: string) => threadsById.get(id)
      : undefined;
  const own = { thread, avatar: avatarForThreadSelf(thread, events) };
  if (!lookup || thread.kind !== "topic" || !thread.parentThreadId) return own;
  const seen = new Set<string>([thread.id]);
  let cursor: ThreadAvatarSource | undefined = lookup(thread.parentThreadId);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    const inherited = avatarForThreadSelf(cursor);
    if (inherited) return { thread: cursor, avatar: inherited };
    cursor = cursor.parentThreadId ? lookup(cursor.parentThreadId) : undefined;
  }
  return own;
}

export function avatarForThread(thread: ThreadAvatarSource, events: readonly ThreadEvent[] = []): BotAvatarConfig | undefined {
  return avatarForThreadSelf(thread, events);
}

function avatarForThreadSelf(thread: ThreadAvatarSource, events: readonly ThreadEvent[] = []): BotAvatarConfig | undefined {
  void avatarRevision.value;
  const cached = cachedAvatar(thread.id);
  const threadRevision = thread.revision ?? 0;
  const direct = avatarSetting(thread.settings ?? settingsRecord(thread.policy)?.settings);
  if (direct.present) {
    if (!cached || cached.revision <= threadRevision) return direct.avatar;
    return copyBotAvatar(cached.avatar);
  }
  if (cached && cached.revision > threadRevision) return copyBotAvatar(cached.avatar);

  let latest: AvatarSetting | undefined;
  for (const event of events) {
    if (event.kind !== "lifecycle") continue;
    const parsed = avatarSetting(lifecycleSettings(event.payload));
    if (parsed.present) latest = parsed;
  }
  if (latest) return latest.avatar;
  return copyBotAvatar(cached?.avatar);
}

export function threadSettings(thread: ThreadAvatarSource, events: readonly ThreadEvent[] = []): Record<string, unknown> {
  let fromEvents: Record<string, unknown> = {};
  for (const event of events) {
    if (event.kind !== "lifecycle") continue;
    const next = settingsRecord(lifecycleSettings(event.payload));
    if (next) fromEvents = next;
  }
  const direct = settingsRecord(thread.settings ?? settingsRecord(thread.policy)?.settings);
  return direct ? { ...fromEvents, ...direct } : fromEvents;
}

function memberAvatar(value: unknown): ThreadMemberAvatar | null {
  const source = settingsRecord(value) as MemberSource | undefined;
  if (!source) return null;
  const id = textValue(source.id) ?? textValue(source.memberId) ?? textValue(source.profileId);
  if (!id) return null;
  const name = textValue(source.name) ?? textValue(source.profileId);
  const avatar = parseStoredBotAvatar(source.avatar) ?? undefined;
  const driver = textValue(source.driver);
  return {
    id,
    ...(name ? { name } : {}),
    ...(avatar ? { avatar } : {}),
    ...(driver ? { driver } : {}),
    enabled: source.enabled !== false,
    retired: source.retired === true || source.status === "retired",
  };
}

function listedMembers(settings: Record<string, unknown>): unknown[] | undefined {
  for (const key of ["members", "participants"]) {
    const value = settings[key];
    if (Array.isArray(value) && value.length) return value;
  }
  return undefined;
}

/** Resolve the member identity a group avatar stack can draw. Thread settings
 *  may carry the full profile rows after a reload; live panes only carry member
 *  ids, so those fall back to the profile id while their avatar is still loaded
 *  from the same settings snapshot when available. */
export function threadAvatarMembers(
  thread: ThreadAvatarSource,
  members: readonly { id: string; profileId?: string; enabled?: boolean }[] = [],
  events: readonly ThreadEvent[] = [],
): ThreadMemberAvatar[] {
  const settings = threadSettings(thread, events);
  const listed = listedMembers(settings)?.map(memberAvatar).filter((member): member is ThreadMemberAvatar => member !== null);
  if (listed?.length) return listed;

  const profiles = settingsRecord(settings.profiles);
  return members.map((member) => {
    const profile = settingsRecord(profiles?.[member.profileId ?? member.id]);
    const resolved = profile ? memberAvatar({ ...profile, id: member.id, enabled: member.enabled }) : null;
    return resolved ?? {
      id: member.id,
      name: member.profileId ?? member.id,
      driver: member.profileId ?? null,
      enabled: member.enabled !== false,
    };
  });
}

export function threadAvatar(thread: Thread, events: readonly ThreadEvent[] = []): BotAvatarConfig | undefined {
  return avatarForThread(thread, events);
}
