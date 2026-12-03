import type { PromptAttachmentRef, ThreadForkSourcePointDto } from "@ganglion/xacpx-relay-protocol";
import type { BotProfileSnapshot } from "../bots/bot-types";
import type { HandoffMode } from "../handoff/agent-handoff";
import type { SwitchTarget } from "../handoff/switch-intent";

export type ConversationKind = "bot" | "group";
export type ConversationLifecycle = "active" | "deleting";
export type ConversationTopicStatus = "active" | "archived" | "deleting";
export type ConversationMessageRole = "human" | "bot" | "system";

export type ConversationRunMode = "explicit" | "automatic";
/**
 * Durable collaboration shape of a Run. `single` is a Direct one-Bot Run,
 * `fanout` is a Group Run with Lead handoff/wake (`group_send`), and
 * `roundtable` is a pre-planned sequential Group discussion. Legacy rows read
 * as `fanout` (the SQLite default); new accepts always write the real shape.
 */
export type ConversationShape = "single" | "fanout" | "roundtable";
export type WorkspaceIsolationPolicy = "shared" | "shared-single-writer" | "worktree-per-member";
/**
 * Where a Group's members execute. Chosen once at Group creation and never
 * patched afterwards: member snapshots and sessions accepted under one mode
 * stay valid under it, so flipping the axis later would silently re-target
 * accepted work.
 *
 * - `shared`: the Topic owns the work target (`executionTarget.workspace`);
 *   every member of a Topic runs in that one directory.
 * - `per-member`: the Group has no work target at all. Each member runs in
 *   its own Bot workspace, exactly like a Direct session, and Group Topics
 *   carry no `executionTarget`.
 *
 * Absent means `shared` (pre-Group rows and every older writer).
 */
export type GroupWorkspaceMode = "shared" | "per-member";
/** Handoff task-text projection into public memory. Absent means `off`:
 *  fresh handoffs project nothing and only report handoff identity to the
 *  optional hook. `summary` writes one truncated task-text summary message
 *  (never the full sub-trace) projected for current members. Group-only. */
export type GroupHandoffMemory = "off" | "summary";
/** Effective workspace mode of a Group. Direct conversations have none. */
export function groupWorkspaceMode(conversation: Pick<ConversationRecord, "kind" | "workspaceMode">): GroupWorkspaceMode {
  return conversation.kind === "group" && conversation.workspaceMode === "per-member" ? "per-member" : "shared";
}

/**
 * Whether a Group's public messages are projected into member memory.
 *
 * - `on` (default): a public human message or Bot reply is recorded for every
 *   current member, and Direct prompts may see it as shared context.
 * - `off`: the Group's messages write no memory going forward and stored rows
 *   for it are not injected into Direct prompts. Nothing is deleted: the
 *   switch is a projection gate, so turning it back on restores visibility for
 *   rows written while it was on.
 *
 * This never changes what a Group turn itself sees (its own transcript), and
 * it never deletes rows. Absent means `on`, so every pre-setting Group keeps
 * the behavior it had.
 */
export type GroupPublicMemoryProjection = "on" | "off";

/** Effective projection switch of a Group. Direct conversations have none and
 *  read as `on`; only an explicit stored `off` turns projection off. */
export function groupPublicMemoryProjection(
  conversation: Pick<ConversationRecord, "kind" | "publicMemoryProjection">,
): GroupPublicMemoryProjection {
  return conversation.kind === "group" && conversation.publicMemoryProjection === "off" ? "off" : "on";
}

/** Membership a public Group Topic projects its messages to, or `undefined`
 *  when the Topic is not a public Group Topic (Direct, peer, or a Topic that
 *  belongs to another Conversation).
 *
 *  A projection-off Group returns an EMPTY membership rather than `undefined`:
 *  the Topic is still a public Group Topic for every other read (it just
 *  writes no memory), so callers that ask "is this a public Group Topic?"
 *  keep their answer. */
export function publicMemoryMembersFor(
  conversation: Pick<ConversationRecord, "id" | "kind" | "botIds" | "publicMemoryProjection"> | undefined,
  topic: Pick<ConversationTopic, "conversationId" | "peerScope"> | undefined,
): readonly string[] | undefined {
  if (conversation?.kind !== "group") return undefined;
  if (!topic || topic.conversationId !== conversation.id || topic.peerScope) return undefined;
  return groupPublicMemoryProjection(conversation) === "off" ? [] : conversation.botIds;
}

