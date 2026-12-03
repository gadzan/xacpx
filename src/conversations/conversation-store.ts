import type { PromptAttachmentRef } from "@ganglion/xacpx-relay-protocol";
import type { BotProfileSnapshot } from "../bots/bot-types";
import { ConversationError } from "./conversation-error";
import type {
  ConversationMessage,
  ConversationRun,
  ConversationRoutingState,
  ConversationRunState,
  ConversationShape,
  HumanIngressContext,
  MemberTurnEffect,
  MemberTurnEffectProvenance,
  MemberTurnOrigin,
  MemberTurnRecord,
  MemberTurnSpeechOutcome,
  MemberTurnState,
  PendingDispatch,
  TopicForkHandoff,
} from "./conversation-types";
import type { SqliteMemberTurnTraceStore } from "./sqlite-member-turn-trace-store";
import type { RunWorkOutcome } from "./conversation-work-graph";
import type { RoutingAssignmentRecord } from "./conversation-router-types";
import type { HandoffMode } from "../handoff/agent-handoff";
import type { ParkedEngineAnchor } from "../handoff/parked-engines";
import type { SwitchTarget } from "../handoff/switch-intent";
import type { PendingHandoffRegistry } from "../handoff/switch-intent";

/** A completion reason on runnable work is durable cancel intent, not routing work. */
export function isRunCancelling(run: ConversationRun): boolean {
  return (run.state === "queued" || run.state === "running") && run.completionReason !== undefined;
}

/** A paused Run is non-terminal: it owns its Topic but starts no work. */
export function isRunPaused(run: ConversationRun): boolean {
  return run.state === "paused";
}

/** A completed assignment's successful evidence must exist; empty content is valid. */
export function requireMemberResult(store: Pick<ConversationStore, "getMemberResult">, turn: MemberTurnRecord): ConversationMessage {
  const result = store.getMemberResult(turn);
  if (!result) {
    throw new ConversationError("member_result_missing", `completed member turn "${turn.id}" lost its exact public result`);
  }
  return result;
}

/** Only terminal MemberTurns constitute assignment outcomes. Never turn a
 *  still-running assignment or unknown side effects into a guessed outcome.
 *  Shared so the Router snapshot and the durable completion gate read one
 *  derivation of the same rows. */
export function assignmentOutcomeOf(turn: MemberTurnRecord): RoutingAssignmentRecord["outcome"] {
  switch (turn.state) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "indeterminate":
      return "indeterminate";
    default:
      throw new ConversationError("routing_batch_active", `member turn "${turn.id}" is not settled`);
  }
}

export interface ListMessagesQuery {
  conversationId: string;
  topicId: string;
  afterSeq?: number;
  beforeSeq?: number;
  limit: number;
  direction?: "oldest-first" | "newest-first";
}

/** One public Group message materialized for a member's private prompt. The
 *  body is joined from `messages` at read time, never copied. */
export interface PublicMemoryEntry {
  messageId: string;
  conversationId: string;
  topicId: string;
  role: "human" | "bot";
  senderBotId?: string;
  content: string;
  createdAt: string;
}

/** One orphaned `bot_public_memory` reference: the message row it points at is
 *  gone. Diagnostics only — verification never mutates the projection. */
export interface PublicMemoryOrphan {
  botId: string;
  messageId: string;
  conversationId: string;
  topicId: string;
}

export interface PublicMemoryOrphanReport {
  /** Total orphan references found, independent of the returned sample size. */
  total: number;
  /** Bounded sample in stable (conversation, topic, message, bot) order. */
  orphans: PublicMemoryOrphan[];
}

/** Identity of one freshly accepted public handoff, handed to the optional
 *  public-memory extension point. Deliberately carries NO task text: the
 *  optional summary line is not implemented, so nothing can be recorded from
 *  it today. */
export interface HandoffPublicMemoryRecord {
  messageId: string;
  conversationId: string;
  topicId: string;
  runId: string;
  senderBotId: string;
  targetBotId: string;
  createdAt: string;
}

export interface AcceptMemberInput {
  botId: string;
  profileSnapshot: BotProfileSnapshot;
  /** Declared side-effect capability. Only an explicitly proven `read-only`
   *  (effect + effectProvenance "declared-enforced") counts as safe for
   *  concurrent execution. Explicit read-write persists as `mutating`;
   *  absent/unproven policy persists as `unknown`. Only the server runtime
   *  classifier supplies enforced proof; public producers request a ceiling. */
  effect?: MemberTurnEffect;
  effectProvenance?: MemberTurnEffectProvenance;
  /** Durable provenance for this member. Defaults to human-explicit on
   *  human-ingress accepts, orchestration-fresh "followup" otherwise;
   *  PR7/PR8 pass router/handoff explicitly. Never inferred from names. */
  provenance?: MemberTurnOrigin;
  /** Group assignment identity. Absent on direct (single-member) accepts. */
  assignmentId?: string;
  /** Concrete work instruction for this assignment. */
  task?: string;
  /** Expected output description for this assignment. */
  expectedOutput?: string;
  /** Assignment ids this member depends on. */
  dependsOn?: string[];
  /** Roundtable position of this member. Roundtable accepts only. */
  roundIndex?: number;
  speakerIndex?: number;
}

/**
 * One durable fact behind the Router's advice-only availability snapshot
 * (design §8.3). Only non-terminal Runs are read, so a settled Run history
 * never grows this projection.
 */
export interface MemberAvailabilityFact {
  botId: string;
  state: MemberTurnState;
  /** State of the Run this turn belongs to. */
  runState: ConversationRunState;
  /** Bot that dispatched this turn as a public handoff, when it is one. */
  handoffSenderBotId?: string;
}

