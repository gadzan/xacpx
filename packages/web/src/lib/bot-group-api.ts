import type { Policy, Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { ThreadRpcError } from "../thread/client";
import { threadSettings } from "./bot-avatar-state";

/**
 * The Bot lifecycle and Group orchestration plugins own edits that core Thread
 * RPCs cannot express (starter prompts, dedicated workspaces, removal impact,
 * per-member cancellation, round progress). The Web workbench keeps working
 * without them: every call reports "unavailable" separately from a real
 * failure so callers can fall back to the core RPC instead of hiding an error.
 */
// DEV-022 B: both historical fragments now register inside the
// plugin-bots domain; these aliases keep the exported names meaningful.
export const BOT_LIFECYCLE_PLUGIN_ID = "plugin-bots";
export const GROUP_ORCHESTRATOR_PLUGIN_ID = "plugin-bots";

export interface PluginRpcCaller {
  rpc<T = unknown>(name: string, input: unknown, routing?: { instanceId?: string }): Promise<T>;
}

export type PluginApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; unavailable: boolean; message: string };

export interface WorkspaceHandle {
  id?: string;
  workspaceId?: string;
  name?: string;
  cwd?: string;
  path?: string;
  managed?: boolean;
  inUse?: boolean;
  occupiedByThreads?: number;
}

export interface BotRemovalImpact {
  topicCount: number;
  groups: Array<{ threadId: string; title: string }>;
  activeTurnCount: number;
  workspace?: WorkspaceHandle;
}

export interface BotRemovalOptions {
  topics?: "keep" | "archive" | "delete";
  detachGroups?: boolean;
  deleteWorkspace?: boolean;
}

export interface BotRemovalResult {
  removed: boolean;
  archived: boolean;
  topicsArchived: number;
  topicsDeleted: number;
  groupsDetached: number;
  workspaceDeleted: boolean;
  warnings: string[];
}

export interface GroupRemovalImpact {
  topicCount: number;
  activeMemberCount: number;
  activeTurnCount: number;
  worktreeCount: number;
}

export interface GroupMemberPatch {
  participantId: string;
  enabled?: boolean;
  role?: "lead" | "member" | "observer";
}

export interface RoundMemberState {
  participantId?: string;
  memberId?: string;
  profileId?: string;
  name?: string;
  role?: string;
  round?: number;
  state?: string;
  status?: string;
}

export interface RoundState {
  roundtable: boolean;
  rounds: number;
  currentRound?: number;
  state: "idle" | "running" | "completed" | "cancelled" | "failed";
  turnId?: string;
  members: RoundMemberState[];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A missing RPC and a disabled plugin both degrade to the core path. */
export function isPluginUnavailable(error: unknown): boolean {
  if (error instanceof ThreadRpcError) {
    if (error.status === 404) return true;
    if (error.code === "unknown-rpc" || error.code === "invalid-rpc-name" || error.code === "not-found") return true;
  }
  const message = messageOf(error);
  return /unknown[-_ ]rpc|not registered|not found|plugin .* (?:disabled|not enabled)|plugin unavailable/i.test(message);
}

async function callPlugin<T>(
  caller: PluginRpcCaller,
  instanceId: string,
  name: string,
  input: Record<string, unknown>,
): Promise<PluginApiResult<T>> {
  try {
    const data = await caller.rpc<T>(name, input, { instanceId });
    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      unavailable: isPluginUnavailable(error),
      message: messageOf(error),
    };
  }
}

export interface BotUpdateInput {
  instanceId: string;
  threadId: string;
  name?: string;
  avatar?: unknown;
  persona?: string;
  instructions?: string;
  agent?: string;
  model?: string;
  effort?: string;
  starterPrompts?: string[];
}

export function updateBot(caller: PluginRpcCaller, input: BotUpdateInput): Promise<PluginApiResult<{ bot: unknown }>> {
  return callPlugin(caller, input.instanceId, "plugin.bots.update", { ...input });
}

export function setBotDisabled(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string; disabled: boolean },
): Promise<PluginApiResult<{ bot: unknown }>> {
  return callPlugin(caller, input.instanceId, "plugin.bots.setDisabled", { ...input });
}