/**
 * What a plain (un-targeted) Group message does.
 * - `lead`: the Run goes to the Group's Lead, exactly as every Group did
 *   before the setting existed.
 * - `automatic`: the Run is accepted with zero member turns and the
 *   capability-restricted Router decides each step.
 *
 * `@member`, `@everyone`, discuss and slash-command sends carry an explicit
 * target and never consult this value.
 */
export type GroupDefaultRouting = "lead" | "automatic";

/**
 * Effective default send behavior of a Group. An explicit stored value always
 * wins, including `automatic` on an instance whose Router is currently off:
 * that choice is the user's, so the accept path refuses loudly with
 * `automatic_unsupported` instead of quietly rerouting to the Lead.
 *
 * When the setting is absent (every Group created before it existed) the
 * migration derives the old behavior from durable evidence: a Group that has
 * an automatic Run keeps automatic, but only while the Router can actually
 * route — otherwise it stays `lead`, so no old Group starts refusing plain
 * sends it used to deliver. Everything else stays `lead`, which is exactly
 * what an absent target resolved to before.
 */
export function resolveGroupDefaultRouting(
  conversation: Pick<ConversationRecord, "kind" | "defaultRouting">,
  evidence: { routerAvailable: boolean; hasAutomaticRuns: boolean },
): GroupDefaultRouting {
  if (conversation.kind !== "group") return "lead";
  if (conversation.defaultRouting) return conversation.defaultRouting;
  return evidence.hasAutomaticRuns && evidence.routerAvailable ? "automatic" : "lead";
}
/** PR7 structured explicit Group target. IDs are authority; display names
 *  never route. `automatic` is a durable-mode reservation (PR8) rejected by
 *  the PR7 explicit accept path. */
export type ConversationTarget =
  | { mode: "members"; botIds: string[] }
  | { mode: "everyone" };

export interface ExecutionTarget {
  workspace: string;
  cwd?: string;
  isolation: WorkspaceIsolationPolicy;
}
export type ConversationRunState =
  | "queued"
  | "running"
  | "waiting-human"
  /**
   * Durable human pause. A paused Run keeps its Topic and its queued work but
   * claims nothing: only an authorized resume makes it runnable again. It is
   * non-terminal — never sealed, never replayed.
   */
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "indeterminate";

/**
 * PR8 automatic Run routing substate (design §12 / plan §11.4). Durable and
 * per-Run, covering only `mode="automatic"` Runs; explicit Runs always read
 * `idle` because they never route.
 *
 * `queued`        durable accepted, awaiting the first route
 * `routing`       a routing decision is being computed (lease-style: the
 *                 durable marker proves intent; a crash mid-route simply
 *                 re-routes, because deciding has no side effects)
 * `dispatching`   the Router committed work: durable MemberTurns exist and
 *                 own the Run until they terminal
 *
 * Restart rule: any non-terminal routing state re-derives from durable
 * evidence (no in-flight memory). `dispatching` waits for MemberTurns;
 * `routing`/`queued` recomputes the decision. Termination only moves
 * `routing` to `done` alongside a terminal Run state — it never reopens it.
 */
export type ConversationRoutingState = "queued" | "routing" | "dispatching" | "done";

/** Durable MemberTurn provenance: WHO caused this turn. Distinct from the
 *  permission-interaction origin (human vs orchestration), which is derived
 *  per-dispatch from authorityEpoch + human ingress. Fresh orchestration work
 *  (Router-selected, handoff, followup) is NEVER "recovery": recovery means a
 *  prior claim existed and is being redriven after failure/expiry. */
export type MemberTurnOrigin = "human-explicit" | "router" | "handoff" | "followup" | "retry" | "recovery" | "roundtable";

export type MemberTurnState =
  | "queued"
  | "dispatched"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "indeterminate";

export type PendingDispatchState = "pending" | "claimed" | "completed";

/** Execution effect frozen at accept. Only the server-owned restricted runtime
 *  can prove read-only; omitted policy is unproven. Identity/text never prove it. */
