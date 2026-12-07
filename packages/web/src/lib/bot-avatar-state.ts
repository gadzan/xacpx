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
  settings?: unknown;
  policy?: unknown;
};

function settingsRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

const avatarRevision = ref(0);
const avatarCache = new Map<string, BotAvatarConfig | undefined>();

function avatarFromSettings(settings: unknown): BotAvatarConfig | undefined | null {
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) return undefined;
  return parseStoredBotAvatar((settings as { avatar?: unknown }).avatar);
}

/** Keep avatar edits reactive across the sidebar, header and transcript without
 *  widening the Thread RPC contract. The server remains the source of truth;
 *  this cache only bridges the current session's settings update response. */
export function rememberThreadAvatar(threadId: string, avatar: BotAvatarConfig | undefined): void {
  avatarCache.set(threadId, copyBotAvatar(avatar));
  avatarRevision.value++;
}

export function avatarForThread(thread: ThreadAvatarSource, events: readonly ThreadEvent[] = []): BotAvatarConfig | undefined {
  void avatarRevision.value;
  if (avatarCache.has(thread.id)) return copyBotAvatar(avatarCache.get(thread.id));

  const fromThread = avatarFromSettings(thread.settings) ?? avatarFromSettings(settingsRecord(thread.policy)?.settings);
  if (fromThread !== undefined) return fromThread ?? undefined;

  for (const event of events) {
    if (event.kind !== "lifecycle" || typeof event.payload !== "object" || event.payload === null || Array.isArray(event.payload)) continue;
    const settings = (event.payload as { settings?: unknown }).settings;
    const parsed = avatarFromSettings(settings);
    if (parsed !== undefined) return parsed ?? undefined;
  }
  return undefined;
}

export function threadSettings(thread: ThreadAvatarSource, events: readonly ThreadEvent[] = []): Record<string, unknown> {
  const direct = thread.settings ?? settingsRecord(thread.policy)?.settings;
  if (typeof direct === "object" && direct !== null && !Array.isArray(direct)) return direct as Record<string, unknown>;
  let settings: Record<string, unknown> = {};
  for (const event of events) {
    if (event.kind !== "lifecycle" || typeof event.payload !== "object" || event.payload === null || Array.isArray(event.payload)) continue;
    const next = (event.payload as { settings?: unknown }).settings;
    if (typeof next === "object" && next !== null && !Array.isArray(next)) settings = next as Record<string, unknown>;
  }
  return settings;
}

export function threadAvatar(thread: Thread, events: readonly ThreadEvent[] = []): BotAvatarConfig | undefined {
  return avatarForThread(thread, events);
}
