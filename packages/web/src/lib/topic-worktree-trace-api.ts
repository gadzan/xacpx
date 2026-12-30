import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine } from "../thread/store";
import { rpcUnavailable } from "./attachments";

export interface TopicSummary {
  threadId: string;
  title: string;
  archived: boolean;
  workspaceId: string;
  activeTurnCount: number;
  pendingApprovals: number;
  lastActiveAt: string;
  latestTurnState?: string;
  /** PR-1 (TOPIC-004) additive fields: CAS revision + auto-title state. */
  revision?: number;
  autoTitlePending?: boolean;
  autoTitleUntitled?: boolean;
}

export interface TopicImpact {
  activeTurnCount: number;
  eventCount: number;
  messageCount: number;
  childTopicCount: number;
  attachmentCount: number;
  worktree: {
    bound: boolean;
    path?: string;
    exists: boolean;
    workspaceKind?: string;
  };
}

export interface WorktreeStatus {
  isGit: boolean;
  bound: boolean;
  path?: string;
  branch?: string;
  baseBranch?: string;
  dirtyFiles: string[];
  conflicts: string[];
  ahead: number;
  behind: number;
  merging: boolean;
}

export interface CreatedWorktree {
  path: string;
  branch: string;
  baseBranch: string;
  sourceRoot: string;
}

export interface MergePreview {
  clean: boolean;
  targetBranch: string;
  changedFiles: string[];
  conflicts: string[];
}

export interface MergeResult {
  merged: boolean;
  conflicts: string[];
  commit?: string;
}

export interface TraceToolStep {
  toolCallId: string;
  parentToolCallId?: string;
  isSubagent: boolean;
  toolName: string;
  kind: string;
  status: string;
  summary?: string;
  startedAt?: number;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
}

export interface TraceMember {
  workItemId: string;
  memberId: string;
  name: string;
  role: string;
  round: number;
  status: string;
  durationMs?: number;
  attempts: Array<{
    id: string;
    status: string;
    generation: number;
    durationMs?: number;
  }>;
}

export interface TracePendingInteraction {
  id: string;
  kind: string;
  prompt: string;
  createdAt: string;
}

export interface TraceRounds {
  roundtable: boolean;
  rounds: number;
  currentRound?: number;
  state: string;
}

export interface TraceRunDetail {
  turn: {
    id: string;
    threadId: string;
    status: string;
    createdAt: string;
    updatedAt: string;
    durationMs?: number;
  };
  members: TraceMember[];
  toolSteps: TraceToolStep[];
  pendingInteractions: TracePendingInteraction[];
  usage?: unknown;
  rounds?: TraceRounds;
}

export interface TraceSubagent {
  toolCallId: string;
  parentToolCallId?: string;
  title: string;
  status: string;
  depth: number;
  durationMs?: number;
  steps: TraceToolStep[];
}

export interface DispatchedTraceSession {
  threadId: string;
  title: string;
  status: string;
  updatedAt: string;
}

export interface TraceSubagents {
  subagents: TraceSubagent[];
  sessions: DispatchedTraceSession[];
}

export { rpcUnavailable as pluginApiUnavailable };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function toolStep(value: unknown): TraceToolStep | null {
  const step = record(value);
  if (typeof step.toolCallId !== "string" || !step.toolCallId) return null;
  return {
    toolCallId: step.toolCallId,
    ...(optionalString(step.parentToolCallId) ? { parentToolCallId: step.parentToolCallId as string } : {}),
    isSubagent: step.isSubagent === true,
    toolName: typeof step.toolName === "string" ? step.toolName : "Tool",
    kind: typeof step.kind === "string" ? step.kind : "other",
    status: typeof step.status === "string" ? step.status : "running",
    ...(optionalString(step.summary) ? { summary: step.summary as string } : {}),
    ...(typeof step.startedAt === "number" ? { startedAt: step.startedAt } : {}),
    ...(typeof step.durationMs === "number" ? { durationMs: step.durationMs } : {}),
    ...(step.input !== undefined ? { input: step.input } : {}),
    ...(step.output !== undefined ? { output: step.output } : {}),
  };
}