export type MemberTurnEffect = "unknown" | "read-only" | "mutating";

/** How a roundtable MemberTurn ended: a real public message or an explicit
 *  `(pass)` abstention. Only roundtable turns carry this. */
export type MemberTurnSpeechOutcome = "message" | "pass";
/** Server-owned enforced capability proof, rechecked before execution.
 *  Absence means unproven. Never supplied by a model or public client. */
export type MemberTurnEffectProvenance = "declared-enforced";

export interface ConversationRecord {
  id: string;
  kind: ConversationKind;
  title: string;
  description?: string;
  botIds: string[];
  leadBotId?: string;
  /** Group execution mode, fixed at creation. Absent means `shared`; never
   *  present on Direct conversations. */
  workspaceMode?: GroupWorkspaceMode;
  /** Handoff task-text projection into public memory. Absent means `off`;
   *  only ever set on Group conversations. */
  handoffMemory?: GroupHandoffMemory;
  /** Public-memory projection switch stored by the operator. Absent means
   *  `on` (every pre-setting Group keeps projecting); never present on Direct
   *  records. */
  publicMemoryProjection?: GroupPublicMemoryProjection;
  /** Default send behavior stored by the operator. Absent means "not chosen":
   *  reads resolve through `resolveGroupDefaultRouting` so pre-setting Groups
   *  keep the behavior durable rows prove. Never present on Direct records. */
  defaultRouting?: GroupDefaultRouting;
  lifecycle?: ConversationLifecycle;
  createdAt: string;
  updatedAt: string;
}

/** Where `forkGroupTopic` cuts the source Topic: one shape on both ends. */
export type ThreadForkSourcePoint = ThreadForkSourcePointDto;
/** How the target Topic receives its history. `snapshot` copies message rows
 *  (Group); `handoff` injects one bounded prompt block (Direct). */
export type TopicForkMode = "snapshot" | "handoff";

/** Provenance of a Topic created by a fork. `copiedMessages` counts rows under
 *  `snapshot` and rendered messages under `handoff`; `omittedMessages` counts
 *  the in-boundary messages a budget or window dropped in both modes. */
export interface ConversationTopicFork {
  requestId: string;
  sourceConversationId: string;
  sourceTopicId: string;
  /** Source title at fork time, so the banner survives a source delete. */
  sourceTitle: string;
  /** Absent on pre-Direct rows, which read as `snapshot`. */
  mode?: TopicForkMode;
  /** Absent for a pure-snapshot boundary (a fork with no settled Run). */
  sourceRunId?: string;
  /** Set by a message-boundary fork; never present with `sourceRunId`. */
  sourceMessageId?: string;
  throughSeq: number;
  /** Root of the fork chain; the source id when the source is not a fork. */
  rootTopicId: string;
  copiedMessages: number;
  omittedMessages: number;
  createdAt: string;
}

/** Rendered Direct handoff text, stored beside the Topic rather than in it so
 *  `StateStore.save` never carries up to 12 KB of prompt text on every write.
 *  The row is the injected block verbatim and dies with its Topic. */
export interface TopicForkHandoff {
  topicId: string;
  conversationId: string;
  text: string;
  throughSeq: number;
  messageCount: number;
  omittedMessages: number;
  createdAt: string;
  /** When the first non-command turn injected this text. Absent means the
   *  handoff is still owed to the target Topic's next real prompt. */
  consumedAt?: string;
}

/** Bot-origin private peer Topic scope. Missing sourceKind reads as bot. */
export interface ConversationBotPeerScope {
  sourceKind?: "bot";
  sourceConversationId: string;
  sourceTopicId: string;
  sourceBotId?: string;
}

/** Session-origin private peer Topic scope (human session → Bot). */
export interface ConversationSessionPeerScope {
  sourceKind: "session";
  sourceSessionAlias: string;
  sourceChatKey: string;
}

export type ConversationPeerScope = ConversationBotPeerScope | ConversationSessionPeerScope;