export function allocateBotWorkspace(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string },
): Promise<PluginApiResult<{ workspace: WorkspaceHandle; bot?: unknown }>> {
  return callPlugin(caller, input.instanceId, "plugin.bots.allocateWorkspace", { ...input });
}

export async function botRemovalImpact(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string },
): Promise<PluginApiResult<BotRemovalImpact>> {
  const result = await callPlugin<Partial<BotRemovalImpact>>(caller, input.instanceId, "plugin.bots.removeImpact", { ...input });
  if (!result.ok) return result;
  return {
    ok: true,
    data: {
      topicCount: typeof result.data.topicCount === "number" ? result.data.topicCount : 0,
      groups: Array.isArray(result.data.groups) ? result.data.groups : [],
      activeTurnCount: typeof result.data.activeTurnCount === "number" ? result.data.activeTurnCount : 0,
      ...(result.data.workspace ? { workspace: result.data.workspace } : {}),
    },
  };
}

export function removeBot(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string } & BotRemovalOptions,
): Promise<PluginApiResult<Partial<BotRemovalResult>>> {
  return callPlugin(caller, input.instanceId, "plugin.bots.remove", { ...input });
}

export function normalizeBotRemovalResult(value: Partial<BotRemovalResult> | undefined): BotRemovalResult {
  return {
    removed: value?.removed === true,
    archived: value?.archived === true,
    topicsArchived: typeof value?.topicsArchived === "number" ? value.topicsArchived : 0,
    topicsDeleted: typeof value?.topicsDeleted === "number" ? value.topicsDeleted : 0,
    groupsDetached: typeof value?.groupsDetached === "number" ? value.groupsDetached : 0,
    workspaceDeleted: value?.workspaceDeleted === true,
    warnings: Array.isArray(value?.warnings) ? value.warnings.filter((entry): entry is string => typeof entry === "string") : [],
  };
}

export interface GroupUpdateInput {
  instanceId: string;
  threadId: string;
  description?: string;
  members?: GroupMemberPatch[];
  roundtable?: { enabled?: boolean; rounds?: 1 | 2 | 3 };
}

export function updateGroup(
  caller: PluginRpcCaller,
  input: GroupUpdateInput,
): Promise<PluginApiResult<{ description?: string; collaboration?: string; rounds?: number; members?: unknown[]; revision?: number }>> {
  return callPlugin(caller, input.instanceId, "plugin.groups.update", { ...input });
}

export function stopGroupMember(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string; participantId: string },
): Promise<PluginApiResult<{ cancelled?: number | boolean }>> {
  return callPlugin(caller, input.instanceId, "plugin.groups.stopMember", { ...input });
}

export function stopAllGroupMembers(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string },
): Promise<PluginApiResult<{ cancelled?: number | boolean }>> {
  return callPlugin(caller, input.instanceId, "plugin.groups.stopAll", { ...input });
}

export async function groupRemovalImpact(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string },
): Promise<PluginApiResult<GroupRemovalImpact>> {
  const result = await callPlugin<Partial<GroupRemovalImpact>>(caller, input.instanceId, "plugin.groups.removeImpact", { ...input });
  if (!result.ok) return result;
  return {
    ok: true,
    data: {
      topicCount: typeof result.data.topicCount === "number" ? result.data.topicCount : 0,
      activeMemberCount: typeof result.data.activeMemberCount === "number" ? result.data.activeMemberCount : 0,
      activeTurnCount: typeof result.data.activeTurnCount === "number" ? result.data.activeTurnCount : 0,
      worktreeCount: typeof result.data.worktreeCount === "number" ? result.data.worktreeCount : 0,
    },
  };
}

export async function groupRoundState(
  caller: PluginRpcCaller,
  input: { instanceId: string; threadId: string; turnId?: string },
): Promise<PluginApiResult<RoundState>> {
  const result = await callPlugin<Partial<RoundState>>(caller, input.instanceId, "plugin.groups.roundState", { ...input });
  if (!result.ok) return result;
  return { ok: true, data: normalizeRoundState(result.data) };
}