function member(value: unknown): TraceMember | null {
  const item = record(value);
  if (typeof item.workItemId !== "string" || !item.workItemId) return null;
  const attempts = Array.isArray(item.attempts) ? item.attempts.flatMap((entry) => {
    const attempt = record(entry);
    if (typeof attempt.id !== "string" || !attempt.id) return [];
    return [{
      id: attempt.id,
      status: typeof attempt.status === "string" ? attempt.status : "unknown",
      generation: count(attempt.generation),
      ...(typeof attempt.durationMs === "number" ? { durationMs: attempt.durationMs } : {}),
    }];
  }) : [];
  return {
    workItemId: item.workItemId,
    memberId: typeof item.memberId === "string" ? item.memberId : item.workItemId,
    name: typeof item.name === "string" ? item.name : item.memberId as string,
    role: typeof item.role === "string" ? item.role : "member",
    round: Math.max(1, count(item.round)),
    status: typeof item.status === "string" ? item.status : "unknown",
    ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
    attempts,
  };
}

function pendingInteraction(value: unknown): TracePendingInteraction | null {
  const item = record(value);
  if (typeof item.id !== "string" || !item.id) return null;
  return {
    id: item.id,
    kind: typeof item.kind === "string" ? item.kind : "question",
    prompt: typeof item.prompt === "string" ? item.prompt : "",
    createdAt: typeof item.createdAt === "string" ? item.createdAt : "",
  };
}

export function normalizeTopicSummaryList(value: unknown): TopicSummary[] {
  const topics = Array.isArray(record(value).topics) ? record(value).topics as unknown[] : [];
  return topics.flatMap((entry): TopicSummary[] => {
    const topic = record(entry);
    if (typeof topic.threadId !== "string" || !topic.threadId) return [];
    return [{
      threadId: topic.threadId,
      title: typeof topic.title === "string" ? topic.title : topic.threadId,
      archived: topic.archived === true,
      workspaceId: typeof topic.workspaceId === "string" ? topic.workspaceId : "",
      activeTurnCount: count(topic.activeTurnCount),
      pendingApprovals: count(topic.pendingApprovals),
      lastActiveAt: typeof topic.lastActiveAt === "string" ? topic.lastActiveAt : "",
      ...(typeof topic.latestTurnState === "string" ? { latestTurnState: topic.latestTurnState } : {}),
      ...(typeof topic.revision === "number" && Number.isFinite(topic.revision) ? { revision: topic.revision } : {}),
      ...(topic.autoTitlePending === true ? { autoTitlePending: true } : {}),
      ...(topic.autoTitleUntitled === true ? { autoTitleUntitled: true } : {}),
    }];
  });
}

export function normalizeTopicImpact(value: unknown): TopicImpact {
  const impact = record(value);
  const worktree = record(impact.worktree);
  return {
    activeTurnCount: count(impact.activeTurnCount),
    eventCount: count(impact.eventCount),
    messageCount: count(impact.messageCount),
    childTopicCount: count(impact.childTopicCount),
    attachmentCount: count(impact.attachmentCount),
    worktree: {
      bound: worktree.bound === true,
      ...(optionalString(worktree.path) ? { path: worktree.path as string } : {}),
      exists: worktree.exists === true,
      ...(optionalString(worktree.workspaceKind) ? { workspaceKind: worktree.workspaceKind as string } : {}),
    },
  };
}

export function normalizeWorktreeStatus(value: unknown): WorktreeStatus {
  const status = record(value);
  return {
    isGit: status.isGit === true,
    bound: status.bound === true,
    ...(optionalString(status.path) ? { path: status.path as string } : {}),
    ...(optionalString(status.branch) ? { branch: status.branch as string } : {}),
    ...(optionalString(status.baseBranch) ? { baseBranch: status.baseBranch as string } : {}),
    dirtyFiles: strings(status.dirtyFiles),
    conflicts: strings(status.conflicts),
    ahead: count(status.ahead),
    behind: count(status.behind),
    merging: status.merging === true,
  };
}

export function normalizeMergePreview(value: unknown): MergePreview {
  const preview = record(value);
  return {
    clean: preview.clean === true,
    targetBranch: typeof preview.targetBranch === "string" ? preview.targetBranch : "",
    changedFiles: strings(preview.changedFiles),
    conflicts: strings(preview.conflicts),
  };
}