export interface ConversationTopic {
  id: string;
  conversationId: string;
  title: string;
  status: ConversationTopicStatus;
  createdAt: string;
  updatedAt: string;
  /**
   * Context generation. Absent means 1. Clearing the default topic bumps it
   * and keeps the same id. Bindings from an older generation are not reused.
   */
  contextGeneration?: number;
  /**
   * Last lifecycle mutation time for the default topic. Absent means the
   * public clock is still the owning Bot's createdAt.
   */
  managedAt?: string;
  /** Creation-time physical admission cap; absent preserves legacy scheduling. */
  maxConcurrentMemberTurns?: number;
  /** Core-private peer scope. Never accessible through public Topic APIs.
   *  Bot shape (legacy rows omit sourceKind) names the source Bot Topic;
   *  session shape names the originating human session. */
  peerScope?: ConversationPeerScope;
  /** Effective work target for this Topic. Absent on pre-Group rows: readers
   *  must treat absence as unknown, never as a default policy. Writers always
   *  persist it on Group Topics; direct Topics resolve execution from the
   *  owning Bot profile instead. */
  executionTarget?: ExecutionTarget;
  /** Present only on a Topic created by a fork. */
  forkedFrom?: ConversationTopicFork;
}

export interface ConversationAgentSwitchMetadata {
  switchId: string;
  fromTarget: SwitchTarget;
  toTarget: SwitchTarget;
  handoffMode: HandoffMode;
  clearEpoch: number;
  resumeUsed: boolean;
}

export interface ConversationMessage {
  inputMetadata?: import("./direct-input-metadata").DirectInputMetadata;
  id: string;
  conversationId: string;
  topicId: string;
  seq: number;
  role: ConversationMessageRole;
  senderBotId?: string;
  recipients?: string[];
  content: string;
  /**
   * Executable upload refs for a human request (daemon filePath + preview).
   * Persisted atomically with accept; execution re-derives from this row.
   * Display projections strip filePath and expose only AttachmentMetadata.
   */
  media?: PromptAttachmentRef[];
  /** Public structured assignment; never a private message or a model identity. */
  handoff?: PublicHandoffEnvelope;
  groupSay?: GroupSayMarker;
  replyTo?: string;
  runId?: string;
  /** Durable physical execution that produced this message (design §5.4).
   *  Written at every bot/handoff insert point; absent on human requests and
   *  legacy rows the backfill could not attribute. */
  memberTurnId?: string;
  createdAt: string;
  sourceTurn?: {
    sessionAlias: string;
    turnId?: string;
  };
  /** Source message this row was copied from, when the Topic is a fork. */
  forkedFromMessageId?: string;
  /** Bot → session delivery receipt: which session this message was dispatched to.
   *  Present only on the system receipt written when a Bot message fans out to
   *  a human session; never on human or peer-admission rows. */
  dispatchedSession?: {
    sessionAlias: string;
    displayName?: string;
    agent: string;
    workspace: string;
    taskPreview?: string;
  };
  /** Direct peer message projection: one sent/received peer message rendered
   *  on a public Direct timeline. Present only on the role:"system" notice
   *  written when a Bot sends to (or receives from) a peer; the private peer
   *  Topic that executed the delivery stays hidden and is never injected into
   *  human history. Never carries hidden runtime aliases. */
  peerReceipt?: DirectPeerReceipt;
  /** Durable agent/model switch boundary. Identity is immutable; resume and
   *  handoff mode are finalized when the rebuild outcome is known. Timeline
   *  projection renders this as a system separator and never as Bot speech.
   *  Full handoff text lives in `topic_agent_switches`, not in this public row. */
  agentSwitch?: ConversationAgentSwitchMetadata;
}

/** One Direct peer message projected onto a public Direct timeline. */
export interface DirectPeerReceipt {
  messageId: string;
  direction: "sent" | "received";
  peer: {
    handle: string;
    displayName: string;
    agent: string;
    workspace?: string;
  };
  content: string;
  /** ISO timestamp of the projection; the card renders from this. */
  createdAt: string;
  replyTo?: string;
  /** Target Bot for a bot→bot send, or the source Bot for a received notice. */
  peerBotId?: string;
  /** Target session alias (display form) for a bot→session send. */
  peerSessionAlias?: string;
  /** Durable physical execution that sent this message, when sent from a Run. */
  runId?: string;
  memberTurnId?: string;
}

export interface PublicHandoffEnvelope {
  senderMemberTurnId: string;
  to: string;
  assignmentId: string;
  memberTurnId: string;
  task: string;
  expectedOutput?: string;
}