export interface AcceptRequestInput {
  /** Core-owned Git preflight snapshot, committed atomically with a new Run. */
  worktreeBase?: import("./conversation-worktree-types").ConversationWorktreeBase;
  /** Core channel ingress receipt, atomically committed with the accepted Run. */
  externalRequest?: { key: string; fingerprint: string };
  conversationId: string;
  topicId: string;
  requestId: string;
  botId: string;
  content: string;
  /**
   * Executable upload refs for the human request. Persisted atomically with
   * the request message; execution re-derives media from the durable row.
   * Absent/empty means text-only. Attachment-only prompts carry text "".
   */
  media?: PromptAttachmentRef[];
  inputMetadata?: import("./direct-input-metadata").DirectInputMetadata;
  profileSnapshot: BotProfileSnapshot;
  mode?: ConversationRun["mode"];
  maxMemberTurns?: number;
  now: string;
  /** Extra members accepted in the same transaction: one MemberTurn plus one
   *  pending dispatch intent each, in durable member_index order. The legacy
   *  single `botId/profileSnapshot` is always the first member (members[0]).
   *  Direct accepts omit this. A `primaryMember` overlay (same botId as the
   *  legacy singular) carries assignment/provenance metadata for members[0],
   *  so PR7 explicit assignments and router-selected first members do not
   *  need another Store API change. */
  members?: AcceptMemberInput[];
  /** Assignment/provenance overlay for members[0], which is always the
   *  legacy singular botId/profileSnapshot by construction (the type omits
   *  both, so the overlay cannot diverge the durable order). Absent ⇒
   *  members[0] is a plain direct accept. */
  primaryMember?: Omit<AcceptMemberInput, "botId" | "profileSnapshot">;
  /** Live Conversation dispatcher epoch. Stamped on the dispatch row so a later
   *  process or recovered claim cannot inherit human permission authority. */
  authorityEpoch?: string;
  /** Trusted human ingress bound to `authorityEpoch`. Absent ⇒ orchestration. */
  humanIngress?: HumanIngressContext;
  /**
   * Durable collaboration shape. New accepts MUST write it explicitly:
   * `single` for Direct, `fanout` for Group Lead/fanout and automatic Runs,
   * `roundtable` for a pre-planned discussion. Absent defaults to `fanout`
   * for legacy/replay callers only.
   */
  shape?: ConversationShape;
  /** Planned rounds. Roundtable only, 1–3. */
  rounds?: number;
  /** Opening speaker snapshot. Roundtable only. */
  leadBotId?: string;
}

/**
 * Unified request-snapshot referential contract (one check, three consumers:
 * claim execution, idempotent accept replay, and transcript composition).
 * The request message must exist and belong to the Run's Conversation AND
 * Topic with the human role, or the Bot role plus peer metadata for an
 * orchestration request — a corrupted `runs.request_message_id` pointing at
 * another message must fail closed, never feed another message's content into
 * a prompt. `runId` IS checked: the request writer persists the
 * message with its own Run's id (same statement that inserts it), so a same-
 * Topic foreign run's request — which otherwise satisfies conversation, topic,
 * and role — is rejected. A human request row without `run_id` has no writer
 * path (none ever did, including the store's first schema) and is corruption:
 * fail closed rather than guess.
 */
export function requestSnapshotMatches(
  message: ConversationMessage | undefined,
  run: ConversationRun,
): boolean {
  return message !== undefined
    && message.conversationId === run.conversationId
    && message.topicId === run.topicId
    && ((message.role === "human" && !message.inputMetadata?.peer) || (message.role === "bot" && message.inputMetadata?.peer !== undefined && (message.inputMetadata.peer.sourceSessionAlias !== undefined
      ? message.senderBotId === undefined
      : message.senderBotId === message.inputMetadata.peer.sourceBotId)))
    && message.runId === run.id;
}

/** Public trigger boundary shared by Router/handoff commit and execution.
 * Later Topic messages are legal only by exact current-Run identity; a
 * queued sibling Run's human request must never become this Run's context. */
export function publicMessageMatchesRunScope(
  message: ConversationMessage | undefined,
  run: ConversationRun,
  request: ConversationMessage | undefined,
): message is ConversationMessage {
  return requestSnapshotMatches(request, run)
    && request?.id === run.requestMessageId
    && message !== undefined
    && message.conversationId === run.conversationId
    && message.topicId === run.topicId
    && (message.seq <= request.seq || message.runId === run.id);
}

export interface AcceptRequestResult {
  reused: boolean;
  message: ConversationMessage;
  run: ConversationRun;
  memberTurn?: MemberTurnRecord;
  dispatch?: PendingDispatch;
  /** Every durable member in order. Automatic accepts may hold zero, with
   *  singular fields absent; later replay can include Router-created batches. */
  memberTurns: MemberTurnRecord[];
  /** One pending dispatch intent per member, same order as `memberTurns`. */
  dispatches: PendingDispatch[];
}

export interface ClaimNextDispatchInput {
  now: string;
  owner: string;
  leaseExpiresAt: string;
  /** Current process authority epoch. Compared to the dispatch row, never to generation. */
  authorityEpoch: string;
  /** Topics deferred for this drain pass after a pre-start failure. */
  skipTopicIds?: readonly string[];
  /** Restrict the claim to one Run's dispatches: the same-batch sibling
   *  cohort. Unset claims globally (previous sequencing). */
  runId?: string;
  /** Restrict the claim to one Topic. Used by the fairness rotator, which
   *  chooses which ready Topic receives capacity next; the Topic's own request
   *  order is unchanged. Unset claims globally. */
  topicId?: string;
  /** Durable Topic configuration. Missing keys preserve legacy admission. */
  topicConcurrencyLimits?: Readonly<Record<string, number>>;
}

export interface ClaimedWork {
  dispatch: PendingDispatch;
  run: ConversationRun;
  memberTurn: MemberTurnRecord;
  /** Accepted execution snapshot for THIS member. Falls back to the Run's
   *  profileSnapshot for pre-multi-member rows (direct legacy). Dispatch
   *  must use this, never the first member's snapshot. */
  memberSnapshot: BotProfileSnapshot;
}

export interface RecoveredClaim {
  dispatch: PendingDispatch;
  run: ConversationRun;
  memberTurn: MemberTurnRecord;
  outcome: "requeued" | "indeterminate";
}