export function normalizeTraceRunDetail(value: unknown): TraceRunDetail {
  const detail = record(record(value).detail);
  const turn = record(detail.turn);
  const members = Array.isArray(detail.members) ? detail.members.flatMap((entry) => {
    const normalized = member(entry);
    return normalized ? [normalized] : [];
  }) : [];
  const toolSteps = Array.isArray(detail.toolSteps) ? detail.toolSteps.flatMap((entry) => {
    const normalized = toolStep(entry);
    return normalized ? [normalized] : [];
  }) : [];
  const interactions = Array.isArray(detail.pendingInteractions) ? detail.pendingInteractions.flatMap((entry) => {
    const normalized = pendingInteraction(entry);
    return normalized ? [normalized] : [];
  }) : [];
  const roundsValue = record(detail.rounds);
  const rounds = detail.rounds && typeof detail.rounds === "object" && !Array.isArray(detail.rounds)
    ? {
      roundtable: roundsValue.roundtable === true,
      rounds: count(roundsValue.rounds),
      ...(typeof roundsValue.currentRound === "number" ? { currentRound: roundsValue.currentRound } : {}),
      state: typeof roundsValue.state === "string" ? roundsValue.state : "running",
    }
    : undefined;
  return {
    turn: {
      id: typeof turn.id === "string" ? turn.id : "",
      threadId: typeof turn.threadId === "string" ? turn.threadId : "",
      status: typeof turn.status === "string" ? turn.status : "unknown",
      createdAt: typeof turn.createdAt === "string" ? turn.createdAt : "",
      updatedAt: typeof turn.updatedAt === "string" ? turn.updatedAt : "",
      ...(typeof turn.durationMs === "number" ? { durationMs: turn.durationMs } : {}),
    },
    members,
    toolSteps,
    pendingInteractions: interactions,
    ...(detail.usage !== undefined ? { usage: detail.usage } : {}),
    ...(rounds ? { rounds } : {}),
  };
}

export function normalizeTraceSubagents(value: unknown): TraceSubagents {
  const recordValue = record(value);
  const subagents = Array.isArray(recordValue.subagents) ? recordValue.subagents.flatMap((entry) => {
    const item = record(entry);
    if (typeof item.toolCallId !== "string" || !item.toolCallId) return [];
    const steps = Array.isArray(item.steps) ? item.steps.flatMap((step) => {
      const normalized = toolStep(step);
      return normalized ? [normalized] : [];
    }) : [];
    return [{
      toolCallId: item.toolCallId,
      ...(optionalString(item.parentToolCallId) ? { parentToolCallId: item.parentToolCallId as string } : {}),
      title: typeof item.title === "string" ? item.title : item.toolCallId,
      status: typeof item.status === "string" ? item.status : "unknown",
      depth: count(item.depth),
      ...(typeof item.durationMs === "number" ? { durationMs: item.durationMs } : {}),
      steps,
    }];
  }) : [];
  const sessions = Array.isArray(recordValue.sessions) ? recordValue.sessions.flatMap((entry) => {
    const item = record(entry);
    if (typeof item.threadId !== "string" || !item.threadId) return [];
    return [{
      threadId: item.threadId,
      title: typeof item.title === "string" ? item.title : item.threadId,
      status: typeof item.status === "string" ? item.status : "unknown",
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
    }];
  }) : [];
  return { subagents, sessions };
}

export async function listTopics(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  includeArchived = false,
): Promise<TopicSummary[]> {
  const result = await store.rpc<unknown>("plugin.topics.list", {
    instanceId: scope.instanceId,
    parentThreadId: scope.threadId,
    ...(includeArchived ? { includeArchived: true } : {}),
  }, { instanceId: scope.instanceId });
  return normalizeTopicSummaryList(result);
}

export async function createTopic(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  options: Record<string, unknown> = {},
): Promise<Thread> {
  // An empty/whitespace title must be omitted entirely: the backend falls
  // back to the auto-title pending marker instead of a literal title (PR-1).
  const { title, ...rest } = options;
  const cleanTitle = typeof title === "string" && title.trim() ? title.trim() : undefined;
  const result = record(await store.rpc<unknown>("plugin.topic.create", {
    parentThreadId: scope.threadId,
    ...rest,
    ...(cleanTitle ? { title: cleanTitle } : {}),
  }, { instanceId: scope.instanceId }));
  const thread = result.thread as Thread | undefined;
  if (!thread || typeof thread.id !== "string") throw new Error("topic create returned no thread");
  return thread;
}