export interface GroupSayMarker {
  memberTurnId: string;
  invocationId: string;
}

export interface ConversationRun {
  id: string;
  conversationId: string;
  topicId: string;
  requestMessageId: string;
  requestId: string;
  mode: ConversationRunMode;
  state: ConversationRunState;
  completionReason?: string;
  /** Collaboration shape. Required on every Run read: legacy rows map to
   *  `fanout` through the SQLite column default. */
  shape: ConversationShape;
  /** Planned round count. Roundtable only (1–3). */
  rounds?: number;
  /** Opening speaker snapshot. Roundtable only. */
  leadBotId?: string;
  /** Durable Router question, projected only for automatic waiting-human Runs. */
  waitingQuestion?: string;
  generation: number;
  /**
   * PR8 automatic-Run routing substate. Automatic Runs only; explicit Runs
   * always read absent and never route. Durable so restart behavior is derived
   * from rows alone (see ConversationRoutingState).
   */
  routingState?: ConversationRoutingState;
  /** Store-owned CAS token for automatic routing, independent of dispatch generation. */
  routingGeneration?: number;
  /** Human-readable rationale of the latest routing decision (who was
   *  dispatched to and why, or the fallback cause). Automatic Runs only;
   *  durable so the UI shows the same reason after reconnect/restart. */
  routingReason?: string;
  /** Currently executing batch. Absent (direct legacy) means batch 1. */
  activeBatch?: number;
  maxMemberTurns: number;
  consumedMemberTurns: number;
  /** Member Bot ids that failed in the current batch (aggregate progress). */
  failedBotIds: string[];
  /** Member Bot ids unavailable for the current batch (aggregate progress). */
  unavailableBotIds: string[];
  /** Durable Run-local quarantine, independent of current-batch aggregates. */
  quarantinedBotIds?: string[];
  profileRevision: number;
  profileSnapshot: BotProfileSnapshot;
  createdAt: string;
  startedAt?: string;
  /**
   * Durable pause intent. Set while physical attempts from the running Run are
   * still settling (design §7 drain): the Run stays `running`, but no new work
   * is claimed. The Run becomes `paused` once every started attempt settled.
   */
  pauseRequestedAt?: string;
  pauseReason?: string;
  /** Set when the Run actually entered `paused`; absent during drain. */
  pausedAt?: string;
  /** CAS token for control mutations (pause/resume). Bumped once per applied
   *  control request, never by drain settlement. */
  controlRevision: number;
  /** Durable progress counter for stale-async fences (claim/settle). */
  progressRevision: number;
  /** V2 §6.3 work-window renewal counter. Every granted renewal increments it
   *  and writes exactly one `run_budget_decisions` audit row for that epoch. */
  budgetEpoch: number;
  finishedAt?: string;
  /**
   * A human explicitly gave up on this Run's unknown outcome. Only ever set on
   * an `indeterminate` (sealed) Run, and it never rewrites the evidence: the
   * state stays `indeterminate` because the side effects are still unknown.
   * Gates that must not resurrect unknown work (topic teardown) stop treating
   * it as blocking, because the operator has accepted the loss.
   */
  abandonedAt?: string;
}