export interface MarkExecutionStartedInput {
  dispatchId: string;
  owner: string;
  generation: number;
  runId: string;
  memberTurnId: string;
  sessionAlias: string;
  logicalSessionId: string;
  sourceTurnId: string;
  queueItemId?: string;
  now: string;
}

export interface CompleteExecutionInput {
  runId: string;
  memberTurnId: string;
  /** Legacy caller echo; ignored for attribution. The transcript sender
   *  always derives from the member turn. Kept optional for wire compat. */
  botId?: string;
  content: string;
  sourceTurn: { sessionAlias: string; turnId?: string };
  now: string;
  completionReason?: string;
  /** Whole-Run human cancel path: settle the batch to its terminal outcome
   *  even on automatic Runs (which otherwise stay running for the Router). */
  forceRunTerminalOnSettle?: boolean;
  /** Roundtable abstention. `pass` is roundtable-only and writes no message. */
  speechOutcome?: MemberTurnSpeechOutcome;
}

export interface CompleteExecutionResult {
  run: ConversationRun;
  memberTurn: MemberTurnRecord;
  assistantMessage?: ConversationMessage;
  /** System status row the settlement wrote because the turn ended with
   *  nothing public to say. Emitted with the reply, never drawn as a bubble. */
  statusMessage?: ConversationMessage;
  resurrected: boolean;
}

export interface FailExecutionInput {
  runId: string;
  memberTurnId: string;
  /** Physical attempt identity. Required after a started recovery retry. */
  sourceTurnId?: string;
  now: string;
  reason: string;
  blockedReason?: MemberTurnRecord["blockedReason"];
  terminalState?: Extract<ConversationRun["state"], "failed" | "cancelled" | "indeterminate">;
  /** Whole-Run human cancel path: settle the batch to its terminal outcome
   *  even on automatic Runs (which otherwise stay running for the Router). */
  forceRunTerminalOnSettle?: boolean;
}

export interface ClaimFenceInput {
  dispatchId: string;
  owner: string;
  generation: number;
  now: string;
}

/** One member's observed physical cancel result for batch settlement. */
export interface CancelMemberOutcome {
  memberTurnId: string;
  outcome: "completed" | "failed" | "cancelled" | "unknown";
  /** Proven completion text (completed only). */
  content?: string;
  /** Proven completion correlation (completed only). */
  sourceTurn?: { sessionAlias: string; turnId?: string };
  /** Failure reason (failed only). */
  reason?: string;
}

export interface SettleCancelBatchInput {
  runId: string;
  outcomes: CancelMemberOutcome[];
  now: string;
  /** Evidence-only settlement: persist member rows but skip Run aggregation.
   *  Used when a sibling physical cancel threw — the Run outcome is
   *  re-derived on retry from complete member evidence. */
  deferRunAggregate?: boolean;
}
export interface SettledCancelMember {
  member: MemberTurnRecord;
  outcome: CancelMemberOutcome["outcome"];
  message?: ConversationMessage;
  statusMessage?: ConversationMessage;
}

export interface SettleCancelBatchResult {
  run: ConversationRun;
  settled: SettledCancelMember[];
}

export interface ReleaseClaimToPendingInput extends ClaimFenceInput {}

export interface RenewHeldClaimInput extends ClaimFenceInput {
  leaseExpiresAt: string;
}

export interface FailClaimBeforeStartInput extends ClaimFenceInput, FailExecutionInput {}

export interface AssertLiveDispatchForMaterializeInput extends ClaimFenceInput {
  runId: string;
  memberTurnId: string;
  conversationId: string;
  topicId: string;
}

export interface CancelRunResult {
  run: ConversationRun;
  memberTurn?: MemberTurnRecord;
  dispatch?: PendingDispatch;
  alreadyTerminal: boolean;
  executionStarted: boolean;
  /** Every started-but-unsettled member at cancel time (durable order).
   *  Empty when nothing was executing. The dispatcher cancels each exactly. */
  activeMembers: MemberTurnRecord[];
}


/** Shared CAS + idempotency envelope for Run control mutations. */
export interface RunControlInput {
  runId: string;
  /** Client-minted idempotency key: a replay returns the durable receipt
   *  without a second state change or revision bump. */
  requestId: string;
  /** The controlRevision the caller observed. A mismatch is a stale request. */
  expectedControlRevision: number;
  now: string;
}

export interface PauseRunInput extends RunControlInput {
  reason?: string;
}

export interface RunControlResult {
  run: ConversationRun;
  /** False when this exact request was already applied (replay or no-op). */
  changed: boolean;
}

/**
 * V2 §6.1 accounting: the work window is the granted capacity an admission
 * must fit inside, never a Run lifetime cap. `occurred` is member turns plus
 * retired recovery attempts; `reserved` is one pending returning wake per
 * sender that has dispatched. A reservation is charged once at reservation
 * time and, after fulfilment, once as the wake's own member turn.
 */
export interface RunWorkCapacity {
  runId: string;
  window: number;
  occurred: number;
  reserved: number;
  occupied: number;
  budgetEpoch: number;
}

/** One granted work-window renewal (V2 §6.3 audit row). */
export interface RunBudgetDecisionRecord {
  runId: string;
  epoch: number;
  source: "handoff" | "followup" | "router" | "recovery";
  previousLimit: number;
  requestedDelta: number;
  grantedDelta: number;
  newLimit: number;
  resourceGrantRevision: number;
  progressRevision: number;
  reason: string;
  at: string;
}

/** One returning-wake reservation (V2 §6.2). `memberTurnId` is set exactly
 *  when the wake was materialized, so `fulfilled` always names its wake. */
export interface FollowupReservationRecord {
  runId: string;
  senderMemberTurnId: string;
  status: "reserved" | "fulfilled" | "released";
  memberTurnId?: string;
  createdAt: string;
  updatedAt: string;
}

