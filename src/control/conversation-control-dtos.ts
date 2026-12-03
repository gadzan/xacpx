import { copyBotAvatar, type BotAvatarConfig } from "@ganglion/xacpx-relay-protocol";
import type {
  AttachmentMetadata,
  ConversationRunHistoryDetailDto,
  ConversationTimelineDto,
  PromptAttachmentRef,
} from "@ganglion/xacpx-relay-protocol";
import type { DedicatedWorkspaceCleanupOutcome } from "../bots/dedicated-workspace-cleanup";
import type { BotProfile, BotProfileSnapshot } from "../bots/bot-types";
import {
  groupPublicMemoryProjection,
  type ConversationMessage,
  type ConversationRecord,
  type ConversationRun,
  type ConversationTopic,
  type ConversationTopicFork,
  type GroupDefaultRouting,
  type GroupPublicMemoryProjection,
  type MemberTurnRecord,
} from "../conversations/conversation-types";
import type { ConversationTimeline } from "../conversations/conversation-timeline";
import type { AgentSwitchRecord, PendingTopicSwitch } from "../conversations/conversation-store";
import type { SwitchTarget } from "../handoff/switch-intent";

/** Exact join from a live turn event onto ConversationRun / MemberTurn. */
export interface ConversationTurnCorrelation {
  conversationId: string;
  topicId: string;
  botId: string;
  runId: string;
  memberTurnId: string;
  attempt?: number;
  sourceTurnId?: string;
}

export interface BotSummaryDto {
  id: string;
  name: string;
  avatar?: BotAvatarConfig;
  role?: string;
  agent: string;
  workspace: string;
  model?: string;
  effort?: string;
  /** Omitted means this instance's machine. */
  executionInstanceId?: string;
  enabled: boolean;
  updatedAt: string;
  /** Monotonic per-Bot revision, bumped on every update. Lets the Web order
   *  summary snapshots against cached details: a summary with a newer
   *  revision than the cached detail proves the detail is stale (including
   *  instructions-only updates that change no other summary field).
   *  Optional to stay wire-compatible with older connectors that predate
   *  it; the Web treats a missing revision as unknown (field comparison
   *  still applies). */
  profileRevision?: number;
  /** True once the Bot materialized any runtime (direct or group-member).
   *  Agent changes lock on this; workspace-default changes lock only on
   *  direct runtime (Group Topics always carry an explicit workspace). A
   *  persisted Direct Conversation alone keeps delete fail-closed via
   *  bot_in_use but does not lock identity. */
  hasRuntime?: boolean;
  /** Present once controlled removal has retired the executable profile. */
  retired?: true;
  /** The Bot's daemon-allocated workspace, present only when the daemon
   *  created it. Lets a client label that private slot without asking the
   *  workspace registry, which never lists it. */
  dedicatedWorkspace?: {
    name: string;
    path: string;
  };
}

export interface BotDetailDto extends BotSummaryDto {
  instructions?: string;
  profileRevision: number;
  createdAt: string;
}

export interface BotCreateRequestDto {
  name: string;
  avatar?: BotAvatarConfig;
  role?: string;
  instructions?: string;
  agent: string;
  /** Omit to auto-create a dedicated default workspace under ~/.xacpx/bots/. */
  workspace?: string;
  model?: string;
  effort?: string;
  executionInstanceId?: string;
  enabled?: boolean;
  /** Provenance for bot-spawned bots (Milestone 1 split). Absent = human-created root. */
  createdByBotId?: string;
  /** Spawn depth for bot-spawned bots; human-created roots read as 0. */
  spawnDepth?: number;
}

export interface BotRemovalPreviewDto {
  botId: string;
  name: string;
  phase: "active" | "previewed" | "deleting" | "indeterminate" | "retired";
  revision: string;
  directTopics: Array<{ id: string; title: string; status: string }>;
  runs: { active: string[]; queued: string[]; indeterminate: string[] };
  groups: Array<{
    conversationId: string;
    title: string;
    memberCount: number;
    blocker: "remove-member-first" | "group-needs-another-member";
  }>;
  departedMemberRuntimes: Array<{
    conversationId: string;
    topicId: string;
    bindingId?: string;
    sessionAlias?: string;
  }>;
  worktrees: Array<{ runId: string; conversationId: string; topicId: string; state: string }>;
  externalBindings: Array<{ key: string; conversationId: string; topicId: string }>;
  history: {
    directMessages: number;
    directRuns: number;
    groupMessages: number;
    groupRuns: number;
  };
  controllerResidue: { bindingIds: string[]; sessionAliases: string[] };
  /** Sealed `indeterminate` Runs a human has NOT abandoned. They are exactly
   *  what blocks the removal's release gates, and the removal therefore
   *  offers "give up the unknown result" for these ids. */
  abandonableRunIds: string[];
  dedicatedWorkspace?: {
    name: string;
    path: string;
    /** True when a reference, a moved cwd, or an unsafe path keeps the directory. */
    inUse: boolean;
  };
  operation?: {
    id: string;
    requestId: string;
    phase: "running" | "failed" | "indeterminate" | "completed";
    error?: { code: string; message: string };
  };
}