export interface MemberTurnRecord {
  id: string;
  runId: string;
  conversationId: string;
  topicId: string;
  botId: string;
  sessionAlias?: string;
  logicalSessionId?: string;
  sourceTurnId?: string;
  queueItemId?: string;
  batch: number;
  /** Durable accept order within the batch (0-based). Replaces created_at/id
   *  tiebreaks so reopen/replay ordering is stable and dispatches align. */
  memberIndex: number;
  attempt: number;
  origin: MemberTurnOrigin;
  state: MemberTurnState;
  triggerMessageIds: string[];
  /** Accepted execution snapshot for THIS member. Absent on pre-multi-member
   *  rows: readers fall back to the Run's profileSnapshot for migration
   *  compatibility (direct single-member accepts). */
  profileSnapshot?: BotProfileSnapshot;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Group assignment identity. Absent on direct (single-member) turns. */
  assignmentId?: string;
  /** Concrete work instruction for this assignment. */
  task?: string;
  /** Expected output description for this assignment. */
  expectedOutput?: string;
  /** Assignment ids this turn depends on (Router dependsOn). */
  dependsOn?: string[];
  /** Machine-readable terminal failure reason (failed only). Durable audit
   *  evidence: preserved per-member so a sibling's unknown/cancel can never
   *  erase which member failed and why. */
  failureReason?: string;
  /** User cancellation intent scoped to this member, never its siblings. */
  cancellationReason?: "human-cancelled";
  /** Set exactly on the single wake turn the runtime creates for a leader
   *  member turn whose own public handoffs have all settled. It names the
   *  leader turn whose assignments this wake summarizes. Absent on every
   *  other turn — including ordinary orchestration-accepted members, whose
   *  `followup` origin does NOT identify a handoff wake. */
  followupSenderMemberTurnId?: string;
  /** Durable causal edge for a public handoff child: the sender's physical
   *  execution identity when it dispatched this assignment. The logical work
   *  parent is derived from it; it is never model- or client-supplied. */
  handoffSourceTurnId?: string;
  /** Declared side-effect capability for scheduling. Persisted at durable
   *  accept from AcceptMemberInput.effect; absent (pre-effect rows) reads as
   *  `unknown`. PR7 always persists `unknown`: no read-only capability is
   *  enforceably proven yet, so the scheduler serializes under
   *  shared-single-writer. */
  effect?: MemberTurnEffect;
  /** How `effect` was established. Present exactly when `effect` was
   *  explicitly declared; absent means unproven (`unknown`). */
  effectProvenance?: MemberTurnEffectProvenance;
  /**
   * PR8 structured blocked-step evidence for an automatic MemberTurn that
   * cannot proceed because the next step needs human-origin authority
   * (design §16 "[Start this step myself]"). Durable so the UX survives
   * reconnect/restart. Never an authority upgrade: the turn keeps its
   * orchestration origin and the human creates a NEW explicit request.
   * Absent means the turn is not permission-blocked. */
  blockedReason?: "human-authority-required" | "human-authority-unknown";
  /** Roundtable position: 1-based round, 0-based speaker within the round.
   *  Absent on every other shape. */
  roundIndex?: number;
  speakerIndex?: number;
  /** Terminal speech outcome. Roundtable only: `pass` is an explicit
   *  abstention that writes no public message. */
  speechOutcome?: MemberTurnSpeechOutcome;
}

/** Server-derived authenticated human ingress. Clients cannot mint this. */
export interface HumanIngressContext {
  chatKey: string;
  senderId: string;
  accountId?: string;
  senderName?: string;
  isOwner?: boolean;
  /**
   * The channel's own report of route privacy.
   *
   * REQUIRED by the M1 renderer contract: only `"direct"` may render a form, and
   * `undefined` is treated as unproven rather than direct. Absent here means a
   * destination that never reported one, which a privacy-preserving renderer must
   * refuse. The relay web ingress stamps `"direct"` because a conversation pane is
   * an authenticated single-human view.
   */
  chatType?: "direct" | "group";
}

export interface PendingDispatch {
  id: string;
  runId: string;
  memberTurnId: string;
  generation: number;
  state: PendingDispatchState;
  owner?: string;
  leaseExpiresAt?: string;
  /** Live dispatcher epoch that accepted this work. Matching claim keeps human
   *  permission authority; mismatch or revoked epoch is recovery/orchestration. */
  authorityEpoch?: string;
  /** Trusted permission return route bound to authorityEpoch. Discarded on recovery. */
  humanIngress?: HumanIngressContext;
  createdAt: string;
  claimedAt?: string;
  completedAt?: string;
}

export const ACTIVE_RUN_STATES: readonly ConversationRunState[] = ["running", "waiting-human"];
export const TERMINAL_RUN_STATES: readonly ConversationRunState[] = [
  "completed",
  "failed",
  "cancelled",
  "indeterminate",
];
/** Copy cap for a Topic fork snapshot. Matches `PUBLIC_TRANSCRIPT_MESSAGES`:
 *  a first Group prompt never renders more than this, so copying further
 *  history would cost storage without reaching the model. */
export const MAX_FORK_MESSAGES = 500;
export const TERMINAL_MEMBER_STATES: readonly MemberTurnState[] = [
  "completed",
  "failed",
  "cancelled",
  "indeterminate",
];