export async function topicImpact(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  action: "clear" | "delete",
): Promise<TopicImpact> {
  const result = await store.rpc<unknown>("plugin.topics.impact", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    action,
  }, { instanceId: scope.instanceId });
  return normalizeTopicImpact(result);
}

export async function deleteTopic(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
): Promise<{ deleted: boolean; cancelledTurns: number }> {
  const result = await store.rpc<unknown>("plugin.topics.delete", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
  }, { instanceId: scope.instanceId });
  const value = record(result);
  return { deleted: value.deleted !== false, cancelledTurns: count(value.cancelledTurns) };
}

export async function worktreeStatus(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
): Promise<WorktreeStatus> {
  return normalizeWorktreeStatus(await store.rpc<unknown>("plugin.worktree.status", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
  }, { instanceId: scope.instanceId }));
}

export async function createWorktree(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  options: { branchName?: string; baseBranch?: string } = {},
): Promise<CreatedWorktree> {
  const result = await store.rpc<unknown>("plugin.worktree.create", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    ...(options.branchName ? { branchName: options.branchName } : {}),
    ...(options.baseBranch ? { baseBranch: options.baseBranch } : {}),
  }, { instanceId: scope.instanceId });
  const worktree = record(record(result).worktree);
  return {
    path: typeof worktree.path === "string" ? worktree.path : "",
    branch: typeof worktree.branch === "string" ? worktree.branch : "",
    baseBranch: typeof worktree.baseBranch === "string" ? worktree.baseBranch : "",
    sourceRoot: typeof worktree.sourceRoot === "string" ? worktree.sourceRoot : "",
  };
}

export async function mergePreview(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  targetBranch?: string,
): Promise<MergePreview> {
  return normalizeMergePreview(await store.rpc<unknown>("plugin.worktree.mergePreview", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    ...(targetBranch ? { targetBranch } : {}),
  }, { instanceId: scope.instanceId }));
}

export async function mergeWorktree(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  targetBranch?: string,
): Promise<MergeResult> {
  const result = record(await store.rpc<unknown>("plugin.worktree.merge", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    ...(targetBranch ? { targetBranch } : {}),
  }, { instanceId: scope.instanceId }));
  return {
    merged: result.merged === true,
    conflicts: strings(result.conflicts),
    ...(optionalString(result.commit) ? { commit: result.commit as string } : {}),
  };
}

export async function continueMerge(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
): Promise<{ merged: boolean; commit?: string }> {
  const result = record(await store.rpc<unknown>("plugin.worktree.continueMerge", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
  }, { instanceId: scope.instanceId }));
  return {
    merged: result.merged === true,
    ...(optionalString(result.commit) ? { commit: result.commit as string } : {}),
  };
}

export async function abortMerge(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
): Promise<boolean> {
  const result = record(await store.rpc<unknown>("plugin.worktree.abortMerge", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
  }, { instanceId: scope.instanceId }));
  return result.aborted === true;
}

export async function cleanupWorktree(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  deleteBranch = false,
): Promise<{ cleaned: boolean; branchDeleted: boolean }> {
  const result = record(await store.rpc<unknown>("plugin.worktree.cleanup", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    ...(deleteBranch ? { deleteBranch: true } : {}),
  }, { instanceId: scope.instanceId }));
  return { cleaned: result.cleaned !== false, branchDeleted: result.branchDeleted === true };
}

export async function traceRunDetail(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  turnId: string,
): Promise<TraceRunDetail> {
  return normalizeTraceRunDetail(await store.rpc<unknown>("plugin.trace.runDetail", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    turnId,
  }, { instanceId: scope.instanceId }));
}

export async function traceSubagents(
  store: ThreadEngine,
  scope: { instanceId: string; threadId: string },
  turnId?: string,
): Promise<TraceSubagents> {
  return normalizeTraceSubagents(await store.rpc<unknown>("plugin.trace.subagents", {
    instanceId: scope.instanceId,
    threadId: scope.threadId,
    ...(turnId ? { turnId } : {}),
  }, { instanceId: scope.instanceId }));
}