/** One validated Router assignment, as committed durably by
 *  `applyRoutingDecision`. Structure was validated by the Router gate;
 *  membership/dependency/budget were validated against the live Run state. */
export interface RoutingAssignmentInput {
  id: string;
  botId: string;
  task: string;
  expectedOutput?: string;
  dependsOn?: string[];
  triggerMessageIds: string[];
  /** Accepted execution snapshot for THIS member, derived at routing time from
   *  the live Bot profile and the Topic's ExecutionTarget (the same seam
   *  `snapshotGroupMemberProfile` provides for explicit accepts). Required:
   *  a router-selected member must execute against the Bot it was actually
   *  assigned to, never the Run's snapshot carrier. */
  profileSnapshot: BotProfileSnapshot;
}

export interface ApplyRoutingDecisionInput {
  runId: string;
  /** Ownership of the routing cycle, minted durably before calling Router. */
  routingGeneration: number;
  now: string;
  decision:
    | {
        type: "dispatch";
        mode: "single" | "parallel" | "sequential";
        assignments: RoutingAssignmentInput[];
        /** Human-readable decision rationale, persisted verbatim for the UI. */
        reason?: string;
      }
    | { type: "need-human"; question: string }
    | { type: "complete"; reason: string; synthesisBotId?: string };
  /** Live Conversation request boundary for this Run (newest seq). Every
   *  assignment's `triggerMessageIds` are validated against public rows of
   *  this Conversation+Topic before any durable write. */
  requestMessageId: string;
}

export interface ApplyRoutingDecisionResult {
  run: ConversationRun;
  memberTurns: MemberTurnRecord[];
  dispatches: PendingDispatch[];
  /** Terminal Run states applied by this call (`waiting-human` for need-human,
   *  `completed` for complete). Absent for dispatch — that stays nonterminal. */
  terminal?: ConversationRun["state"];
}

export interface RoutingDecisionRecord {
  runId: string;
  decisionType: "dispatch" | "need-human" | "complete";
  mode?: "single" | "parallel" | "sequential";
  question?: string;
  reason?: string;
  assignmentIds: string[];
  at: string;
}

/**
 * §21 durable-store guardrail: one Topic may hold at most this many
 * nonterminal Runs (active + queued). Later accepts fail `topic_queue_full`;
 * idempotent replays of already-accepted requests always succeed.
 */
export const MAX_QUEUED_RUNS_PER_TOPIC = 64;

/**
 * §14.2 automatic-Run member-turn budget: a guardrail against runaway Router
 * loops, not a completion definition. Automatic Runs default to this cap when
 * the caller does not pass an explicit smaller budget; explicit Runs are
 * bounded by their accepted member list and are not subject to this cap.
 */
export const MAX_AUTOMATIC_MEMBER_TURNS = 24;

/** Result of routing a late provider settlement into the store (§14.3):
 *  `reconciled` is true when proven evidence persisted — either by
 *  reclassifying an indeterminate seal (member + Run) or by recording member
 *  evidence under durable cancel intent for the pending batch settlement.
 *  Every other Run state is an evidence no-op. */
export interface ReconcileLateResult {
  run: ConversationRun;
  memberTurn: MemberTurnRecord;
  message?: ConversationMessage;
  statusMessage?: ConversationMessage;
  reconciled: boolean;
}

/** SQL-enforced lease-recovery scope. Unset fields are not filters. */
export interface ClaimRecoveryScope {
  conversationId?: string;
  topicId?: string;
}
/** Input for the SQLite fork copy: one transaction copies the source
 *  boundary's public history into the target Topic with fresh seq. */
export interface TopicForkCopyInput {
  conversationId: string;
  /** Boundary run the fork cuts at (already verified terminal by the
   *  caller); absent for a pure-snapshot boundary with no settled Run. */
  boundaryRunId?: string;
  sourceTopicId: string;
  targetTopicId: string;
  throughSeq: number;
  limit: number;
}

/** Result of the SQLite fork copy: committed rows, newest-first windowed. */
export interface TopicForkCopyResult {
  copiedMessages: number;
  omittedMessages: number;
  /** New seq assigned to the newest copied row. */
  newestTargetSeq: number;
}


export interface PendingTopicSwitch {
  topicId: string;
  target: SwitchTarget;
  revision: number;
  clearEpoch: number;
  requestedAt: string;
  reason?: string;
}

export interface AgentSwitchCommitInput {
  switchId: string;
  topicId: string;
  fromTarget: SwitchTarget;
  toTarget: SwitchTarget;
  handoffText: string;
  handoffMode: HandoffMode;
  expectedRevision: number;
  resumeUsed?: boolean;
  now?: string;
}

export interface AgentSwitchRecord {
  switchId: string;
  topicId: string;
  fromTarget: SwitchTarget;
  toTarget: SwitchTarget;
  handoffText: string;
  handoffMode: HandoffMode;
  consumed: boolean;
  consumedAt?: string;
  clearEpoch: number;
  resumeUsed: boolean;
  createdAt: string;
  seq: number;
  revision: number;
}

export interface SetPendingTopicSwitchInput {
  topicId: string;
  /** Optional for topics that already own SQLite rows; required for a brand-new topic. */
  conversationId?: string;
  target: SwitchTarget;
  clearEpoch?: number;
  requestedAt?: string;
  reason?: string;
}

export interface ParkTopicEngineInput {
  topicId: string;
  anchor: ParkedEngineAnchor;
}