export interface RemoveBotRequestDto {
  botId: string;
  requestId: string;
  previewRevision: string;
  clearDirectHistory?: boolean;
  releaseDirectBindings?: boolean;
  /** Delete the dedicated workspace directory after the Bot is retired. Default false. */
  deleteDedicatedWorkspace?: boolean;
}

export interface LifecycleOperationDto {
  id: string;
  kind: "bot-remove" | "topic-teardown" | "topic-clear" | "group-teardown";
  subjectId: string;
  requestId: string;
  phase: "running" | "failed" | "indeterminate" | "completed";
  error?: { code: string; message: string };
  previewRevision?: string;
  clearDirectHistory?: boolean;
  releaseDirectBindings?: boolean;
  /** Frozen at the first accepted attempt. A retry that arrives with a
   *  different value is ignored by the core, so clients seed their control
   *  from this whenever it is reported. */
  deleteDedicatedWorkspace?: boolean;
  /** Dedicated workspace cleanup result, recorded once the Bot is retired. */
  workspaceCleanup?: DedicatedWorkspaceCleanupOutcome;
  updatedAt: string;
}

export interface BotUpdateRequestDto {
  name?: string;
  avatar?: BotAvatarConfig | null;
  role?: string | null;
  instructions?: string | null;
  agent?: string;
  workspace?: string;
  /** Ask the daemon to allocate a fresh dedicated workspace for this Bot
   *  instead of naming one. Mutually exclusive with `workspace`, and refused
   *  once the Bot already owns a dedicated workspace. */
  dedicatedWorkspace?: boolean;
  model?: string | null;
  effort?: string | null;
  executionInstanceId?: string | null;
  enabled?: boolean | null;
}

export interface ExecutionTargetDto {
  workspace: string;
  cwd?: string;
  isolation: "shared" | "shared-single-writer" | "worktree-per-member";
}

export interface TopicSummaryDto {
  maxConcurrentMemberTurns?: number;
  /** Latest committed remote execution target, when this Topic has switched. */
  executionInstanceId?: string;
  /** Current sticky Direct Topic execution target, including Agent/model/effort. */
  effectiveTarget?: SwitchTarget;
  /** Selection waiting for this Topic's next send boundary. */
  pendingSwitch?: PendingTopicSwitch;
  id: string;
  conversationId: string;
  title: string;
  status: ConversationTopic["status"];
  createdAt: string;
  updatedAt: string;
  executionTarget?: ConversationTopic["executionTarget"];
  /** Absent means generation 1. */
  contextGeneration?: number;
  /** Present only on a Topic created by a fork. */
  forkedFrom?: ConversationTopicFork;
  /** Present only for the virtual or materialized Direct default topic. */
  defaultDirect?: true;
}

export interface TopicImpactDto {
  topic: TopicSummaryDto;
  bindings: Array<{ chatKey: string }>;
  unsettledRunIds: string[];
  indeterminateRunIds: string[];
  worktreeRunIds: string[];
  /** Sealed `indeterminate` Runs a human has NOT yet abandoned. While any
   *  remain, teardown fails closed with `conversation_indeterminate`; the
   *  surface offers "give up the unknown result" for exactly these. */
  abandonableRunIds: string[];
  actions: {
    rename: boolean;
    archive: boolean;
    restore: boolean;
    teardown: boolean;
    clear: boolean;
  };
}