export function normalizeRoundState(value: Partial<RoundState> | undefined): RoundState {
  const state = value?.state;
  const members = Array.isArray(value?.members)
    ? value.members.filter((entry): entry is RoundMemberState => typeof entry === "object" && entry !== null).map((entry) => {
      const participantId = typeof entry.memberId === "string" ? entry.memberId
        : typeof entry.participantId === "string" ? entry.participantId : undefined;
      const status = typeof entry.status === "string" ? entry.status
        : typeof entry.state === "string" ? entry.state : undefined;
      return {
        ...entry,
        ...(participantId ? { participantId } : {}),
        ...(status ? { state: status } : {}),
      };
    })
    : [];
  return {
    roundtable: value?.roundtable === true,
    rounds: typeof value?.rounds === "number" && value.rounds >= 0 && value.rounds <= 3 ? value.rounds : 0,
    ...(typeof value?.currentRound === "number" && value.currentRound >= 1 ? { currentRound: value.currentRound } : {}),
    state: state === "running" || state === "completed" || state === "cancelled" || state === "failed" ? state : "idle",
    ...(typeof value?.turnId === "string" ? { turnId: value.turnId } : {}),
    members,
  };
}

function settingsOf(thread: Thread, events: readonly ThreadEvent[] = []): Record<string, unknown> {
  return threadSettings(thread, events);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function botDisabled(thread: Thread, events: readonly ThreadEvent[] = []): boolean {
  const settings = settingsOf(thread, events);
  const nested = record(settings.bot);
  return settings.botDisabled === true
    || settings.disabled === true
    || settings.enabled === false
    || settings.status === "disabled"
    || nested?.disabled === true;
}

export interface BotStarterPrompt {
  title?: string;
  prompt: string;
}

export function botStarterPrompts(thread: Thread, events: readonly ThreadEvent[] = []): BotStarterPrompt[] {
  const raw = settingsOf(thread, events).starterPrompts;
  if (!Array.isArray(raw)) return [];
  const prompts: BotStarterPrompt[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim()) {
      prompts.push({ prompt: entry.trim() });
    } else {
      const value = record(entry);
      const prompt = typeof value?.prompt === "string" ? value.prompt : typeof value?.text === "string" ? value.text : "";
      if (!prompt.trim()) continue;
      const title = typeof value?.title === "string" && value.title.trim() ? value.title.trim() : undefined;
      prompts.push({ ...(title ? { title } : {}), prompt: prompt.trim() });
    }
    if (prompts.length >= 6) break;
  }
  return prompts;
}

/** Workspace ids this Bot may reference. Dedicated Bot workspaces are never linked projects. */
export function botLinkedWorkspaces(thread: Thread, events: readonly ThreadEvent[] = []): string[] {
  const raw = settingsOf(thread, events).linkedWorkspaces;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim()))];
}

export function groupDescription(thread: Thread, events: readonly ThreadEvent[] = []): string {
  const value = settingsOf(thread, events).description;
  return typeof value === "string" ? value : "";
}

export interface GroupRoundtableConfig {
  enabled: boolean;
  rounds: 1 | 2 | 3;
}

export function groupRoundtableConfig(
  thread: Thread,
  policy: Policy | null | undefined,
  events: readonly ThreadEvent[] = [],
): GroupRoundtableConfig {
  const settings = settingsOf(thread, events);
  const config = record(settings.roundtable);
  const rounds = typeof config?.rounds === "number" && config.rounds >= 1 && config.rounds <= 3
    ? Math.round(config.rounds) as 1 | 2 | 3
    : typeof settings.rounds === "number" && settings.rounds >= 1 && settings.rounds <= 3
      ? Math.round(settings.rounds) as 1 | 2 | 3
      : 2;
  return {
    enabled: config?.enabled === true || policy?.collaboration === "roundtable",
    rounds,
  };
}

/** The persistent Bot identity a Group member points at, when the Thread rows name one. */
export function threadProfileId(thread: Thread): string | undefined {
  return typeof thread.profileId === "string" && thread.profileId ? thread.profileId : undefined;
}