export interface ConversationStore {
  readonly traces: SqliteMemberTurnTraceStore;
  /** Persist a model/agent switch intent without interrupting the active turn. */
  setPendingTopicSwitch(input: SetPendingTopicSwitchInput): PendingTopicSwitch;
  getPendingTopicSwitch(topicId: string): PendingTopicSwitch | undefined;
  /** Validate the send-boundary revision; stale writers fail closed. */
  commitPendingTopicSwitchCas(topicId: string, expectedRevision: number): PendingTopicSwitch;
  /** Clear only the revision this send boundary actually observed. */
  clearPendingTopicSwitchCas(topicId: string, expectedRevision: number): void;
  /** Atomically write the switch audit row + system timeline boundary and
   *  consume the matching pending intent. */
  recordAgentSwitchCommit(input: AgentSwitchCommitInput): ConversationMessage;
  /** Latest committed target in the current clear epoch, including consumed boundaries. */
  getLatestTopicAgentSwitch(topicId: string): AgentSwitchRecord | undefined;
  markAgentSwitchResumeUsed(switchId: string): void;
  /** Replace a prepared resume handoff after eager resume fails. */
  updateAgentSwitchHandoff(switchId: string, handoffText: string, handoffMode: HandoffMode): void;
  peekUnconsumedAgentSwitchHandoff(topicId: string): AgentSwitchRecord | undefined;
  markAgentSwitchConsumed(switchId: string, consumedAt: string): void;
  /** Cold-start projection of the last unconsumed boundary into the handoff registry. */
  rebuildPendingSwitchHandoffs(topicId: string): PendingHandoffRegistry;
  parkTopicEngine(input: ParkTopicEngineInput): void;
  getTopicParkedEngine(topicId: string, engineKey: string): ParkedEngineAnchor | undefined;
  listTopicParkedEngines(topicId: string): ParkedEngineAnchor[];
  evictTopicParkedEngine(topicId: string, engineKey: string): boolean;
  /** Internal trusted execution input. No public caller supplies its identity. */
  acceptPublicHandoff(input: AcceptPublicHandoffInput): PublicHandoffReceipt;
  getPublicHandoff(sourceTurnId: string, invocationId: string, args: GroupSendInput): PublicHandoffReceipt | undefined;
  appendGroupSay(input: AppendGroupSayInput): GroupSayReceipt;
  /** Direct peer projection onto a public timeline. Idempotent per
   *  (messageId, direction); returns undefined when the projection exists. */
  appendSystemPeerMessage(input: {
    conversationId: string;
    topicId: string;
    content: string;
    peerReceipt: NonNullable<ConversationMessage["peerReceipt"]>;
    senderBotId?: string;
    runId?: string;
    memberTurnId?: string;
    replyTo?: string;
    now?: string;
  }): ConversationMessage | undefined;
  acceptRequest(input: AcceptRequestInput): AcceptRequestResult;
  getRun(runId: string): ConversationRun | undefined;
  /**
   * Read-only logical-work projection for a Run (V2 §4.4): the waiting
   * frontier, followup wakes owed/deciding and lifecycle fences. Completion is
   * decided from these durable facts, never from the active batch.
   */
  getRunWorkOutcome(runId: string): RunWorkOutcome | undefined;
  /**
   * Work-window accounting for a Run (V2 §6.1): the granted window, the
   * member turns plus recovery attempts it is spent on, the returning wakes
   * still reserved, and their sum. Reservations are counted exactly once, so
   * admission never charges a reserved wake twice.
   */
  getRunWorkCapacity(runId: string): RunWorkCapacity | undefined;
  /** Ordered work-window renewal audit for a Run (V2 §6.3). */
  listRunBudgetDecisions(runId: string): RunBudgetDecisionRecord[];
  /** Durable returning-wake reservations for a Run (V2 §6.2). */
  listFollowupReservations(runId: string): FollowupReservationRecord[];
  getRunByRequestId(conversationId: string, topicId: string, requestId: string): ConversationRun | undefined;
  getAcceptedRequest(conversationId: string, topicId: string, requestId: string): AcceptRequestResult | undefined;
  listRuns(conversationId: string, topicId?: string): ConversationRun[];
  /** Durable evidence for the Group default send migration: this conversation
   *  has at least one automatic Run. Never a heuristic over UI state — the row
   *  is the proof that the Group was used in automatic mode. */
  conversationHasAutomaticRuns(conversationId: string): boolean;
  getMessage(messageId: string): ConversationMessage | undefined;
  listMessages(query: ListMessagesQuery): ConversationMessage[];
  /** Recent public Group messages this Bot may see in its private prompt.
   *  Rows are member-scoped projections, never a second transcript. */
  listPublicMemory(input: { botId: string; limit?: number; excludeConversationIds?: readonly string[] }): PublicMemoryEntry[];
  /** Drop one member's projection when it leaves a Group. */
  deletePublicMemoryForGroupMember(conversationId: string, botId: string): void;
  /**
   * Keep this Group's public-memory rows only for `remainingBotIds`.
   * Idempotent: a retry after a failed membership cleanup, or activation
   * after a crash between AppState persist and this delete, still drops
   * ex-member rows instead of leaking Group history into Direct prompts.
   */
  retainGroupMemberMemory(conversationId: string, remainingBotIds: readonly string[]): void;
  /** Drop every projection for a Bot that is being removed. */
  deletePublicMemoryForBot(botId: string): void;
  /** Orphaned references whose message row no longer exists. Startup calls
   *  this to report; nothing is deleted, ever. */
  listPublicMemoryOrphans(input?: { limit?: number }): PublicMemoryOrphanReport;
  getMemberTurn(memberTurnId: string): MemberTurnRecord | undefined;
  listMemberTurns(runId: string): MemberTurnRecord[];
  /**
   * Batched timeline reads (design §9.3): the page's Runs and member turns are
   * loaded in bounded `IN` queries, never one `listMemberTurns` per Run.
   */
  listMemberTurnsForRuns(runIds: readonly string[]): MemberTurnRecord[];
  /** Every Run the timeline page must carry: the page's Runs plus every
   *  non-terminal Run of the Topic, deduped. */
  listTimelineRuns(input: { conversationId: string; topicId: string; runIds: readonly string[] }): ConversationRun[];
  /** `id` → `seq` for rows the anchors name but the page does not contain. */
  listMessageSeqs(messageIds: readonly string[]): Array<{ id: string; seq: number }>;
  /**
   * Per-member work facts for the Router's advice-only availability snapshot
   * (design §8.3). Reads only the Conversation's non-terminal Runs, oldest
   * first, so the read is bounded by current work rather than history. This
   * projection never authorizes anything: admission re-checks durable rows.
   */
  listMemberAvailabilityFacts(conversationId: string): MemberAvailabilityFact[];
  listUnsettledPublicHandoffs(senderMemberTurnId: string): MemberTurnRecord[];
  /** Exact public result join using the minted durable execution identity. */
  getMemberResult(turn: MemberTurnRecord): ConversationMessage | undefined;
  getDispatchForRun(runId: string): PendingDispatch | undefined;
  getDispatchForMemberTurn(memberTurnId: string): PendingDispatch | undefined;
  listDispatchesForRun(runId: string): PendingDispatch[];
  /**
   * Lease recovery. Omit `scope` for the dispatcher's global pass.
   * Teardown must pass a scope that the SQLite query itself enforces:
   * a Conversation id limits rows to that Conversation (including ghost
   * Topics), and a Topic id limits rows to that Topic. Recovery must not
   * load every expired claim and then filter in memory.
   */
  recoverExpiredClaims(now: string, scope?: ClaimRecoveryScope): RecoveredClaim[];
  /** Converge `claimed` dispatches whose owner can no longer be alive: the
   *  startup handoff after acquiring the exclusive consumer lock, before the
   *  first drain. Any `claimed` row whose owner differs from the live
   *  dispatcher's owner id belongs to a previous process (graceful shutdown
   *  retires its own holds, so survivors are crash orphans or failed-retire
   *  leftovers) — the lock is stronger death evidence than lease expiry, so
   *  foreign rows converge immediately instead of waiting out their old lease:
   *  unstarted members return to `pending` with owner cleared, keeping
   *  generation/authorityEpoch/humanIngress/origin/attempt verbatim (an
   *  orderly handoff, never the recovery rewrite); started members seal to
   *  `indeterminate` with `started_result_unknown` and the aggregate
   *  converges in the same transaction (unproven side effects — never
   *  re-executed); members of terminal Runs finish their dispatch (already
   *  finished business, identical to the normal recovery path). Returns one
   *  entry per converged row. Pending cancellation with an already-settled
   *  batch also classifies here, before the new consumer resumes scheduling. */
  convergePreviousOwnerClaims(owner: string, now: string): RecoveredClaim[];
  /** Retire `claimed` dispatches whose owner can no longer be alive, WITHOUT
   *  touching provenance — the unstarted-only seam of
   *  convergePreviousOwnerClaims, kept for direct unit coverage of the
   *  orderly-handoff branch. Started members are skipped (converged to
   *  indeterminate by convergePreviousOwnerClaims); members of terminal Runs
   *  are skipped identically (finished by convergePreviousOwnerClaims).
   *  Returns the retired dispatch ids. */
  retirePreviousOwnerClaims(owner: string): string[];
  claimNextDispatch(input: ClaimNextDispatchInput): ClaimedWork | undefined;
  /**
   * Topic ids with a claimable dispatch right now, in the same order
   * claimNextDispatch would consider them. Read-only: no row is mutated.
   *
   * Exists so the dispatcher can apply Topic-granular fairness before choosing
   * which claim to take. Without it the claim order is purely durable `seq`,
   * so one high-traffic Topic could keep taking every freed slot. Returns at
   * most `limit` entries; an empty array means nothing is claimable.
   */
  peekClaimableTopicIds(input: ClaimNextDispatchInput, limit: number): string[];
  hasDurableBotWork(botId: string): boolean;
  /** Barrier phase for accept and dispatch. Absent means the bot may take new work. */
  botRemovalPhase(botId: string): "deleting" | "indeterminate" | "retired" | undefined;
  setBotRemovalBarrier(botId: string, phase: "deleting" | "indeterminate" | "retired", now: string): void;
  getLifecycleOperation(id: string): import("./lifecycle-operation").LifecycleOperation | undefined;
  findLifecycleOperation(
    kind: import("./lifecycle-operation").LifecycleOperationKind,
    requestId: string,
  ): import("./lifecycle-operation").LifecycleOperation | undefined;
  latestLifecycleOperation(
    kind: import("./lifecycle-operation").LifecycleOperationKind,
    subjectId: string,
  ): import("./lifecycle-operation").LifecycleOperation | undefined;
  saveLifecycleOperation(operation: import("./lifecycle-operation").LifecycleOperation): void;
  botHistoryCounts(botId: string, directConversationId: string): {
    directMessages: number;
    directRuns: number;
    groupMessages: number;
    groupRuns: number;
  };
  listBotMemberTurns(botId: string): Array<{
    runId: string;
    conversationId: string;
    topicId: string;
    state: string;
  }>;
  listExternalRequests(conversationId: string): Array<{ sourceKey: string; conversationId: string; topicId: string }>;
  hasOpenBotDispatch(botId: string): boolean;
  /** Drop direct-conversation bindings and external receipts. Group rows stay. */
  deleteDirectIngress(conversationId: string): void;
  /** True when any durable rows exist for a Group Conversation (runs,
   *  messages, dispatches, lifecycle, or seq allocation). Guards Group
   *  metadata delete against orphaning history the Group row is needed to
   *  interpret. */
  hasDurableGroupWork(conversationId: string): boolean;
  /** Extend the lease on a writer-slot-held claim WITHOUT touching anything
   *  else: same owner, same generation, same authorityEpoch/humanIngress. The
   *  fence rejects anything that is not our live unstarted claim (stale owner,
   *  wrong generation, already started, or already recovered) with
   *  `stale_claim`, so a lost race can never extend a lease it no longer owns.
   *  Scheduling waits must never look like crash recovery. */
  renewHeldClaim(input: RenewHeldClaimInput): PendingDispatch;
  /**
   * Extend the lease of a claim this process is still executing. Fenced on
   * dispatch id + owner + generation. Refuses terminal Runs, terminal
   * members, and any claim that was recovered, cancelled, or lost: the
   * update never moves a row back to `claimed`. Only `leaseExpiresAt` changes.
   */
  renewInFlightClaim(input: RenewHeldClaimInput): PendingDispatch;
  /** Retire one unstarted held claim at graceful shutdown WITHOUT touching
   *  provenance: the dispatch returns to `pending` with owner cleared and a
   *  FRESH lease window, but authorityEpoch/humanIngress, generation, member
   *  origin and attempt are preserved verbatim. Unlike lease recovery (which
   *  rewrites origin to `recovery` and bumps attempt) this is an orderly
   *  handoff: the next consumer claims it as ordinary pending work and the
   *  member executes on its original human route. Fenced like renewal — only
   *  our live unstarted claim retires; anything else rejects `stale_claim`. */
  retireHeldClaim(input: ClaimFenceInput): PendingDispatch;
  releaseClaimToPending(input: ReleaseClaimToPendingInput): PendingDispatch;
  markExecutionStarted(input: MarkExecutionStartedInput): MemberTurnRecord;
  assertLiveDispatchForMaterialize(input: AssertLiveDispatchForMaterializeInput): void;
  completeExecution(input: CompleteExecutionInput): CompleteExecutionResult;
  failExecution(input: FailExecutionInput): ConversationRun;
  failClaimBeforeStart(input: FailClaimBeforeStartInput): ConversationRun;
  /**
   * PR8: settle a whole automatic Run to a terminal state with a durable
   * completion reason, independent of any single member (used when routing
   * itself fails, when the Router is rejected, or budget is exhausted).
   * Terminal Runs and non-automatic Runs are refused.
   */
  failRun(runId: string, reason: string, state: "failed", now: string, routingGeneration?: number): ConversationRun;
  cancelRun(runId: string, now: string, reason?: string): CancelRunResult;
  cancelMemberTurn(runId: string, memberTurnId: string, now: string): MemberTurnRecord;
  /**
   * Acquire the next automatic routing generation (state must be routing).
   * Refuses terminal/waiting/deleting Runs, unsettled members and earlier
   * Topic owners. Decision commit owns dispatching/done transitions.
   */
  markRoutingState(runId: string, state: ConversationRoutingState, now: string): ConversationRun;
  /**
   * Commit one validated Router decision durably (plan §11.4/§11.5):
   * `dispatch` inserts one MemberTurn + one pending dispatch per assignment in
   * the next batch (origin `router`, orchestration provenance — never human),
   * `need-human` settles the Run as `waiting-human`, and `complete` settles it
   * `completed`. Rejects assignments that do not map to the Run's public
   * transcript, unknown Bots, duplicate assignment ids, budget overruns, and
   * a stale routing generation on ALL decision variants. Re-acquiring routing
   * after a crash mints a new generation, fencing every older model call.
   */
  applyRoutingDecision(input: ApplyRoutingDecisionInput): ApplyRoutingDecisionResult;
  /** Durable audit of each Router decision taken for this Run (audit only;
   *  never read for scheduling decisions). */
  listRoutingDecisions(runId: string): RoutingDecisionRecord[];
  /**
   * PR8: automatic Runs that durable rows prove still owe a routing decision —
   * nonterminal, mode automatic, no other Run holding the Topic, and no
   * unsettled member in the Run's ACTIVE batch (a batch that is still
   * executing routes from its own settle hook, not from recovery). Consumed
   * at activation so a crash between "Router asked" and "decision committed"
   * re-derives from rows alone.
   */
  automaticRunsAwaitingRouting(): Array<{ run: ConversationRun; batchMembers: MemberTurnRecord[] }>;
  /** Known cancellation with forceRunTerminal persists whole-Run intent and
   *  cancels never-started siblings atomically; admitted siblings drain their
   *  evidence without resuming automatic routing. Unknown always seals. */
  completeCancel(runId: string, memberTurnId: string, now: string, indeterminate?: boolean, forceRunTerminal?: boolean, sourceTurnId?: string): ConversationRun;
  /**
   * Durable human pause. A running Run drains: `pauseRequestedAt` is
   * recorded and no new dispatch is claimable, but the Run stays `running`
   * until every started attempt settles, then becomes `paused`. Nothing
   * executing means the Run is paused immediately. Repeating the same
   * request (or pausing an already paused/intent Run) returns the current
   * state without a second revision bump.
   */
  pauseRun(input: PauseRunInput): RunControlResult;
  /**
   * Authorized resume of a paused Run, CAS'd on `controlRevision`. Revalidates
   * that the Conversation/Topic are still live and that no other Run holds
   * the Topic before any new claim can happen. The Run returns to `queued`
   * (never started) or `running` (already started); queued work becomes
   * claimable again.
   */
  resumeRun(input: RunControlInput): RunControlResult;
  /**
   * Converts a drained pause intent into `paused` from durable rows alone, so
   * a crash between "last attempt settled" and "Run entered paused" cannot
   * leave a Run stuck `running` with nothing executing. Called at activation.
   */
  reconcilePauseIntents(now: string): ConversationRun[];
  /** Two-phase cancel settlement: persist every member's observed physical
   *  cancel outcome as member evidence first (completed evidence, failed
   *  state, cancelled, unknown), then aggregate the Run once. Proven member
   *  outcomes are never overwritten by a sibling's unknown — including a
   *  late proof that landed mid-fan-out: members already terminal keep their
   *  evidence and outcome via the idempotent fence (no double progress). */
  settleCancelBatch(input: SettleCancelBatchInput): SettleCancelBatchResult;
  /** Late provider proof reconciliation (§14.3) across two windows: (a) an
   *  indeterminate-sealed Run reclassifies the sealed member and re-derives
   *  the Run; (b) a live Run under durable cancel intent persists MEMBER
   *  EVIDENCE ONLY (no Run aggregate) so the pending batch settlement reads
   *  it from fresh member states. Never resurrects scheduling — clean
   *  cancelled Runs, Runs without cancel intent, and already-proven members
   *  are no-ops. */
  reconcileLateResult(input: {
    runId: string;
    memberTurnId: string;
    outcome: "completed" | "failed";
    content?: string;
    reason?: string;
    sourceTurn: { sessionAlias: string; turnId?: string };
    now: string;
  }): ReconcileLateResult;
  /** Operator abandonment of a sealed `indeterminate` Run: the provider will
   *  never prove the outcome, so a human accepts the loss. Durable marker
   *  only — the Run stays `indeterminate` (never a false `cancelled`), and
   *  teardown gates stop treating it as blocking. Idempotent. */
  abandonUnknownRun(input: { runId: string; now: string }): { run: ConversationRun; changed: boolean };
  /** True when a nonterminal MemberTurn in this Conversation references the
   *  Bot. Membership removal must wait until that work terminals (PR6
   *  freeze: removed-member durable work has no correct interpretation). */
  hasNonterminalGroupMemberWork(conversationId: string, botId: string): boolean;
  /** Distinct nonterminal (conversation, topic) roots. Activation validates
   *  each still has a live Group/Topic or Direct-plan authority before the
   *  first kick; a missing root is fail-closed actionable recovery. */
  listNonterminalRunRoots(): Array<{ conversationId: string; topicId: string }>;
  markConversationDeleting(conversationId: string, now: string): void;
  markTopicDeleting(topicId: string, conversationId: string, now: string): void;
  markTopicResetting(topicId: string, conversationId: string, now: string): void;
  isConversationDeleting(conversationId: string): boolean;
  isTopicDeleting(topicId: string): boolean;
  isTopicResetting(topicId: string): boolean;
  clearTopicResetting(topicId: string): void;
  topicContextGeneration(topicId: string): number;
  hasRetiredPrompt(conversationId: string, topicId: string, requestId: string): boolean;
  getOperationReceipt(
    conversationId: string,
    topicId: string,
    requestId: string,
    kind: TopicOperationKind,
  ): TopicOperationReceipt | undefined;
  listWorktreeRunIds(conversationId: string, topicId: string): string[];
  listConversationBindings(): Array<{ chatKey: string; conversationId: string; topicId: string }>;
  deleteTopicRows(conversationId: string, topicId: string, retirement?: TopicTeardownRetirement): void;
  /**
   * Drop one topic's history, keep its id, and record receipts in the same
   * transaction. A second call with the same clear requestId does not bump
   * the generation again.
   */
  retireTopicContext(input: TopicClearRetirement): TopicOperationReceipt & { reused: boolean };
  /**
   * Copy the source Topic's public history at or before `throughSeq` into
   * the target Topic in one SQLite transaction. Only Runs accepted at or
   * before the boundary Run count; the newest `limit` rows win and older
   * rows surface as `omittedMessages`. Idempotent per target: committed
   * fork rows (nonzero `forked_from_message_id` count) are reused, and a
   * nonzero target total without fork provenance is left untouched so the
   * caller can refuse `topic_exists` instead of polluting a live Topic.
   */
  copyTopicForkMessages(input: TopicForkCopyInput): TopicForkCopyResult;
  /**
   * Store the rendered Direct fork handoff for one Topic. Written before the
   * state persist, so a crash between the two surfaces as orphan rows the fork
   * replay refuses rather than a banner over missing prompt text.
   */
  putTopicForkHandoff(input: TopicForkHandoff): void;
  /** The rendered handoff for a Direct fork target, or undefined. */
  getTopicForkHandoff(topicId: string): TopicForkHandoff | undefined;
  /**
   * Spend the one injection this handoff gets. Idempotent convergence: an
   * already-consumed row keeps its first timestamp, so a retry after a
   * provider failure never re-arms the injection.
   */
  markTopicForkHandoffConsumed(topicId: string, consumedAt: string): void;
  /** Messages at or before `throughSeq`, for `omittedMessages`. */
  topicMessageCountThrough(conversationId: string, topicId: string, throughSeq: number): number;
  /** The newest `limit` messages at or before `throughSeq`, ascending. */
  listRecentMessages(input: {
    conversationId: string;
    topicId: string;
    throughSeq: number;
    limit: number;
  }): ConversationMessage[];
  /** Committed fork rows for the target Topic. Zero means no fork copy. */
  topicForkMessageCount(topicId: string): number;
  /** Every message row for the target Topic, forked or not. */
  topicMessageCount(conversationId: string, topicId: string): number;
  /** Largest `seq` stored for the Topic, or 0 when empty. */
  maxTopicSeq(conversationId: string, topicId: string): number;
  /** Largest `seq` attributed to a Run, or undefined when the Run owns none. */
  maxRunSeq(runId: string): number | undefined;
  deleteConversationRows(conversationId: string): void;
  close(): void;
}

export type TopicOperationKind = "clear" | "teardown";

export interface TopicOperationReceipt {
  contextGeneration: number;
}

export interface TopicTeardownRetirement {
  requestId: string;
  now: string;
}

export interface TopicClearRetirement {
  conversationId: string;
  topicId: string;
  requestId: string;
  releaseBindings: boolean;
  now: string;
}

/** Entire model-visible contract. Strict decoding rejects every other field. */
export interface GroupSendInput {
  to: string;
  task: string;
  expectedOutput?: string;
}

export interface AcceptPublicHandoffInput {
  senderMemberTurnId: string;
  sourceTurnId: string;
  dispatchId: string;
  owner: string;
  generation: number;
  invocationId: string;
  args: GroupSendInput;
  profileSnapshot: BotProfileSnapshot;
  now: string;
}

export interface PublicHandoffReceipt {
  reused: boolean;
  run: ConversationRun;
  memberTurn: MemberTurnRecord;
  message: ConversationMessage;
}

export interface AppendGroupSayInput {
  senderMemberTurnId: string;
  sourceTurnId: string;
  invocationId: string;
  text: string;
  now: string;
}

export interface GroupSayReceipt {
  reused: boolean;
  message: ConversationMessage;
  remaining: number;
}