export interface GroupSummaryDto {
  id: string;
  kind: "group";
  title: string;
  description?: string;
  botIds: string[];
  leadBotId?: string;
  /** Handoff task-text projection; absent means `off`. */
  handoffMemory?: "summary";
  defaultTopicId?: string;
  lifecycle?: ConversationRecord["lifecycle"];
  createdAt: string;
  updatedAt: string;
  /** Resolved public-memory projection: an explicit stored choice, else `on`. */
  publicMemoryProjection: GroupPublicMemoryProjection;
  /** Resolved default send behavior: an explicit stored choice, else `lead` or the migration derivation. */
  defaultRouting: GroupDefaultRouting;
}
export interface GroupDetailDto extends GroupSummaryDto {
  topics: TopicSummaryDto[];
}

export interface ConversationSummaryDto {
  id: string;
  kind: "bot";
  title: string;
  botId: string;
  defaultTopicId?: string;
  lifecycle?: ConversationRecord["lifecycle"];
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDetailDto extends ConversationSummaryDto {
  description?: string;
  topics: TopicSummaryDto[];
}

export interface ConversationMessageDto {
  handoff?: ConversationMessage["handoff"];
  /** Durable model/agent switch boundary metadata. */
  agentSwitch?: ConversationMessage["agentSwitch"];
  id: string;
  conversationId: string;
  topicId: string;
  seq: number;
  role: ConversationMessage["role"];
  senderBotId?: string;
  content: string;
  replyTo?: string;
  runId?: string;
  /** Durable physical execution that produced this message (design §5.4). */
  memberTurnId?: string;
  /** Source message this row was copied from, when the Topic is a fork. */
  forkedFromMessageId?: string;
  createdAt: string;
  /** Join onto live turn-started.promptRequestId when this message came from a MemberTurn. */
  promptRequestId?: string;
  /** Safe display metadata only; never carries daemon filePath. Omitted when the message has no attachments. */
  attachments?: AttachmentMetadata[];
  /** Bot → session dispatch receipt (system messages only). Drives the Web
   *  auto-split workbench and dispatched-session cards; dropped nowhere on
   *  the timeline/history/event projections. */
  dispatchedSession?: ConversationMessage["dispatchedSession"];
}

export interface ConversationRunDto {
  worktree?: ReturnType<typeof import("../conversations/conversation-worktree-types").worktreeStatus>;
  quarantinedBotIds?: string[];
  id: string;
  conversationId: string;
  topicId: string;
  requestMessageId: string;
  requestId: string;
  mode: ConversationRun["mode"];
  /** Collaboration shape; absent on older cores and legacy rows. */
  shape?: ConversationRun["shape"];
  /** Planned round count (roundtable only). */
  rounds?: number;
  /** Opening speaker snapshot (roundtable only). */
  leadBotId?: string;
  state: ConversationRun["state"];
  completionReason?: string;
  profileRevision: number;
  activeBatch?: number;
  /**
   * PR8 automatic-Run routing substate. Present on automatic Runs only;
   * explicit Runs omit it entirely (they never route). The Web uses it to
   * show "deciding next step" without inventing client-side state, and it is
   * durable so the presentation survives reconnect/restart.
   */
  routingState?: ConversationRun["routingState"];
  /**
   * Human-readable rationale of the latest routing decision on an automatic
   * Run (who the request was dispatched to and why, or the fallback cause).
   * Absent on explicit Runs and older wire shapes.
   */
  routingReason?: string;
  /** CAS token for Run pause/resume; echo it back on the next control call. */
  controlRevision: number;
  /** Bumped on durable work progress (claim/settle); stale advice is fenced. */
  progressRevision: number;
  /** Why the Run was paused (default `human-paused`). */
  pauseReason?: string;
  /** When the pause intent landed; without `pausedAt` the Run is draining. */
  pauseRequestedAt?: string;
  /** When the Run actually became non-claimable. */
  pausedAt?: string;
  waitingQuestion?: string;
  maxMemberTurns: number;
  /** V2 §6.3 work-window renewal counter; one audit row exists per epoch. */
  budgetEpoch: number;
  consumedMemberTurns: number;
  failedBotIds: string[];
  unavailableBotIds: string[];
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Set when a human abandoned this sealed `indeterminate` Run's unknown
   *  outcome. The state stays `indeterminate`; this only records the decision. */
  abandonedAt?: string;
}

export interface ConversationRunDetailDto extends ConversationRunDto {
  profileSnapshot?: BotProfileSnapshot;
  memberTurns: MemberTurnSummaryDto[];
}

export interface MemberTurnSummaryDto {
  effect?: MemberTurnRecord["effect"];
  effectProvenance?: MemberTurnRecord["effectProvenance"];
  id: string;
  runId: string;
  conversationId: string;
  topicId: string;
  botId: string;
  batch: number;
  memberIndex: number;
  attempt: number;
  origin: MemberTurnRecord["origin"];
  state: MemberTurnRecord["state"];
  /** Roundtable position; absent on every other shape. */
  roundIndex?: number;
  speakerIndex?: number;
  /** Roundtable terminal speech; `pass` wrote no public message. */
  speechOutcome?: MemberTurnRecord["speechOutcome"];
  /** Exact join onto turn-started.promptRequestId / Control promptRequestId. */
  promptRequestId?: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Group assignment identity. Absent on direct (single-member) turns. */
  assignmentId?: string;
  /** Concrete work instruction for this assignment. */
  task?: string;
  /** Expected output description for this assignment. */
  expectedOutput?: string;
  /** Assignment ids this turn depends on. */
  dependsOn?: string[];
  /** Machine-readable terminal failure reason (failed only). */
  failureReason?: string;
  /**
   * PR8 structured blocked-step evidence (design §16): set when an automatic
   * MemberTurn cannot proceed because the next step needs human-origin
   * authority. Durable so the "[Start this step myself]" action survives
   * reconnect. Never an origin upgrade — the action creates a NEW explicit
   * human request referencing this turn.
   */
  blockedReason?: MemberTurnRecord["blockedReason"];
  /** User cancellation intent scoped to THIS member turn, never its
   *  siblings. Present exactly when the member was stopped by the human. */
  cancellationReason?: MemberTurnRecord["cancellationReason"];
  /** Set exactly on the wake turn the runtime creates for a leader member
   *  turn whose own public handoffs have all settled. Names the leader turn
   *  whose assignments this wake summarizes; absent on every other turn. */
  followupSenderMemberTurnId?: MemberTurnRecord["followupSenderMemberTurnId"];
}

/** Explicit Group routing target. IDs are authority; display names are
 * presentation only and never route. `members` requires UNIQUE Bot IDs —
 * duplicates are rejected with invalid-target — and preserves caller order;
 * `everyone` expands at accept to the current eligible members
 * (live Group membership with enabled Bots), so a disabled member is skipped
 * while a deliberately disabled Group member keeps its seat. `automatic` is a
 * durable-mode reservation (PR8) and is rejected by the PR7 explicit accept
 * path. */
export type ConversationTarget =
  | { botId: string }
  | { mode: "members"; botIds: string[] }
  | { mode: "everyone" }
  | { mode: "automatic" }
  | { mode: "roundtable"; botIds: string[]; rounds?: number };

export interface ConversationPromptRequestDto {
  agentMentions?: import("@ganglion/xacpx-relay-protocol").AgentMention[];
  conversationId: string;
  topicId: string;
  requestId: string;
  text: string;
  /**
   * Executable upload refs (daemon paths). Durable accept persists them with
   * the request; history/product projections expose only safe display metadata.
   */
  media?: PromptAttachmentRef[];
  /** Direct legacy `{ botId }` or explicit Group structured target.
   *  Server validates against current membership. */
  target?: ConversationTarget;
}

export interface ConversationPromptResponseDto {
  reused: boolean;
  conversationId: string;
  topicId: string;
  requestId: string;
  run: ConversationRunDto;
  message: ConversationMessageDto;
  /** Absent on an automatic accept/replay with zero durable members. */
  memberTurn?: MemberTurnSummaryDto;
  /** Every durable member in order. Automatic responses always include this
   *  array (possibly empty); legacy single-member responses may omit it. */
  memberTurns?: MemberTurnSummaryDto[];
  /** Topic-wide authoritative owner as of accept (executing, else oldest
   *  queued). Lets the caller adopt the true owner without a second
   *  runs.list round trip: an HTTP accept proves only the accepted Run is
   *  durable, never that it owns the Topic. Optional for wire compat with
   *  older connectors; when absent the caller must treat the accepted Run
   *  as unconfirmed and re-run discovery before cancelling it. */
  activeRunId?: string;
  activeRun?: ConversationRunDto;
}

/** Authenticated Pause/Resume input. `requestId` makes a retry idempotent and
 *  `controlRevision` is the CAS token the caller read from the Run. */
export interface RunControlRequestDto {
  runId: string;
  requestId: string;
  controlRevision: number;
  /** Pause only; defaults to `human-paused` in the store. */
  reason?: string;
}

/** Abandon input. No CAS token and no request id: the decision is idempotent per
 *  Run, and the sealed Run has no competing state machine left to race. */
export interface RunAbandonRequestDto {
  runId: string;
}

export interface RunControlResultDto {
  /** False when the request was a replay/no-op: no second state change. */
  changed: boolean;
  run: ConversationRunDetailDto;
}

/** A distinct operation is required: old daemons must reject, never ignore a safety request. */
export interface ConversationPolicyPromptRequestDto extends ConversationPromptRequestDto {
  memberPolicies: import("../conversations/conversation-effect-request").ConversationMemberPolicy[];
}

export interface ConversationHistoryRequestDto {
  conversationId: string;
  topicId: string;
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
  direction?: "oldest-first" | "newest-first";
}

export interface ConversationHistoryResponseDto {
  conversationId: string;
  topicId: string;
  messages: ConversationMessageDto[];
  oldestSeq?: number;
  newestSeq?: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

/** Cursor shape matches `conversationHistory`: `direction` is initial-page-only
 *  and never combines with a seq cursor. Non-terminal Runs are returned
 *  regardless of the window. */
export interface ConversationTimelineRequestDto {
  conversationId: string;
  topicId: string;
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
  direction?: "oldest-first" | "newest-first";
}

function dedicatedWorkspaceDto(marker: BotProfile["dedicatedWorkspace"]) {
  return marker === undefined ? undefined : { name: marker.name, path: marker.cwd };
}

export function toBotSummary(bot: BotProfile, hasRuntime?: boolean): BotSummaryDto {
  const dedicatedWorkspace = dedicatedWorkspaceDto(bot.dedicatedWorkspace);
  return {
    id: bot.id,
    name: bot.name,
    agent: bot.agent,
    workspace: bot.workspace,
    enabled: bot.enabled,
    updatedAt: bot.updatedAt,
    profileRevision: bot.profileRevision ?? 1,
    ...(bot.avatar ? { avatar: copyBotAvatar(bot.avatar) } : {}),
    ...(bot.role ? { role: bot.role } : {}),
    ...(bot.model ? { model: bot.model } : {}),
    ...(bot.effort ? { effort: bot.effort } : {}),
    ...(bot.executionInstanceId ? { executionInstanceId: bot.executionInstanceId } : {}),
    ...(dedicatedWorkspace ? { dedicatedWorkspace } : {}),
    ...(hasRuntime ? { hasRuntime: true as const } : {}),
  };
}

export function toBotDetail(bot: BotProfile, hasRuntime?: boolean): BotDetailDto {
  return {
    ...toBotSummary(bot, hasRuntime),
    profileRevision: bot.profileRevision,
    createdAt: bot.createdAt,
    ...(bot.instructions ? { instructions: bot.instructions } : {}),
  };
}

export function toTopicSummary(
  topic: ConversationTopic,
  options?: { defaultDirect?: boolean; pendingSwitch?: PendingTopicSwitch; latestSwitch?: AgentSwitchRecord; effectiveTarget?: SwitchTarget },
): TopicSummaryDto {
  const contextGeneration = topic.contextGeneration ?? 1;
  return {
    ...(options?.pendingSwitch ? { pendingSwitch: { ...options.pendingSwitch, target: { ...options.pendingSwitch.target } } } : {}),
    ...(options?.latestSwitch?.toTarget.instanceId ? { executionInstanceId: options.latestSwitch.toTarget.instanceId } : {}),
    ...(options?.effectiveTarget ? { effectiveTarget: { ...options.effectiveTarget } } : {}),
    ...(topic.maxConcurrentMemberTurns !== undefined ? { maxConcurrentMemberTurns: topic.maxConcurrentMemberTurns } : {}),
    id: topic.id,
    conversationId: topic.conversationId,
    title: topic.title,
    status: topic.status,
    ...(topic.forkedFrom ? { forkedFrom: { ...topic.forkedFrom } } : {}),
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
    ...(topic.executionTarget ? { executionTarget: { ...topic.executionTarget } } : {}),
    // A switched Topic always carries both coordinates. Generation 1 is
    // explicit here so a client can compare a replayed old boundary without
    // guessing whether the field was omitted or defaulted.
    ...(options?.latestSwitch
      ? { contextGeneration, latestSwitchSeq: options.latestSwitch.seq }
      : contextGeneration > 1 ? { contextGeneration } : {}),
    ...(options?.defaultDirect ? { defaultDirect: true as const } : {}),
  };
}

export function toGroupSummary(
  conversation: ConversationRecord,
  defaultTopicId: string | undefined,
  defaultRouting: GroupDefaultRouting,
): GroupSummaryDto {
  if (conversation.kind !== "group") {
    throw new Error("conversation is not a Group conversation");
  }
  return {
    id: conversation.id,
    kind: "group",
    title: conversation.title,
    ...(conversation.description ? { description: conversation.description } : {}),
    botIds: [...conversation.botIds],
    ...(conversation.leadBotId ? { leadBotId: conversation.leadBotId } : {}),
    publicMemoryProjection: groupPublicMemoryProjection(conversation),
    defaultRouting,
    ...(conversation.workspaceMode ? { workspaceMode: conversation.workspaceMode } : {}),
    ...(conversation.handoffMemory === "summary" ? { handoffMemory: conversation.handoffMemory } : {}),
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(defaultTopicId ? { defaultTopicId } : {}),
    ...(conversation.lifecycle ? { lifecycle: conversation.lifecycle } : {}),
  };
}

export function toConversationSummary(
  conversation: ConversationRecord,
  defaultTopicId?: string,
): ConversationSummaryDto {
  const botId = conversation.botIds[0];
  if (conversation.kind !== "bot" || !botId) {
    // Stable domain code (never bare Error): the Relay bridge maps .code to
    // the wire error instead of "internal". Matches the run-service
    // conversation_not_direct boundary (same value, same trigger: a Group
    // id on the Direct-only read path).
    throw Object.assign(
      new Error("conversation is not a Direct Bot conversation"),
      { code: "conversation_not_direct" },
    );
  }
  return {
    id: conversation.id,
    kind: "bot",
    title: conversation.title,
    botId,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(defaultTopicId ? { defaultTopicId } : {}),
    ...(conversation.lifecycle ? { lifecycle: conversation.lifecycle } : {}),
  };
}

export function toConversationMessage(message: ConversationMessage): ConversationMessageDto {
  const peer = message.inputMetadata?.peer;
  const peerReceipt = peer ? {
    messageId: peer.messageId,
    direction: "received" as const,
    peer: {
      handle: peer.fromHandle ?? peer.sourceBotId ?? peer.sourceSessionAlias ?? "unknown",
      displayName: peer.fromName ?? peer.sourceBotId ?? peer.sourceSessionAlias ?? "unknown peer",
      agent: peer.fromAgent ?? (peer.fromKind === "session" ? "session" : "bot"),
      ...(peer.fromWorkspace ? { workspace: peer.fromWorkspace } : {}),
    },
    content: message.content,
    createdAt: message.createdAt,
    ...(peer.replyTo ? { replyTo: peer.replyTo } : {}),
    ...(peer.sourceBotId ? { peerBotId: peer.sourceBotId } : {}),
    ...(peer.sourceSessionAlias ? { peerSessionAlias: peer.sourceSessionAlias } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
  } : message.peerReceipt;
  return {
    id: message.id,
    conversationId: message.conversationId,
    topicId: message.topicId,
    seq: message.seq,
    role: peer ? "system" : message.role,
    content: message.content,
    ...(message.handoff ? { handoff: { ...message.handoff } } : {}),
    ...(message.agentSwitch ? { agentSwitch: { ...message.agentSwitch, fromTarget: { ...message.agentSwitch.fromTarget }, toTarget: { ...message.agentSwitch.toTarget } } } : {}),
    createdAt: message.createdAt,
    ...(message.forkedFromMessageId ? { forkedFromMessageId: message.forkedFromMessageId } : {}),
    ...(message.senderBotId ? { senderBotId: message.senderBotId } : {}),
    ...(message.replyTo ? { replyTo: message.replyTo } : {}),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.memberTurnId ? { memberTurnId: message.memberTurnId } : {}),
    ...(message.sourceTurn?.turnId ? { promptRequestId: message.sourceTurn.turnId } : {}),
    ...(message.media && message.media.length > 0 ? { attachments: message.media.map(toAttachmentMetadata) } : {}),
    ...(message.dispatchedSession ? { dispatchedSession: { ...message.dispatchedSession } } : {}),
    ...(peerReceipt ? { peerReceipt: { ...peerReceipt, peer: { ...peerReceipt.peer } } } : {}),
  };
}

function toAttachmentMetadata(ref: PromptAttachmentRef): AttachmentMetadata {
  const previewUrl = typeof ref.previewUrl === "string"
    && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(ref.previewUrl)
    && ref.previewUrl.length <= 256 * 1024
    && ref.kind === "image"
    ? ref.previewUrl
    : undefined;
  return {
    id: ref.id,
    filename: ref.fileName,
    mimeType: ref.mimeType,
    size: ref.size,
    kind: ref.kind,
    ...(previewUrl ? { previewUrl } : {}),
  };
}

export function toConversationRun(run: ConversationRun): ConversationRunDto {
  return {
    id: run.id,
    conversationId: run.conversationId,
    topicId: run.topicId,
    requestMessageId: run.requestMessageId,
    requestId: run.requestId,
    mode: run.mode,
    shape: run.shape,
    ...(run.rounds !== undefined ? { rounds: run.rounds } : {}),
    ...(run.leadBotId !== undefined ? { leadBotId: run.leadBotId } : {}),
    state: run.state,
    profileRevision: run.profileRevision,
    // PR8: automatic Runs project their routing substate; explicit Runs never
    // carry one, so the field stays absent rather than lying with a default.
    ...(run.mode === "automatic" && run.routingState !== undefined
      ? { routingState: run.routingState }
      : {}),
    // The durable routing rationale: automatic Runs project it verbatim so the
    // UI can render who was chosen and why; explicit Runs never route.
    ...(run.mode === "automatic" && run.routingReason !== undefined
      ? { routingReason: run.routingReason }
      : {}),
    ...(run.mode === "automatic" && run.state === "waiting-human" && run.waitingQuestion !== undefined
      ? { waitingQuestion: run.waitingQuestion } : {}),
    ...(run.activeBatch !== undefined ? { activeBatch: run.activeBatch } : {}),
    maxMemberTurns: run.maxMemberTurns,
    budgetEpoch: run.budgetEpoch,
    consumedMemberTurns: run.consumedMemberTurns,
    failedBotIds: [...run.failedBotIds],
    unavailableBotIds: [...run.unavailableBotIds],
    ...(run.quarantinedBotIds ? { quarantinedBotIds: [...run.quarantinedBotIds] } : {}),
    // Durable pause surface: the state, why, since when, and the CAS token a
    // client must echo to pause/resume. `pauseRequestedAt` without `pausedAt`
    // is the drain window, which the UI renders as "pausing".
    controlRevision: run.controlRevision,
    progressRevision: run.progressRevision,
    ...(run.pauseReason ? { pauseReason: run.pauseReason } : {}),
    ...(run.pauseRequestedAt ? { pauseRequestedAt: run.pauseRequestedAt } : {}),
    ...(run.pausedAt ? { pausedAt: run.pausedAt } : {}),
    createdAt: run.createdAt,
    ...(run.completionReason ? { completionReason: run.completionReason } : {}),
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(run.abandonedAt ? { abandonedAt: run.abandonedAt } : {}),
  };
}

export function toMemberTurnSummary(turn: MemberTurnRecord): MemberTurnSummaryDto {
  return {
    ...(turn.effect ? { effect: turn.effect } : {}),
    ...(turn.effectProvenance ? { effectProvenance: turn.effectProvenance } : {}),
    id: turn.id,
    runId: turn.runId,
    conversationId: turn.conversationId,
    topicId: turn.topicId,
    botId: turn.botId,
    batch: turn.batch,
    memberIndex: turn.memberIndex,
    attempt: turn.attempt,
    origin: turn.origin,
    ...(turn.roundIndex !== undefined ? { roundIndex: turn.roundIndex } : {}),
    ...(turn.speakerIndex !== undefined ? { speakerIndex: turn.speakerIndex } : {}),
    ...(turn.speechOutcome !== undefined ? { speechOutcome: turn.speechOutcome } : {}),
    state: turn.state,
    createdAt: turn.createdAt,
    ...(turn.sourceTurnId ? { promptRequestId: turn.sourceTurnId } : {}),
    ...(turn.startedAt ? { startedAt: turn.startedAt } : {}),
    ...(turn.finishedAt ? { finishedAt: turn.finishedAt } : {}),
    ...(turn.assignmentId ? { assignmentId: turn.assignmentId } : {}),
    ...(turn.task ? { task: turn.task } : {}),
    ...(turn.expectedOutput ? { expectedOutput: turn.expectedOutput } : {}),
    ...(turn.dependsOn && turn.dependsOn.length > 0 ? { dependsOn: [...turn.dependsOn] } : {}),
    ...(turn.failureReason ? { failureReason: turn.failureReason } : {}),
    ...(turn.blockedReason ? { blockedReason: turn.blockedReason } : {}),
    // Scoped human-Stop evidence and the wake's sender: both are durable
    // member-turn facts the UI must read from the member row, never from the
    // Run's aggregate state.
    ...(turn.cancellationReason ? { cancellationReason: turn.cancellationReason } : {}),
    ...(turn.followupSenderMemberTurnId ? { followupSenderMemberTurnId: turn.followupSenderMemberTurnId } : {}),
  };
}

/**
 * Wire projection of the pure Conversation timeline. Only the domain rows are
 * mapped here; ordering, ownership and counts are already decided by
 * `projectConversationTimeline`, so the wire and the projection cannot drift.
 */
export function toConversationTimelineDto(timeline: ConversationTimeline): ConversationTimelineDto {
  return {
    conversationId: timeline.conversationId,
    topicId: timeline.topicId,
    entries: timeline.entries.map((entry) => {
      switch (entry.kind) {
        case "message":
          return {
            kind: "message" as const,
            key: entry.key,
            anchorSeq: entry.anchorSeq,
            message: toConversationMessage(entry.message),
            ...(entry.memberTurnId !== undefined ? { memberTurnId: entry.memberTurnId } : {}),
            ...(entry.runId !== undefined ? { runId: entry.runId } : {}),
            ...(entry.ownership !== undefined ? { ownership: entry.ownership } : {}),
          };
        case "activity":
          return {
            kind: "activity" as const,
            key: entry.key,
            anchorSeq: entry.anchorSeq,
            runId: entry.runId,
            memberTurn: toMemberTurnSummary(entry.memberTurn),
            ...(entry.live ? { live: true as const } : {}),
          };
        case "notice":
          return {
            kind: "notice" as const,
            key: entry.key,
            anchorSeq: entry.anchorSeq,
            tone: entry.tone,
            ...(entry.runId !== undefined ? { runId: entry.runId } : {}),
            text: entry.text,
          };
      }
    }),
    ...(timeline.activeRound !== undefined ? { activeRound: { ...timeline.activeRound } } : {}),
    ...(timeline.oldestSeq !== undefined ? { oldestSeq: timeline.oldestSeq } : {}),
    ...(timeline.newestSeq !== undefined ? { newestSeq: timeline.newestSeq } : {}),
    hasMoreBefore: timeline.hasMoreBefore,
    hasMoreAfter: timeline.hasMoreAfter,
  };
}

export function toRunDetail(run: ConversationRun, memberTurns: MemberTurnRecord[]): ConversationRunDetailDto {
  return {
    ...toConversationRun(run),
    profileSnapshot: {
      ...run.profileSnapshot,
      presentation: { ...run.profileSnapshot.presentation, avatar: copyBotAvatar(run.profileSnapshot.presentation.avatar) },
      behavior: { ...run.profileSnapshot.behavior },
      execution: { ...run.profileSnapshot.execution },
    },
    memberTurns: memberTurns.map(toMemberTurnSummary),
  };
}


/**
 * Legacy history projection for a caller that does not advertise
 * `conversations.roundtable.v1`. It removes every shape/round field the old
 * strict validator does not know, and maps the new `roundtable` origin back to
 * the old vocabulary. The durable rows are unchanged; only the wire view is.
 */
export function toLegacyRunHistoryDetail(detail: ConversationRunHistoryDetailDto): ConversationRunHistoryDetailDto {
  const { shape: _shape, rounds: _rounds, leadBotId: _leadBotId, memberTurns, ...rest } = detail;
  return {
    ...rest,
    memberTurns: memberTurns.map((member) => {
      const { roundIndex: _roundIndex, speakerIndex: _speakerIndex, speechOutcome: _speechOutcome, origin, ...turn } = member;
      return { ...turn, origin: origin === "roundtable" ? "human-explicit" as const : origin };
    }),
  };
}

/**
 * The timeline read-model DTOs live in the shared wire package: the connector,
 * the hub, and the Web all read one definition, so there is no second control
 * mirror that could drift from the wire.
 */
export type {
  ConversationRoundSummaryDto,
  ConversationTimelineDto,
  ConversationTimelineEntryDto,
} from "@ganglion/xacpx-relay-protocol";
