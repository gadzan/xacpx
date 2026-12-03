import { defineStore } from "pinia";
import { computed, ref, toRaw } from "vue";
import {
  MSG,
  isErrorPayload,
  isRunsTraceGetResult,
  isBotAvatarConfig,
  type AgentMention,
  type PromptAttachmentRef,
  type ConversationCompletions,
  type BotDetailDto,
  type BotRemovalPreviewDto,
  type BotSummaryDto,
  type LifecycleOperationDto,
  type ConversationDetailDto,
  type ConversationHistoryResponseDto,
  type ConversationMessageDto,
  type ConversationPromptResponseDto,
  type ControlEventDto,
  type ConversationRunDetailDto,
  type ConversationRunDto,
  type ConversationRunStateDto,
  type ConversationSummaryDto,
  type InteractionFieldDto,
  type InteractionKindDto,
  type InteractionRequestDto,
  type InteractionValueDto,
  type LiveTurnSnapshotDto,
  type MemberTurnSummaryDto,
  type ConversationRunTraceDto,
  type ConversationRunTraceEventDto,
  type PlanEntryDto,
  type PendingTopicSwitchDto,
  type SwitchTargetDto,
  type TopicsSwitchCancelResult,
  type TopicsSwitchSetResult,
  type ToolStepDto,
  type TopicImpactDto,
  type TopicSummaryDto,
  type TurnPartDto,
  type WebServerEvent,
  type BotAvatarConfig,
  sameBotAvatar,
} from "@ganglion/xacpx-relay-protocol";
import { api } from "../api/client";
import { useConversationCommandsStore } from "./conversation-commands";
import { useDirectComposerStore } from "./direct-composer";
import { pushToast } from "../lib/use-toasts";
import { isActiveRunState, probeExecutingTopics, sortTopicsNewestFirst } from "../lib/topic-order";
import { mergeEffectiveTarget, normalizeExecutionInstanceId, sameExecutionTarget, type EffectiveExecutionTarget } from "../lib/execution-target";

export interface DirectCancelScope {
  kind: "direct";
  instanceId: string;
  conversationId: string;
  topicId: string;
  botId: string;
}

/** Wire shape of `control.direct.topics.fork`: the Group fork payload's shape
 *  under the Direct RPC's own name. */
export interface DirectTopicForkInput {
  conversationId: string;
  sourceTopicId: string;
  /** Minted when the dialog opens and reused on every retry. */
  targetTopicId: string;
  requestId: string;
  sourcePoint?: { type: "latest_stable" } | { type: "run"; runId: string } | { type: "message"; messageId: string };
  title?: string;
}

export type CancelOutcome =
  | { status: "cancelled"; scope: DirectCancelScope; runId: string; run: ConversationRunDetailDto }
  | { status: "terminal"; scope: DirectCancelScope; runId: string; run: ConversationRunDetailDto }
  | { status: "blocked"; scope: DirectCancelScope | null; runId: string | null; reason: "no-active-run" | "ownership" | "topic-not-ready" }
  | { status: "pending"; scope: DirectCancelScope; runId: string }
  | { status: "stale"; scope: DirectCancelScope; runId: string }
  | { status: "unconfirmed"; scope: DirectCancelScope; runId: string };

function cancelScopeOf(
  instanceId: string | null,
  conversationId: string | null,
  topicId: string | null,
  botId: string | null,
): DirectCancelScope | null {
  if (!instanceId || !conversationId || !topicId || !botId) return null;
  return { kind: "direct", instanceId, conversationId, topicId, botId };
}

function classifyCancelResult(scope: DirectCancelScope, runId: string, run: ConversationRunDetailDto): CancelOutcome {
  if (run.state === "cancelled") return { status: "cancelled", scope, runId, run };
  if (isTerminalRunState(run.state)) return { status: "terminal", scope, runId, run };
  return { status: "unconfirmed", scope, runId };
}

 export type DirectBotRunState = ConversationRunStateDto;

export interface DirectBotLiveTurn {
  parts: TurnPartDto[];
  status: "working" | "streaming";
  startedAt: number;
  /** Durable Run that owns this projection. Peer events can arrive before
   *  authoritative Run discovery, so the live buffer must not be confused with
   *  the previously completed Run still occupying `activeRun`. */
  runId?: string;
  /** Member attribution for the buffered projection. A new member/attempt
   *  supersedes the previous buffer for the same Run instead of appending. */
  memberTurnId?: string;
  attempt?: number;
  /** Monotonic counter bumped on every in-place stream mutation (text /
   *  reasoning append, tool upsert). parts.length misses those (appendText
   *  does last.text += chunk; upsertTool replaces one row), so the transcript
   *  follower watches this revision instead of inferring growth. */
  revision: number;
}
export type DirectBotErrorCode =
  | "connectorOutdated"
  | "discoveryFailed"
  | "ownershipUnconfirmed"
  | "ownershipChecking"
  | "topicRecovering"
  | "botDisabled"
  | "cancelUnknown"
  | "instanceOffline";
export type DirectBotPromptErrorCode = "topicRecovering" | "botDisabled" | "connectorOutdated";
export type DirectBotCancelErrorCode = "ownershipUnconfirmed" | "ownershipChecking" | "cancelUnknown";
export type DirectBotHistoryErrorCode = "discoveryFailed";
export type DirectBotGeneralErrorCode = "instanceOffline";

/**
 * An open interaction awaiting this browser's answer.
 *
 * `request` is the whole hub-validated payload, so the renderer never has to
 * reassemble a form from fields plus separate product ids. `answers` holds what
 * the user has entered; it starts EMPTY rather than seeded from
 * `defaultValue`, because a default the user never looked at must not be
 * submittable — the ACP contract requires the user be able to review and modify
 * before sending.
 */
export interface PendingInteractionState {
  /** Instance this interaction was opened against; empty while unresolved. */
  instanceId: string;
  /**
   * The turn's session alias, for a SESSION-scoped interaction.
   *
   * Empty for a Direct Conversation form, which is placed by
   * `request.conversation` instead, and empty for a hub that did not send one.
   * The Sessions ChatPane keys on it; the Direct Bot pane never reads it.
   */
  sessionAlias: string;
  request: InteractionRequestDto;
  /** The kind, kept alongside so a component does not re-derive it. */
  kind: InteractionKindDto;
  answers: Record<string, InteractionValueDto>;
  /**
   * Set once the browser received the outcome, so the UI shows what happened
   * instead of leaving a dead form. Cleared by the caller after the notice.
   *
   * `gone` is the outcome that asserts NOTHING about who closed the window or
   * why. It exists because the authoritative open-set snapshot can only prove
   * "this request is no longer open" — it cannot distinguish accepted / declined /
   * / cancelled / expired / withdrawn, and picking one of those from an absence
   * is exactly the "client invents terminal semantics from missing information"
   * failure this store spent several rounds removing. Use it when the only
   * evidence is absence, and reserve the named outcomes for a hub close event
   * that names one.
   */
  outcome: "accepted" | "declined" | "cancelled" | "withdrawn" | "gone" | null;
  submitting: boolean;
  /** Last submit failure, surfaced as a bounded code rather than message text. */
  errorCode: DirectBotInteractionErrorCode | null;
}

export type DirectBotInteractionErrorCode =
  | "connectorOutdated"
  | "instanceOffline"
  | "interactionGone"
  | "submitFailed"
  | "runNotActive";

/**
 * Whether an accept can be sent.
 *
 * A required field must carry an answer; an optional field may be absent. The
 * condition is per-field and explicitly `true` for absent optionals — writing it
 * as `required || answered !== undefined` reads the same but is wrong, because
 * an unanswered optional then evaluates `false` and blocks the whole submit.
 */
function isInteractionAnswerable(state: PendingInteractionState): boolean {
  const fields = state.request.elicitation?.fields ?? [];
  return fields.every((field) => (field.required ? hasAnswer(state.answers, field.key) : true));
}

/**
 * Whether an answer was recorded, by OWN property.
 *
 * `key in answers` and `answers[key] !== undefined` are both wrong here: a
 * required field named `constructor`, `toString` or `valueOf` reads a value that
 * `Object.prototype` always provides, so a form the user never filled looks
 * answered and Submit is allowed. Answers are ordinary objects, so an inherited
 * value is indistinguishable from a real one unless the lookup is an own-property
 * check.
 */
function hasAnswer(answers: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(answers, key) && answers[key] !== undefined;
}

/** A fresh answer map with no prototype, so no key can read an inherited value. */
function emptyAnswers(): Record<string, InteractionValueDto> {
  return Object.create(null) as Record<string, InteractionValueDto>;
}

/**
 * The answer payload for an accept.
 *
 * `null` when nothing was answered at all (an all-optional form the user
 * submitted empty), which ACP treats as a distinct statement from "the channel
 * submitted nothing" (`undefined`). An empty object would be a third, meaningless
 * thing.
 */
function collectInteractionAnswers(
  state: PendingInteractionState,
): Record<string, InteractionValueDto> | null {
  // Null-prototype, for the same reason core and the other renderers use one: a
  // field key of `__proto__` would otherwise assign through the prototype chain
  // and never become a data property, so the answer would be silently dropped.
  const content: Record<string, InteractionValueDto> = Object.create(null);
  for (const key of Object.keys(state.answers)) {
    if (!hasAnswer(state.answers, key)) continue;
    content[key] = state.answers[key] as InteractionValueDto;
  }
  return Object.keys(content).length === 0 ? null : content;
}

/** Fields that still need an answer, for the renderer's progress line. */
function missingInteractionFields(state: PendingInteractionState): InteractionFieldDto[] {
  const fields = state.request.elicitation?.fields ?? [];
  return fields.filter((field) => field.required && !hasAnswer(state.answers, field.key));
}

class DirectBotRpcError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message || code);
    this.name = "DirectBotRpcError";
    this.code = code;
  }
}
function unwrapRpc<T>(result: T | { error: { code: string; message: string } }): T {
  if (isErrorPayload(result)) {
    if (result.error.code === "unknown-type") {
      throw new DirectBotRpcError(result.error.code, "connectorOutdated");
    }
    throw new DirectBotRpcError(result.error.code, result.error.message || result.error.code);
  }
  return result;
}

function requireSupportedAvatar(bot: BotSummaryDto): void {
  if (bot.avatar !== undefined && !isBotAvatarConfig(bot.avatar)) {
    throw new DirectBotRpcError("avatar_version_unsupported", "connectorOutdated");
  }
}

function appendText(parts: TurnPartDto[], chunk: string): void {
  const last = parts[parts.length - 1];
  if (last?.type === "text") last.text += chunk;
  else parts.push({ type: "text", text: chunk });
}

function appendReasoning(parts: TurnPartDto[], chunk: string): void {
  const last = parts[parts.length - 1];
  if (last?.type === "reasoning") {
    last.text += chunk;
    return;
  }
  if (!chunk.trim()) return;
  parts.push({ type: "reasoning", text: chunk });
}

function upsertTool(parts: TurnPartDto[], step: ToolStepDto): void {
  const i = parts.findIndex((p) => p.type === "tool" && p.step.toolCallId === step.toolCallId);
  if (i >= 0) parts[i] = { type: "tool", step };
  else parts.push({ type: "tool", step });
}

function mintRequestId(): string {
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}
const RUN_STATE_PRECEDENCE: Record<ConversationRunStateDto, number> = {
  queued: 1,
  "waiting-human": 2,
  running: 2,
  paused: 2,
  completed: 3,
  failed: 3,
  cancelled: 3,
  indeterminate: 3,
};

function isTerminalRunState(state: ConversationRunStateDto | undefined): boolean {
  return state === "completed" || state === "failed" || state === "cancelled" || state === "indeterminate";
}

/**
 * The account's owned instances, as `/api/instances` reports them.
 *
 * The authoritative owned-instance set, and the only negative evidence available
 * for a whole instance rather than a single request. `DELETE /api/instances/:id`
 * removes an instance from this set, which is what makes a reconnect able to notice
 * that an interaction it still holds can no longer be answered under this account.
 *
 * Resolves with the rows precisely as the server sent them — no filtering, no
 * caching, no "known instances" merge — because the caller is deciding whether
 * something no longer EXISTS, and a locally remembered instance is exactly the
 * stale belief that decision must not consult. Rejects on a non-2xx or a
 * network failure, which the caller must treat as "no evidence" rather than
 * "owns nothing": a failed list says nothing about which instances were deleted.
 */
async function listOwnedInstances(): Promise<Array<{ id: string }>> {
  const { instances: rows } = await api.get<{ instances: Array<{ id: string }> }>("/api/instances");
  return Array.isArray(rows) ? rows : [];
}

function shouldUpdateRunState(current: ConversationRunStateDto | undefined, incoming: ConversationRunStateDto): boolean {
  if (!current) return true;
  if (isTerminalRunState(current)) return false;
  // Pause is a user intent: entering it is forward, and leaving it requires a
  // real resume snapshot (the server emits queued/running after resume).
  if (incoming === "paused") return true;
  if (current === "paused") return true;
  return RUN_STATE_PRECEDENCE[incoming] >= RUN_STATE_PRECEDENCE[current];
}

function mergeRun(current: ConversationRunDto | null, incoming: ConversationRunDto): ConversationRunDto {
  if (!current || current.id !== incoming.id) {
    return incoming;
  }
  if (!shouldUpdateRunState(current.state, incoming.state)) {
    return {
      ...incoming,
      state: current.state,
      completionReason: current.completionReason ?? incoming.completionReason,
      startedAt: current.startedAt ?? incoming.startedAt,
      finishedAt: current.finishedAt ?? incoming.finishedAt,
    };
  }
  return incoming;
}

const MEMBER_TURN_STATE_PRECEDENCE: Record<MemberTurnSummaryDto["state"], number> = {
  queued: 1,
  dispatched: 1,
  running: 2,
  completed: 3,
  failed: 3,
  cancelled: 3,
  indeterminate: 3,
};

function shouldUpdateMemberTurnState(current: MemberTurnSummaryDto["state"] | undefined, incoming: MemberTurnSummaryDto["state"]): boolean {
  if (!current) return true;
  const isCurrentTerminal = current === "completed" || current === "failed" || current === "cancelled" || current === "indeterminate";
  if (isCurrentTerminal) return false;
  return MEMBER_TURN_STATE_PRECEDENCE[incoming] >= MEMBER_TURN_STATE_PRECEDENCE[current];
}

function mergeMemberTurn(current: MemberTurnSummaryDto | null, incoming: MemberTurnSummaryDto): MemberTurnSummaryDto {
  if (!current || current.id !== incoming.id) {
    return incoming;
  }
  if (!shouldUpdateMemberTurnState(current.state, incoming.state)) {
    return {
      ...incoming,
      state: current.state,
      startedAt: current.startedAt ?? incoming.startedAt,
      finishedAt: current.finishedAt ?? incoming.finishedAt,
    };
  }
  return incoming;
}


const PERSISTED_BOT_SELECTION_KEY = "xrelay.selectedBot";

export interface PersistedBotSelection {
  instanceId: string;
  botId: string;
}

export function loadPersistedBotSelection(): PersistedBotSelection | null {
  try {
    const raw = localStorage.getItem(PERSISTED_BOT_SELECTION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.instanceId === "string" && typeof parsed.botId === "string") {
      return { instanceId: parsed.instanceId, botId: parsed.botId };
    }
  } catch {
    // Ignore storage parse issues
  }
  return null;
}

function persistBotSelection(instanceId: string | null, botId: string | null): void {
  try {
    if (instanceId && botId) {
      localStorage.setItem(PERSISTED_BOT_SELECTION_KEY, JSON.stringify({ instanceId, botId }));
    } else {
      localStorage.removeItem(PERSISTED_BOT_SELECTION_KEY);
    }
  } catch {
    // Ignore storage issues
  }
}

export interface BotPaneState {
  topicId: string | null;
  /** Resolved Direct Conversation id for this bot (null until ensureBotPaneScope runs). */
  conversationId: string | null;
  inputDraft?: string;
  pending?: boolean;
}

export function botPaneKeyFor(instanceId: string, botId: string): string {
  return `${instanceId}::${botId}`;
}

/** Explicit per-topic scope for background split columns (never the selection). */
export interface BotTopicScope {
  instanceId: string;
  botId: string;
  conversationId: string;
  topicId: string;
}

export function botTopicKeyFor(instanceId: string, conversationId: string, topicId: string): string {
  return `${instanceId}::${conversationId}::${topicId}`;
}

export const useDirectBotsStore = defineStore("directBots", () => {
  let currentSelectionGeneration = 0;
  let recoveryGeneration = 0;
  let historyRequestSequence = 0;
  // Durable-owner discovery generation: minted per loadHistory call so a
  // superseded load cannot let its slow recovery overwrite a newer owner.
  // Transcript page freshness uses historyRequestSequence above; discovery
  // uses this counter so the two fences never conflate.
  let discoverySequence = 0;
  let transcriptRevision = 0;
  function touchTranscript(): void {
    transcriptRevision += 1;
  }
  // Contiguous-cursor advance for a single accepted/live seq: only chain onto
  // the proven window (seq === contiguous+1, or first claim). A seq that lands
  // above a hole (HTTP accept 121 while 51..120 unseen, live 601 while
  // 101..600 missing) must NOT jump the cursor — newestSeq still tracks the
  // display max, but the next load must see the interior hole and fill it.
  function advanceContiguousForSeq(seq: number): void {
    if (contiguousNewestSeq.value !== undefined && seq === contiguousNewestSeq.value + 1) {
      contiguousNewestSeq.value = seq;
    } else if (contiguousNewestSeq.value === undefined) {
      contiguousNewestSeq.value = seq;
    }
  }
  // Navigation / Selection identity
  const instanceId = ref<string | null>(null);
  const selectedBotId = ref<string | null>(null);
  const activeConversationId = ref<string | null>(null);
  const activeTopicId = ref<string | null>(null);

  // Multi-pane: per-bot topic/draft state keyed by `botPaneKeyFor`.
  // Top-level selection refs remain proxies for the currently selected bot.
  const botPanesByKey = ref<Record<string, BotPaneState>>({});
  function getBotPaneState(targetInstanceId: string, botId: string): BotPaneState {
    const k = botPaneKeyFor(targetInstanceId, botId);
    if (!botPanesByKey.value[k]) {
      botPanesByKey.value[k] = { topicId: null, conversationId: null };
    }
    // Return the stored (reactive) entry so identity is stable across calls.
    return botPanesByKey.value[k]!;
  }
  function syncBotPaneTopic(): void {
    if (instanceId.value && selectedBotId.value) {
      getBotPaneState(instanceId.value, selectedBotId.value).topicId = activeTopicId.value;
    }
  }

  // Bots state
  const botsByInstance = ref<Record<string, BotSummaryDto[]>>({});
  const botDetails = ref<Record<string, BotDetailDto>>({});
  // Per-instance in-flight counters: concurrent first-loads on two
  // instances must not clear each other's sidebar spinner (a global boolean
  // cleared by A's finally would flash "No bots" on still-pending B).
  const loadingBotsByInstance = ref<Record<string, number>>({});
  const loadingBots = computed<boolean>(() =>
    Object.values(loadingBotsByInstance.value).some((n) => n > 0),
  );
  const botsLoaded = ref<Record<string, boolean>>({});
  // Freshness fences for the Bot catalog: overlapping bots-list/detail
  // refreshes (e.g. back-to-back bots-changed events) must converge on the
  // latest response. Only the newest request per instance/bot may write the
  // cache or invalidate botsLoaded; stale responses are dropped.
  const botsListSeq: Record<string, number> = {};
  const botDetailSeq: Record<string, number> = {};
  // Retire in-flight catalog snapshots for one instance: any bots.list that
  // started before this point proves nothing about current state — its
  // snapshot membership predates the local write, so it must take the
  // stale-list branch instead of clearing tombstones or reinserting rows.
  // Deletion has no higher profileRevision to compare, so generation retire
  // is the only fence against a pre-delete snapshot resurrecting the row.
  function retireBotCatalogRequests(targetInstanceId: string): void {
    botsListSeq[targetInstanceId] = (botsListSeq[targetInstanceId] ?? 0) + 1;
  }
  // Authoritative detail hydration: a detailKey lands here only when a full
  // BotDetailDto arrived from bots.get/create/update (never from a list-row
  // synthesis like markBotHasRuntime's minimal seed). BotDialog gates Save on
  // this instead of sniffing the optional instructions field — a complete
  // detail with empty instructions legitimately omits the property.
  const botDetailHydrated: Record<string, number> = {};
  // Delete tombstones: an authoritative list that proves a Bot absent (or an
  // explicit delete) records the catalog generation that proved it. A late
  // mutation response for the same Bot must not resurrect the row — it only
  // proves the Bot existed at its own older revision.
  const botDeletedAtSeq: Record<string, number> = {};
  // Highest proven profileRevision per Bot, across every writer (list
  // snapshots, detail loads, mutation responses). A lower-revision response
  // that lands late must never roll the cache back.
  const botProvenRevision: Record<string, number> = {};
  // Monotonic lifecycle clock per instance: execution evidence
  // (member-turn-started / running / waiting-human rows) advances this, and
  // loadBots() merges locally-converged hasRuntime=true rows into whatever
  // snapshot lands. It never invalidates list snapshots: catalog freshness
  // stays owned by botsListSeq alone.
  const botLifecycleSeq: Record<string, number> = {};
  // Conversations state
  const conversationsByInstance = ref<Record<string, ConversationSummaryDto[]>>({});
  const conversationDetails = ref<Record<string, ConversationDetailDto>>({});

  // Topics state (keyed by `${instanceId}:${conversationId}`)
  const topicsByConversation = ref<Record<string, TopicSummaryDto[]>>({});
  // Freshness fence for the Topic strip: topics.list HTTP and
  // conversation-topic-changed WS share no transport ordering, so every
  // write (list snapshot, create merge, WS merge) mints a per-conversation
  // revision. A late list snapshot must merge into — never replace — newer
  // WS-merged rows.
  const topicsSeq: Record<string, number> = {};
  const retiredTopicIds: Record<string, Set<string>> = {};
  const topicSwitchRevisions: Record<string, number> = {};
  const topicSwitchTombstones: Record<string, number> = {};
  const topicSwitchEpochs: Record<string, number> = {};
  const effectiveTopicTargets = new Map<string, { target: EffectiveExecutionTarget; wireTarget: SwitchTargetDto; at: number; seq?: number; generation: number }>();
  // Server-owned Topic switch watermark. `contextGeneration` fences a cleared
  // Topic; `latestSwitchSeq` fences an already-committed boundary replayed
  // from history.
  const topicSwitchWatermarks = new Map<string, { generation: number; latestSwitchSeq?: number }>();
  const topicSwitchKey = (instanceId: string, conversationId: string, topicId: string): string => `${instanceId}:${conversationId}:${topicId}`;
  // Messages / History state for active conversation & topic
  const messages = ref<ConversationMessageDto[]>([]);
  const oldestSeq = ref<number | undefined>(undefined);
  const newestSeq = ref<number | undefined>(undefined);
  // Highest seq proven contiguous from the loaded window: gap retry decisions
  // must key on this, never on newestSeq (which the newest tail advances even
  // when an interior hole is still unfilled — retrying off newestSeq would
  // conclude "no gap" and present a holed transcript as recovered).
  const contiguousNewestSeq = ref<number | undefined>(undefined);
  const hasMoreBefore = ref<boolean>(false);
  const hasMoreAfter = ref<boolean>(false);
  const loadingHistory = ref<boolean>(false);
  const loadingOlder = ref<boolean>(false);
  // Pagination ownership: a deferred beforeSeq page for Topic A must not
  // block Topic B's pagination after a switch. The token is keyed to the
  // (instance, conversation, topic) the request was issued for; stale
  // requests exit via the view fence and only the owner clears the flag.
  let olderRequestToken = 0;
  let olderRequestOwner = "";
  // Release the UI spinner on navigation: the stale owner's view fence
  // already blocks transcript writes, and its finally is token+owner
  // checked, so clearing here cannot drop a new owner's spinner. Without
  // this the Load Older button stays disabled on the new Topic until the
  // old page settles, even though store.loadOlder() could take over.
  function retireOlderRequest(): void {
    olderRequestToken += 1;
    olderRequestOwner = "";
    loadingOlder.value = false;
  }
  const historyError = ref<DirectBotHistoryErrorCode | null>(null);
  const historyErrorDetail = ref<string | null>(null);
  // Fail-closed admission gate: false from topic selection until durable run
  // discovery (history + runs.list recovery) completes. Prevents sending a
  // prompt — and wrongly owning a second Run — while the authoritative active
  // Run is still unknown. History failure leaves it closed with historyError.
  const topicReady = ref<boolean>(true);
  // Active Run / Live Turn state
  const activeRun = ref<ConversationRunDto | null>(null);
  /** Runs this tab accepted that the backend queued behind the Topic owner.
   *  A mid-run send is accepted as `state: "queued"` while `activeRun` keeps
   *  the running owner, so the accepted Run is durable but owns nothing yet.
   *  Tracking it keeps those Runs out of the foreign-Run fence. */
  const queuedOwnRuns = ref<Record<string, ConversationRunDto>>({});
  /** Insertion order is accept order, which is the order the backend drains. */
  const queuedRuns = computed<ConversationRunDto[]>(() => Object.values(queuedOwnRuns.value));
  const isRunQueued = (runId: string | undefined): boolean =>
    !!runId && queuedOwnRuns.value[runId] !== undefined;
  const liveCompletedRunId = ref<string | null>(null);
  const activeMemberTurn = ref<MemberTurnSummaryDto | null>(null);
  const liveTurn = ref<DirectBotLiveTurn | null>(null);
  // Multi-pane: per-topic live/run state for background split columns. The
  // selected proxies above stay the primary pane's source of truth; these maps
  // mirror the same control events keyed by topic so a scoped column streams
  // without hijacking the selection. Display-only: no ownership fences or
  // discovery machinery here — a scoped Stop cancels that pane's own tracked
  // run id, and the timeline feed converges on the next event.
  const liveTurnsByTopic = ref<Record<string, DirectBotLiveTurn | null>>({});
  const activeRunsByTopic = ref<Record<string, ConversationRunDto | null>>({});
  const activeMemberTurnsByTopic = ref<Record<string, MemberTurnSummaryDto | null>>({});
  /** Bumped on every per-topic mirror write: scoped timeline feeds refetch
   *  their newest page off this (they cannot watch the selection's seq). */
  const topicRevisions = ref<Record<string, number>>({});
  const promptInFlightByTopic = ref<Record<string, boolean>>({});
  const promptErrorByTopic = ref<Record<string, { code: string; detail: string | null } | null>>({});
  function bumpTopicRevisionByKey(topicKey: string): void {
    topicRevisions.value = { ...topicRevisions.value, [topicKey]: (topicRevisions.value[topicKey] ?? 0) + 1 };
  }
  function scopedTopicKeyOf(instanceId: string, conversationId: string | undefined, topicId: string | undefined): string | null {
    return conversationId && topicId ? botTopicKeyFor(instanceId, conversationId, topicId) : null;
  }
  function liveTurnForTopic(instanceId: string, conversationId: string, topicId: string): DirectBotLiveTurn | null {
    return liveTurnsByTopic.value[botTopicKeyFor(instanceId, conversationId, topicId)] ?? null;
  }
  function activeRunForTopic(instanceId: string, conversationId: string, topicId: string): ConversationRunDto | null {
    return activeRunsByTopic.value[botTopicKeyFor(instanceId, conversationId, topicId)] ?? null;
  }
  function activeMemberTurnForTopic(instanceId: string, conversationId: string, topicId: string): MemberTurnSummaryDto | null {
    return activeMemberTurnsByTopic.value[botTopicKeyFor(instanceId, conversationId, topicId)] ?? null;
  }
  function topicRevisionFor(instanceId: string, conversationId: string, topicId: string): number {
    return topicRevisions.value[botTopicKeyFor(instanceId, conversationId, topicId)] ?? 0;
  }
  function isPromptInFlightFor(instanceId: string, conversationId: string, topicId: string): boolean {
    return promptInFlightByTopic.value[botTopicKeyFor(instanceId, conversationId, topicId)] ?? false;
  }
  function promptErrorForTopic(instanceId: string, conversationId: string, topicId: string): { code: string; detail: string | null } | null {
    return promptErrorByTopic.value[botTopicKeyFor(instanceId, conversationId, topicId)] ?? null;
  }
  function ensureScopedLive(topicKey: string, runId?: string): DirectBotLiveTurn {
    const existing = liveTurnsByTopic.value[topicKey];
    if (existing && (runId === undefined || existing.runId === undefined || existing.runId === runId)) {
      if (runId !== undefined) existing.runId = runId;
      return existing;
    }
    const fresh: DirectBotLiveTurn = {
      parts: [],
      status: "working",
      startedAt: Date.now(),
      revision: (existing?.revision ?? 0) + 1,
      ...(runId !== undefined ? { runId } : {}),
    };
    liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [topicKey]: fresh };
    // Return the reactive projection, not the raw buffer: mutating the raw
    // object would bypass Vue and the scoped timeline would not refresh.
    return liveTurnsByTopic.value[topicKey]!;
  }

  /** Scoped columns use the same live projection rules as the primary pane:
   *  a new Run never inherits the previous Run's parts, while frames received
   *  before member-turn-started survive that later start frame. Pending
   *  buffers keyed by Run restore early frames after authoritative adoption. */
  function adoptScopedRun(topicKey: string, run: ConversationRunDto, memberTurn?: MemberTurnSummaryDto): void {
    const stored = activeRunsByTopic.value[topicKey] ?? null;
    const ownerChanged = stored?.id !== run.id;
    activeRunsByTopic.value = {
      ...activeRunsByTopic.value,
      [topicKey]: mergeRun(stored, run),
    };
    const pendingKey = scopedPendingKey(topicKey, run.id);
    if (memberTurn) pendingScopedMemberByKey[pendingKey] = memberTurn;
    const pendingMember = pendingScopedMemberByKey[pendingKey];
    const member = activeMemberTurnsByTopic.value[topicKey] ?? null;
    if (pendingMember) {
      activeMemberTurnsByTopic.value = {
        ...activeMemberTurnsByTopic.value,
        [topicKey]: mergeMemberTurn(member?.runId === run.id ? member : null, pendingMember),
      };
    } else if (memberTurn) {
      activeMemberTurnsByTopic.value = {
        ...activeMemberTurnsByTopic.value,
        [topicKey]: mergeMemberTurn(member?.runId === run.id ? member : null, memberTurn),
      };
    } else if (member && member.runId !== run.id) {
      activeMemberTurnsByTopic.value = { ...activeMemberTurnsByTopic.value, [topicKey]: null };
    }
    if (isTerminalRunState(run.state)) {
      if (liveTurnsByTopic.value[topicKey]?.runId === run.id) {
        liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [topicKey]: null };
      }
      dropPendingScopedRun(topicKey, run.id);
    } else if (isExecutingRunState(run.state)) {
      const pending = pendingScopedLiveByKey[pendingKey] ?? pendingScopedLiveFor(topicKey, run.id);
      liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [topicKey]: pending };
    } else if (ownerChanged && liveTurnsByTopic.value[topicKey]?.runId !== run.id) {
      liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [topicKey]: null };
    }
  }
  /** The last streamed parts and the Run they belong to. A reconnect can
   *  retire `liveTurn` between a stream and its accept response; the accept
   *  path restores exactly that Run's snapshot, so already-streamed text stays
   *  visible before the first committed trace frame. One slot only: prose never
   *  crosses Runs, and a scope reset drops it. */
  let lastLiveParts: { runId: string; parts: TurnPartDto[] } | null = null;
  const planByRunId = ref<Record<string, PlanEntryDto[]>>({});
  const latestPlanRunId = ref<string | null>(null);
  const planEntries = computed<PlanEntryDto[]>(() => {
    const currentId = activeRun.value?.id ?? latestPlanRunId.value;
    if (!currentId) return [];
    return planByRunId.value[currentId] ?? [];
  });
  const cancellingRunId = ref<string | null>(null);

  /**
   * Open interactions awaiting this browser's answer, keyed by requestId.
   *
   * KEYED, not single-slot, and not stackable-in-one-slot: M1's cancellation is
   * request-scoped, so the same turn can legitimately hold more than one pending
   * request at once, and a second `interaction-opened` must not silently drop the
   * first — the hub would still be holding it, and the user would have no UI for
   * a form the agent is still waiting on.
   *
   * `expiresAt` is the HUB's deadline (ms epoch), rendered as a client-side
   * countdown so the user sees the window closing rather than a form that
   * suddenly disappears. `answers` starts empty on purpose: pre-filling from
   * anything other than an explicit edit would let a default be submitted
   * without the user reviewing it.
   */
  const pendingInteractions = ref<Map<string, PendingInteractionState>>(new Map());
  // Interactions that have reached a terminal state but are still displayed, so
  // the user sees WHY the form went away. Terminals live beside the open ones and
  // are matched by requestId.
  //
  // Bounded, because the account-wide subscription delivers terminals for every
  // topic under every instance and a viewer only ever dismisses the one on
  // screen. Without a cap the retired-but-undismissed set grows for the life of
  // the tab. The oldest goes first: the newest is what a viewer returning to a
  // topic needs to see, and dropping a stale terminal only loses an explanation
  // for a form that already closed.
  const TERMINAL_INTERACTION_LIMIT = 32;
  const terminalInteractions = ref<Map<string, PendingInteractionState>>(new Map());

  /**
   * The interaction the user should see right now: the open one for the topic they
   * are actually viewing, if any.
   *
   * Scoped TO THE SELECTED TOPIC, and open-first. A form belonging to another
   * topic is not the viewer's business and must not be rendered into their turn
   * banner — answering it would silently answer a different conversation. When
   * nothing is open for this topic, the terminal shown is also the one for THIS
   * topic, so a closed form reads as the outcome of what the user just saw.
   *
   * With several open forms on one topic (request-scoped cancellation permits it),
   * the newest wins, which is deterministic and matches the ordering the hub
   * emitted.
   */
  const pendingInteraction = computed<PendingInteractionState | null>(() => {
    const visibleTopic =
      activeConversationId.value && activeTopicId.value
        ? { conversationId: activeConversationId.value, topicId: activeTopicId.value }
        : undefined;
    const inScope = (state: PendingInteractionState): boolean => {
      // A SESSION-scoped form belongs to the session pane that owns its alias,
      // never to this one. The two placements are disjoint: the channel stamps
      // `sessionAlias` only when it could NOT produce a conversation correlation,
      // and this pane scopes conversation forms by their topic.
      //
      // The `conversation === undefined` guard matters: an entry that HAS a
      // correlation is placed by that correlation even if a stray alias rode
      // along, so a conversation form can never be stolen by this rule.
      if (state.request.conversation === undefined && state.sessionAlias !== "") return false;
      if (visibleTopic === undefined) return true;
      const correlation = state.request.conversation;
      // The instance is a scope key in its own right, checked FIRST.
      //
      // `DashboardView` subscribes to every instance under the account — a
      // background instance's events must keep flowing — and this store
      // deliberately processes `interaction-opened` for all of them, storing the
      // source instance on the state. So an interaction opened by instance B can
      // be sitting beside one opened by instance A.
      //
      // Conversation and Topic ids are NOT globally unique: two daemons that
      // copied state, restored a backup, or were cloned produce identical
      // `c1/t1`. Comparing topic alone therefore matches B's form against A's
      // pane, and because Submit routes to the state's own `instanceId`, the user
      // answers B's question while looking at A — a cross-instance isolation
      // failure of the same family as the cross-topic one above, with a third
      // missing key.
      //
      // Uncoded (`null`) means no instance is selected, which is the account-wide
      // surface: there is no instance to be wrong about, so nothing is scoped out.
      if (instanceId.value !== null && state.instanceId !== instanceId.value) return false;
      // An interaction with no correlation belongs to an ordinary channel turn.
      //
      // That is NOT a reason to treat it as in scope. Those frames carry no
      // `conversation` product row, so there is no topic they provably belong to,
      // and rendering one here would put a form into a turn the viewer never
      // opened — answering it could silently answer a different conversation.
      //
      // Scoped OUT instead: with no correlation the frame is only ever shown on
      // the account-wide surface (`activeConversationId` unset), which is where
      // the turn was actually dispatched from.
      //
      // Ferried out by the WIRE, not the view: the Sessions ChatPane that
      // previously claimed these via the registry's channel-wide
      // `elicitationModes = ["form"]` has no renderer, so it requested a form it
      // could not show. A capability declared channel-wide while only one route
      // can serve it is a capability LIE — the route, not the channel, is the
      // honest unit.
      return correlation !== undefined
        && correlation.conversationId === visibleTopic.conversationId
        && correlation.topicId === visibleTopic.topicId;
    };
    const open = [...pendingInteractions.value.values()].filter(inScope);
    if (open.length > 0) return open[open.length - 1]!;
    const terminal = [...terminalInteractions.value.values()].filter(inScope);
    return terminal.length > 0 ? terminal[terminal.length - 1]! : null;
  });

  /**
   * The SESSION-scoped form the given pane should show, if any.
   *
   * The mirror of `pendingInteraction` for a destination that has no Conversation
   * product row: a Relay session turn. Its placement key is the turn's own session
   * alias, which the hub keeps on the pending entry and replays in every snapshot,
   * so a form survives a reconnect exactly like a topic-scoped one.
   *
   * Scope is exact: instance AND alias both have to match. Aliases are only unique
   * within an instance (the same alias can exist on two daemons that were cloned
   * from one backup), and the answer is submitted to the entry's own `instanceId`,
   * so matching on the alias alone would let a user answer B's form while looking
   * at A.
   *
   * Only entries with NO conversation correlation are eligible. A Direct Bot form
   * belongs to a topic and is shown there; rendering it here would put one turn's
   * question into another turn's transcript.
   */
  function pendingSessionInteractionFor(
    targetInstanceId: string | null,
    targetAlias: string | null,
  ): PendingInteractionState | null {
    if (!targetInstanceId || !targetAlias) return null;
    const inScope = (state: PendingInteractionState): boolean =>
      state.request.conversation === undefined
      && state.sessionAlias === targetAlias
      && state.instanceId === targetInstanceId;
    const open = [...pendingInteractions.value.values()].filter(inScope);
    if (open.length > 0) return open[open.length - 1]!;
    const terminal = [...terminalInteractions.value.values()].filter(inScope);
    return terminal.length > 0 ? terminal[terminal.length - 1]! : null;
  }

  /**
   * Whether this session is WAITING for an answer, i.e. has an OPEN form.
   *
   * Deliberately narrower than `pendingSessionInteractionFor`, which also returns a
   * terminal entry so the pane can keep showing the outcome banner. An attention
   * signal must not: a resolved entry keeps its `sessionAlias`, so asking that
   * function here left the sidebar dot pulsing "Agent is waiting for an answer"
   * for a question that was already answered, until the operator opened the
   * session and dismissed the notice.
   */
  function sessionQuestionPendingFor(
    targetInstanceId: string | null,
    targetAlias: string | null,
  ): boolean {
    if (!targetInstanceId || !targetAlias) return false;
    for (const state of pendingInteractions.value.values()) {
      if (state.request.conversation === undefined
        && state.sessionAlias === targetAlias
        && state.instanceId === targetInstanceId) return true;
    }
    return false;
  }

  function interactionForMember(targetInstanceId: string | null, member: MemberTurnSummaryDto): PendingInteractionState | null {
    for (const interaction of pendingInteractions.value.values()) {
      const correlation = interaction.request.conversation;
      if (interaction.instanceId === targetInstanceId && correlation?.botId === member.botId
        && correlation.conversationId === member.conversationId && correlation.topicId === member.topicId
        && correlation.runId === member.runId && correlation.memberTurnId === member.id) return interaction;
    }
    return null;
  }

  // Durable execution trace pages for the opened process drawer, keyed by
  // scope + run + member + attempt. Direct Bot has no run-history read model,
  // so the payload uses the live activeRun/activeMemberTurn identities
  // directly; scope switches drop the cache (see reset points below).
  const directTracePages = ref<Record<string, {
    events: ConversationRunTraceEventDto[];
    nextSeq?: number;
    hasMore: boolean;
    /** True once the 1000-event window evicted older rows. */
    hasEarlier?: boolean;
    recordingState: ConversationRunTraceDto["recordingState"];
    /** Every attempt the core recorded for this member turn: the drawer's
     *  attempt selector and the follow cursor both read it. */
    attempts?: number[];
    loading: boolean;
    error: string | null;
  }>>({});
  const directTraceRequests: Record<string, Promise<void>> = {};
  /** Durable window matching the Group path: the drawer loads the whole trace
   *  on open, so a huge history converges here instead of paging forever. */
  const MAX_DIRECT_TRACE_EVENTS = 1000;
  const directTraceGenerations = new Map<string, number>();
  const protectedDirectTraceScopes = new Map<string, number>();
  function directTraceScopeKey(
    iId: string | null = instanceId.value,
    cId: string | null = activeConversationId.value,
    tId: string | null = activeTopicId.value,
  ): string | null {
    if (!iId || !cId || !tId) return null;
    return `${iId}:${cId}:${tId}`;
  }

  function directTracePageKey(scope: string, runId: string, memberTurnId: string, attempt: number): string {
    return `${scope}:${runId}:${memberTurnId}:${attempt}`;
  }

  /** Drop trace cache for the current primary scope. Split columns protect
   *  their own scope while mounted, so changing the primary Bot/Topic cannot
   *  invalidate a drawer the user is reading in another column. */
  function purgeDirectTraceScope(scope: string): void {
    directTraceGenerations.set(scope, (directTraceGenerations.get(scope) ?? 0) + 1);
    const prefix = `${scope}:`;
    for (const key of Object.keys(directTracePages.value)) {
      if (key.startsWith(prefix)) delete directTracePages.value[key];
    }
    for (const key of Object.keys(directTraceRequests)) {
      if (key.startsWith(prefix)) delete directTraceRequests[key];
    }
  }

  function clearDirectTracePages(): void {
    const scope = directTraceScopeKey();
    if (scope) {
      purgeDirectTraceScope(scope);
      return;
    }
    const scopes = new Set([
      ...directTraceGenerations.keys(),
      ...Object.keys(directTracePages.value).map((key) => key.split(":").slice(0, 3).join(":")),
      ...Object.keys(directTraceRequests).map((key) => key.split(":").slice(0, 3).join(":")),
    ]);
    for (const candidate of scopes) {
      if (!protectedDirectTraceScopes.has(candidate)) purgeDirectTraceScope(candidate);
    }
    lastLiveParts = null;
  }

  /** Pin a split column's trace scope for the lifetime of that column. */
  function protectDirectTraceScope(scope: string): () => void {
    protectedDirectTraceScopes.set(scope, (protectedDirectTraceScopes.get(scope) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (protectedDirectTraceScopes.get(scope) ?? 1) - 1;
      if (left > 0) protectedDirectTraceScopes.set(scope, left);
      else {
        protectedDirectTraceScopes.delete(scope);
        purgeDirectTraceScope(scope);
      }
    };
  }

  interface DirectTraceFollow {
    runId: string;
    memberTurnId: string;
    attempt: number;
    scope: string;
    timer: ReturnType<typeof setTimeout> | undefined;
  }

  /** Live-follow state for an OPEN process drawer: while the turn runs, the
   *  drawer keeps pulling newly committed trace events (the demo contract,
   *  "过程会随着输出继续更新"). */
  let directTraceFollow: DirectTraceFollow | null = null;

  function setDirectTraceFollow(runId: string, memberTurnId: string, attempt: number, scope?: string): void {
    if (directTraceFollow?.timer) clearTimeout(directTraceFollow.timer);
    const targetScope = scope ?? directTraceScopeKey();
    if (!targetScope) return;
    directTraceFollow = { runId, memberTurnId, attempt, scope: targetScope, timer: undefined };
  }

  function clearDirectTraceFollow(): void {
    if (directTraceFollow?.timer) clearTimeout(directTraceFollow.timer);
    directTraceFollow = null;
  }

  /** One follow fetch, throttled past Core's commit batching; a terminal
   *  frame flushes immediately so the sealed tail lands without lag. */
  function flushDirectTraceFollow(immediate = false): void {
    const follow = directTraceFollow;
    if (!follow) return;
    const fetchNow = (): void => {
      follow.timer = undefined;
      ensureDirectTracePage(follow.runId, follow.memberTurnId, follow.attempt, undefined, follow.scope);
    };
    if (immediate) fetchNow();
    else if (follow.timer === undefined) follow.timer = setTimeout(fetchNow, 500);
  }

  /**
   * Lazy paged trace read for the Direct Bot process drawer. Same RPC and
   * strict decode as the Group path; identity comes from the live
   * activeRun/activeMemberTurn instead of the run-history read model.
   */
  function ensureDirectTracePage(runId: string, memberTurnId: string, attempt: number, afterSeq?: number, targetScope?: string): void {
    const scope = targetScope ?? directTraceScopeKey();
    const [iId, cId, tId] = scope?.split(":") ?? [];
    if (!scope || !iId || !cId || !tId || !runId || !memberTurnId
      || !Number.isSafeInteger(attempt) || attempt < 1
      || (afterSeq !== undefined && (!Number.isSafeInteger(afterSeq) || afterSeq < 0))) return;
    const key = directTracePageKey(scope, runId, memberTurnId, attempt);
    const cursor = afterSeq ?? directTracePages.value[key]?.nextSeq ?? 0;
    const requestKey = `${key}:${cursor}`;
    if (directTraceRequests[requestKey] !== undefined) return;
    if (!directTracePages.value[key]) {
      directTracePages.value = {
        ...directTracePages.value,
        [key]: { events: [], nextSeq: undefined, hasMore: true, recordingState: "recording" as const, loading: true, error: null },
      };
    } else {
      directTracePages.value = {
        ...directTracePages.value,
        [key]: { ...directTracePages.value[key]!, loading: true, error: null },
      };
    }
    const generation = directTraceGenerations.get(scope) ?? 0;
    const pending = api
      .rpc<ConversationRunTraceDto>(iId, MSG.runsTraceGet, {
        conversationId: cId, topicId: tId, runId, memberTurnId, attempt,
        ...(cursor > 0 ? { afterSeq: cursor } : {}),
        limit: 100,
      })
      .then((raw) => {
        if (generation !== (directTraceGenerations.get(scope) ?? 0)) return;
        if (directTraceRequests[requestKey] !== pending || !directTracePages.value[key]) return;
        if (!targetScope && directTraceScopeKey() !== scope) return;
        let decoded: ConversationRunTraceDto;
        try {
          decoded = unwrapRpc(raw);
          if (!isRunsTraceGetResult(decoded) || decoded.memberTurnId !== memberTurnId || decoded.attempt !== attempt
            || decoded.events.length > 100
            || decoded.events.some((event, index) => index > 0 && event.seq !== decoded.events[index - 1]!.seq + 1)
            || (decoded.events.length > 0 && decoded.events[0]!.seq !== cursor && decoded.events[0]!.seq !== cursor + 1)) {
            throw new Error("invalid_trace_response");
          }
          const previous = directTracePages.value[key]!;
          const prevEvents = previous.error ? [] : previous.events;
          const bySeq = new Map<number, ConversationRunTraceEventDto>();
          for (const event of prevEvents) bySeq.set(event.seq, event);
          for (const event of decoded.events) bySeq.set(event.seq, event);
          const events = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
          // Same 1000-event durable window as the Group path: the drawer loads
          // the whole trace on open, so an unbounded history cannot grow the
          // cache without limit. Oldest rows fall off first.
          const hasEarlier = previous.hasEarlier === true || events.length > MAX_DIRECT_TRACE_EVENTS;
          if (events.length > MAX_DIRECT_TRACE_EVENTS) events.splice(0, events.length - MAX_DIRECT_TRACE_EVENTS);
          directTracePages.value = {
            ...directTracePages.value,
            [key]: {
              events,
              nextSeq: decoded.nextSeq ?? previous.nextSeq,
              hasMore: decoded.hasMore,
              hasEarlier,
              recordingState: decoded.recordingState,
              ...(decoded.attempts ? { attempts: decoded.attempts } : {}),
              loading: false,
              error: null,
            },
          };
          // Opening the drawer loads the whole durable trace: chain the next
          // page while the server still has more and the cursor advances. The
          // duplicate in-flight guard above turns a repeated cursor into a
          // no-op, so a non-advancing nextSeq converges instead of looping. A
          // huge trace keeps paging so the window retains the newest rows.
          if (decoded.hasMore && decoded.nextSeq !== undefined && decoded.nextSeq > cursor) {
            ensureDirectTracePage(runId, memberTurnId, attempt, decoded.nextSeq, targetScope);
          }
        } catch (err) {
          const current = directTracePages.value[key];
          if (!current) return;
          directTracePages.value = {
            ...directTracePages.value,
            [key]: {
              ...current,
              loading: false,
              recordingState: current.events.length ? "interrupted" : "unavailable",
              error: err instanceof Error ? err.message : String(err),
            },
          };
        }
      })
      .catch((err: unknown) => {
        if (generation !== (directTraceGenerations.get(scope) ?? 0) || (!targetScope && directTraceScopeKey() !== scope) || directTraceRequests[requestKey] !== pending) return;
        const current = directTracePages.value[key];
        if (!current) return;
        directTracePages.value = {
          ...directTracePages.value,
          [key]: {
            ...current,
            loading: false,
            recordingState: current.events.length ? "interrupted" : "unavailable",
            error: err instanceof Error ? err.message : String(err),
          },
        };
      })
      .finally(() => {
        if (directTraceRequests[requestKey] !== pending) return;
        delete directTraceRequests[requestKey];
      });
    directTraceRequests[requestKey] = pending;
  }
  // Prompt / Idempotency state
  const currentDraftRequestId = ref<string | null>(null);
  const lastPromptText = ref<string>("");
  const promptInFlight = ref<boolean>(false);
  /** First send on a topicless Bot: true from the click until the auto-created
   *  Topic's prompt settles, so the composer shows its sending state at once
   *  and a second Enter cannot create a second Topic. */
  const firstSendPending = ref<boolean>(false);
  let firstSendToken = 0;
  const promptError = ref<DirectBotPromptErrorCode | string | null>(null);
  const promptErrorDetail = ref<string | null>(null);
  // Cancel-outcome uncertainty is tracked separately from prompt submission errors:
  // a failed `runs.cancel` transport does not mean the durable Run terminated.
  const cancelError = ref<DirectBotCancelErrorCode | null>(null);
  const cancelUncertaintyRunId = ref<string | null>(null);
  function resolveCancelUncertainty(runId: string): void {
    if (cancelUncertaintyRunId.value === runId) {
      cancelUncertaintyRunId.value = null;
      cancelError.value = null;
    }
  }
  // Ownership uncertainty: when a foreign non-terminal run arrives while a local
  // non-terminal activeRun is tracked, ownership is unconfirmed until discovery
  // queries the authority (runs.list). While uncertain, cancelCurrentRun() fails
  // closed (will not cancel the old/unconfirmed owner) and triggers discovery.
  const ownershipUncertain = ref<boolean>(false);
  const ownerUnconfirmed = computed<boolean>(() => ownershipUncertain.value);

  // General error feedback
  const generalError = ref<string | null>(null);
  const generalErrorCode = ref<DirectBotGeneralErrorCode | null>(null);

  // Computed views
  const isBotSelected = computed(() => !!instanceId.value && !!selectedBotId.value);
  const currentBots = computed(() => (instanceId.value ? botsByInstance.value[instanceId.value] ?? [] : []));
  const currentBot = computed(() => {
    if (!instanceId.value || !selectedBotId.value) return undefined;
    const detailKey = `${instanceId.value}:${selectedBotId.value}`;
    return botDetails.value[detailKey] ?? currentBots.value.find((b) => b.id === selectedBotId.value);
  });
  const currentTopics = computed(() => {
    if (!instanceId.value || !activeConversationId.value) return [];
    return sortTopicsNewestFirst(topicsByConversation.value[`${instanceId.value}:${activeConversationId.value}`] ?? []);
  });
  const currentTopic = computed(() => {
    if (!activeTopicId.value) return undefined;
    return currentTopics.value.find((t) => t.id === activeTopicId.value);
  });
  const isRunActive = computed(() => isActiveRunState(activeRun.value?.state));

  function isExecutingRunState(state: ConversationRunStateDto | undefined): boolean {
    return state === "running" || state === "waiting-human" || state === "paused";
  }

  /** Pending live projections keyed by durable Run id. Correlation frames for
   *  a Run that is not the current owner are buffered here instead of dropped,
   *  so authoritative discovery adopting that Run can restore them. Only the
   *  adopted owner's buffer is ever projected into `liveTurn`; the queue
   *  ownership fence still decides adoption, never the buffer. */
  const pendingLiveByRun: Record<string, DirectBotLiveTurn> = {};
  const pendingMemberByRun: Record<string, MemberTurnSummaryDto> = {};
  function pendingLiveFor(runId: string, memberTurnId?: string, attempt?: number): DirectBotLiveTurn {
    const existing = pendingLiveByRun[runId];
    if (existing) {
      if (
        memberTurnId !== undefined &&
        existing.memberTurnId !== undefined &&
        (existing.memberTurnId !== memberTurnId || existing.attempt !== attempt)
      ) {
        const fresh: DirectBotLiveTurn = {
          parts: [],
          status: "working",
          startedAt: Date.now(),
          revision: existing.revision + 1,
          runId,
          memberTurnId,
          ...(attempt !== undefined ? { attempt } : {}),
        };
        pendingLiveByRun[runId] = fresh;
        return fresh;
      }
      if (memberTurnId !== undefined) existing.memberTurnId = memberTurnId;
      if (attempt !== undefined) existing.attempt = attempt;
      else if (memberTurnId !== undefined && existing.memberTurnId === memberTurnId) delete existing.attempt;
      return existing;
    }
    const fresh: DirectBotLiveTurn = {
      parts: [],
      status: "working",
      startedAt: Date.now(),
      revision: 0,
      runId,
      ...(memberTurnId !== undefined ? { memberTurnId } : {}),
      ...(attempt !== undefined ? { attempt } : {}),
    };
    pendingLiveByRun[runId] = fresh;
    return fresh;
  }
  function dropPendingRun(runId: string): void {
    delete pendingLiveByRun[runId];
    delete pendingMemberByRun[runId];
  }
  function clearPendingRuns(): void {
    for (const key of Object.keys(pendingLiveByRun)) delete pendingLiveByRun[key];
    for (const key of Object.keys(pendingMemberByRun)) delete pendingMemberByRun[key];
  }
  /** Pending projections for background split columns, keyed by topic + Run.
   *  Display-only like the scoped live maps: never part of the selection's
   *  ownership fence, but per-Run so interleaved Runs do not clobber each other. */
  const pendingScopedLiveByKey: Record<string, DirectBotLiveTurn> = {};
  const pendingScopedMemberByKey: Record<string, MemberTurnSummaryDto> = {};
  function scopedPendingKey(topicKey: string, runId: string): string {
    return `${topicKey}ⓤ${runId}`;
  }
  function pendingScopedLiveFor(
    topicKey: string,
    runId: string,
    memberTurnId?: string,
    attempt?: number,
  ): DirectBotLiveTurn {
    const key = scopedPendingKey(topicKey, runId);
    const existing = pendingScopedLiveByKey[key];
    if (existing) {
      if (
        memberTurnId !== undefined &&
        existing.memberTurnId !== undefined &&
        (existing.memberTurnId !== memberTurnId || existing.attempt !== attempt)
      ) {
        const fresh: DirectBotLiveTurn = {
          parts: [],
          status: "working",
          startedAt: Date.now(),
          revision: existing.revision + 1,
          runId,
          memberTurnId,
          ...(attempt !== undefined ? { attempt } : {}),
        };
        pendingScopedLiveByKey[key] = fresh;
        return fresh;
      }
      if (memberTurnId !== undefined) existing.memberTurnId = memberTurnId;
      if (attempt !== undefined) existing.attempt = attempt;
      return existing;
    }
    const fresh: DirectBotLiveTurn = {
      parts: [],
      status: "working",
      startedAt: Date.now(),
      revision: 0,
      runId,
      ...(memberTurnId !== undefined ? { memberTurnId } : {}),
      ...(attempt !== undefined ? { attempt } : {}),
    };
    pendingScopedLiveByKey[key] = fresh;
    return fresh;
  }
  function dropPendingScopedRun(topicKey: string, runId: string): void {
    delete pendingScopedLiveByKey[scopedPendingKey(topicKey, runId)];
    delete pendingScopedMemberByKey[scopedPendingKey(topicKey, runId)];
  }

  /** Keep one live projection per visible Run. A peer Run's frames may arrive
   *  while the previous Run is still the locally tracked (terminal) owner; the
   *  projection is display-only until discovery adopts the durable owner.
   *  Returns the projected (reactive) live turn so stream mutations go through
   *  the ref proxy; mutating the raw pending buffer would bypass reactivity. */
  function ensureLiveTurn(runId: string | undefined): DirectBotLiveTurn {
    if (runId !== undefined) {
      const pending = pendingLiveFor(runId);
      liveTurn.value = pending;
      return liveTurn.value!;
    }
    const current = liveTurn.value;
    if (current) return current;
    const fresh: DirectBotLiveTurn = { parts: [], status: "working", startedAt: Date.now(), revision: 0 };
    liveTurn.value = fresh;
    return liveTurn.value!;
  }

  /** Authoritative discovery owns Run adoption. Restore any same-Run peer
   *  frames buffered while the lookup was in flight, and seed a working
   *  projection when an already-running Run is discovered without a start frame. */
  function adoptDiscoveredRun(candidate: ConversationRunDto): void {
    const ownerChanged = activeRun.value?.id !== candidate.id;
    activeRun.value = mergeRun(ownerChanged ? null : activeRun.value, candidate);
    if (ownerChanged) latestPlanRunId.value = candidate.id;
    const pendingMember = pendingMemberByRun[candidate.id];
    if (pendingMember) {
      activeMemberTurn.value = mergeMemberTurn(
        activeMemberTurn.value?.runId === candidate.id ? activeMemberTurn.value : null,
        pendingMember,
      );
    } else if (activeMemberTurn.value && activeMemberTurn.value.runId !== candidate.id) {
      activeMemberTurn.value = null;
    }
    if (isTerminalRunState(activeRun.value.state)) {
      if (liveTurn.value?.runId === candidate.id) liveTurn.value = null;
      dropPendingRun(candidate.id);
    } else if (isExecutingRunState(activeRun.value.state)) {
      const pending = pendingLiveByRun[candidate.id];
      if (pending) liveTurn.value = pending;
      else liveTurn.value = pendingLiveFor(candidate.id);
    } else if (ownerChanged && liveTurn.value?.runId !== candidate.id) {
      liveTurn.value = null;
    }
  }

  /** A terminal frame for a Run that lost the ownership fence must not steal
   *  `activeRun`, but it must retire any early projection buffered for that Run. */
  function discardForeignLiveRun(runId: string): void {
    dropPendingRun(runId);
    if (activeRun.value?.id === runId) return;
    if (liveTurn.value?.runId === runId) liveTurn.value = null;
    if (activeMemberTurn.value?.runId === runId) activeMemberTurn.value = null;
  }

  // RPC: Bot CRUD
  function dropBotDetail(targetInstanceId: string, botId: string): void {
    const detailKey = `${targetInstanceId}:${botId}`;
    // Invalidate any in-flight detail load so a stale response cannot
    // resurrect the dropped entry after a remote delete.
    botDetailSeq[detailKey] = (botDetailSeq[detailKey] ?? 0) + 1;
    // Tombstone so a late mutation response for the same id cannot reinsert
    // the row either. Cleared when an authoritative list re-proves presence.
    botDeletedAtSeq[detailKey] = (botDeletedAtSeq[detailKey] ?? 0) + 1;
    delete botDetailHydrated[detailKey];
    if (detailKey in botDetails.value) {
      const nextDetails = { ...botDetails.value };
      delete nextDetails[detailKey];
      botDetails.value = nextDetails;
    }
  }
  // Execution evidence flips the local lifecycle projection: dispatcher
  // execution-start (member-turn-started / running/waiting-human rows) proves
  // the hidden direct runtime actually materialized, but emits no
  // bots-changed. Converge immediately so delete/identity UI does not wait
  // for a later authoritative list/detail refetch.
  function markBotHasRuntime(targetInstanceId: string, botId: string): void {
    // PR5 has no public teardown/rebind: once a Bot has materialized a direct
    // runtime, hasRuntime is monotonic. Lifecycle evidence bumps a dedicated
    // lifecycle clock AND the detail generation (so a stale detail response
    // can never write back hasRuntime-unset rows), but it must NOT bump the
    // catalog request generation: that clock orders bots.list HTTP snapshots
    // only, and a member-turn-started for Bot A must never invalidate an
    // in-flight snapshot that also carries Bot C create/delete/update rows.
    botLifecycleSeq[targetInstanceId] = (botLifecycleSeq[targetInstanceId] ?? 0) + 1;
    const detailKey = `${targetInstanceId}:${botId}`;
    botDetailSeq[detailKey] = (botDetailSeq[detailKey] ?? 0) + 1;
    const list = botsByInstance.value[targetInstanceId];
    if (list) {
      const idx = list.findIndex((b) => b.id === botId);
      if (idx >= 0 && !list[idx]?.hasRuntime) {
        const next = [...list];
        next[idx] = { ...next[idx]!, hasRuntime: true as const };
        botsByInstance.value = { ...botsByInstance.value, [targetInstanceId]: next };
      }
    }
    const detail = botDetails.value[detailKey];
    if (detail) {
      if (!detail.hasRuntime) {
        botDetails.value = { ...botDetails.value, [detailKey]: { ...detail, hasRuntime: true as const } };
      }
    } else if (selectedBotId.value === botId && instanceId.value === targetInstanceId) {
      // No cached detail row yet (e.g. list-only selection): seed a minimal
      // lifecycle entry from the list row so currentBot (detail-first) still
      // converges hasRuntime. Full fields arrive on the next detail load,
      // which preserves true via the monotonic merge below.
      const listed = botsByInstance.value[targetInstanceId]?.find((b) => b.id === botId);
      if (listed) {
        botDetails.value = {
          ...botDetails.value,
          [detailKey]: {
            ...listed,
            hasRuntime: true as const,
            profileRevision: 1,
            createdAt: listed.updatedAt,
          },
        };
      }
    }
  }


  async function loadBots(targetInstanceId: string): Promise<BotSummaryDto[]> {
    const seq = (botsListSeq[targetInstanceId] ?? 0) + 1;
    botsListSeq[targetInstanceId] = seq;
    loadingBotsByInstance.value = {
      ...loadingBotsByInstance.value,
      [targetInstanceId]: (loadingBotsByInstance.value[targetInstanceId] ?? 0) + 1,
    };
    try {
      const res = unwrapRpc(
        await api.rpc<{ bots: BotSummaryDto[] }>(targetInstanceId, MSG.botsList, {}),
      );
      for (const bot of res.bots) requireSupportedAvatar(bot);
      // A stale (superseded) list response must not clobber the newer cache,
      // nor may it pose as an authoritative answer for side effects (e.g. the
      // bots-changed ghost-selection check): return the current cache so a
      // late S1 cannot clear a selection made after S2 converged.
      if (botsListSeq[targetInstanceId] !== seq) {
        return botsByInstance.value[targetInstanceId] ?? res.bots;
      }
      // hasRuntime is monotonic (no public teardown/rebind): an older
      // snapshot that predates materialization evidence must not roll a
      // locally-converged true back to unset.
      const prevList = botsByInstance.value[targetInstanceId] ?? [];
      const prevRuntime: Record<string, true> = {};
      for (const b of prevList) {
        if (b.hasRuntime) prevRuntime[b.id] = true;
      }
      // A refreshed summary is authoritative: drop cached details that are
      // older than it. Field comparison alone cannot catch instructions-only
      // updates (instructions never appear on the summary); the monotonic
      // profileRevision covers those. Either signal invalidates.
      // Revision-monotonic merge: a row older than the proven revision (e.g.
      // a deferred list snapshot from rev2 landing after detail already
      // converged rev3) is stale — keep the local row and never let its
      // fieldsDiffer check delete the newer detail. Freshness is symmetric
      // with the mutation path: newer state always wins, regardless of which
      // response lands last.
      const nextDetails = { ...botDetails.value };
      const prevSummaries: Record<string, BotSummaryDto | undefined> = {};
      for (const b of prevList) prevSummaries[b.id] = b;
      const mergedRows: BotSummaryDto[] = [];
      const present = new Set<string>();
      for (const b of res.bots) {
        const detailKey = `${targetInstanceId}:${b.id}`;
        // Presence is snapshot membership, not adoption: a stale row for a
        // still-existing Bot proves presence (clears tombstones) even though
        // its fields are too old to merge.
        present.add(detailKey);
        const proven = botProvenRevision[detailKey];
        if (
          typeof b.profileRevision === "number"
          && proven !== undefined
          && b.profileRevision < proven
        ) {
          // Stale snapshot row: the server took this snapshot before newer
          // state we already converged. Keep the local row untouched —
          // details, generations, tombstones, and proven revision all stay.
          const prev = prevSummaries[b.id];
          if (prev) mergedRows.push(prev);
          continue;
        }
        const prev = prevSummaries[b.id];
        // A newer summary revision proves any in-flight detail for an older
        // revision stale — even when no detail is cached yet (sidebar Edit on
        // an unselected Bot starts D1 while bots-changed lands rev2). Bump
        // the generation unconditionally so the late rev1 D1 can neither
        // write the cache nor hand stale instructions to BotDialog.
        if (
          typeof prev?.profileRevision === "number"
          && typeof b.profileRevision === "number"
          && b.profileRevision > prev.profileRevision
        ) {
          botDetailSeq[detailKey] = (botDetailSeq[detailKey] ?? 0) + 1;
        }
        const cached = nextDetails[detailKey];
        if (cached) {
          const revisionStale =
            typeof cached.profileRevision === "number"
            && typeof b.profileRevision === "number"
            && b.profileRevision > cached.profileRevision;
          const fieldsDiffer =
            cached.name !== b.name
            || cached.agent !== b.agent
            || cached.workspace !== b.workspace
            || (cached.model ?? undefined) !== (b.model ?? undefined)
            || (cached.effort ?? undefined) !== (b.effort ?? undefined)
            || cached.enabled !== b.enabled
            || !sameBotAvatar(cached.avatar, b.avatar)
            || (cached.role ?? undefined) !== (b.role ?? undefined);
          if (revisionStale || fieldsDiffer) {
            delete nextDetails[detailKey];
            botDetailSeq[detailKey] = (botDetailSeq[detailKey] ?? 0) + 1;
          }
        }
        mergedRows.push(
          prevRuntime[b.id] && !b.hasRuntime ? { ...b, hasRuntime: true as const } : b,
        );
        if (typeof b.profileRevision === "number") {
          botProvenRevision[detailKey] = Math.max(proven ?? -1, b.profileRevision);
        }
      }
      // Tombstone maintenance on an authoritative snapshot: present ids are
      // alive (Bot ids are never reused, so presence clears the tombstone);
      // ids we previously tracked but the server no longer returns are proven
      // deleted — tombstone them so a late mutation response cannot resurrect
      // the row, and drop their cached details. First loads prove nothing:
      // with no previously known ids the absent set is empty by construction.
      // (`present` is raw snapshot membership: stale rows that kept their
      // local row still prove the Bot exists and clear tombstones.)
      const knownKeys = new Set<string>();
      for (const b of prevList) knownKeys.add(`${targetInstanceId}:${b.id}`);
      for (const key of Object.keys(nextDetails)) {
        if (key.startsWith(`${targetInstanceId}:`)) knownKeys.add(key);
      }
      for (const key of Object.keys(botProvenRevision)) {
        if (key.startsWith(`${targetInstanceId}:`)) knownKeys.add(key);
      }
      for (const key of Object.keys(botDeletedAtSeq)) {
        if (key.startsWith(`${targetInstanceId}:`)) knownKeys.add(key);
      }
      for (const key of knownKeys) {
        if (present.has(key)) {
          delete botDeletedAtSeq[key];
        } else {
          if (botDeletedAtSeq[key] === undefined) {
            botDeletedAtSeq[key] = (botDeletedAtSeq[key] ?? 0) + 1;
            // Invalidate any in-flight detail so a stale response cannot
            // resurrect the dropped entry either.
            botDetailSeq[key] = (botDetailSeq[key] ?? 0) + 1;
          }
          delete nextDetails[key];
          delete botDetailHydrated[key];
        }
      }
      botDetails.value = nextDetails;
      botsByInstance.value = {
        ...botsByInstance.value,
        [targetInstanceId]: mergedRows,
      };
      botsLoaded.value = {
        ...botsLoaded.value,
        [targetInstanceId]: true,
      };
      return res.bots;
    } catch (err: unknown) {
      // A failed refresh leaves no fresh cache: invalidate so the next Bots
      // tab entry retries instead of serving the stale list forever. Only the
      // latest request may invalidate; a stale failure must not clear a newer
      // success.
      if (botsListSeq[targetInstanceId] === seq) {
        botsLoaded.value = {
          ...botsLoaded.value,
          [targetInstanceId]: false,
        };
      }
      throw err;
    } finally {
      // Only this instance's counter decrements; a stale (superseded) A must
      // not clear B's spinner. Clamp at zero against double-decrement.
      const remaining = Math.max(0, (loadingBotsByInstance.value[targetInstanceId] ?? 1) - 1);
      if (remaining === 0) {
        const { [targetInstanceId]: _done, ...rest } = loadingBotsByInstance.value;
        loadingBotsByInstance.value = rest;
      } else {
        loadingBotsByInstance.value = { ...loadingBotsByInstance.value, [targetInstanceId]: remaining };
      }
    }
  }

  // True when the cache holds a full BotDetailDto from an authoritative
  // source (bots.get/create/update) — never a list synthesis. The revision
  // comparison keeps a stale hydration from gating a newer dialog open: if
  // the summary has since moved past the hydrated revision, a refetch is due.
  function isBotDetailHydrated(targetInstanceId: string, botId: string): boolean {
    const detailKey = `${targetInstanceId}:${botId}`;
    const hydratedRev = botDetailHydrated[detailKey];
    if (hydratedRev === undefined) return false;
    if (!(detailKey in botDetails.value)) return false;
    const summaryRev = botsByInstance.value[targetInstanceId]?.find((b) => b.id === botId)?.profileRevision;
    if (typeof summaryRev === "number" && summaryRev > hydratedRev) return false;
    return true;
  }

  async function loadBotDetail(targetInstanceId: string, botId: string): Promise<BotDetailDto> {
    const detailKey = `${targetInstanceId}:${botId}`;
    const seq = (botDetailSeq[detailKey] ?? 0) + 1;
    botDetailSeq[detailKey] = seq;
    const res = unwrapRpc(
      await api.rpc<{ bot: BotDetailDto }>(targetInstanceId, MSG.botsGet, { id: botId }),
    );
    // A stale (superseded) detail response must not clobber the newer cache,
    // nor may it pose as an authoritative answer for callers with side
    // effects (e.g. BotDialog instructions fill). When a newer cache row
    // exists, return it; when the cache is still empty (e.g. a rev1 D1 raced
    // by a rev2 summary that bumped the generation), the stale rev1 payload
    // must never reach the caller — refetch authoritatively instead.
    if (botDetailSeq[detailKey] !== seq) {
      const current = botDetails.value[detailKey];
      if (current) return current;
      return await loadBotDetail(targetInstanceId, botId);
    }
    requireSupportedAvatar(res.bot);
    const prevDetail = botDetails.value[detailKey];
    botDetails.value = {
      ...botDetails.value,
      [detailKey]:
        prevDetail?.hasRuntime && !res.bot.hasRuntime ? { ...res.bot, hasRuntime: true as const } : res.bot,
    };
    botProvenRevision[detailKey] = Math.max(botProvenRevision[detailKey] ?? -1, res.bot.profileRevision);
    botDetailHydrated[detailKey] = res.bot.profileRevision;
    return res.bot;
  }

  // Local list convergence for a committed Bot write: the follow-up list
  // refresh is best-effort, so the dialog must see its Bot immediately.
  // Keeps a sticky hasRuntime=true (execution evidence) the same way the
  // list snapshot merge does — a refresh row must never clear it.
  // Monotonic: a late mutation response at an older profileRevision never
  // rolls back a newer row, and a tombstoned (authoritatively deleted) Bot is
  // never resurrected. Returns true when the row was adopted.
  function mergeBotSummary(targetInstanceId: string, bot: BotDetailDto): boolean {
    const key = `${targetInstanceId}:${bot.id}`;
    if (botDeletedAtSeq[key] !== undefined) return false;
    const proven = botProvenRevision[key];
    if (proven !== undefined && bot.profileRevision < proven) return false;
    botProvenRevision[key] = Math.max(proven ?? -1, bot.profileRevision);
    const list = botsByInstance.value[targetInstanceId] ?? [];
    const prev = list.find((b) => b.id === bot.id);
    if (
      prev &&
      typeof prev.profileRevision === "number" &&
      bot.profileRevision < prev.profileRevision
    ) {
      return false;
    }
    const row: BotSummaryDto =
      prev?.hasRuntime && !bot.hasRuntime ? { ...bot, hasRuntime: true as const } : bot;
    const idx = list.findIndex((b) => b.id === bot.id);
    const next = idx >= 0 ? [...list.slice(0, idx), row, ...list.slice(idx + 1)] : [...list, row];
    botsByInstance.value = { ...botsByInstance.value, [targetInstanceId]: next };
    botsLoaded.value = { ...botsLoaded.value, [targetInstanceId]: true };
    return true;
  }

  async function createBot(
    targetInstanceId: string,
    payload: {
      name: string;
      agent: string;
      workspace?: string;
      avatar?: BotAvatarConfig;
      role?: string;
      instructions?: string;
      model?: string;
      effort?: string;
      executionInstanceId?: string;
      enabled?: boolean;
    },
  ): Promise<BotDetailDto> {
    const res = unwrapRpc(
      await api.rpc<{ bot: BotDetailDto }>(targetInstanceId, MSG.botsCreate, payload),
    );
    requireSupportedAvatar(res.bot);
    const detailKey = `${targetInstanceId}:${res.bot.id}`;
    // Monotonic detail write: a late create response (older revision, or a
    // tombstoned id) must not roll back newer converged state.
    if (
      botDeletedAtSeq[detailKey] === undefined &&
      (botProvenRevision[detailKey] === undefined || res.bot.profileRevision >= botProvenRevision[detailKey])
    ) {
      const prevDetail = botDetails.value[detailKey];
      botDetails.value = {
        ...botDetails.value,
        [detailKey]:
          prevDetail?.hasRuntime && !res.bot.hasRuntime
            ? { ...res.bot, hasRuntime: true as const }
            : res.bot,
      };
      botProvenRevision[detailKey] = Math.max(botProvenRevision[detailKey] ?? -1, res.bot.profileRevision);
      botDetailHydrated[detailKey] = res.bot.profileRevision;
      mergeBotSummary(targetInstanceId, res.bot);
    }
    botDetailSeq[detailKey] = (botDetailSeq[detailKey] ?? 0) + 1;
    // The mutation RPC already committed (every create mints a new Bot id):
    // a failed follow-up list refresh must not report the create as failed —
    // the user retrying would mint a second durable Bot. Merge locally and
    // let the refresh converge best-effort in the background.
    void loadBots(targetInstanceId).catch(() => {});
    return res.bot;
  }

  async function updateBot(
    targetInstanceId: string,
    botId: string,
    patch: {
      name?: string;
      avatar?: BotAvatarConfig | null;
      role?: string | null;
      instructions?: string | null;
      agent?: string;
      workspace?: string;
      /** Ask the daemon to allocate a fresh dedicated workspace instead. */
      dedicatedWorkspace?: boolean;
      model?: string | null;
      effort?: string | null;
      executionInstanceId?: string | null;
      enabled?: boolean | null;
    },
  ): Promise<BotDetailDto> {
    const res = unwrapRpc(
      await api.rpc<{ bot: BotDetailDto }>(targetInstanceId, MSG.botsUpdate, { id: botId, ...patch }),
    );
    requireSupportedAvatar(res.bot);
    const detailKey = `${targetInstanceId}:${botId}`;
    // Same monotonic rule as create: a stale update response never rolls
    // back newer converged state or resurrects a deleted Bot.
    if (
      botDeletedAtSeq[detailKey] === undefined &&
      (botProvenRevision[detailKey] === undefined || res.bot.profileRevision >= botProvenRevision[detailKey])
    ) {
      const prevDetail = botDetails.value[detailKey];
      botDetails.value = {
        ...botDetails.value,
        [detailKey]:
          prevDetail?.hasRuntime && !res.bot.hasRuntime
            ? { ...res.bot, hasRuntime: true as const }
            : res.bot,
      };
      botProvenRevision[detailKey] = Math.max(botProvenRevision[detailKey] ?? -1, res.bot.profileRevision);
      botDetailHydrated[detailKey] = res.bot.profileRevision;
      mergeBotSummary(targetInstanceId, res.bot);
    }
    botDetailSeq[detailKey] = (botDetailSeq[detailKey] ?? 0) + 1;
    // Same committed-write rule as create: the update already persisted, so
    // merge locally and refresh best-effort instead of failing the save.
    void loadBots(targetInstanceId).catch(() => {});
    return res.bot;
  }

  // A Bot that left the catalog must not come back from a deferred list
  // snapshot taken before it left, and must not stay selected once it is gone.
  // Retire first: the snapshot then lands on the stale branch instead of
  // reinserting the row.
  function dropBotFromCatalog(targetInstanceId: string, botId: string): void {
    retireBotCatalogRequests(targetInstanceId);
    dropBotDetail(targetInstanceId, botId);
    const list = botsByInstance.value[targetInstanceId] ?? [];
    botsByInstance.value = {
      ...botsByInstance.value,
      [targetInstanceId]: list.filter((bot) => bot.id !== botId),
    };
    if (instanceId.value === targetInstanceId && selectedBotId.value === botId) {
      clearSelection();
    }
  }

  async function deleteBot(targetInstanceId: string, botId: string): Promise<void> {
    unwrapRpc(await api.rpc<{ ok: boolean }>(targetInstanceId, MSG.botsDelete, { id: botId }));
    dropBotFromCatalog(targetInstanceId, botId);
  }

  async function previewBotRemoval(targetInstanceId: string, botId: string): Promise<BotRemovalPreviewDto> {
    const res = unwrapRpc(await api.rpc<{ impact: BotRemovalPreviewDto }>(
      targetInstanceId,
      MSG.botsRemovePreview,
      { id: botId },
    ));
    return res.impact;
  }

  async function removeBot(
    targetInstanceId: string,
    input: {
      botId: string;
      requestId: string;
      previewRevision: string;
      clearDirectHistory: boolean;
      releaseDirectBindings: boolean;
      deleteDedicatedWorkspace: boolean;
    },
  ): Promise<LifecycleOperationDto> {
    const res = unwrapRpc(await api.rpc<{ operation: LifecycleOperationDto }>(
      targetInstanceId,
      MSG.botsRemove,
      {
        id: input.botId,
        requestId: input.requestId,
        previewRevision: input.previewRevision,
        clearDirectHistory: input.clearDirectHistory,
        releaseDirectBindings: input.releaseDirectBindings,
        deleteDedicatedWorkspace: input.deleteDedicatedWorkspace,
      },
    ));
    if (res.operation.phase === "completed") {
      // The removal is durable: the row leaves the catalog instead of turning
      // into a disabled retired row (nothing disabled remains to show).
      dropBotFromCatalog(targetInstanceId, input.botId);
    }
    try {
      await loadBots(targetInstanceId);
    } catch {
      // Removal already returned a durable operation. A catalog refresh
      // failure must not look like the removal itself failed.
    }
    return res.operation;
  }

  async function getLifecycleOperation(targetInstanceId: string, id: string): Promise<LifecycleOperationDto> {
    const res = unwrapRpc(await api.rpc<{ operation: LifecycleOperationDto }>(
      targetInstanceId,
      MSG.lifecycleOperationsGet,
      { id },
    ));
    return res.operation;
  }

  // RPC: Conversations & Topics
  function mergeTopicSwitchSnapshot(
    instanceId: string,
    current: TopicSummaryDto | undefined,
    incoming: TopicSummaryDto,
    epochAtRequest: number,
  ): TopicSummaryDto {
    const conversationKey = `${instanceId}:${incoming.conversationId}`;
    const key = topicSwitchKey(instanceId, incoming.conversationId, incoming.id);
    const currentGeneration = Math.max(topicSwitchWatermarks.get(key)?.generation ?? 0, current?.contextGeneration ?? 1);
    if (current && (incoming.contextGeneration ?? 1) < currentGeneration) return current;
    const highWater = topicSwitchRevisions[key] ?? 0;
    const tombstone = topicSwitchTombstones[key] ?? 0;
    const localChanged = (topicSwitchEpochs[conversationKey] ?? 0) !== epochAtRequest;
    if (incoming.pendingSwitch && (incoming.pendingSwitch.revision < highWater || incoming.pendingSwitch.revision <= tombstone)) {
      if (current?.pendingSwitch && current.pendingSwitch.revision > tombstone) return { ...incoming, pendingSwitch: current.pendingSwitch };
      const next = { ...incoming };
      delete next.pendingSwitch;
      return next;
    }
    if (localChanged && !current?.pendingSwitch && incoming.pendingSwitch && incoming.pendingSwitch.revision <= highWater) {
      const next = { ...incoming };
      delete next.pendingSwitch;
      return next;
    }
    if (!incoming.pendingSwitch && localChanged && current?.pendingSwitch) {
      return { ...incoming, pendingSwitch: current.pendingSwitch };
    }
    if (incoming.pendingSwitch) {
      topicSwitchRevisions[key] = Math.max(highWater, incoming.pendingSwitch.revision);
    }
    return incoming;
  }

  async function loadConversations(
    targetInstanceId: string,
    filter?: { botId?: string },
  ): Promise<ConversationSummaryDto[]> {
    const res = unwrapRpc(
      await api.rpc<{ conversations: ConversationSummaryDto[] }>(
        targetInstanceId,
        MSG.conversationsList,
        filter ?? {},
      ),
    );
    conversationsByInstance.value = {
      ...conversationsByInstance.value,
      [targetInstanceId]: res.conversations,
    };
    return res.conversations;
  }

  async function loadTopics(targetInstanceId: string, conversationId: string): Promise<TopicSummaryDto[]> {
    const key = `${targetInstanceId}:${conversationId}`;
    const seq = (topicsSeq[key] ?? 0) + 1;
    const switchEpochAtRequest = topicSwitchEpochs[key] ?? 0;
    topicsSeq[key] = seq;
    const res = unwrapRpc(
      await api.rpc<{ topics: TopicSummaryDto[] }>(targetInstanceId, MSG.topicsList, { conversationId }),
    );
    const incoming = withoutRetiredTopics(key, res.topics);
    if (topicsSeq[key] !== seq) {
      // A newer write (create merge or WS event) landed while this snapshot
      // was in flight: merge the snapshot into the newer rows by id instead
      // of replacing them, so a late T1 cannot delete Topic B. Newer rows win
      // on id conflict. Retired ids stay out, so a late list cannot resurrect
      // a topic this client already deleted.
      const currentList = withoutRetiredTopics(key, topicsByConversation.value[key] ?? []);
      const currentById = new Map(currentList.map((topic) => [topic.id, topic]));
      const merged: Record<string, TopicSummaryDto> = {};
      for (const topic of incoming) {
        const mergedPending = mergeTopicSwitchSnapshot(targetInstanceId, currentById.get(topic.id), topic, switchEpochAtRequest);
        const latest = currentById.get(topic.id);
        if (latest) {
          merged[topic.id] = { ...latest };
          if (mergedPending.pendingSwitch) merged[topic.id]!.pendingSwitch = mergedPending.pendingSwitch;
          else delete merged[topic.id]!.pendingSwitch;
        } else {
          merged[topic.id] = mergedPending;
        }
      }
      for (const topic of currentList) merged[topic.id] = merged[topic.id] ?? topic;
      const next = Object.values(merged);
      for (const topic of next) rememberTopicEffectiveSnapshot(targetInstanceId, topic);
      topicsByConversation.value = { ...topicsByConversation.value, [key]: next };
      return next;
    }
    noteDroppedTopics(key, topicsByConversation.value[key] ?? [], incoming);
    const currentById = new Map((topicsByConversation.value[key] ?? []).map((topic) => [topic.id, topic]));
    const merged = incoming.map((topic) => mergeTopicSwitchSnapshot(targetInstanceId, currentById.get(topic.id), topic, switchEpochAtRequest));
    for (const topic of merged) rememberTopicEffectiveSnapshot(targetInstanceId, topic);
    topicsByConversation.value = {
      ...topicsByConversation.value,
      [key]: merged,
    };
    reconcileMissingActiveTopic(targetInstanceId, conversationId, merged);
    return merged;
  }

  function noteDroppedTopics(key: string, previous: TopicSummaryDto[], next: TopicSummaryDto[]): void {
    for (const topic of previous) {
      if (next.some((item) => item.id === topic.id)) continue;
      const retired = retiredTopicIds[key] ?? new Set<string>();
      retired.add(topic.id);
      retiredTopicIds[key] = retired;
    }
  }

  function withoutRetiredTopics(key: string, topics: TopicSummaryDto[]): TopicSummaryDto[] {
    const retired = retiredTopicIds[key];
    if (!retired || retired.size === 0) return topics;
    return topics.filter((topic) => !retired.has(topic.id));
  }

  function reconcileMissingActiveTopic(
    targetInstanceId: string,
    conversationId: string,
    topics: TopicSummaryDto[],
  ): void {
    if (instanceId.value !== targetInstanceId || activeConversationId.value !== conversationId) return;
    if (!activeTopicId.value || topics.some((topic) => topic.id === activeTopicId.value)) return;
    const ordered = sortTopicsNewestFirst(topics);
    const fallback = ordered.find((topic) => topic.status === "active") ?? ordered[0];
    if (fallback) {
      void switchTopic(fallback.id);
      return;
    }
    activeTopicId.value = null;
    syncBotPaneTopic();
    messages.value = [];
    activeRun.value = null;
    queuedOwnRuns.value = {};
    clearDirectTracePages();
    if (directTraceFollow) clearDirectTraceFollow();
    activeMemberTurn.value = null;
    liveTurn.value = null;
    topicReady.value = true;
  }

  function upsertTopic(targetInstanceId: string, topic: TopicSummaryDto): void {
    const key = `${targetInstanceId}:${topic.conversationId}`;
    if (retiredTopicIds[key]?.has(topic.id)) return;
    const currentList = topicsByConversation.value[key] ?? [];
    const previous = currentList.find((item) => item.id === topic.id);
    const idx = currentList.findIndex((item) => item.id === topic.id);
    const switchKey = topicSwitchKey(targetInstanceId, topic.conversationId, topic.id);
    const generation = topic.contextGeneration ?? 1;
    const knownGeneration = Math.max(previous?.contextGeneration ?? 1, topicSwitchWatermarks.get(switchKey)?.generation ?? 1);
    if (generation < knownGeneration) return;
    topicsSeq[key] = (topicsSeq[key] ?? 0) + 1;
    const highWater = topicSwitchRevisions[switchKey] ?? 0;
    const tombstone = topicSwitchTombstones[switchKey] ?? 0;
    let nextTopic = topic;
    if (topic.pendingSwitch && (topic.pendingSwitch.revision < highWater || topic.pendingSwitch.revision <= tombstone)) {
      if (previous?.pendingSwitch && previous.pendingSwitch.revision > tombstone) nextTopic = { ...topic, pendingSwitch: previous.pendingSwitch };
      else {
        nextTopic = { ...topic };
        delete nextTopic.pendingSwitch;
      }
    } else if (!previous?.pendingSwitch && topic.pendingSwitch && topic.pendingSwitch.revision <= highWater) {
      nextTopic = { ...topic };
      delete nextTopic.pendingSwitch;
    } else if (!topic.pendingSwitch && previous?.pendingSwitch
      && Date.parse(topic.updatedAt) < Date.parse(previous.pendingSwitch.requestedAt)) {
      nextTopic = { ...topic, pendingSwitch: previous.pendingSwitch };
    } else if (topic.pendingSwitch) {
      topicSwitchRevisions[switchKey] = Math.max(highWater, topic.pendingSwitch.revision);
    }
    const next = idx >= 0 ? currentList.map((item, index) => (index === idx ? nextTopic : item)) : [...currentList, nextTopic];
    rememberTopicEffectiveSnapshot(targetInstanceId, nextTopic);
    topicsByConversation.value = { ...topicsByConversation.value, [key]: next };
    const generationAdvanced = (topic.contextGeneration ?? 1) > (previous?.contextGeneration ?? 1);
    if (
      generationAdvanced
      && instanceId.value === targetInstanceId
      && activeConversationId.value === topic.conversationId
      && activeTopicId.value === topic.id
    ) {
      void reloadActiveTopic();
    }
  }

  async function reloadActiveTopic(): Promise<void> {
    const topicId = activeTopicId.value;
    const conversationId = activeConversationId.value;
    const targetInstanceId = instanceId.value;
    if (!topicId || !conversationId || !targetInstanceId) return;
    const generation = ++currentSelectionGeneration;
    historyRequestSequence += 1;
    discoverySequence += 1;
    retireOlderRequest();
    touchTranscript();
    topicReady.value = false;
    messages.value = [];
    oldestSeq.value = undefined;
    newestSeq.value = undefined;
    contiguousNewestSeq.value = undefined;
    hasMoreBefore.value = false;
    hasMoreAfter.value = false;
    activeRun.value = null;
    queuedOwnRuns.value = {};
    clearDirectTracePages();
    if (directTraceFollow) clearDirectTraceFollow();
    activeMemberTurn.value = null;
    liveTurn.value = null;
    latestPlanRunId.value = null;
    cancellingRunId.value = null;
    cancelUncertaintyRunId.value = null;
    cancelError.value = null;
    ownershipUncertain.value = false;
    promptInFlight.value = false;
    promptError.value = null;
    promptErrorDetail.value = null;
    currentDraftRequestId.value = null;
    lastPromptText.value = "";
    await loadHistory(targetInstanceId, conversationId, topicId);
    if (generation !== currentSelectionGeneration || activeTopicId.value !== topicId) return;
  }

  function retireTopic(targetInstanceId: string, conversationId: string, topicId: string): void {
    const key = `${targetInstanceId}:${conversationId}`;
    const retired = retiredTopicIds[key] ?? new Set<string>();
    retired.add(topicId);
    retiredTopicIds[key] = retired;
    topicsSeq[key] = (topicsSeq[key] ?? 0) + 1;
    const next = (topicsByConversation.value[key] ?? []).filter((topic) => topic.id !== topicId);
    topicsByConversation.value = { ...topicsByConversation.value, [key]: next };
    reconcileMissingActiveTopic(targetInstanceId, conversationId, next);
  }

  async function updateTopic(
    targetInstanceId: string,
    conversationId: string,
    topicId: string,
    title: string,
  ): Promise<TopicSummaryDto> {
    const res = unwrapRpc(await api.rpc<{ topic: TopicSummaryDto }>(targetInstanceId, MSG.topicsUpdate, {
      conversationId,
      topicId,
      title,
    }));
    upsertTopic(targetInstanceId, res.topic);
    return res.topic;
  }

  function normalizedTopicTarget(instanceId: string, topic: TopicSummaryDto): EffectiveExecutionTarget {
    const target = topic.effectiveTarget!;
    return {
      instanceId: normalizeExecutionInstanceId(target.instanceId ?? topic.executionInstanceId, instanceId),
      agent: target.agent,
      model: target.resetModel ? undefined : target.model,
      effort: target.resetEffort ? undefined : target.effort,
    };
  }

  function rememberTopicEffectiveSnapshot(instanceId: string, topic: TopicSummaryDto): void {
    const key = topicSwitchKey(instanceId, topic.conversationId, topic.id);
    const generation = topic.contextGeneration ?? 1;
    const latestSwitchSeq = topic.latestSwitchSeq;
    const existing = topicSwitchWatermarks.get(key);
    if (existing) {
      if (generation < existing.generation) return;
      // A snapshot behind the known committed boundary must not roll the target
      // back, even if its Topic.updatedAt moved for an unrelated reason.
      if (
        generation === existing.generation
        && existing.latestSwitchSeq !== undefined
        && (latestSwitchSeq === undefined || latestSwitchSeq < existing.latestSwitchSeq)
      ) return;
    }
    topicSwitchWatermarks.set(key, {
      generation: Math.max(generation, existing?.generation ?? 1),
      latestSwitchSeq: generation === existing?.generation
        ? (latestSwitchSeq !== undefined
            ? Math.max(existing?.latestSwitchSeq ?? 0, latestSwitchSeq)
            : existing?.latestSwitchSeq)
        : latestSwitchSeq,
    });
    if (!topic.effectiveTarget?.agent) return;
    const current = effectiveTopicTargets.get(key);
    const parsed = Date.parse(topic.updatedAt);
    const at = Number.isFinite(parsed) ? parsed : 0;
    if (current && generation < current.generation) return;
    if (
      current
      && generation === current.generation
      && current.seq !== undefined
      && latestSwitchSeq !== undefined
      && latestSwitchSeq < current.seq
    ) return;
    effectiveTopicTargets.set(key, {
      target: normalizedTopicTarget(instanceId, topic),
      wireTarget: { ...topic.effectiveTarget },
      at,
      ...(latestSwitchSeq !== undefined ? { seq: latestSwitchSeq } : {}),
      generation,
    });
  }

  function topicPendingSwitch(instanceId: string, conversationId: string, topicId: string): PendingTopicSwitchDto | undefined {
    return topicsByConversation.value[`${instanceId}:${conversationId}`]?.find((topic) => topic.id === topicId)?.pendingSwitch;
  }

  function writeTopicPendingSwitch(instanceId: string, conversationId: string, topicId: string, pending: PendingTopicSwitchDto | undefined, revision?: number): boolean {
    const key = topicSwitchKey(instanceId, conversationId, topicId);
    const highWater = topicSwitchRevisions[key] ?? 0;
    const tombstone = topicSwitchTombstones[key] ?? 0;
    if (pending && (pending.revision < highWater || pending.revision <= tombstone)) return false;
    if (!pending && revision !== undefined && (revision < highWater || revision <= tombstone)) return false;
    if (!pending && revision !== undefined) topicSwitchTombstones[key] = Math.max(tombstone, revision);
    topicSwitchRevisions[key] = Math.max(highWater, pending?.revision ?? revision ?? 0);
    const conversationKey = `${instanceId}:${conversationId}`;
    topicSwitchEpochs[conversationKey] = (topicSwitchEpochs[conversationKey] ?? 0) + 1;
    const rows = topicsByConversation.value[conversationKey];
    if (!rows) return true;
    topicsByConversation.value = {
      ...topicsByConversation.value,
      [conversationKey]: rows.map((topic) => {
        if (topic.id !== topicId) return topic;
        if (pending) return { ...topic, pendingSwitch: pending };
        const next = { ...topic };
        delete next.pendingSwitch;
        return next;
      }),
    };
    return true;
  }

  function topicEffectiveTarget(instanceId: string, conversationId: string, topicId: string, fallback: EffectiveExecutionTarget): EffectiveExecutionTarget {
    const topic = topicsByConversation.value[`${instanceId}:${conversationId}`]?.find((row) => row.id === topicId) as
      | (TopicSummaryDto & { effectiveTarget?: SwitchTargetDto; execution?: SwitchTargetDto })
      | undefined;
    const cached = effectiveTopicTargets.get(topicSwitchKey(instanceId, conversationId, topicId));
    if (cached) return cached.target;
    const advertised = topic?.effectiveTarget ?? topic?.execution;
    if (advertised && typeof advertised.agent === "string" && advertised.agent) {
      return {
        instanceId: advertised.instanceId ?? topic?.executionInstanceId ?? instanceId,
        agent: advertised.agent,
        model: advertised.resetModel ? undefined : advertised.model,
        effort: advertised.resetEffort ? undefined : advertised.effort,
      };
    }
    if (topic?.executionInstanceId) return { ...fallback, instanceId: topic.executionInstanceId };
    return fallback;
  }

  async function setTopicSwitch(
    targetInstanceId: string,
    conversationId: string,
    topicId: string,
    target: SwitchTargetDto,
    reason?: string,
  ): Promise<boolean> {
    try {
      const pending = unwrapRpc(await api.rpc<TopicsSwitchSetResult>(targetInstanceId, MSG.topicsSwitchSet, {
        conversationId,
        topicId,
        target,
        ...(reason ? { reason } : {}),
      }));
      return writeTopicPendingSwitch(targetInstanceId, conversationId, topicId, pending);
    } catch (error) {
      pushToast(error instanceof DirectBotRpcError && ["unsupported-rpc", "unknown-type"].includes(error.code) ? "info" : "error",
        error instanceof DirectBotRpcError && ["unsupported-rpc", "unknown-type"].includes(error.code) ? "switch.agentUnsupported" : "switch.failed");
      return false;
    }
  }

  async function cancelTopicSwitch(targetInstanceId: string, conversationId: string, topicId: string, revision: number): Promise<boolean> {
    try {
      const result = unwrapRpc(await api.rpc<TopicsSwitchCancelResult>(targetInstanceId, MSG.topicsSwitchCancel, {
        conversationId,
        topicId,
        controlRevision: revision,
      }));
      const applied = writeTopicPendingSwitch(targetInstanceId, conversationId, topicId, result.pending, result.cancelled ? revision : undefined);
      if (!result.cancelled) pushToast("info", "switch.cancelStale");
      return result.cancelled && applied;
    } catch (error) {
      pushToast("error", "switch.failed");
      return false;
    }
  }

  /**
   * Fork this Direct Topic with a bounded prompt handoff. Mirrors
   * `groupsStore.forkGroupTopic`: upsert the returned Topic and switch to it,
   * so the caller's dialog closes onto the fork it just created.
   */
  async function forkDirectTopic(
    targetInstanceId: string,
    input: DirectTopicForkInput,
  ): Promise<TopicSummaryDto> {
    const res = unwrapRpc(
      await api.rpc<{ topic: TopicSummaryDto }>(targetInstanceId, MSG.directTopicsFork, input),
    );
    upsertTopic(targetInstanceId, res.topic);
    if (instanceId.value === targetInstanceId && activeConversationId.value === input.conversationId) {
      await switchTopic(res.topic.id);
    }
    return res.topic;
  }

  async function archiveTopic(targetInstanceId: string, conversationId: string, topicId: string): Promise<TopicSummaryDto> {
    const res = unwrapRpc(await api.rpc<{ topic: TopicSummaryDto }>(targetInstanceId, MSG.topicsArchive, {
      conversationId,
      topicId,
    }));
    upsertTopic(targetInstanceId, res.topic);
    return res.topic;
  }

  async function restoreTopic(targetInstanceId: string, conversationId: string, topicId: string): Promise<TopicSummaryDto> {
    const res = unwrapRpc(await api.rpc<{ topic: TopicSummaryDto }>(targetInstanceId, MSG.topicsRestore, {
      conversationId,
      topicId,
    }));
    upsertTopic(targetInstanceId, res.topic);
    return res.topic;
  }

  async function previewTopic(
    targetInstanceId: string,
    conversationId: string,
    topicId: string,
  ): Promise<TopicImpactDto> {
    const res = unwrapRpc(await api.rpc<{ impact: TopicImpactDto }>(targetInstanceId, MSG.topicsPreview, {
      conversationId,
      topicId,
    }));
    return res.impact;
  }

  async function teardownTopic(
    targetInstanceId: string,
    conversationId: string,
    topicId: string,
    requestId: string,
    releaseBindings = false,
  ): Promise<void> {
    unwrapRpc(await api.rpc(targetInstanceId, MSG.topicsTeardown, {
      conversationId,
      topicId,
      requestId,
      ...(releaseBindings ? { releaseBindings: true } : {}),
    }));
    retireTopic(targetInstanceId, conversationId, topicId);
  }

  async function abandonRun(targetInstanceId: string, runId: string): Promise<void> {
    unwrapRpc(await api.rpc(targetInstanceId, MSG.runsAbandon, { runId }));
  }

  async function clearTopic(
    targetInstanceId: string,
    conversationId: string,
    topicId: string,
    requestId: string,
    releaseBindings = false,
  ): Promise<TopicSummaryDto> {    const res = unwrapRpc(await api.rpc<{ topic: TopicSummaryDto }>(targetInstanceId, MSG.topicsClear, {
      conversationId,
      topicId,
      requestId,
      confirm: true,
      ...(releaseBindings ? { releaseBindings: true } : {}),
    }));
    upsertTopic(targetInstanceId, res.topic);
    return res.topic;
  }

  async function createTopic(
    targetInstanceId: string,
    conversationId: string,
    title: string,
  ): Promise<TopicSummaryDto> {
    const res = unwrapRpc(
      await api.rpc<{ topic: TopicSummaryDto }>(targetInstanceId, MSG.topicsCreate, {
        conversationId,
        title,
      }),
    );
    const key = `${targetInstanceId}:${conversationId}`;
    topicsSeq[key] = (topicsSeq[key] ?? 0) + 1;
    const currentList = topicsByConversation.value[key] ?? [];
    const idx = currentList.findIndex((t) => t.id === res.topic.id);
    if (idx >= 0) {
      const next = [...currentList];
      next[idx] = res.topic;
      topicsByConversation.value = { ...topicsByConversation.value, [key]: next };
    } else {
      topicsByConversation.value = {
        ...topicsByConversation.value,
        [key]: [...currentList, res.topic],
      };
    }
    // A persisted Direct Conversation row alone does not lock identity:
    // only an actual binding/session (execution evidence) converges
    // hasRuntime. Delete stays fail-closed backend-side via bot_in_use.
    // Switch to new topic if in the same conversation
    if (instanceId.value === targetInstanceId && activeConversationId.value === conversationId) {
      await switchTopic(res.topic.id);
    }
    return res.topic;
  }

  // History loading and transcript convergence. Every load closes the
  // admission gate at (re)discovery start and reopens it only on proven
  // discovery (active candidate or authoritative no-candidate): the terminal
  // owner handoff below re-runs discovery instead of trusting a background
  // transcript refresh, so a queued next Run can never hide behind an open
  // gate. Transcript paging stays seq-cursor driven.

  // Merge one newest-bounded page into the loaded window, preserving the
  // already-loaded left edge and newest cursor. Loaded rows win on id
  // conflict (same id with locally-merged stream state).
  function mergeHistoryPage(
    res: ConversationHistoryResponseDto,
    merged: Record<string, ConversationMessageDto>,
  ): void {
    for (const m of res.messages) {
      merged[m.id] = m;
    }
    for (const m of messages.value) {
      merged[m.id] = m;
    }
    messages.value = Object.values(merged).sort((a, b) => a.seq - b.seq);
    transcriptRevision += 1;
    const prevOldest = oldestSeq.value;
    if (res.oldestSeq !== undefined && (prevOldest === undefined || res.oldestSeq < prevOldest)) {
      oldestSeq.value = res.oldestSeq;
      hasMoreBefore.value = res.hasMoreBefore;
    }
    // Monotonic max: a live message that arrived mid-load may already have
    // pushed newestSeq past this page's tail — never roll it back.
    if (res.newestSeq !== undefined && (newestSeq.value === undefined || res.newestSeq > newestSeq.value)) {
      newestSeq.value = res.newestSeq;
    }
    hasMoreAfter.value = res.hasMoreAfter;
  }
  // Fill an interior seq hole between the previously loaded newest row and a
  // bounded newest tail (e.g. >50 durable messages arrived while offline).
  // Pages forward with afterSeq until the cursor reaches the tail: each page
  // must strictly advance the cursor, so a wedged server terminates instead
  // of spinning. Four-state result: "complete" (window is contiguous),
  // "incomplete" (transport/progress failure — retryable), "superseded"
  // (view switched or a newer reload started — silent exit, never a stale
  // error write), "live-race" (a live message landed mid-fill — the caller
  // convergent-retries the whole load like the single-page fence does).
  async function fillHistoryGap(
    iId: string,
    cId: string,
    tId: string,
    requestSequence: number,
    revision: number,
    fromNewest: number,
    tailOldest: number,
    tailNewest: number | undefined,
    merged: Record<string, ConversationMessageDto>,
  ): Promise<"complete" | "incomplete" | "superseded" | "live-race"> {
    let cursor = fromNewest;
    // Claim contiguity only through the chained window: walk up from the
    // proven cursor through actually-present seqs (tail rows merged before
    // the fill plus live rows that chained onto the tail). Never jump to the
    // tail max — it may sit above an unfilled hole.
    const markComplete = (): "complete" => {
      const seqs = new Set<number>();
      for (const m of messages.value) seqs.add(m.seq);
      let c = cursor;
      while (seqs.has(c + 1)) c += 1;
      if (contiguousNewestSeq.value === undefined || c > contiguousNewestSeq.value) {
        contiguousNewestSeq.value = c;
      }
      return "complete" as const;
    };
    // Transcript revision the fill itself last produced: the fence below must
    // only fire on EXTERNAL mutations (live messages), not on the fill's own
    // merges. Re-anchor after every own write.
    let expectedRevision = revision;
    for (;;) {
      let gapRes: ConversationHistoryResponseDto;
      try {
        gapRes = unwrapRpc(
          await api.rpc<ConversationHistoryResponseDto>(iId, MSG.conversationHistory, {
            conversationId: cId,
            topicId: tId,
            afterSeq: cursor,
            limit: 50,
          }),
        );
      } catch {
        // Transport failure mid-fill: first check the supersede fence — a
        // reject that lands after a view switch / newer reload belongs to a
        // dead request and must exit silently, never paint the old error onto
        // the new view. Otherwise report incomplete so the caller keeps the
        // gate closed with a retryable error; the retry keys off the
        // contiguous cursor, not the tail max, so the hole is re-attempted.
        if (
          instanceId.value !== iId ||
          activeConversationId.value !== cId ||
          activeTopicId.value !== tId ||
          requestSequence !== historyRequestSequence
        ) {
          return "superseded";
        }
        return "incomplete";
      }
      if (
        instanceId.value !== iId ||
        activeConversationId.value !== cId ||
        activeTopicId.value !== tId ||
        requestSequence !== historyRequestSequence
      ) {
        return "superseded";
      }
      // A live message mutated the transcript while this page was in flight:
      // its rows are not in this page's snapshot, so adopting the page would
      // drop them. Report live-race so the caller convergent-retries the
      // whole load (same discovery id semantics as the single-page fence).
      if (expectedRevision !== transcriptRevision) {
        return "live-race";
      }
      if (gapRes.messages.length === 0) return markComplete();
      for (const m of gapRes.messages) {
        merged[m.id] = m;
      }
      // Re-merge live rows on top: a conversation-message that landed while
      // this page was in flight is newer than the page snapshot and must not
      // be clobbered by the write below.
      for (const m of messages.value) {
        if (m.seq > cursor) merged[m.id] = m;
      }
      messages.value = Object.values(merged).sort((a, b) => a.seq - b.seq);
      touchTranscript();
      expectedRevision = transcriptRevision;
      const pageNewest = Math.max(...gapRes.messages.map((m) => m.seq));
      // Strict progress: a page that does not move past the cursor (empty,
      // duplicate, or rewound) ends the fill instead of looping forever.
      if (pageNewest <= cursor) return "incomplete";
      cursor = pageNewest;
      if (cursor >= tailOldest - 1) return markComplete();
      if (tailNewest !== undefined && cursor >= tailNewest) return markComplete();
    }
  }
  async function loadHistory(
    targetInstanceId?: string,
    convId?: string,
    topId?: string,
    opts?: { harvestTerminalHandoff?: { runId: string }; reuseDiscoveryId?: number },
  ): Promise<void> {
    const iId = targetInstanceId ?? instanceId.value;
    const cId = convId ?? activeConversationId.value;
    const tId = topId ?? activeTopicId.value;
    if (!iId || !cId || !tId) return;
    const requestSequence = ++historyRequestSequence;
    // Every load owns durable-owner discovery: the id minted here fences
    // the recovery below, so concurrent loads cannot interleave owners. A
    // terminal handoff may share one pre-minted id across its retries so
    // concurrent terminal events for the same Run do not stack redundant
    // discovery round trips.
    const discoveryId = opts?.reuseDiscoveryId ?? ++discoverySequence;
    const revision = transcriptRevision;
    loadingHistory.value = true;
    historyError.value = null;
    // (Re)discovery starts: close admission until the owner is proven again.
    topicReady.value = false;
    try {
      const res = unwrapRpc(
        await api.rpc<ConversationHistoryResponseDto>(iId, MSG.conversationHistory, {
          conversationId: cId,
          topicId: tId,
          limit: 50,
          direction: "newest-first",
        }),
      );

      // Verify that the view hasn't switched while loading
      if (instanceId.value !== iId || activeConversationId.value !== cId || activeTopicId.value !== tId) {
        return;
      }
      // Same-view fence: a newer reload started after this request; the stale
      // page must not clobber the newer transcript.
      if (requestSequence !== historyRequestSequence) {
        return;
      }
      // A live event mutated the transcript while this request was in flight
      // (e.g. conversation-message arrived); retry against the same view so
      // persisted history and live state converge instead of overwriting. The
      // retry reuses the same discovery id AND harvest context: it is the
      // same logical discovery, not a newer one, so it must not invalidate
      // its own recovery or drop the handoff harvest.
      if (revision !== transcriptRevision) {
        void loadHistory(iId, cId, tId, {
          reuseDiscoveryId: discoveryId,
          ...(opts?.harvestTerminalHandoff ? { harvestTerminalHandoff: opts.harvestTerminalHandoff } : {}),
        });
        return;
      }

      // Merge the canonical newest page into the loaded window instead of
      // replacing it: the user may have paged back (loadOlder) and be reading
      // older rows. newestSeq tracks the max seen (display cursor);
      // contiguousNewestSeq tracks the max proven contiguous — the gap
      // decision and retry below must key on the latter, or a failed fill
      // would leave newestSeq at the tail max and the retry would conclude
      // "no gap" over a still-holed window.
      const prevContiguousBeforeMerge = contiguousNewestSeq.value;
      const merged: Record<string, ConversationMessageDto> = {};
      mergeHistoryPage(res, merged);
      hasMoreAfter.value = res.hasMoreAfter;
      // Gap fill: when the newest tail starts strictly after the previously
      // proven-contiguous row (e.g. >50 durable messages arrived while
      // offline), the merge above leaves an interior seq hole (1..50 +
      // 71..120). Page forward from the contiguous cursor until the tail is
      // reached so the merged window stays contiguous; Load Older alone
      // cannot repair it because the hole is in the middle, not at either
      // edge. Unbounded with strict per-page progress: only a page that
      // fails to advance the cursor ends the fill, and then recovery below
      // must NOT claim success.
      const tailOldest = res.messages.length > 0
        ? Math.min(...res.messages.map((m) => m.seq))
        : undefined;
      let gapStatus: "complete" | "incomplete" | "superseded" | "live-race" = "complete";
      if (
        tailOldest !== undefined &&
        prevContiguousBeforeMerge !== undefined &&
        tailOldest > prevContiguousBeforeMerge + 1
      ) {
        gapStatus = await fillHistoryGap(
          iId,
          cId,
          tId,
          requestSequence,
          transcriptRevision,
          prevContiguousBeforeMerge,
          tailOldest,
          res.newestSeq,
          merged,
        );
        // Contiguous claim (if any) was made inside the fill; nothing to do.
      } else if (res.newestSeq !== undefined) {
        // No hole: the tail extends (or re-states) a contiguous window.
        if (contiguousNewestSeq.value === undefined || res.newestSeq > contiguousNewestSeq.value) {
          contiguousNewestSeq.value = res.newestSeq;
        }
      }
      // If any bot message in history corresponds to an active run, converge liveTurn
      if (activeRun.value) {
        const canonicalBotMsg = messages.value.find(
          (m) => m.role === "bot" && m.runId === activeRun.value?.id,
        );
        if (canonicalBotMsg) {
          liveTurn.value = null;
        }
      }
      // Durable active-run recovery: after the authoritative tail is in place,
      // query topic-scoped runs so refresh finds the authoritative owner even
      // when no live snapshot/event has arrived yet. The discovery id is
      // passed so a superseded load cannot let its slow recovery overwrite a
      // newer one. Admission opens only on proven discovery (active candidate
      // or authoritative no-candidate): a runs.list failure leaves the gate
      // closed so a prompt cannot take wrong ownership of an unseen Run. An
      // incomplete gap fill likewise keeps the gate closed with a retryable
      // history error instead of presenting a holed transcript as recovered.
      // A superseded fill (view switch / newer reload) exits silently: the
      // newer load owns the transcript now, so this stale one must not paint
      // an error over it. A live-race fill convergent-retries the whole load
      // against the same view (same discovery id, so its own recovery is not
      // invalidated), exactly like the single-page revision fence above.
      if (gapStatus === "superseded") {
        return;
      }
      if (gapStatus === "live-race") {
        void loadHistory(iId, cId, tId, {
          reuseDiscoveryId: discoveryId,
          ...(opts?.harvestTerminalHandoff ? { harvestTerminalHandoff: opts.harvestTerminalHandoff } : {}),
        });
        return;
      }
      if (gapStatus === "incomplete") {
        historyError.value = "discoveryFailed";
        historyErrorDetail.value = `history gap ${prevContiguousBeforeMerge}..${tailOldest} did not converge; retry to complete recovery`;
        return;
      }
      const discovered = await recoverActiveRun(
        iId,
        cId,
        tId,
        discoveryId,
        opts?.harvestTerminalHandoff,
      );
      // A stale load that lost the sequence fence returns above without
      // reaching here.
      if (discovered) {
        topicReady.value = true;
        ownershipUncertain.value = false;
        cancelError.value = null;
      } else if (
        // A superseded load (a newer discovery started, e.g. a terminal
        // handoff racing a deferred runs.get) must not pin a stale failure
        // over the newer recovery's outcome.
        discoveryId === discoverySequence &&
        instanceId.value === iId &&
        activeConversationId.value === cId &&
        activeTopicId.value === tId
      ) {
        historyError.value = "discoveryFailed";
        historyErrorDetail.value = null;
        if (activeRun.value && !isTerminalRunState(activeRun.value.state)) {
          ownershipUncertain.value = true;
          cancelError.value = "ownershipUnconfirmed";
        }
      }
    } catch (err: unknown) {
      // Same supersede rule as above: a stale history failure must not
      // overwrite a newer load's converged state.
      if (
        requestSequence === historyRequestSequence &&
        instanceId.value === iId &&
        activeConversationId.value === cId &&
        activeTopicId.value === tId
      ) {
        historyError.value = "discoveryFailed";
        historyErrorDetail.value = err instanceof Error ? err.message : String(err);
      }
    } finally {
      if (requestSequence === historyRequestSequence) {
        loadingHistory.value = false;
      }
    }
  }
  // Query durable topic Runs and adopt the authoritative active Run: the
  // executing Run, else the oldest queued (next-up) Run.
  // Uses exact product IDs (conversationId/topicId/runId/memberTurnId) only;
  // never session aliases, timestamps, or latest-turn heuristics.
  async function recoverActiveRun(
    iId: string,
    cId: string,
    tId: string,
    discoveryId?: number | null,
    harvestTerminalHandoff?: { runId: string },
  ): Promise<boolean> {
    const generation = ++recoveryGeneration;
    const ownedDiscoveryId = discoveryId ?? discoverySequence;
    const isCurrentRecovery = (): boolean =>
      generation === recoveryGeneration
      && ownedDiscoveryId === discoverySequence
      && instanceId.value === iId
      && activeConversationId.value === cId
      && activeTopicId.value === tId;
    try {
      const listed = unwrapRpc(
        await api.rpc<{ runs: ConversationRunDto[]; activeRunId?: string; activeRun?: ConversationRunDto }>(iId, MSG.runsList, {
          conversationId: cId,
          topicId: tId,
        }),
      );
      for (const run of [...(listed.runs ?? []),...(listed.activeRun ? [listed.activeRun] : [])]) recordAcceptedPrompt(iId,run);
      if (!isCurrentRecovery()) {
        return false;
      }
      // Discovery and paging are separate semantics: the owner can arrive as
      // activeRun even when the bounded runs page omits it.
      const candidate = listed.activeRun
        ?? (listed.activeRunId ? listed.runs.find((run) => run.id === listed.activeRunId) : undefined);
      if (!candidate) {
        // No authoritative active Run: leave local state alone. The
        // reconcile rId branch (same active-state predicate) converges a
        // stale local Run via runsGet; clearing here would destroy the id it
        // needs and skip terminal convergence + history reload.
        // Authoritative no-candidate IS proven discovery: admission may open.
        return true;
      }
      // Discovery is the authority that may replace a terminal/optimistic owner.
      // adoptDiscoveredRun preserves any same-Run peer frames that arrived while
      // this lookup was in flight, and seeds live state for an already-running Run.
      adoptDiscoveredRun(candidate);
      const mergedCandidate = activeRun.value ?? candidate;
      // A terminal handoff that already applied the WS terminal row must not
      // be regressed: if the handoff named this exact Run and it is terminal
      // locally, converge without re-fetching detail (the detail response is
      // older than the event and mergeRun would keep the terminal state, but
      // the member-turn merge below could still clobber fresher turn state).
      if (
        harvestTerminalHandoff &&
        mergedCandidate.id === harvestTerminalHandoff.runId &&
        isTerminalRunState(mergedCandidate.state)
      ) {
        liveTurn.value = null;
        return true;
      }
      if (isTerminalRunState(mergedCandidate.state)) {
        liveTurn.value = null;
        return true;
      }
      // Fetch authoritative Run detail (member turns) without touching live snapshots.
      try {
        const detail = unwrapRpc(
          await api.rpc<{ run: ConversationRunDetailDto }>(iId, MSG.runsGet, { runId: candidate.id }),
        );
        if (!isCurrentRecovery()) {
          return false;
        }
        // Defense in depth: the detail must describe the requested candidate.
        // A mismatched detail row must never silently swap the adopted owner
        // (mergeRun returns a different id verbatim); keep the proven owner
        // row and treat discovery as proven.
        if (detail?.run && detail.run.id !== candidate.id) {
          return true;
        }
        if (activeRun.value && activeRun.value.id !== candidate.id) {
          return true;
        }
        // Same handoff guard after the detail fetch: the WS terminal row is
        // newer than any in-flight detail response for the same Run.
        const handoffRun = activeRun.value;
        if (
          harvestTerminalHandoff &&
          handoffRun &&
          handoffRun.id === harvestTerminalHandoff.runId &&
          isTerminalRunState(handoffRun.state)
        ) {
          liveTurn.value = null;
          return true;
        }
        if (detail?.run) {
          adoptDiscoveredRun(detail.run);
          const latestMember = detail.run.memberTurns?.length
            ? detail.run.memberTurns[detail.run.memberTurns.length - 1]
            : undefined;
          if (latestMember) {
            activeMemberTurn.value = mergeMemberTurn(
              activeMemberTurn.value?.runId === candidate.id ? activeMemberTurn.value : null,
              latestMember,
            );
          }
        }
        if (activeRun.value && isTerminalRunState(activeRun.value.state)) {
          liveTurn.value = null;
        }
        return true;
      } catch {
        // Keep the adopted Run row; detail fetch is best-effort recovery.
        // The owner row itself was proven above, so admission may open.
        return true;
      }
    } catch {
      // Runs discovery failed (network or older connector answering
      // unknown-type): the owner is unproven, so admission stays closed and
      // loadHistory surfaces a discovery error with retry. Never treat this
      // as proven no-candidate.
      return false;
    }
  }

  // Transcript-only convergence: reload the canonical history page on a
  // prompt-proven owner only (new-connector terminal accept that names the
  // accepted Run as owner). Admission stays as-is on success, but an
  // incomplete history/gap load closes it: the window is holed, so a further
  // prompt could queue behind an unseen Run. Retry reopens via loadHistory.
  // Never use on an unproven terminal accept — those run full rediscovery.
  function refreshTranscriptOnly(
    targetInstanceId: string | null,
    convId: string | null,
    topId: string | null,
  ): void {
    if (!targetInstanceId || !convId || !topId) return;
    void (async () => {
      const generation = currentSelectionGeneration;
      const requestSequence = ++historyRequestSequence;
      const revision = transcriptRevision;
      loadingHistory.value = true;
      try {
        const res = unwrapRpc(
          await api.rpc<ConversationHistoryResponseDto>(targetInstanceId, MSG.conversationHistory, {
            conversationId: convId,
            topicId: topId,
            limit: 50,
            direction: "newest-first",
          }),
        );
        if (
          generation !== currentSelectionGeneration ||
          instanceId.value !== targetInstanceId ||
          activeConversationId.value !== convId ||
          activeTopicId.value !== topId ||
          requestSequence !== historyRequestSequence
        ) {
          return;
        }
        if (revision !== transcriptRevision) {
          void refreshTranscriptOnly(targetInstanceId, convId, topId);
          return;
        }
        // Same merge as loadHistory: never drop already-loaded older rows the
        // user paged back to read when the bounded newest page refreshes.
        const prevContiguousBeforeMerge = contiguousNewestSeq.value;
        const merged: Record<string, ConversationMessageDto> = {};
        mergeHistoryPage(res, merged);
        hasMoreAfter.value = res.hasMoreAfter;
        // Same interior-gap repair as loadHistory: a reused-completed accept
        // can land while >50 durable messages arrived, leaving the same
        // middle hole Load Older cannot reach.
        const tailOldest = res.messages.length > 0
          ? Math.min(...res.messages.map((m) => m.seq))
          : undefined;
        let gapStatus: "complete" | "incomplete" | "superseded" | "live-race" = "complete";
        if (
          tailOldest !== undefined &&
          prevContiguousBeforeMerge !== undefined &&
          tailOldest > prevContiguousBeforeMerge + 1
        ) {
          gapStatus = await fillHistoryGap(
            targetInstanceId,
            convId,
            topId,
            requestSequence,
            transcriptRevision,
            prevContiguousBeforeMerge,
            tailOldest,
            res.newestSeq,
            merged,
          );
          // Contiguous claim (if any) was made inside the fill; nothing to do.
        } else if (res.newestSeq !== undefined) {
          if (contiguousNewestSeq.value === undefined || res.newestSeq > contiguousNewestSeq.value) {
            contiguousNewestSeq.value = res.newestSeq;
          }
        }
        if (gapStatus === "superseded") {
          return;
        }
        if (gapStatus === "live-race") {
          void refreshTranscriptOnly(targetInstanceId, convId, topId);
          return;
        }
        if (gapStatus === "incomplete") {
          historyError.value = "discoveryFailed";
          historyErrorDetail.value = `history gap ${prevContiguousBeforeMerge}..${tailOldest} did not converge; retry to complete recovery`;
          topicReady.value = false;
          return;
        }
        if (activeRun.value) {
          const canonicalBotMsg = messages.value.find(
            (m) => m.role === "bot" && m.runId === activeRun.value?.id,
          );
          if (canonicalBotMsg) {
            liveTurn.value = null;
          }
        }
      } catch (err: unknown) {
        if (
          requestSequence === historyRequestSequence &&
          instanceId.value === targetInstanceId &&
          activeConversationId.value === convId &&
          activeTopicId.value === topId
        ) {
          historyError.value = "discoveryFailed";
          historyErrorDetail.value = err instanceof Error ? err.message : String(err);
          topicReady.value = false;
        }
      } finally {
        if (requestSequence === historyRequestSequence) {
          loadingHistory.value = false;
        }
      }
    })();
  }

  // Terminal owner handoff: a Run just reached a terminal state, so the next
  // queued Run (if any) is now the authoritative owner. Close the admission
  // gate, refresh the canonical transcript, then re-run durable discovery:
  // adopt queued B and keep the composer blocked, or open the gate only on
  // authoritative no-candidate. Pre-terminal B stream events stay fenced on
  // the old Run id, so discovery completing first cannot lose ownership.
  function rediscoverAfterTerminal(
    targetInstanceId: string | null,
    convId: string | null,
    topId: string | null,
    harvestRunId?: string,
  ): Promise<void> {
    if (!targetInstanceId || !convId || !topId) return Promise.resolve();
    const runId = harvestRunId;
    // Capture the discovery generation synchronously: concurrent terminal
    // events for the same Run share one handoff instead of stacking
    // redundant history+discovery round trips.
    const handoffDiscoveryId = ++discoverySequence;
    return (async () => {
      const generation = currentSelectionGeneration;
      await loadHistory(
        targetInstanceId,
        convId,
        topId,
        { harvestTerminalHandoff: runId ? { runId } : undefined, reuseDiscoveryId: handoffDiscoveryId },
      );
      if (generation !== currentSelectionGeneration) return;
    })();
  }

  async function loadOlder(): Promise<void> {
    const iId = instanceId.value;
    const cId = activeConversationId.value;
    const tId = activeTopicId.value;
    if (!iId || !cId || !tId || !hasMoreBefore.value || oldestSeq.value === undefined) {
      return;
    }
    // Same-view singleflight: a second page for the SAME topic waits on the
    // first; a page for a DIFFERENT topic is never blocked by a stale owner.
    const owner = `${iId}:${cId}:${tId}`;
    if (loadingOlder.value && olderRequestOwner === owner) return;
    if (loadingOlder.value) {
      // A stale owner (Topic A) still holds the flag after a switch: retire
      // it — its view fence already prevents transcript writes, and its
      // finally below is token-checked so it cannot clear the new owner.
      olderRequestToken += 1;
    }
    const token = ++olderRequestToken;
    olderRequestOwner = owner;
    loadingOlder.value = true;
    try {
      const res = unwrapRpc(
        await api.rpc<ConversationHistoryResponseDto>(iId, MSG.conversationHistory, {
          conversationId: cId,
          topicId: tId,
          beforeSeq: oldestSeq.value,
          limit: 50,
        }),
      );

      if (instanceId.value !== iId || activeConversationId.value !== cId || activeTopicId.value !== tId) {
        return;
      }

      if (res.messages.length > 0) {
        const existingMap = new Map<string, ConversationMessageDto>();
        for (const m of messages.value) {
          existingMap.set(m.id, m);
        }
        for (const m of res.messages) {
          existingMap.set(m.id, m);
        }
        messages.value = [...existingMap.values()].sort((a, b) => a.seq - b.seq);
        touchTranscript();
        if (res.oldestSeq !== undefined) {
          oldestSeq.value = res.oldestSeq;
        }
      }
      hasMoreBefore.value = res.hasMoreBefore;
    } catch (err: unknown) {
      // Non-fatal pagination error
      console.warn("loadOlder failed:", err);
    } finally {
      // Only the owning request clears the flag: a retired Topic-A page that
      // settles after Topic B re-acquired must not drop B's spinner.
      if (token === olderRequestToken && olderRequestOwner === owner) {
        loadingOlder.value = false;
      }
    }
  }

  // Selection & Navigation
  async function findExecutingTopicId(
    targetInstanceId: string,
    conversationId: string,
    ordered: TopicSummaryDto[],
  ): Promise<string | undefined> {
    try {
      const probe = await probeExecutingTopics(ordered, async (topicId) =>
        unwrapRpc(
          await api.rpc<{ runs: ConversationRunDto[]; activeRunId?: string; activeRun?: ConversationRunDto }>(
            targetInstanceId,
            MSG.runsList,
            { conversationId, topicId },
          ),
        ),
      );
      if (probe.status !== "complete") return undefined;
      return ordered.find((topic) => topic.status === "active" && probe.activeByTopicId[topic.id])?.id;
    } catch {
      return undefined;
    }
  }

  async function selectBot(targetInstanceId: string, botId: string): Promise<void> {
    liveCompletedRunId.value = null;
    // Multi-pane: ensure a pane exists for this bot before selection resets.
    getBotPaneState(targetInstanceId, botId);
    const generation = ++currentSelectionGeneration;
    historyRequestSequence += 1;
    discoverySequence += 1;
    retireOlderRequest();
    touchTranscript();
    topicReady.value = false;
    instanceId.value = targetInstanceId;
    selectedBotId.value = botId;
    persistBotSelection(targetInstanceId, botId);
    firstSendToken += 1;
    firstSendPending.value = false;

    // Reset topic, history, live state
    activeConversationId.value = null;
    activeTopicId.value = null;
    messages.value = [];
    oldestSeq.value = undefined;
    newestSeq.value = undefined;
    contiguousNewestSeq.value = undefined;
    hasMoreBefore.value = false;
    hasMoreAfter.value = false;
    activeRun.value = null;
    queuedOwnRuns.value = {};
    clearDirectTracePages();
    if (directTraceFollow) clearDirectTraceFollow();
    activeMemberTurn.value = null;
    liveTurn.value = null;
    clearPendingRuns();
    latestPlanRunId.value = null;
    cancellingRunId.value = null;
    cancelUncertaintyRunId.value = null;
    cancelError.value = null;
    ownershipUncertain.value = false;
    promptInFlight.value = false;
    promptError.value = null;
    promptErrorDetail.value = null;
    currentDraftRequestId.value = null;
    lastPromptText.value = "";
    generalError.value = null;
    generalErrorCode.value = null;
    try {
      const bots = await loadBots(targetInstanceId);
      if (generation !== currentSelectionGeneration || instanceId.value !== targetInstanceId || selectedBotId.value !== botId) {
        return;
      }
      if (!bots.some((b) => b.id === botId)) {
        clearSelection();
        return;
      }
    } catch {
      // List refresh failed: keep the selection; history load below surfaces it.
    }

    // Resolve or find Direct Conversation
    try {
      const convs = await loadConversations(targetInstanceId, { botId });
      if (generation !== currentSelectionGeneration || instanceId.value !== targetInstanceId || selectedBotId.value !== botId) {
        return;
      }
      const conv = convs[0];
      if (conv) {
        activeConversationId.value = conv.id;
        const topics = await loadTopics(targetInstanceId, conv.id);
        if (generation !== currentSelectionGeneration || instanceId.value !== targetInstanceId || selectedBotId.value !== botId) {
          return;
        }
        const ordered = sortTopicsNewestFirst(topics);
        const executingTopicId = await findExecutingTopicId(targetInstanceId, conv.id, ordered);
        if (generation !== currentSelectionGeneration || instanceId.value !== targetInstanceId || selectedBotId.value !== botId) {
          return;
        }
        const live = topicsByConversation.value[`${targetInstanceId}:${conv.id}`];
        const current = sortTopicsNewestFirst(live ?? topics);
        const executing = executingTopicId !== undefined && current.some((topic) => topic.id === executingTopicId && topic.status === "active")
          ? executingTopicId
          : undefined;
        const targetTopicId = executing ?? conv.defaultTopicId ?? current.find((topic) => topic.status === "active")?.id ?? current[0]?.id;
        if (targetTopicId) {
          activeTopicId.value = targetTopicId;
          syncBotPaneTopic();
          // loadHistory owns topicReady from here: it reopens the gate only on
          // proven discovery.
          await loadHistory(targetInstanceId, conv.id, targetTopicId);
          return;
        }
      }
      // No Conversation or no Topic yet: there is nothing to recover, so no
      // load is in flight. Reopen the gate closed at the top of selectBot
      // (mirrors the Group store's zero-Topic path). The first send then
      // creates a Default Topic before prompting (sendFirstPrompt).
      settleTopiclessSelection(generation, targetInstanceId, botId);
    } catch (err: unknown) {
      if (generation === currentSelectionGeneration && selectedBotId.value === botId) {
        generalError.value = err instanceof Error ? err.message : String(err);
      }
      // Conversation/Topic listing failed before any Topic was chosen: no
      // history load owns the gate, so leaving it closed would read as a
      // permanent "Recovering topic…". The error banner carries the failure.
      settleTopiclessSelection(generation, targetInstanceId, botId);
    }
  }

  /** selectBot resolved without choosing a Topic (none exists, or the listing
   *  failed): no recovery is in flight, so `topicReady` must not stay false. */
  function settleTopiclessSelection(generation: number, targetInstanceId: string, botId: string): void {
    if (
      generation !== currentSelectionGeneration
      || instanceId.value !== targetInstanceId
      || selectedBotId.value !== botId
      || activeTopicId.value
    ) {
      return;
    }
    topicReady.value = true;
  }

  async function switchTopic(topicId: string): Promise<void> {
    if (activeTopicId.value === topicId) return;
    liveCompletedRunId.value = null;
    const generation = ++currentSelectionGeneration;
    historyRequestSequence += 1;
    discoverySequence += 1;
    retireOlderRequest();
    touchTranscript();
    topicReady.value = false;
    activeTopicId.value = topicId;
    syncBotPaneTopic();
    messages.value = [];
    oldestSeq.value = undefined;
    newestSeq.value = undefined;
    contiguousNewestSeq.value = undefined;
    hasMoreBefore.value = false;
    hasMoreAfter.value = false;
    activeRun.value = null;
    queuedOwnRuns.value = {};
    clearDirectTracePages();
    if (directTraceFollow) clearDirectTraceFollow();
    activeMemberTurn.value = null;
    liveTurn.value = null;
    clearPendingRuns();
    latestPlanRunId.value = null;
    cancellingRunId.value = null;
    cancelUncertaintyRunId.value = null;
    cancelError.value = null;
    ownershipUncertain.value = false;
    promptInFlight.value = false;
    promptError.value = null;
    promptErrorDetail.value = null;
    currentDraftRequestId.value = null;
    lastPromptText.value = "";
    generalError.value = null;
    generalErrorCode.value = null;
    if (instanceId.value && activeConversationId.value) {
      await loadHistory(instanceId.value, activeConversationId.value, topicId);
      if (generation !== currentSelectionGeneration || activeTopicId.value !== topicId) {
        return;
      }
    }
  }

  function clearSelection(): void {
    liveCompletedRunId.value = null;
    currentSelectionGeneration++;
    historyRequestSequence += 1;
    discoverySequence += 1;
    retireOlderRequest();
    touchTranscript();
    topicReady.value = true;
    instanceId.value = null;
    selectedBotId.value = null;
    activeConversationId.value = null;
    activeTopicId.value = null;
    messages.value = [];
    oldestSeq.value = undefined;
    newestSeq.value = undefined;
    contiguousNewestSeq.value = undefined;
    hasMoreBefore.value = false;
    hasMoreAfter.value = false;
    activeMemberTurn.value = null;
    activeRun.value = null;
    queuedOwnRuns.value = {};
    clearDirectTracePages();
    if (directTraceFollow) clearDirectTraceFollow();
    liveTurn.value = null;
    clearPendingRuns();
    latestPlanRunId.value = null;
    planByRunId.value = {};
    cancellingRunId.value = null;
    cancelUncertaintyRunId.value = null;
    cancelError.value = null;
    ownershipUncertain.value = false;
    promptInFlight.value = false;
    promptError.value = null;
    promptErrorDetail.value = null;
    currentDraftRequestId.value = null;
    lastPromptText.value = "";
    generalError.value = null;
    generalErrorCode.value = null;
    firstSendToken += 1;
    firstSendPending.value = false;
    persistBotSelection(null, null);
  }
  const promptSnapshots = new Map<string,{requestId:string;text:string;mentions:AgentMention[];media:PromptAttachmentRef[]}>();
  const acceptedPromptRequests = new Set<string>();
  function recordAcceptedPrompt(instance: string, run: ConversationRunDto): void {
    for (const [key,snapshot] of promptSnapshots) {
      const [i,c,t] = JSON.parse(key) as string[];
      if (i!==instance || c!==run.conversationId || t!==run.topicId || snapshot.requestId!==run.requestId) continue;
      useDirectComposerStore().clear(key,snapshot.text,snapshot.mentions);
      promptSnapshots.delete(key);
      acceptedPromptRequests.add(run.requestId);
      if (acceptedPromptRequests.size>256) acceptedPromptRequests.delete(acceptedPromptRequests.values().next().value!);
    }
  }
  function preparePromptRequestId(text: string, mentions:AgentMention[] = [], media:PromptAttachmentRef[] = []): string {
    const key=JSON.stringify([instanceId.value,activeConversationId.value,activeTopicId.value,selectedBotId.value]);
    const previous=promptSnapshots.get(key);
    const frozen=structuredClone(toRaw(mentions));
    const frozenMedia = structuredClone(toRaw(media));
    const snapshot=previous && previous.text===text && JSON.stringify(previous.mentions)===JSON.stringify(frozen)
      && JSON.stringify(previous.media)===JSON.stringify(frozenMedia)
      ? previous : {requestId:mintRequestId(),text,mentions:frozen,media:frozenMedia};
    promptSnapshots.set(key,snapshot);
    currentDraftRequestId.value=snapshot.requestId;lastPromptText.value=text;
    return snapshot.requestId;
  }

  /** Display-only per-topic mirror for background split columns: every
   *  control event carrying topic identity updates the per-topic maps (and
   *  bumps the topic revision so scoped timeline feeds refetch) WITHOUT
   *  touching the selection. Correlation frames buffer per Run and project
   *  only onto the tracked owner, mirroring the primary pane's fence. */
  function mirrorScopedControlEvent(eventInstanceId: string, e: ControlEventDto): void {
    switch (e.type) {
      case "conversation-message": {
        const msg = e.message;
        const k = scopedTopicKeyOf(eventInstanceId, msg.conversationId, msg.topicId);
        if (!k) return;
        if (msg.runId) dropPendingScopedRun(k, msg.runId);
        // The bot's reply for the tracked run landed durably: retire the bubble.
        const tracked = activeRunsByTopic.value[k];
        if (msg.role === "bot" && tracked && msg.runId === tracked.id) {
          liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: null };
        }
        bumpTopicRevisionByKey(k);
        return;
      }
      case "conversation-run-changed": {
        const k = scopedTopicKeyOf(eventInstanceId, e.run.conversationId, e.run.topicId);
        if (!k) return;
        if (isTerminalRunState(e.run.state)) dropPendingScopedRun(k, e.run.id);
        adoptScopedRun(k, e.run);
        bumpTopicRevisionByKey(k);
        return;
      }
      case "member-turn-started":
      case "member-turn-finished": {
        const k = scopedTopicKeyOf(eventInstanceId, e.run.conversationId, e.run.topicId);
        if (!k) return;
        if (e.type === "member-turn-finished" && isTerminalRunState(e.run.state)) {
          dropPendingScopedRun(k, e.run.id);
        }
        adoptScopedRun(k, e.run, e.memberTurn);
        if (e.type === "member-turn-started" && !isTerminalRunState(e.run.state)) {
          const live = pendingScopedLiveFor(k, e.run.id, e.memberTurn.id, e.memberTurn.attempt);
          live.startedAt = e.memberTurn.startedAt ? new Date(e.memberTurn.startedAt).getTime() : Date.now();
          live.status = "working";
          live.revision += 1;
          liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: live };
        }
        bumpTopicRevisionByKey(k);
        return;
      }
      case "turn-started":
      case "turn-output":
      case "turn-thought":
      case "tool-event":
      case "plan":
      case "turn-finished": {
        const corr = e.conversation;
        if (!corr) return;
        const k = scopedTopicKeyOf(eventInstanceId, corr.conversationId, corr.topicId);
        if (!k) return;
        if (e.type === "plan") {
          if (corr.runId) {
            planByRunId.value = { ...planByRunId.value, [corr.runId]: e.entries };
          }
          bumpTopicRevisionByKey(k);
          return;
        }
        if (!corr.runId) {
          const live = ensureScopedLive(k);
          if (e.type === "turn-started") {
            live.startedAt = e.startedAt ?? Date.now();
          } else if (e.type === "turn-finished") {
            live.status = "working";
          }
          live.revision += 1;
          bumpTopicRevisionByKey(k);
          return;
        }
        const pending = pendingScopedLiveFor(k, corr.runId, corr.memberTurnId, corr.attempt);
        if (e.type === "turn-started") {
          pending.startedAt = e.startedAt ?? Date.now();
        } else if (e.type === "turn-output") {
          appendText(pending.parts, e.chunk);
          pending.status = "streaming";
        } else if (e.type === "turn-thought") {
          appendReasoning(pending.parts, e.chunk);
        } else if (e.type === "tool-event") {
          upsertTool(pending.parts, e.step);
        } else {
          pending.status = "working";
        }
        pending.revision += 1;
        if (activeRunsByTopic.value[k]?.id === corr.runId) {
          liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: pending };
        }
        bumpTopicRevisionByKey(k);
        return;
      }
      default:
        return;
    }
  }

  /** Shared @-mention capability gate (used by both the selected send path and
   *  the scoped background-column path): re-negotiate through the Hub, including
   *  restored drafts. A V1 unavailable response still supports durable replay;
   *  readiness is not authority. */
  async function assertMentionsSupported(
    targetInstId: string,
    targetConvId: string,
    targetTopicId: string,
    targetBotId: string,
  ): Promise<void> {
    const capabilityResponse = await api.rpc<ConversationCompletions>(targetInstId, MSG.conversationCompletionsGet, {
      conversationId: targetConvId,
      topicId: targetTopicId,
    });
    if (isErrorPayload(capabilityResponse) && ["unknown-type", "unsupported"].includes(capabilityResponse.error.code)) {
      throw new DirectBotRpcError("unsupported-agent-mentions", "Direct references require V1 completions");
    }
    const capabilities = unwrapRpc(capabilityResponse);
    if (!capabilities || capabilities.version !== 1 || capabilities.scope?.conversationId !== targetConvId
      || capabilities.scope?.topicId !== targetTopicId || capabilities.scope?.botId !== targetBotId) {
      throw new DirectBotRpcError("unsupported-agent-mentions", "Direct references require V1 completions");
    }
  }

  /** Title of the Topic auto-created by the first message to a topicless Bot. */
  const FIRST_TOPIC_TITLE = "Default";

  /**
   * First message to a Bot with no Topic (zero Topics, or no Conversation row
   * yet): materialize the Direct Conversation through the existing list
   * (the backend synthesizes one per Bot), create a "Default" Topic through
   * the existing `createTopic` action (which activates it), then send the
   * prompt into it. Creation failure surfaces a toast and keeps the draft;
   * nothing is sent.
   */
  async function sendFirstPrompt(text: string, agentMentions: AgentMention[], media: PromptAttachmentRef[] = []): Promise<"accepted" | "rejected" | "uncertain" | "orphaned"> {
    if (firstSendPending.value || !topicReady.value) return "rejected";
    const targetInstId = instanceId.value!;
    const targetBotId = selectedBotId.value!;
    const token = ++firstSendToken;
    const stillHere = (): boolean =>
      token === firstSendToken && instanceId.value === targetInstId && selectedBotId.value === targetBotId;
    // The composer draft is keyed by [instance, conversation, topic, bot]:
    // carry it along as this flow fills in the conversation and topic, so it
    // is never stranded under a key the composer no longer shows.
    const draftKey = (): string =>
      JSON.stringify([instanceId.value, activeConversationId.value, activeTopicId.value, selectedBotId.value]);
    const drafts = useDirectComposerStore();
    let heldKey = draftKey();
    const carryDraft = (): void => {
      const next = draftKey();
      if (next === heldKey) return;
      const draft = drafts.get(heldKey);
      if (draft.text) {
        drafts.set(next, draft.text, draft.mentions);
        drafts.clear(heldKey, draft.text, draft.mentions);
      }
      heldKey = next;
    };
    firstSendPending.value = true;
    promptError.value = null;
    promptErrorDetail.value = null;
    try {
      let topicId: string;
      try {
        let conversationId = activeConversationId.value;
        if (!conversationId) {
          const convs = await loadConversations(targetInstId, { botId: targetBotId });
          if (!stillHere()) return "orphaned";
          conversationId = convs[0]?.id ?? null;
          if (!conversationId) throw new Error("conversation_not_found");
          activeConversationId.value = conversationId;
          carryDraft();
        }
        const topic = await createTopic(targetInstId, conversationId, FIRST_TOPIC_TITLE);
        if (!stillHere()) return "orphaned";
        if (activeTopicId.value !== topic.id) {
          // createTopic activates the Topic only while its Conversation is
          // still the active one; anything else means the view moved on.
          return "orphaned";
        }
        topicId = topic.id;
      } catch {
        if (!stillHere()) return "orphaned";
        pushToast("error", "bot.prompt.createTopicFailed");
        return "rejected";
      }
      carryDraft();
      if (activeTopicId.value !== topicId) return "orphaned";
      return await sendPrompt(text, agentMentions, media);
    } finally {
      if (stillHere()) carryDraft();
      if (token === firstSendToken) firstSendPending.value = false;
    }
  }

  // --- Background split-column scope (Milestone 2 review item 2) ----------------
  // A scoped column drives one bot conversation WITHOUT touching the global
  // selection. Resolution + send + stop are explicit-scope; live updates arrive
  // through mirrorScopedControlEvent (display-only, no ownership fences).
  const scopeGenerations: Record<string, number> = {};
  function setScopedPromptError(topicKey: string, code: string, detail: string | null): void {
    promptErrorByTopic.value = { ...promptErrorByTopic.value, [topicKey]: { code, detail } };
  }
  function mapScopedPromptError(topicKey: string, err: unknown): "rejected" | "uncertain" {
    const code = err instanceof DirectBotRpcError ? err.code : null;
    const uiCode = code === "bot_disabled" ? "botDisabled"
      : code === "target_unavailable" ? "referenceTargetUnavailable"
      : code === "mentions_unavailable" ? "referencesUnavailable"
      : code === "invalid-agent-mentions" ? "invalidReferences"
      : code === "request_payload_conflict" ? "referenceConflict"
      : code === "unknown-type" || code === "unsupported-agent-mentions" ? "connectorOutdated"
      : code === "conversation_target_mismatch" || code === "conversation_mismatch" ? "topicRecovering"
      : err instanceof Error ? err.message : String(err);
    setScopedPromptError(topicKey, uiCode, uiCode === (err instanceof Error ? err.message : String(err)) ? uiCode : null);
    const definitive = ["target_unavailable", "mentions_unavailable", "invalid-agent-mentions", "request_payload_conflict", "unsupported-agent-mentions"].includes(code ?? "")
      || code === "bot_disabled" || code === "conversation_mismatch" || code === "topic_not_found"
      || code === "conversation_not_found" || code === "conversation_deleting" || code === "topic_deleting" || code === "topic_not_active";
    return definitive ? "rejected" : "uncertain";
  }

  /** Resolve (instance, bot) → { conversationId, topicId } for a background
   *  column, mirroring selectBot's resolution WITHOUT touching the selection.
   *  Stores the ids on the bot's pane record and seeds the topic's run state. */
  async function ensureBotPaneScope(
    targetInstanceId: string,
    botId: string,
  ): Promise<{ conversationId: string; topicId: string | null } | null> {
    const genKey = botPaneKeyFor(targetInstanceId, botId);
    const generation = (scopeGenerations[genKey] ?? 0) + 1;
    scopeGenerations[genKey] = generation;
    const stillCurrent = (): boolean => scopeGenerations[genKey] === generation;
    try {
      const bots = await loadBots(targetInstanceId);
      if (!stillCurrent() || !bots.some((b) => b.id === botId)) return null;
      const convs = await loadConversations(targetInstanceId, { botId });
      if (!stillCurrent()) return null;
      const conv = convs[0];
      if (!conv) return null;
      const pane = getBotPaneState(targetInstanceId, botId);
      pane.conversationId = conv.id;
      const topics = await loadTopics(targetInstanceId, conv.id);
      if (!stillCurrent()) return null;
      const ordered = sortTopicsNewestFirst(topics);
      const executing = await findExecutingTopicId(targetInstanceId, conv.id, ordered);
      if (!stillCurrent()) return null;
      const live = topicsByConversation.value[`${targetInstanceId}:${conv.id}`];
      const current = sortTopicsNewestFirst(live ?? topics);
      const targetTopicId = executing !== undefined && current.some((t) => t.id === executing && t.status === "active")
        ? executing
        : conv.defaultTopicId ?? current.find((t) => t.status === "active")?.id ?? current[0]?.id ?? null;
      pane.topicId = targetTopicId;
      if (targetTopicId) {
        await discoverScopedRun(targetInstanceId, conv.id, targetTopicId);
        if (!stillCurrent()) return null;
      }
      return { conversationId: conv.id, topicId: targetTopicId };
    } catch {
      return null;
    }
  }

  /** Seed a background topic's tracked run (executing, else oldest queued)
   *  without touching the selection or the admission gate. */
  async function discoverScopedRun(
    targetInstanceId: string,
    conversationId: string,
    topicId: string,
  ): Promise<ConversationRunDto | null> {
    const k = botTopicKeyFor(targetInstanceId, conversationId, topicId);
    try {
      const listed = unwrapRpc(
        await api.rpc<{ runs: ConversationRunDto[]; activeRunId?: string; activeRun?: ConversationRunDto }>(
          targetInstanceId,
          MSG.runsList,
          { conversationId, topicId },
        ),
      );
      const candidate = listed.activeRun
        ?? (listed.activeRunId ? listed.runs.find((r) => r.id === listed.activeRunId) : undefined)
        ?? listed.runs.find((r) => !isTerminalRunState(r.state))
        ?? null;
      if (candidate) {
        adoptScopedRun(k, candidate);
      } else {
        activeRunsByTopic.value = { ...activeRunsByTopic.value, [k]: null };
        activeMemberTurnsByTopic.value = { ...activeMemberTurnsByTopic.value, [k]: null };
        liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: null };
        for (const key of Object.keys(pendingScopedLiveByKey)) {
          if (key.startsWith(`${k}ⓤ`)) delete pendingScopedLiveByKey[key];
        }
        for (const key of Object.keys(pendingScopedMemberByKey)) {
          if (key.startsWith(`${k}ⓤ`)) delete pendingScopedMemberByKey[key];
        }
      }
      bumpTopicRevisionByKey(k);
      return candidate;
    } catch {
      return activeRunsByTopic.value[k] ?? null;
    }
  }

  /** Background-column send: same RPC as the selected path but explicit-scope,
   *  with per-topic in-flight + error state. A topicless scope creates the
   *  Default topic first (mirroring sendFirstPrompt). */
  async function sendPromptTo(
    targetInstanceId: string,
    targetBotId: string,
    conversationId: string | null,
    topicId: string | null,
    text: string,
    agentMentions: AgentMention[] = [],
    media: PromptAttachmentRef[] = [],
  ): Promise<"accepted" | "rejected" | "uncertain" | "orphaned"> {
    const trimmed = text;
    if (!trimmed.trim() && media.length === 0) return "rejected";
    const botRow = (botsByInstance.value[targetInstanceId] ?? []).find((b) => b.id === targetBotId);
    if (!botRow) return "rejected";
    try {
      let convId = conversationId;
      if (!convId) {
        const convs = await loadConversations(targetInstanceId, { botId: targetBotId });
        convId = convs[0]?.id ?? null;
        if (!convId) return "rejected";
        getBotPaneState(targetInstanceId, targetBotId).conversationId = convId;
      }
      let topId = topicId;
      if (!topId) {
        const topic = await createTopic(targetInstanceId, convId, FIRST_TOPIC_TITLE);
        topId = topic.id;
      }
      const pane = getBotPaneState(targetInstanceId, targetBotId);
      pane.conversationId = convId;
      pane.topicId = topId;
      const k = botTopicKeyFor(targetInstanceId, convId, topId);
      if (botRow && !botRow.enabled) {
        setScopedPromptError(k, "botDisabled", null);
        return "rejected";
      }
      if (promptInFlightByTopic.value[k]) return "rejected";
      promptInFlightByTopic.value = { ...promptInFlightByTopic.value, [k]: true };
      promptErrorByTopic.value = { ...promptErrorByTopic.value, [k]: null };
      const frozenMentions = structuredClone(toRaw(agentMentions));
      const frozenMedia = structuredClone(toRaw(media));
      try {
        if (frozenMentions.length) {
          await assertMentionsSupported(targetInstanceId, convId, topId, targetBotId);
        }
        const reqId = mintRequestId();
        const res = unwrapRpc(
          await api.rpc<ConversationPromptResponseDto>(targetInstanceId, MSG.conversationPrompt, {
            conversationId: convId,
            topicId: topId,
            requestId: reqId,
            text: trimmed,
            ...(frozenMentions.length ? { agentMentions: frozenMentions } : {}),
            ...(frozenMedia.length ? { media: frozenMedia } : {}),
            target: { botId: targetBotId },
          }),
        );
        recordAcceptedPrompt(targetInstanceId, res.run);
        // Adopt the authoritative owner when the accept names one; otherwise
        // adopt when the slot is empty/terminal/same (never blind-adopt over a
        // standing foreign owner — run-changed events converge it instead).
        const promptOwner = res.activeRun && !isTerminalRunState(res.activeRun.state) ? res.activeRun : undefined;
        const stored = activeRunsByTopic.value[k] ?? null;
        if (promptOwner && promptOwner.id !== res.run.id) {
          activeRunsByTopic.value = { ...activeRunsByTopic.value, [k]: mergeRun(stored, promptOwner) };
          const ownerPendingMember = pendingScopedMemberByKey[scopedPendingKey(k, promptOwner.id)];
          activeMemberTurnsByTopic.value = {
            ...activeMemberTurnsByTopic.value,
            [k]: ownerPendingMember
              ? mergeMemberTurn(
                activeMemberTurnsByTopic.value[k]?.runId === promptOwner.id
                  ? activeMemberTurnsByTopic.value[k]
                  : null,
                ownerPendingMember,
              )
              : null,
          };
          const ownerPending = pendingScopedLiveByKey[scopedPendingKey(k, promptOwner.id)];
          liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: ownerPending ?? null };
        } else if (!stored || stored.id === res.run.id || isTerminalRunState(stored.state)) {
          activeRunsByTopic.value = { ...activeRunsByTopic.value, [k]: mergeRun(stored, res.run) };
          if (res.memberTurn) {
            pendingScopedMemberByKey[scopedPendingKey(k, res.run.id)] = res.memberTurn;
            activeMemberTurnsByTopic.value = {
              ...activeMemberTurnsByTopic.value,
              [k]: mergeMemberTurn(activeMemberTurnsByTopic.value[k] ?? null, res.memberTurn),
            };
          }
          if (isTerminalRunState(res.run.state)) {
            liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: null };
            dropPendingScopedRun(k, res.run.id);
          } else {
            const bufferedScoped = pendingScopedLiveByKey[scopedPendingKey(k, res.run.id)];
            const live: DirectBotLiveTurn = bufferedScoped ?? {
              parts: [],
              status: "working",
              startedAt: res.memberTurn?.startedAt ? new Date(res.memberTurn.startedAt).getTime() : Date.now(),
              revision: (liveTurnsByTopic.value[k]?.revision ?? 0) + 1,
              runId: res.run.id,
            };
            liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: live };
            pendingScopedLiveByKey[scopedPendingKey(k, res.run.id)] = live;
          }
        }
        bumpTopicRevisionByKey(k);
        return "accepted";
      } finally {
        promptInFlightByTopic.value = { ...promptInFlightByTopic.value, [k]: false };
      }
    } catch (err: unknown) {
      const convId = conversationId;
      const topId = topicId;
      if (convId && topId) return mapScopedPromptError(botTopicKeyFor(targetInstanceId, convId, topId), err);
      return "rejected";
    }
  }

  /** Background-column Stop: cancel the pane's own tracked run. */
  async function cancelRunFor(targetInstanceId: string, conversationId: string, topicId: string): Promise<boolean> {
    const k = botTopicKeyFor(targetInstanceId, conversationId, topicId);
    const active = activeRunsByTopic.value[k];
    if (!active || isTerminalRunState(active.state)) return false;
    try {
      const res = unwrapRpc(
        await api.rpc<{ ok: boolean; run: ConversationRunDetailDto }>(targetInstanceId, MSG.runsCancel, { runId: active.id }),
      );
      if (res.run.conversationId !== conversationId || res.run.topicId !== topicId) return false;
      const merged = mergeRun(active, res.run);
      activeRunsByTopic.value = { ...activeRunsByTopic.value, [k]: merged };
      if (isTerminalRunState(merged.state)) {
        if (liveTurnsByTopic.value[k]?.runId === merged.id) {
          liveTurnsByTopic.value = { ...liveTurnsByTopic.value, [k]: null };
        }
        dropPendingScopedRun(k, merged.id);
      }
      bumpTopicRevisionByKey(k);
      return true;
    } catch {
      setScopedPromptError(k, "cancelUnknown", null);
      return false;
    }
  }

  async function sendPrompt(text: string, agentMentions:AgentMention[] = [], media:PromptAttachmentRef[] = []): Promise<"accepted" | "rejected" | "uncertain" | "orphaned"> {
    if (promptInFlight.value) return "rejected";
    const trimmed = text;
    if ((trimmed.trim() || media.length > 0) && instanceId.value && selectedBotId.value && !activeTopicId.value) {
      return sendFirstPrompt(trimmed, agentMentions, media);
    }
    if ((!trimmed.trim() && media.length === 0) || !instanceId.value || !selectedBotId.value || !activeConversationId.value || !activeTopicId.value) {
      return "rejected";
    }

    // Fail-closed admission: while durable run discovery for this Topic has
    // not completed, the authoritative active Run is unknown. Sending now
    // could queue behind an unseen Run and take wrong ownership of it.
    if (!topicReady.value) {
      promptError.value = "topicRecovering";
      promptErrorDetail.value = null;
      return "rejected";
    }
    const bot = currentBot.value;
    if (bot && !bot.enabled) {
      promptError.value = "botDisabled";
      promptErrorDetail.value = null;
      return "rejected";
    }
    // A Run already executing is not a barrier: the backend admits the prompt
    // as a queued Run behind the standing owner and dispatches it once that
    // owner settles. Refusing here would leave a composer the user can still
    // type into unable to send anything at all.
    const targetInstId = instanceId.value;
    const targetBotId = selectedBotId.value;
    const targetConvId = activeConversationId.value;
    const targetTopicId = activeTopicId.value;
    const generation = currentSelectionGeneration;
    const isCurrent = (): boolean =>
      generation === currentSelectionGeneration &&
      instanceId.value === targetInstId &&
      selectedBotId.value === targetBotId &&
      activeConversationId.value === targetConvId &&
      activeTopicId.value === targetTopicId;
    latestPlanRunId.value = null;
    const reqId = preparePromptRequestId(trimmed,agentMentions,media);
    const frozenMentions=structuredClone(toRaw(agentMentions));
    const frozenMedia = structuredClone(toRaw(media));
    const snapshotKey=JSON.stringify([targetInstId,targetConvId,targetTopicId,targetBotId]);
    promptInFlight.value = true;
    promptError.value = null;
    promptErrorDetail.value = null;

    try {
      if (frozenMentions.length) {
        await assertMentionsSupported(targetInstId, targetConvId, targetTopicId, targetBotId);
      }
      const res = unwrapRpc(
        await api.rpc<ConversationPromptResponseDto>(targetInstId, MSG.conversationPrompt, {
          conversationId: targetConvId,
          topicId: targetTopicId,
          requestId: reqId,
          text: trimmed,
          ...(frozenMentions.length ? {agentMentions:frozenMentions} : {}),
          ...(frozenMedia.length ? { media: frozenMedia } : {}),
          target: { botId: targetBotId },
        }),
      );

      // Only project into UI if view context is still current
      recordAcceptedPrompt(targetInstId,res.run);
      promptSnapshots.delete(snapshotKey);
      if (!isCurrent()) {
        return "accepted";
      }

      // Lifecycle projection converges only on evidence that can prove a
      // direct runtime actually materialized: a correlated execution event
      // (dispatcher materialize -> execution-start -> member-turn-started /
      // correlated turn stream) or an authoritative bots list/detail row that
      // already carries hasRuntime=true. HTTP accept only proves the Run is
      // durable (accept transaction + pending dispatch); a queued Run
      // cancelled before execution never creates a binding/session.
      // On successful acceptance, reset current draft requestId so subsequent prompt gets a new id
      currentDraftRequestId.value = null;
      lastPromptText.value = "";

      // Deduplicate human message into messages list
      const existing = messages.value.find((m) => m.id === res.message.id);
      if (!existing) {
        messages.value = [...messages.value, res.message].sort((a, b) => a.seq - b.seq);
        touchTranscript();
        newestSeq.value = Math.max(newestSeq.value ?? 0, res.message.seq);
        // Chained advance only: an accept whose seq lands above an interior
        // hole must not jump the contiguous cursor (see helper).
        advanceContiguousForSeq(res.message.seq);
      }

      // An HTTP accept proves the accepted Run is durable — never that it is
      // the topic-wide owner. A different-id nonterminal Run tracked locally
      // (adopted via authoritative discovery or an earlier accept) stays the
      // owner; the prompt's authoritative owner row (read atomically with the
      // accept) wins over the optimistic accept row: when it names a
      // different nonterminal Run, adopt it so Stop targets the true owner.
      const promptOwner = res.activeRun && !isTerminalRunState(res.activeRun.state)
        ? res.activeRun
        : undefined;
      // Older connectors omit the prompt-carried owner entirely: a nonterminal
      // accept then proves durability only, never topic-wide ownership. Only an
      // owner id that names the accepted Run proves it owns the Topic; anything
      // else (absent, or naming another Run without its row) fails closed
      // below via runs.list before Stop may target the optimistic row.
      const promptOwnerId = res.activeRunId ?? promptOwner?.id;
      const ownerProvesAccepted = promptOwnerId !== undefined && promptOwnerId === res.run.id;
      const ownerProvesOther = !!promptOwner && promptOwner.id !== res.run.id;
      const acceptOverwritesOwner =
        !activeRun.value ||
        activeRun.value.id === res.run.id ||
        isTerminalRunState(activeRun.value.state);
      // Track active run and member turn without regressing already-advanced state
      const priorRunId = activeRun.value?.id;
      const priorRunActive = !!activeRun.value && !isTerminalRunState(activeRun.value.state);
      // Background-confirm a fresh queued adopt with no owner id: the new row
      // is durability-only until runs.list elects the true owner. Fence the
      // cancel door whenever the accept does not prove ownership — whether
      // the local slot was empty (uncontested first adopt, now fenced until
      // discovery confirms) or contested (tracked owner stands, fenced until
      // discovery re-elects it).
      const freshOptimisticAdopt = acceptOverwritesOwner && res.run.state === "queued";
      const ownerUnproven = freshOptimisticAdopt && res.activeRunId === undefined && !promptOwner;
      const ownerUnknown = ownerUnproven;
      // A contested ownerless accept never adopts: the tracked nonterminal
      // owner stands, and the fence below confirms it. Only an empty/terminal
      // slot adopts the optimistic row (still fenced until discovery).
      const contestedOwnerless = priorRunActive && !ownerProvesAccepted && !ownerProvesOther && res.activeRunId === undefined && !promptOwner;
      if (contestedOwnerless) {
        // Contested ownerless accept: the tracked nonterminal owner stands;
        // the fence below confirms it. Never adopt the optimistic row here.
      } else if (promptOwner && promptOwner.id !== res.run.id) {
        // The accepted Run is queued behind a standing owner. Only reset the
        // owner's turn state when the owner actually changed: re-adopting the
        // Run this tab already tracks must not wipe the live turn it streams.
        const ownerChanged = activeRun.value?.id !== promptOwner.id;
        activeRun.value = mergeRun(activeRun.value, promptOwner);
        if (ownerChanged) {
          const pendingMember = pendingMemberByRun[promptOwner.id];
          activeMemberTurn.value = pendingMember
            ? mergeMemberTurn(null, pendingMember)
            : null;
          const pending = pendingLiveByRun[promptOwner.id];
          liveTurn.value = pending ?? null;
        }
        latestPlanRunId.value = promptOwner.id;
      } else if (acceptOverwritesOwner) {
        activeRun.value = mergeRun(activeRun.value, res.run);
        if (res.run.id !== activeRun.value.id) {
          activeMemberTurn.value = res.memberTurn ?? null;
        } else {
          if (res.memberTurn) activeMemberTurn.value = mergeMemberTurn(activeMemberTurn.value, res.memberTurn);
        }
      }
      // A queued accept owns nothing yet, so it never reaches `activeRun`. Keep
      // it here: its own run-changed events must not look like a foreign Run.
      if (res.run.id !== activeRun.value?.id && !isTerminalRunState(res.run.state)) {
        queuedOwnRuns.value = {
          ...queuedOwnRuns.value,
          [res.run.id]: mergeRun(queuedOwnRuns.value[res.run.id] ?? null, res.run),
        };
      }
      // Null from here on means the accept did not overwrite: a different-id
      // nonterminal owner stayed tracked. Its HUD/discovery branches below
      // only run on the adopted owner — never on the unowned accept row.
      const adoptedRun = activeRun.value;
      if (!adoptedRun) {
        return "accepted";
      }
      // Terminal accept: the accepted Run row is authoritative for the
      // accepted Run only — never for topic-wide ownership. When the accept
      // names the accepted Run as owner (new connectors, prompt-carried id)
      // there is nothing to re-elect and the transcript converges below.
      // Otherwise a queued next Run (B durable while this tab retried A) may
      // own the Topic, so close admission and re-run full durable discovery
      // (history + runs.list): the old-connector idempotent-retry case has no
      // owner fields at all and must fail closed, never assume no-candidate.
      const ownerAdoptedFromPrompt = !!promptOwner && promptOwner.id !== res.run.id;
      const terminalOwnerProven = ownerProvesAccepted;
      if (isTerminalRunState(adoptedRun.state)) {
        liveTurn.value = null;
        if (targetInstId && targetConvId && targetTopicId) {
          if (terminalOwnerProven && !priorRunActive) {
            void refreshTranscriptOnly(targetInstId, targetConvId, targetTopicId);
          } else {
            topicReady.value = false;
            void rediscoverAfterTerminal(targetInstId, targetConvId, targetTopicId, adoptedRun.id);
          }
        }
      } else if (acceptOverwritesOwner && !ownerAdoptedFromPrompt) {
        const isFreshRun = adoptedRun.id === res.run.id && adoptedRun.id !== priorRunId;
        const buffered = pendingLiveByRun[res.run.id];
        const existingParts = buffered?.parts.length
          ? buffered.parts
          : isFreshRun || (adoptedRun.id === priorRunId && liveTurn.value?.parts.length)
            ? (liveTurn.value?.parts.length ? liveTurn.value.parts : [])
            : lastLiveParts?.runId === res.run.id
              ? [...lastLiveParts.parts]
              : [];
        liveTurn.value = {
          parts: existingParts,
          status: liveTurn.value?.status ?? buffered?.status ?? "working",
          startedAt: res.memberTurn?.startedAt
            ? new Date(res.memberTurn.startedAt).getTime()
            : (liveTurn.value?.startedAt ?? buffered?.startedAt ?? Date.now()),
          revision: (liveTurn.value?.revision ?? buffered?.revision ?? 0) + 1,
          runId: res.run.id,
          ...(res.memberTurn ? { memberTurnId: res.memberTurn.id } : buffered?.memberTurnId ? { memberTurnId: buffered.memberTurnId } : {}),
          ...(res.memberTurn?.attempt !== undefined
            ? { attempt: res.memberTurn.attempt }
            : buffered?.attempt !== undefined ? { attempt: buffered.attempt } : {}),
        };
        pendingLiveByRun[res.run.id] = liveTurn.value;
        if (res.memberTurn) pendingMemberByRun[res.run.id] = res.memberTurn;
        if (existingParts.length) {
          lastLiveParts = { runId: res.run.id, parts: [...existingParts] };
        }
      }
      // latestPlanRunId follows the tracked owner only: when the accept did
      // not overwrite (a different-id nonterminal owner stayed), keep the
      // owner's plan context instead of pointing at the unowned accept row.
      if (acceptOverwritesOwner && !ownerAdoptedFromPrompt && !contestedOwnerless) {
        latestPlanRunId.value = res.run.id;
      }
      // Compat fallback: an older connector's queued accept carries no owner
      // id, so the optimistic row above is durability-only. Close the cancel
      // door until runs.list elects the true owner; Stop fails closed
      // meanwhile. New connectors name the accepted Run as owner when it owns
      // the Topic, so a proven owner never trips this fence.
      // Contested ownerless accepts keep the tracked owner above, so there
      // is no optimistic row to confirm — but the fence still closes the
      // cancel door until discovery re-elects the standing owner. Uncontested
      // ownerless adopts confirm in the background AND fence until discovery
      // elects the true owner.
      if ((ownerUnproven || contestedOwnerless) && adoptedRun.state === "queued") {
        if (targetInstId && targetConvId && targetTopicId) {
          void retryDiscovery();
        }
      }
      if ((ownerUnknown || contestedOwnerless) && adoptedRun.state === "queued") {
        ownershipUncertain.value = true;
        cancelError.value = "ownershipChecking";
      }
      return "accepted";
    } catch (err: unknown) {
      if (acceptedPromptRequests.has(reqId)) {
        return "accepted";
      }
      // WS may already have proved durable accept for this requestId (the
      // run-changed adoption branch converges to success and retires the
      // retry identity). A late HTTP failure must not rewrite that success.
      if (isCurrent() && currentDraftRequestId.value === reqId) {
        // Map known server business rejections to UI codes so the user sees
        // the translated banner, not raw backend English. Network/unknown
        // errors keep the raw text as detail.
        const code = err instanceof DirectBotRpcError ? err.code : null;
        if (code === "bot_disabled") {
          promptError.value = "botDisabled";
          promptErrorDetail.value = null;
        } else if (code === "target_unavailable") {
          promptError.value = "referenceTargetUnavailable";promptErrorDetail.value=null;
        } else if (code === "mentions_unavailable") {
          promptError.value = "referencesUnavailable";promptErrorDetail.value=null;
        } else if (code === "invalid-agent-mentions") {
          promptError.value = "invalidReferences";promptErrorDetail.value=null;
        } else if (code === "request_payload_conflict") {
          promptError.value = "referenceConflict";promptErrorDetail.value=null;
        } else if (code === "unknown-type" || code === "unsupported-agent-mentions") {
          promptError.value = "connectorOutdated";
          promptErrorDetail.value = null;
        } else if (code === "conversation_target_mismatch" || code === "conversation_mismatch") {
          promptError.value = "topicRecovering";
          promptErrorDetail.value = err instanceof Error ? err.message : String(err);
        } else {
          promptError.value = err instanceof Error ? err.message : String(err);
          promptErrorDetail.value = promptError.value;
        }
      }
      // Retain currentDraftRequestId so a retry uses the exact same requestId.
      // A definitive refusal keeps that id only while the text is unchanged.
      if (!isCurrent()) return "orphaned";
      const code = err instanceof DirectBotRpcError ? err.code : null;
      const definitive = ["target_unavailable","mentions_unavailable","invalid-agent-mentions","request_payload_conflict","unsupported-agent-mentions"].includes(code ?? "") || code === "bot_disabled"
        || code === "conversation_mismatch"
        || code === "topic_not_found"
        || code === "conversation_deleting"
        || code === "topic_deleting"
        || code === "topic_not_active"
        || code === "conversation_not_found";
      return definitive ? "rejected" : "uncertain";
    } finally {
      if (isCurrent()) {
        promptInFlight.value = false;
      }
    }
  }

  // Explicitly retry authoritative run discovery when ownership is uncertain.
  // Returns true if discovery succeeded and confirmed/adopted the authoritative owner.
  async function retryDiscovery(): Promise<boolean> {
    const targetInstId = instanceId.value;
    const targetConvId = activeConversationId.value;
    const targetTopicId = activeTopicId.value;
    if (!targetInstId || !targetConvId || !targetTopicId) return false;

    const checkGeneration = currentSelectionGeneration;
    const checkDiscoveryId = ++discoverySequence;
    try {
      const listed = unwrapRpc(
        await api.rpc<{ runs: ConversationRunDto[]; activeRunId?: string; activeRun?: ConversationRunDto }>(
          targetInstId,
          MSG.runsList,
          {
            conversationId: targetConvId,
            topicId: targetTopicId,
          },
        ),
      );
      if (
        checkGeneration !== currentSelectionGeneration ||
        checkDiscoveryId !== discoverySequence ||
        instanceId.value !== targetInstId ||
        activeConversationId.value !== targetConvId ||
        activeTopicId.value !== targetTopicId
      ) {
        return false;
      }

      const authoritativeId = listed.activeRun?.id
        ?? (listed.activeRunId && listed.runs.some((r) => r.id === listed.activeRunId)
          ? listed.activeRunId
          : undefined);

      if (authoritativeId) {
        const authoritativeRow = listed.activeRun
          ?? listed.runs.find((r) => r.id === authoritativeId);
        if (authoritativeRow && !isTerminalRunState(authoritativeRow.state)) {
          adoptDiscoveredRun(authoritativeRow);
          // Only an execution-started row proves the hidden direct runtime
          // materialized: queued accept echoes prove durability only, and a
          // queued Run cancelled before execution never creates a binding.
          if (
            (authoritativeRow.state === "running" || authoritativeRow.state === "waiting-human") &&
            instanceId.value && selectedBotId.value
          ) {
            markBotHasRuntime(instanceId.value, selectedBotId.value);
          }
        }
      } else {
        // No active run on backend: if local activeRun was non-terminal, check if listed as terminal
        if (activeRun.value && !isTerminalRunState(activeRun.value.state)) {
          const matchInList = listed.runs.find((r) => r.id === activeRun.value?.id);
          if (matchInList && isTerminalRunState(matchInList.state)) {
            activeRun.value = mergeRun(activeRun.value, matchInList);
            if (liveTurn.value?.runId === matchInList.id || activeRun.value.id === matchInList.id) {
              liveTurn.value = null;
            }
            dropPendingRun(matchInList.id);
          }
        }
      }
      topicReady.value = true;
      ownershipUncertain.value = false;
      cancelError.value = null;
      return true;
    } catch (err: unknown) {
      if (
        checkGeneration === currentSelectionGeneration &&
        checkDiscoveryId === discoverySequence &&
        instanceId.value === targetInstId &&
        activeConversationId.value === targetConvId &&
        activeTopicId.value === targetTopicId
      ) {
        ownershipUncertain.value = true;
        cancelError.value = "ownershipUnconfirmed";
      }
      return false;
    }
  }

  /**
   * Record one field's answer, locally.
   *
   * Deliberately NOT an RPC: answers are held client-side until the user submits,
   * so a half-finished form is never visible to anyone. An unknown key is ignored
   * rather than stored, because the hub-validated field list is the authority on
   * what this form asks.
   */
  function setInteractionAnswer(
    key: string,
    value: InteractionValueDto,
    // Which form the answer belongs to. Defaults to the Direct Bot pane's visible
    // one; the Sessions ChatPane passes its own entry, because that pane's form is
    // never `pendingInteraction` (it has no Conversation correlation).
    target: PendingInteractionState | null = pendingInteraction.value,
  ): void {
    const current = target;
    if (!current) return;
    const known = current.request.elicitation?.fields.some((field) => field.key === key);
    if (!known) return;
    // Copied with `Object.create(null)` + assign, NOT a spread: an object spread
    // produces a plain object with `Object.prototype`, which restores the
    // inherited-value hole this whole path exists to avoid.
    const answers = emptyAnswers();
    for (const existing of Object.keys(current.answers)) {
      if (hasAnswer(current.answers, existing)) {
        answers[existing] = current.answers[existing] as InteractionValueDto;
      }
    }
    answers[key] = value;
    patchInteraction(current.request.requestId, { answers, errorCode: null });
  }

  /** Replace one pending entry. Missing keys are left alone, not created. */
  function patchInteraction(
    requestId: string,
    patch: Partial<PendingInteractionState>,
  ): void {
    const current = pendingInteractions.value.get(requestId);
    if (!current) return;
    nextPending((map) => {
      const next = map.get(requestId);
      if (next) map.set(requestId, { ...next, ...patch });
    });
  }

  /** Rebuild the open map from a mutation, so Vue sees a new reference. */
  function nextPending(mutate: (map: Map<string, PendingInteractionState>) => void): void {
    const next = new Map(pendingInteractions.value);
    mutate(next);
    pendingInteractions.value = next;
  }

  /** Move an interaction from the open set to the terminal set, still displayed. */
  function retireInteraction(
    requestId: string,
    outcome: PendingInteractionState["outcome"],
  ) {
    const existing = pendingInteractions.value.get(requestId);
    if (!existing) return;
    nextPending((map) => {
      map.delete(requestId);
    });
    terminalInteractions.value = capTerminalInteractions(
      new Map(terminalInteractions.value).set(requestId, {
        ...existing,
        // Answers are dropped the moment the form reaches a terminal state.
        //
        // The terminal notice says WHY the form went away; it has no use for what
        // the user typed. Keeping them meant a completed form held its answers in
        // memory until the viewer happened to open that exact topic and dismiss it
        // — or until they reloaded. Data minimisation: once the decision is made,
        // nothing downstream consumes the answer text.
        answers: emptyAnswers(),
        outcome,
        submitting: false,
      }),
    );
  }

  /**
   * Keep the newest `TERMINAL_INTERACTION_LIMIT` terminals and drop the rest.
   *
   * Map insertion order IS the arrival order here — every write goes through
   * `new Map(current).set(...)`, which re-inserts an updated key at the end — so
   * the first entries are the oldest and the last is the newest.
   */
  function capTerminalInteractions(
    map: Map<string, PendingInteractionState>,
  ): Map<string, PendingInteractionState> {
    if (map.size <= TERMINAL_INTERACTION_LIMIT) return map;
    const kept = new Map<string, PendingInteractionState>();
    for (const [key, value] of map) {
      kept.set(key, value);
      if (kept.size > TERMINAL_INTERACTION_LIMIT) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
      }
    }
    return kept;
  }

  /** Dismiss a form without answering. Records the user's own dismissal. */
  async function declineInteraction(
    target: PendingInteractionState | null = pendingInteraction.value,
  ): Promise<void> {
    await submitInteraction("decline", target);
  }

  /** Dismiss a form as abandoned. Distinct from decline: the user gave up. */
  async function cancelInteraction(
    target: PendingInteractionState | null = pendingInteraction.value,
  ): Promise<void> {
    await submitInteraction("cancel", target);
  }

  /**
   * Send the user's decision.
   *
   * `decline` and `cancel` are user actions and are reported as such — they are
   * never synthesized from a timeout or a transport failure, which close the form
   * through `interaction-closed` instead. Collapsing the two would report a
   * decision the user did not make.
   *
   * The frame goes out on `interactionRespond`, the ANSWER direction. The OPEN
   * direction is `interactionRequest` and belongs to the connector: a browser
   * sending on it would be asking to open a second interaction whose form it
   * invented, and the hub would validate it as an open and find no matching
   * pending interaction to answer.
   *
   * The payload carries NO identity. The hub stamps the responder from its own
   * authenticated session, so anything a browser asserted would be overwritten —
   * and asserting it at all is a protocol violation the validator rejects.
   *
   * The submit is one RPC whose result is an ack; a transport failure sets a
   * bounded error code and leaves the form open, because the interaction may
   * still be answerable and the user should be able to retry. The form's
   * resolution arrives separately, on `interaction-closed`.
   */
  async function submitInteraction(
    action: "accept" | "decline" | "cancel",
    target: PendingInteractionState | null = pendingInteraction.value,
  ): Promise<void> {
    const current = target;
    if (!current || current.submitting) return;
    // Expiry is checked FIRST. An expired form must report that the window
    // closed, not "you left a field blank" — the incomplete-answer message would
    // send a user looking for a field they can no longer usefully fill.
    //
    // The form is RETIRED rather than merely flagged. A window that has already
    // closed is not a condition the user can act on, so leaving it in the open set
    // kept Submit/Decline/Cancel live for a form the hub will refuse — the same
    // "normal ending, not an error to retry forever" rule the reject path below
    // follows. `withdrawn`, because the user chose nothing; the window simply
    // passed.
    if (current.request.expiresAt <= Date.now()) {
      retireInteraction(current.request.requestId, "withdrawn");
      return;
    }
    if (action === "accept" && !isInteractionAnswerable(current)) {
      patchInteraction(current.request.requestId, { errorCode: "submitFailed" });
      return;
    }
    patchInteraction(current.request.requestId, { submitting: true, errorCode: null });
    const requestId = current.request.requestId;
    const generation = currentSelectionGeneration;
    try {
      await unwrapRpc(
        await api.rpc<{ ok?: boolean }>(
          current.instanceId,
          MSG.interactionRespond,
          {
            requestId,
            kind: "elicitation",
            action,
            ...(action === "accept" ? { content: collectInteractionAnswers(current) } : {}),
          },
        ),
      );
      // The ack is not the resolution: the interaction's decision is delivered to
      // the connector by the same hub call, and every browser learns the form is
      // closed from `interaction-closed`. Leaving the form on "submitting"
      // until that arrives is what keeps a double-click from sending two answers.
      patchInteraction(requestId, { submitting: true, errorCode: null });
    } catch (error) {
      // An authoritative `interaction-gone` is checked BEFORE the generation fence.
      //
      // It is a REQUEST-scoped fact: this request no longer exists on the hub. It is
      // scoped to the requestId, not to the pane that issued the submit, so a pane
      // switch during the flight does not make it untrue or stale.
      //
      // Checking the fence first let the switch swallow it: the user submits on A,
      // navigates to B, the 409 lands, the fence sees a newer generation and returns
      // — so A's form stays in the open map, answerable, with no negative evidence
      // anywhere else. A snapshot cannot rescue it either, because this was a pane
      // switch and not a reconnect: no re-subscribe runs, so no authoritative open
      // set is re-declared. The user only discovers the truth by clicking again.
      //
      // Ordering this before the fence costs nothing else: for the non-authoritative
      // failures the fence still applies, because those genuinely ARE about the
      // pane the user is looking at.
      if (error instanceof DirectBotRpcError && error.code === "interaction-gone") {
        // `gone`, the neutral outcome — NOT `withdrawn`.
        //
        // A 409 carries exactly as much information as a snapshot omission: the
        // request is no longer open. It does NOT say who closed it or why. It may
        // have been accepted from another tab, declined, cancelled, withdrawn, or
        // expired, and the hub does not tell this client which.
        //
        // `withdrawn` asserts nobody chose anything, which is false precisely in
        // the most common case — someone else answered it — so this tab would show
        // "Closed before an answer arrived" to a question that had already been
        // answered. That is the same "client invents terminal semantics" failure the
        // snapshot path just fixed, arriving over HTTP instead of a frame.
        //
        // A hub-sent `interaction-closed` still reports its own reason, and local
        // expiry still reports `withdrawn`: those name a cause. Absence never does.
        patchInteraction(requestId, { submitting: false, errorCode: "interactionGone" });
        retireInteraction(requestId, "gone");
        return;
      }

      // The RPC is over. That is a REQUEST-scoped fact, so the request's own
      // "submit in flight" flag is cleared here, BEFORE the fence.
      //
      // `submitting` is not a message for the user — it is the request's lifecycle
      // state, and it gates every future submit. Leaving it set because the pane
      // changed wedges a form that is still perfectly valid: the user switches back
      // to A and finds Submit / Decline / Cancel all refusing to fire, on a form
      // nobody has closed. Only the next reconnect would clear it, which makes a
      // transient network blip depend on a disconnect to recover.
      patchInteraction(requestId, { submitting: false });

      // What follows IS about the pane: the user is looking at this form and needs
      // to be told why it failed. A pane switch during the flight makes that message
      // irrelevant — the form they are now looking at is a different one — so the
      // stale patch is dropped here, AFTER the request-scoped states above have
      // already been settled.
      //
      // Any failure reaching this point is NOT authoritative about the window: the
      // request may still be open, so it stays answerable and the user can retry.
      if (generation !== currentSelectionGeneration) return;
      const code = error instanceof DirectBotRpcError && error.code === "unknown-type"
        ? "connectorOutdated"
        : "submitFailed";
      patchInteraction(requestId, { errorCode: code });
    }
  }

  /** How many retired forms this tab is still holding an explanation for. */
  const terminalInteractionCount = computed<number>(() => terminalInteractions.value.size);

  /**
   * The clock the inbox reads for expiry and time-left. `Date.now()` is not
   * reactive, so a computed that filtered on it would freeze: an expired row
   * would stay countable until an unrelated write happened to re-evaluate it.
   * The inbox starts this clock on mount and stops it on unmount (refcounted,
   * so a sheet and a popover mounted together do not double-tick); tests set
   * `inboxNowMs` directly instead of waiting for a tick.
   */
  const inboxNowMs = ref<number>(Date.now());
  let inboxClock: NodeJS.Timeout | null = null;
  let inboxClockUsers = 0;
  function startInboxClock(): void {
    inboxClockUsers += 1;
    if (inboxClock !== null) return;
    inboxNowMs.value = Date.now();
    inboxClock = setInterval(() => {
      inboxNowMs.value = Date.now();
    }, 1000);
    // A live interval holds the Node/test loop open; the browser clears it on
    // unmount through stopInboxClock. Unref where supported so a forgotten
    // stop cannot hold the process open.
    if (typeof inboxClock.unref === "function") inboxClock.unref();
  }
  function stopInboxClock(): void {
    inboxClockUsers = Math.max(0, inboxClockUsers - 1);
    if (inboxClockUsers > 0 || inboxClock === null) return;
    clearInterval(inboxClock);
    inboxClock = null;
  }

  /**
   * Every open interaction under the account, oldest deadline first. A READ
   * view over `pendingInteractions`: no second map, so an answer submitted
   * from the inbox updates the same state the pane form renders, and the
   * existing `interaction-closed` / snapshot / expiry paths retire the row
   * everywhere at once. Terminal entries stay in their pane and never appear
   * here. Expired entries are hidden once the clock passes them; the store
   * retires them through its existing paths (submit guard, pane reconcile).
   * `Array.sort` is stable, so equal deadlines keep arrival order.
   */
  const openInteractions = computed<PendingInteractionState[]>(() => {
    const now = inboxNowMs.value;
    return [...pendingInteractions.value.values()]
      .filter((state) => state.request.expiresAt > now)
      .sort((a, b) => a.request.expiresAt - b.request.expiresAt);
  });
  /** Badge count. Reads the same filtered view, so an expired row leaves the
   *  badge with its row instead of lingering until the next store write. */
  const openInteractionCount = computed<number>(() => openInteractions.value.length);

  /**
   * Is this request still held OPEN, rather than retired or dropped?
   *
   * Exists because `pendingInteraction` is the VISIBLE form for the current pane,
   * which an unrelated instance's interaction never is — by design. A test (or a
   * future caller) that needs "is this request still open at all" must not infer it
   * from the visible slot, or it would conclude a background form was destroyed
   * when it was merely out of view.
   */
  function requestStillHeld(requestId: string): boolean {
    return pendingInteractions.value.has(requestId);
  }

  /**
   * The terminal outcome a request reached, or null if it never reached one.
   *
   * Exists so a caller can assert WHICH outcome a request got, not merely that it
   * got one. `terminalInteractionCount` alone cannot tell `gone` from
   * `withdrawn`, and those two mean different things to the reader: an authoritative
   * open-set snapshot proves only that a window closed, and claiming a reason the
   * hub never sent is the failure this store keeps having to undo.
   */
  function terminalInteractionOutcome(requestId: string): PendingInteractionState["outcome"] {
    return terminalInteractions.value.get(requestId)?.outcome ?? null;
  }

  /** Dismiss a form that already reached a terminal outcome. */
  function dismissResolvedInteraction(
    target: PendingInteractionState | null = pendingInteraction.value,
  ): void {
    const current = target;
    if (!current) return;
    const requestId = current.request.requestId;
    const nextTerminals = new Map(terminalInteractions.value);
    nextTerminals.delete(requestId);
    terminalInteractions.value = nextTerminals;
  }

  async function cancelCurrentRun(expected?: { runId?: string }): Promise<CancelOutcome> {
    const active = activeRun.value;
    if (!instanceId.value || !active) {
      return { status: "blocked", scope: null, runId: null, reason: "no-active-run" };
    }
    const targetInstId = instanceId.value;
    const targetConvId = activeConversationId.value;
    const targetTopicId = activeTopicId.value;
    const targetBotId = selectedBotId.value;
    const runId = expected?.runId ?? active.id;
    const scope = cancelScopeOf(targetInstId, targetConvId, targetTopicId, targetBotId);
    if (!scope) return { status: "blocked", scope: null, runId, reason: "no-active-run" };
    if (active.conversationId !== targetConvId || active.topicId !== targetTopicId) {
      return { status: "stale", scope, runId };
    }
    if (expected?.runId && expected.runId !== active.id) {
      return { status: "stale", scope, runId: expected.runId };
    }
    // Store-level double-click fence: while a cancel RPC for this Run is in
    // flight the HUD keeps emitting; a second dispatch would race the first
    // and the late failure could re-mark uncertainty on a terminal Run.
    if (cancellingRunId.value === runId) return { status: "pending", scope, runId };
    // Fail closed if ownership is unconfirmed or topic discovery is in flight:
    // do NOT issue cancel RPC for an unconfirmed local owner!
    if (ownershipUncertain.value || !topicReady.value) {
      void retryDiscovery();
      return { status: "blocked", scope, runId, reason: !topicReady.value ? "topic-not-ready" : "ownership" };
    }
    const generation = currentSelectionGeneration;
    const isCurrent = (): boolean =>
      generation === currentSelectionGeneration &&
      instanceId.value === targetInstId &&
      activeConversationId.value === targetConvId &&
      activeTopicId.value === targetTopicId &&
      activeRun.value?.id === runId;

    cancellingRunId.value = runId;

    try {
      const res = unwrapRpc(
        await api.rpc<{ ok: boolean; run: ConversationRunDetailDto }>(
          targetInstId,
          MSG.runsCancel,
          { runId },
        ),
      );
      if (!isCurrent()) {
        return { status: "stale", scope, runId };
      }
      if (res.run.id !== runId || res.run.conversationId !== targetConvId || res.run.topicId !== targetTopicId) {
        return { status: "unconfirmed", scope, runId };
      }
      // Retirement rule: only hand off when this response retires the
      // locally-tracked nonterminal Run (not when it merely confirms an
      // already-terminal Run).
      const retiringActiveRun = !!activeRun.value && !isTerminalRunState(activeRun.value.state);
      const merged = mergeRun(activeRun.value, res.run);
      activeRun.value = merged;
      if (isTerminalRunState(merged.state)) {
        liveTurn.value = null;
        resolveCancelUncertainty(runId);
        if (retiringActiveRun && targetInstId && targetConvId && targetTopicId) {
          await rediscoverAfterTerminal(targetInstId, targetConvId, targetTopicId, merged.id);
        }
      }
      return classifyCancelResult(scope, runId, res.run);
    } catch (err: unknown) {
      console.warn("cancelCurrentRun error:", err);
      // Transport failure does NOT mean durable Run is terminal/indeterminate.
      // Keep activeRun active, track uncertainty separately from prompt errors,
      // and reconcile against instance state before reporting the outcome.
      if (isCurrent() && activeRun.value && activeRun.value.id === runId) {
        cancelUncertaintyRunId.value = runId;
        cancelError.value = "cancelUnknown";
        try {
          const run = unwrapRpc(
            await api.rpc<{ run: ConversationRunDetailDto }>(targetInstId, MSG.runsGet, { runId }),
          ).run;
          if (!isCurrent()) return { status: "stale", scope, runId };
          if (run.id !== runId || run.conversationId !== targetConvId || run.topicId !== targetTopicId) {
            return { status: "unconfirmed", scope, runId };
          }
          const retiringActiveRun = !!activeRun.value && !isTerminalRunState(activeRun.value.state);
          const merged = mergeRun(activeRun.value, run);
          activeRun.value = merged;
          if (isTerminalRunState(merged.state)) {
            liveTurn.value = null;
            resolveCancelUncertainty(runId);
            if (retiringActiveRun && targetInstId && targetConvId && targetTopicId) {
              await rediscoverAfterTerminal(targetInstId, targetConvId, targetTopicId, merged.id);
            }
            return classifyCancelResult(scope, runId, run);
          }
          return { status: "unconfirmed", scope, runId };
        } catch {
          return { status: "unconfirmed", scope, runId };
        }
      }
      return { status: "stale", scope, runId };
    } finally {
      if (cancellingRunId.value === runId) {
        cancellingRunId.value = null;
      }
    }
  }

  /** Stop the Topic: cancel the queued accepts behind the owner, then the owner
   *  itself. A queued accept is already a durable Run, so dropping it from the
   *  local map alone would let the backend still start it: each one is
   *  cancelled over the same RPC the owner uses. Queued Runs go first so the
   *  owner's retirement cannot promote one of them into execution. */
  async function stopCurrentAndQueued(): Promise<void> {
    const targetInstId = instanceId.value;
    if (targetInstId) {
      await Promise.all(queuedRuns.value.map(async (run) => {
        try {
          unwrapRpc(await api.rpc<{ ok: boolean; run: ConversationRunDetailDto }>(targetInstId, MSG.runsCancel, { runId: run.id }));
        } catch (err: unknown) {
          // A failed queued cancel proves nothing about the Run: the terminal
          // row still arrives over the socket and a later Stop retries it.
          console.warn("cancelQueuedRun error:", err);
        }
      }));
    }
    await cancelCurrentRun();
  }

  /**
   * Retire every pending interaction whose instance is no longer owned.
   *
   * An instance can be DELETED while this tab is disconnected, and that removes the
   * whole snapshot scope for it: instance X is no longer owned, so the subscribe's
   * ownership filter drops X and X never receives an `interaction-snapshot`. The tab
   * therefore holds a pending interaction for X with no open, no close, and no
   * snapshot to retire it from — and there is no timer either, so it stays until the
   * user happens to click it and gets a 409.
   *
   * The same "no negative evidence, so the client must keep it" failure the snapshot
   * closed, one level up: what went missing is not one request but the instance that
   * owned the set the request would have been proven absent from. The authoritative
   * owned-instance list is the negative evidence.
   *
   * `gone`, for the same reason as the snapshot: absence proves the request cannot
   * continue under this account and says nothing about who or why.
   *
   * DELIBERATELY independent of the pane:
   *   - No selection, no Bot, no Topic, no instance required. `/api/instances` is
   *     account-wide; the selected instance is irrelevant to it.
   *   - No generation fence. The owned set is not a pane's property, so a pane
   *     switch during the flight must not discard a conclusion that is still true.
   *     (The reconcile's other work IS about the pane, and still checks it.)
   *
   * Only a SUCCEEDED refresh may conclude anything. A failed list proves nothing
   * about X and must leave every interaction alone, or a transient error would
   * destroy live forms. Scoped per instance, so X's removal never touches Y's.
   */
  async function reconcileOwnedInstanceNegative(): Promise<void> {
    let ownedInstanceIds: Set<string>;
    try {
      ownedInstanceIds = new Set((await listOwnedInstances()).map((r) => r.id));
    } catch {
      // Offline or unauthorized: not evidence. Leave every interaction open.
      return;
    }
    for (const [requestId, held] of pendingInteractions.value) {
      if (ownedInstanceIds.has(held.instanceId)) continue;
      retireInteraction(requestId, "gone");
    }
  }

  // Reconcile on reconnect

  async function reconcileOnReconnect(): Promise<void> {
    liveCompletedRunId.value = null;
    // WS events are lost while disconnected: every previously loaded Bot
    // catalog may be stale (create/update/delete, hasRuntime). Mark all
    // known instances dirty AND invalidate their list generations so a
    // pre-reconnect in-flight response cannot re-validate the dirty barrier
    // when it lands late; then reconcile the selected instance in depth.
    // tracked generations: an instance with botsLoaded=false/undefined can
    // still have a list request in flight (first load or retry), and that
    // stale S1 must also lose to the barrier.
    const barrierIds: Record<string, true> = {};
    for (const id of Object.keys(botsLoaded.value)) barrierIds[id] = true;
    for (const id of Object.keys(botsByInstance.value)) barrierIds[id] = true;
    for (const id of Object.keys(botsListSeq)) barrierIds[id] = true;
    for (const loadedId of Object.keys(barrierIds)) {
      botsLoaded.value = { ...botsLoaded.value, [loadedId]: false };
      botsListSeq[loadedId] = (botsListSeq[loadedId] ?? 0) + 1;
    }
    const iId = instanceId.value;
    const bId = selectedBotId.value;
    const cId = activeConversationId.value;
    const tId = activeTopicId.value;
    const rId = activeRun.value?.id;
    const generation = currentSelectionGeneration;
    // Fail-closed from the first line: buffered WS events were lost, so the
    // durable owner is unknown until loadHistory + runs.list re-prove it.
    // Close admission synchronously — before the catalog RPCs can stall — and
    // invalidate in-flight history/discovery generations so a stale
    // pre-reconnect response cannot reopen the gate or plant an owner.
    if (tId) {
      topicReady.value = false;
      historyRequestSequence += 1;
      discoverySequence += 1;
    }

    if (!iId) return;
    // Catalog refresh is best-effort: a transient bots.list failure must
    // never strand the Topic gate closed with no recovery path. Only durable
    // owner discovery (loadHistory + runs.list) controls topicReady; the
    // catalog decides ghost-selection only, on whatever it managed to load.
    let bots: BotSummaryDto[] | null = null;
    try {
      bots = await loadBots(iId);
    } catch {
      // Fall through to durable recovery below: the dirty barrier already
      // marked catalogs stale, so the next Bots tab entry retries the list.
    }
    // The reconcile started before this await: the user may have selected
    // a different Bot while it was in flight. A stale reconcile must keep
    // its catalog refresh but never clear a selection it no longer owns.
    if (
      generation !== currentSelectionGeneration ||
      instanceId.value !== iId ||
      selectedBotId.value !== bId
    ) {
      return;
    }
    // The selected Bot may have been deleted on another client while this
    // page was offline/closed. Drop the ghost selection (plus cached detail
    // and persisted key) instead of restoring a pane that can only fail.
    // Only a successful catalog load may prove deletion: a failed refresh
    // proves nothing and must fall through to durable recovery.
    if (bots && bId && !bots.some((b) => b.id === bId)) {
      dropBotDetail(iId, bId);
      clearSelection();
      return;
    }

    if (bId) {
      try {
        await loadBotDetail(iId, bId).catch(() => {});
        if (generation !== currentSelectionGeneration || instanceId.value !== iId || selectedBotId.value !== bId) return;

        if (cId) {
          await loadTopics(iId, cId).catch(() => {});
          if (generation !== currentSelectionGeneration || activeConversationId.value !== cId) return;

          if (tId) {
            await loadHistory(iId, cId, tId);
            if (generation !== currentSelectionGeneration || activeTopicId.value !== tId) return;
          }
        }
      } catch (err: unknown) {
        console.warn("reconcileOnReconnect error:", err);
      }
    }

      if (rId && activeRun.value?.id === rId && isActiveRunState(activeRun.value.state)) {
        try {
          const res = unwrapRpc(
            await api.rpc<{ run: ConversationRunDetailDto }>(iId, MSG.runsGet, {
              runId: rId,
            }),
          );
          if (
            generation !== currentSelectionGeneration ||
            instanceId.value !== iId ||
            activeConversationId.value !== cId ||
            activeTopicId.value !== tId ||
            activeRun.value?.id !== rId
          ) {
            return;
          }
          const incomingRun = res.run;
          activeRun.value = mergeRun(activeRun.value, incomingRun);
          if (incomingRun.memberTurns?.length) {
            const latestMember = incomingRun.memberTurns[incomingRun.memberTurns.length - 1];
            if (latestMember) {
              activeMemberTurn.value = mergeMemberTurn(activeMemberTurn.value, latestMember);
            }
          }
          if (isTerminalRunState(activeRun.value.state)) {
            liveTurn.value = null;
            if (cId && tId) {
              await loadHistory(iId, cId, tId);
            }
          }
        } catch {
          // If run not found or error, reload history to converge
          if (
            generation === currentSelectionGeneration &&
            activeConversationId.value &&
            activeTopicId.value
          ) {
            await loadHistory(iId, activeConversationId.value, activeTopicId.value);
          }
        }
      }

    // An open interaction is re-proven after a reconnect rather than assumed.
    //
    // The hub holds the real state: a form answered from another tab while this
    // one was disconnected is already closed, and keeping it here would let the
    // user submit an answer after its own deadline.
    //
    // The ONLY authorities are the interaction sources —
    // `interaction-opened` / `interaction-closed`, the authoritative open-set
    // snapshot, `expiresAt`, and the hub's `interaction-gone`. Run state is not
    // one of them.
    //
    // This loop previously ALSO retired an interaction whose owning turn had no
    // live Run, on the reasoning that a finished turn cannot still be waiting on a
    // form. That was a second, weaker authority: `activeRun` is the selected
    // pane's single Run and the map is account-wide, so the heuristic could
    // retire a form the hub still held open. Worse, it now runs AFTER the
    // authoritative snapshot has already proven the request open — so the
    // heuristic could undo, one microtask later, a fact the hub just settled.
    // Two authorities over one fact is the bug, whichever one wins on a given run.
    //
    // What remains here is purely local and non-authoritative: expiry. `expiresAt`
    // is part of the request itself, so this does not consult any other source.
    for (const [requestId, interaction] of pendingInteractions.value) {
      if (generation !== currentSelectionGeneration) break;
      const alreadyExpired = interaction.request.expiresAt <= Date.now();
      // A window whose deadline passed is `withdrawn`, never `cancelled`.
      // `cancelled` asserts the user made a decision; a passing deadline means
      // nobody chose anything. Same terminal-label rule as the close event.
      if (alreadyExpired) {
        retireInteraction(requestId, "withdrawn");
      }
    }
  }

  // Handle server WebSocket events
  function applyEvent(event: WebServerEvent): void {
    useConversationCommandsStore().ingest(event);
    if (event.kind==="control-event" && "run" in event.event) recordAcceptedPrompt(event.instanceId,event.event.run);
    if (event.kind === "instance-status") {
      if (event.instanceId === instanceId.value) {
        if (!event.online) {
          generalErrorCode.value = "instanceOffline";
          generalError.value = null;
        } else if (generalErrorCode.value === "instanceOffline") {
          generalErrorCode.value = null;
        }
      }
      return;
    }

    if (event.kind === "state-snapshot") {
      if (event.instanceId !== instanceId.value) return;
      liveCompletedRunId.value = null;
      // Recover active turn from snapshot if correlated to current conversation & topic
      if (activeConversationId.value && activeTopicId.value) {
        const matchingTurn = event.turns.find(
          (t: LiveTurnSnapshotDto) =>
            t.conversation &&
            t.conversation.conversationId === activeConversationId.value &&
            t.conversation.topicId === activeTopicId.value,
        );

        if (matchingTurn) {
          const corr = matchingTurn.conversation;
          liveTurn.value = {
            parts: [...matchingTurn.parts],
            status: matchingTurn.status,
            startedAt: matchingTurn.startedAt,
            revision: (liveTurn.value?.revision ?? 0) + 1,
            ...(corr?.runId ? { runId: corr.runId } : {}),
          };
          if (corr?.runId) {
            const matchingRunId = corr.runId;
            if (!activeRun.value || activeRun.value.id !== matchingRunId) {
              activeRun.value = {
                id: matchingRunId,
                conversationId: corr.conversationId,
                topicId: corr.topicId,
                requestMessageId: "",
                requestId: "",
                mode: "explicit",
                state: "running",
                profileRevision: 1,
                createdAt: new Date(matchingTurn.startedAt).toISOString(),
                startedAt: new Date(matchingTurn.startedAt).toISOString(),
              };
            }
            if (matchingTurn.parts.length) {
              lastLiveParts = { runId: matchingRunId, parts: [...matchingTurn.parts] };
            }

            const targetInstId = event.instanceId;
            const targetConvId = activeConversationId.value ?? undefined;
            const targetTopicId = activeTopicId.value ?? undefined;
            const targetGeneration = currentSelectionGeneration;

            void api
              .rpc<{ run: ConversationRunDetailDto }>(targetInstId, MSG.runsGet, {
                runId: matchingRunId,
              })
              .then((res) => {
                if (
                  targetGeneration !== currentSelectionGeneration ||
                  instanceId.value !== targetInstId ||
                  activeConversationId.value !== targetConvId ||
                  activeTopicId.value !== targetTopicId ||
                  activeRun.value?.id !== matchingRunId
                ) {
                  return;
                }
                const run = unwrapRpc(res).run;
                // Retirement rule: only hand off when this detail retires a
                // locally-tracked nonterminal Run.
                const retiringActiveRun = !!activeRun.value && !isTerminalRunState(activeRun.value.state);
                activeRun.value = mergeRun(activeRun.value, run);
                if (run.memberTurns?.length) {
                  const latestMember = run.memberTurns[run.memberTurns.length - 1];
                  if (latestMember) {
                    activeMemberTurn.value = mergeMemberTurn(activeMemberTurn.value, latestMember);
                  }
                }
                if (isTerminalRunState(activeRun.value.state)) {
                  liveTurn.value = null;
                  if (retiringActiveRun && targetConvId && targetTopicId) {
                    void rediscoverAfterTerminal(targetInstId, targetConvId, targetTopicId, activeRun.value.id);
                  }
                }
              })
              .catch(() => {});
          }
        } else if (activeRun.value && isActiveRunState(activeRun.value.state)) {
          // Turn completed while offline -> refetch history and active run
          const targetInstId = event.instanceId;
          const targetConvId = activeConversationId.value ?? undefined;
          const targetTopicId = activeTopicId.value ?? undefined;
          const targetRunId = activeRun.value.id;
          const targetGeneration = currentSelectionGeneration;

          liveTurn.value = null;
          void loadHistory(targetInstId, targetConvId, targetTopicId);
          void api
            .rpc<{ run: ConversationRunDetailDto }>(targetInstId, MSG.runsGet, {
              runId: targetRunId,
            })
            .then((res) => {
              if (
                targetGeneration !== currentSelectionGeneration ||
                instanceId.value !== targetInstId ||
                activeConversationId.value !== targetConvId ||
                activeTopicId.value !== targetTopicId ||
                activeRun.value?.id !== targetRunId
              ) {
                return;
              }
              const run = unwrapRpc(res).run;
              activeRun.value = mergeRun(activeRun.value, run);
              if (isTerminalRunState(activeRun.value.state)) {
                liveTurn.value = null;
              }
            })
            .catch(() => {});
        }
      }
      return;
    }

    // The authoritative OPEN-INTERACTION SET for one instance.
    //
    // This is the reconnect-completion boundary. The hub's subscribe path replays
    // `interaction-opened` for everything it still holds, then declares the set
    // complete with this message. Replay alone is positive-only: a tab that was
    // disconnected while an interaction was answered elsewhere receives NEITHER an
    // open nor a close for it, so it cannot tell "I have everything" from "I am
    // missing an event" and keeps a form the hub has already closed — visible until
    // the user happens to click it and gets a 409.
    //
    // With the hub now stating "that is all of them", anything local that the
    // snapshot omits is closed on the server and is retired here. The three cases
    // this settles:
    //
    //   local + in the snapshot -> keep the user's draft, take the server's
    //                             metadata (expiresAt). Same merge policy the
    //                             replay already follows, reused here rather than
    //                             reimplemented so the two cannot drift.
    //   local + NOT in snapshot -> the hub closed it while this tab was away.
    //                             Retire now, rather than waiting for a submit the
    //                             user may never make.
    //   in snapshot + not local  -> cold open.
    //
    // Scoped to the instance the snapshot names: the store is account-wide, so a
    // snapshot for instance A must conclude nothing about B's forms.
    if (event.kind === "interaction-snapshot") {
      const stillOpen = new Set(event.interactions.map((entry) => entry.interaction.requestId));
      for (const [requestId, held] of pendingInteractions.value) {
        if (held.instanceId !== event.instanceId) continue;
        if (stillOpen.has(requestId)) continue;
        // The snapshot proves the window is no longer open, which is ALL it proves.
        //
        // It cannot say who closed it or why: another tab may have accepted,
        // declined, been declined, timed out, or been withdrawn — and every one of
        // those is indistinguishable from here. So the terminal state is the neutral
        // `gone`, not `withdrawn`: `withdrawn` asserts nobody chose anything, which
        // an absence cannot support, and claiming it would misreport "another tab
        // accepted" as "the window was pulled".
        //
        // Telling the user which of those it really was needs a hub-side terminal
        // tombstone (`{ requestId, action, reason }`) retained past the close, which
        // is a separate capability. Until then the UI says what is known and stops.
        retireInteraction(requestId, "gone");
      }
      for (const entry of event.interactions) {
        const interaction = entry.interaction;
        if (interaction.kind !== "elicitation") continue;
        if (!interaction.elicitation) continue;
        if (interaction.expiresAt <= Date.now()) continue;
        // Feed through the `interaction-opened` handler, which already implements
        // the preserve-draft/take-server-metadata merge for a known requestId and
        // the cold open for an unknown one. The routing fields come from the
        // snapshot entry itself, so a cold-opened form routes exactly as the live
        // event would have routed it — nothing is invented here.
        applyEvent({
          kind: "control-event",
          instanceId: event.instanceId,
          event: {
            type: "interaction-opened",
            chatKey: entry.chatKey,
            sessionAlias: entry.sessionAlias,
            instanceId: event.instanceId,
            interaction,
          },
        });
      }
      return;
    }

    if (event.kind !== "control-event") return;
    const e = event.event;
    // Background split columns mirror topic-carrying events into per-topic
    // state (display only) — the selection-scoped branches below are untouched.
    mirrorScopedControlEvent(event.instanceId, e);

    // Global Bot-lifecycle projection: member-turn-started proves the hidden
    // direct runtime materialized for memberTurn.botId on this instance, but
    // emits no bots-changed. Converge hasRuntime for every subscribed
    // instance BEFORE the selected-instance transcript fence below: the
    // transcript/HUD branches must stay selection-scoped, but the lifecycle
    // bit (sidebar rows, open BotDialog lock) must not depend on which Bot is
    // currently selected.
    if (e.type === "member-turn-started") {
      const startedBotId = e.memberTurn.botId;
      if (startedBotId) {
        markBotHasRuntime(event.instanceId, startedBotId);
      }
    }

    // Interaction lifecycle. Both branches are placed BEFORE the selection fence
    // below on purpose: an open interaction must be visible and closable even if
    // the user switches topic mid-question, otherwise the form is stranded on a
    // conversation that is no longer displayed and its answer is unreachable.
    if (e.type === "interaction-opened") {
      const interaction = e.interaction;
      if (interaction.kind !== "elicitation") return;
      if (!interaction.elicitation) return;
      if (interaction.expiresAt <= Date.now()) {
        // Already closed while in flight: showing it would invite an answer
        // that cannot be accepted.
        return;
      }
      // Stored regardless of which topic is on screen. Dropping it here used to
      // be permanent: the hub still holds the interaction, so the user could
      // switch back to its topic and find nothing — and then watch the agent
      // time out. Visibility is decided by `pendingInteraction`, not by arrival.
      const next = new Map(pendingInteractions.value);
      // A requestId we already hold is a REPLAY, not a new opening: the hub
      // re-announces every still-open interaction when this tab reconnects, and
      // overwriting the entry wipes the draft the user spent the last minutes
      // typing. Only the server-shaped half may come from the replay — the
      // answers are the user's, and the kind/instance identify the connector
      // that opened it, which the event states authoritatively.
      const existing = next.get(interaction.requestId);
      next.set(interaction.requestId, {
        // The connector instance that opened it, which is also the instance the
        // answer routes back to. Never "".
        instanceId: e.instanceId,
        // Routing for a session-scoped form. The envelope states it (the hub kept
        // what the connector sent); the DTO is the fallback for a frame that
        // carried it only on the interaction itself.
        sessionAlias: e.sessionAlias || interaction.sessionAlias || "",
        request: interaction,
        kind: interaction.kind,
        // An explicit edit is the only thing that fills answers, so a replay
        // reuses what the user typed rather than restarting the form.
        answers: existing ? existing.answers : emptyAnswers(),
        // A still-open replay carries no terminal state; an entry that already
        // reached one while sitting in the open map is a contradiction between
        // the hub and this tab, so keep it as-is instead of quietly hiding it.
        outcome: existing ? existing.outcome : null,
        // An in-flight submit at reconnect has an unknown ack (sent and lost,
        // or never sent). Resetting is fail-safe: the form stays answerable, and
        // the close or the close-follow-up converges `submitting`.
        submitting: false,
        errorCode: existing ? existing.errorCode : null,
      });
      pendingInteractions.value = next;
      return;
    }
    if (e.type === "interaction-closed") {
      // Close only the interaction this event names. A close for a different
      // requestId belongs to someone else's turn (or a stale frame) and must not
      // dismiss the form the user is currently answering. Keying by requestId is
      // what makes a second form survivable: the first one's close no longer
      // takes the second one down with it.
      const open = pendingInteractions.value.get(e.requestId);
      if (!open) return;
      const nextOpen = new Map(pendingInteractions.value);
      nextOpen.delete(e.requestId);
      pendingInteractions.value = nextOpen;
      terminalInteractions.value = capTerminalInteractions(
        new Map(terminalInteractions.value).set(e.requestId, {
          ...open,
          // Answers are dropped the instant the form closes. The terminal notice
          // explains why the form went away; nothing downstream consumes what was
          // typed. Retaining it kept a finished form's answers in memory for as long
          // as the viewer stayed away from that topic.
          answers: emptyAnswers(),
          // `expired` maps to `withdrawn`, never `cancelled`.
          //
          // The component's own rule is that a hub-side close is `withdrawn` and
          // never `cancelled`, because `cancelled` asserts the user made a decision.
          // A timeout is the opposite: the window simply ran out and nobody chose
          // anything. Labelling it "Cancelled" told the user they had abandoned a
          // form they never touched, which is the same terminal-label drift as the
          // Decline/Cancel fix.
          //
          // `resolved` is the only reason that reports a human decision, and it is
          // read off the hub's own `action` field rather than inferred here.
          outcome: e.reason === "resolved"
            ? (e.action === "decline"
              ? "declined"
              : e.action === "cancel"
                ? "cancelled"
                : "accepted")
            : "withdrawn",
          submitting: false,
        }),
      );
      return;
    }

    // Catalog invalidation events
    if (e.type === "bots-changed") {
      void (async () => {
        let bots: BotSummaryDto[];
        try {
          bots = await loadBots(event.instanceId);
        } catch {
          // List refresh failed: keep the previous list and selection.
          return;
        }
        // Remote delete of the selected Bot (possibly while this tab was
        // closed): the authoritative list no longer contains it. Drop the
        // ghost selection, its cached detail, and the persisted key instead
        // of rendering a stale pane that can only fail backend calls.
        if (
          event.instanceId === instanceId.value
          && selectedBotId.value
          && !bots.some((b) => b.id === selectedBotId.value)
        ) {
          dropBotDetail(event.instanceId, selectedBotId.value);
          clearSelection();
          return;
        }
        if (selectedBotId.value && event.instanceId === instanceId.value) {
          void loadBotDetail(event.instanceId, selectedBotId.value).catch(() => {});
        }
      })();
      return;
    }
    // Topic/switch state is account-wide, not selection-wide: every mounted
    // split column must converge even while another instance is on screen.
    if (e.type === "conversations-changed") {
      const prefix = `${event.instanceId}:`;
      for (const key of Object.keys(topicsByConversation.value)) {
        if (key.startsWith(prefix)) void loadTopics(event.instanceId, key.slice(prefix.length)).catch(() => {});
      }
      if (event.instanceId === instanceId.value) {
        void loadConversations(event.instanceId, selectedBotId.value ? { botId: selectedBotId.value } : undefined);
      }
      return;
    }

    if (e.type === "conversation-topic-changed") {
      upsertTopic(event.instanceId, e.topic);
      return;
    }

    if (e.type === "conversation-message" && e.message.agentSwitch) {
      const msg = e.message;
      const boundary = msg.agentSwitch;
      if (!boundary) return;
      const key = topicSwitchKey(event.instanceId, msg.conversationId, msg.topicId);
      const at = Date.parse(msg.createdAt);
      const generation = boundary.clearEpoch > 0 ? boundary.clearEpoch : 1;
      const effective = effectiveTopicTargets.get(key);
      const watermark = topicSwitchWatermarks.get(key);
      const topic = topicsByConversation.value[`${event.instanceId}:${msg.conversationId}`]?.find((row) => row.id === msg.topicId);
      const mergedTarget = mergeEffectiveTarget(effective?.wireTarget ?? topic?.effectiveTarget, boundary.toTarget);
      const candidateSeq = msg.seq;
      const knownSeq = watermark?.generation === generation
        ? watermark.latestSwitchSeq
        : effective?.generation === generation ? effective.seq : undefined;
      const generationRegressed = (watermark !== undefined && generation < watermark.generation)
        || (effective !== undefined && generation < effective.generation);
      const sameGeneration = effective?.generation === generation;
      const newer = !generationRegressed
        && !(knownSeq !== undefined && candidateSeq <= knownSeq)
        && !(knownSeq === undefined && sameGeneration && effective?.seq === undefined && at < effective.at);
      if (newer) {
        const target: EffectiveExecutionTarget = {
          instanceId: normalizeExecutionInstanceId(mergedTarget.instanceId, event.instanceId),
          agent: mergedTarget.agent,
          model: mergedTarget.resetModel ? undefined : mergedTarget.model,
          effort: mergedTarget.resetEffort ? undefined : mergedTarget.effort,
        };
        effectiveTopicTargets.set(key, { target, wireTarget: mergedTarget, at, seq: candidateSeq, generation });
        const nextLatest = watermark?.generation === generation
          ? Math.max(watermark.latestSwitchSeq ?? 0, candidateSeq)
          : candidateSeq;
        topicSwitchWatermarks.set(key, { generation, latestSwitchSeq: nextLatest });
        if (topic) {
          topic.effectiveTarget = mergedTarget;
          if (mergedTarget.instanceId !== undefined) topic.executionInstanceId = mergedTarget.instanceId;
          else delete topic.executionInstanceId;
        }
      }
      if (newer) {
        const pending = topicPendingSwitch(event.instanceId, msg.conversationId, msg.topicId);
        if (pending) {
          const pendingTarget: EffectiveExecutionTarget = {
            instanceId: normalizeExecutionInstanceId(pending.target.instanceId, event.instanceId),
            agent: pending.target.agent,
            model: pending.target.resetModel ? undefined : pending.target.model,
            effort: pending.target.resetEffort ? undefined : pending.target.effort,
          };
          const boundaryTarget: EffectiveExecutionTarget = {
            instanceId: normalizeExecutionInstanceId(mergedTarget.instanceId, event.instanceId),
            agent: mergedTarget.agent,
            model: mergedTarget.resetModel ? undefined : mergedTarget.model,
            effort: mergedTarget.resetEffort ? undefined : mergedTarget.effort,
          };
          if (sameExecutionTarget(pendingTarget, boundaryTarget) && at >= Date.parse(pending.requestedAt)) {
            writeTopicPendingSwitch(event.instanceId, msg.conversationId, msg.topicId, undefined, pending.revision);
          }
        }
      }
    }

    // Instance-scoped conversation/turn events: only for the currently selected instance
    if (event.instanceId !== instanceId.value) return;

    if (e.type === "conversation-message") {
      const msg = e.message;
      if (msg.conversationId === activeConversationId.value && msg.topicId === activeTopicId.value) {
        const existing = messages.value.find((m) => m.id === msg.id);
        if (!existing) {
          messages.value = [...messages.value, msg].sort((a, b) => a.seq - b.seq);
          touchTranscript();
          newestSeq.value = Math.max(newestSeq.value ?? 0, msg.seq);
          // Same chained rule as the HTTP accept path (see helper).
          advanceContiguousForSeq(msg.seq);
        }
        // Durable bot reply retires the projection for that Run, owner or not.
        // The transcript now carries the speech, so a buffered foreign Run no
        // longer needs its early frames either.
        if (msg.role === "bot" && msg.runId) dropPendingRun(msg.runId);
        // If this message belongs to the active run and is from the bot, converge liveTurn
        if (msg.role === "bot" && activeRun.value && msg.runId === activeRun.value.id) {
          liveTurn.value = null;
        } else if (msg.role === "bot" && msg.runId && liveTurn.value?.runId === msg.runId) {
          liveTurn.value = null;
        }
      }
      return;
    }

    if (e.type === "conversation-run-changed") {
      const run = e.run;
      if (run.conversationId === activeConversationId.value && run.topicId === activeTopicId.value) {
        // One of our own queued accepts: the standing owner still runs, so the
        // accepted Run is durable but owns nothing. Track it instead of letting
        // it trip the foreign-Run fence; the owner's terminal event re-elects
        // the true owner through discovery.
        const ownQueuedRun = queuedOwnRuns.value[run.id];
        if (ownQueuedRun && activeRun.value?.id !== run.id) {
          const nextQueued = { ...queuedOwnRuns.value };
          if (isTerminalRunState(run.state)) {
            delete nextQueued[run.id];
          } else {
            nextQueued[run.id] = mergeRun(ownQueuedRun, run);
          }
          queuedOwnRuns.value = nextQueued;
          return;
        }
        if (ownQueuedRun) {
          const nextQueued = { ...queuedOwnRuns.value };
          delete nextQueued[run.id];
          queuedOwnRuns.value = nextQueued;
        }
        // A durable terminal row retires any buffered projection for that Run,
        // owner or not: the transcript now carries the outcome.
        if (isTerminalRunState(run.state)) dropPendingRun(run.id);
        // Same-owner merge, plus null-owner terminal rows (they carry no
        // ownership claim). A null owner with a *nonterminal* row must NOT
        // blind-adopt here: an older queued Run may sort ahead, and the later
        // authoritative discovery could no longer correct it past the
        // live-owner fence. Those rows fall through to the draft / foreign
        // branches below instead.
        if (
          (activeRun.value && activeRun.value.id === run.id) ||
          (!activeRun.value && isTerminalRunState(run.state))
        ) {
          // Only a locally-tracked nonterminal Run retiring on THIS event is
          // a terminal handoff: it closes admission and re-discovers the next
          // owner. A repeated/confirmatory terminal row for an already-terminal
          // Run (e.g. discovery echoing the owner back) must not churn the
          // gate or spawn redundant re-discovery.
          const retiringActiveRun = !!activeRun.value && !isTerminalRunState(activeRun.value.state);
          if (retiringActiveRun && run.state === "completed") liveCompletedRunId.value = run.id;
          activeRun.value = mergeRun(activeRun.value, run);
          // Only an execution-started row proves the hidden direct runtime
          // materialized: the dispatcher emits running/waiting-human after
          // materialize + the execution-start fence. Queued accept echoes and
          // terminal rows for runs cancelled/failed before execution prove
          // nothing (no binding/session may ever exist).
          if (
            (run.state === "running" || run.state === "waiting-human") &&
            instanceId.value && selectedBotId.value
          ) {
            markBotHasRuntime(instanceId.value, selectedBotId.value);
          }
          if (isTerminalRunState(activeRun.value.state)) {
            liveTurn.value = null;
            resolveCancelUncertainty(run.id);
            ownershipUncertain.value = false;
            if (
              retiringActiveRun &&
              instanceId.value && activeConversationId.value && activeTopicId.value
            ) {
              rediscoverAfterTerminal(instanceId.value, activeConversationId.value, activeTopicId.value, activeRun.value.id);
            }
          }
        } else if (!isTerminalRunState(run.state)) {
          // A nonterminal Run this tab does not own appeared for the current
          // Topic. With no live local owner (absent or already terminal, e.g.
          // a no-candidate handoff completed and a foreign Run queued
          // afterwards), the event evidences an unseen owner: close admission
          // synchronously and re-run authoritative topic-wide discovery to
          // elect the true owner instead of adopting blindly (an older queued
          // Run may sort ahead). With a live local owner tracked, the owner
          // may still be executing ahead of it — EXCEPT when the incoming row
          // is itself the authoritative owner: then fencing would strand B
          // invisibly behind an optimistic C that HTTP order (not durability)
          // elected. That check costs one runs.list and runs only in this
          // narrow window.
          // WS own identity is the exact draft requestId only. sendPrompt
          // mints the draft id synchronously before the RPC goes in flight,
          // so there is no legitimate "in flight but idless" window — a
          // mismatched requestId is foreign, never own.
          const isOwnDraft =
            run.requestId !== "" &&
            currentDraftRequestId.value !== null &&
            run.requestId === currentDraftRequestId.value;
          if (
            !isOwnDraft &&
            (!activeRun.value || isTerminalRunState(activeRun.value.state)) &&
            instanceId.value && activeConversationId.value && activeTopicId.value
          ) {
            ownershipUncertain.value = true;
            void rediscoverAfterTerminal(
              instanceId.value,
              activeConversationId.value,
              activeTopicId.value,
            );
          } else if (
            !isOwnDraft &&
            activeRun.value &&
            !isTerminalRunState(activeRun.value.state) &&
            instanceId.value && activeConversationId.value && activeTopicId.value
          ) {
            // Live owner tracked AND a foreign nonterminal row arrived: mark
            // ownership as uncertain until authority resolves, closing the
            // cancellation door on the old local owner.
            ownershipUncertain.value = true;
            cancelError.value = "ownershipChecking";
            void retryDiscovery();
          }
          if (isOwnDraft) {
            activeRun.value = mergeRun(null, run);
            activeMemberTurn.value = null;
            liveTurn.value = null;
            // The WS proves the accepted Run is durable, but a queued accept
            // row does not prove the hidden runtime materialized: execution
            // evidence below converges hasRuntime.
            promptError.value = null;
            promptErrorDetail.value = null;
            currentDraftRequestId.value = null;
            lastPromptText.value = "";
          }
        }
      }
      return;
    }
    if (e.type === "member-turn-started") {
      const { run, memberTurn } = e;
      if (run.conversationId === activeConversationId.value && run.topicId === activeTopicId.value) {
        if (isTerminalRunState(run.state)) dropPendingRun(run.id);
        // Buffer the member before the ownership fence: peer frames for this
        // Run may already sit in the buffer, and the start frame must preserve
        // them instead of wiping to empty. StartedAt/status mutate the
        // projected live only on adoption (via the ref proxy); foreign Runs
        // touch the raw buffer so no follower fires before discovery.
        if (!isTerminalRunState(run.state)) {
          pendingMemberByRun[run.id] = memberTurn;
          pendingLiveFor(run.id, memberTurn.id, memberTurn.attempt);
        }
        // Same split as run-changed: same-owner merge, plus null-owner
        // terminal rows (no ownership claim). A null owner with a nonterminal
        // row falls through: own drafts adopt immediately, foreign rows
        // re-run authoritative discovery instead of blind-adopting ahead of
        // an older queued Run.
        if (
          (activeRun.value && activeRun.value.id === run.id) ||
          (!activeRun.value && isTerminalRunState(run.state))
        ) {
          activeRun.value = mergeRun(activeRun.value, run);
          activeMemberTurn.value = mergeMemberTurn(activeMemberTurn.value, memberTurn);
          // member-turn-started is emitted by the dispatcher only after
          // materialize + the execution-start fence, so it proves the hidden
          // direct runtime actually exists.
          if (instanceId.value && selectedBotId.value) {
            markBotHasRuntime(instanceId.value, selectedBotId.value);
          }
          const live = ensureLiveTurn(run.id);
          live.startedAt = memberTurn.startedAt ? new Date(memberTurn.startedAt).getTime() : Date.now();
          live.status = "working";
          live.revision += 1;
        } else if (!isTerminalRunState(run.state)) {
          const isOwnDraft =
            run.requestId !== "" &&
            currentDraftRequestId.value !== null &&
            run.requestId === currentDraftRequestId.value;
          if (
            !isOwnDraft &&
            (!activeRun.value || isTerminalRunState(activeRun.value.state)) &&
            instanceId.value && activeConversationId.value && activeTopicId.value
          ) {
            ownershipUncertain.value = true;
            void rediscoverAfterTerminal(
              instanceId.value,
              activeConversationId.value,
              activeTopicId.value,
            );
          }
          if (isOwnDraft) {
            activeRun.value = mergeRun(null, run);
            activeMemberTurn.value = mergeMemberTurn(null, memberTurn);
            if (instanceId.value && selectedBotId.value) {
              markBotHasRuntime(instanceId.value, selectedBotId.value);
            }
            promptError.value = null;
            promptErrorDetail.value = null;
            currentDraftRequestId.value = null;
            lastPromptText.value = "";
            const live = ensureLiveTurn(run.id);
            live.startedAt = memberTurn.startedAt ? new Date(memberTurn.startedAt).getTime() : Date.now();
            live.status = "working";
            live.revision += 1;
          } else {
            return;
          }
        } else {
          discardForeignLiveRun(run.id);
        }
      }
      return;
    }

    if (e.type === "member-turn-finished") {
      const { run, memberTurn } = e;
      if (run.conversationId === activeConversationId.value && run.topicId === activeTopicId.value) {
        // Same ownership fence as member-turn-started: a stale finished event
        // for another Run must not steal the active Run (mergeRun would return
        // the incoming Run verbatim on id mismatch). It still retires that
        // Run's buffered projection.
        if (activeRun.value && activeRun.value.id !== run.id) {
          if (isTerminalRunState(run.state)) discardForeignLiveRun(run.id);
          return;
        }
        // Same retirement rule as run-changed: only a locally-tracked
        // nonterminal Run retiring on this event hands off.
        const retiringActiveRun = !!activeRun.value && !isTerminalRunState(activeRun.value.state);
        if (retiringActiveRun && run.state === "completed") liveCompletedRunId.value = run.id;
        activeRun.value = mergeRun(activeRun.value, run);
        activeMemberTurn.value = mergeMemberTurn(activeMemberTurn.value, memberTurn);
        if (isTerminalRunState(activeRun.value.state)) {
          if (liveTurn.value?.runId === run.id || activeRun.value.id === run.id) liveTurn.value = null;
          dropPendingRun(run.id);
          resolveCancelUncertainty(run.id);
          if (
            retiringActiveRun &&
            instanceId.value && activeConversationId.value && activeTopicId.value
          ) {
            rediscoverAfterTerminal(instanceId.value, activeConversationId.value, activeTopicId.value, activeRun.value.id);
          }
        }
      }
      return;
    }

    // Correlation-driven turn events: buffer per Run first, project only onto
    // the tracked owner. A peer Run's frames arriving while activeRun still
    // holds the previous terminal Run must not be dropped: discovery adopting
    // that Run restores the buffer. The queue fence still decides adoption;
    // the buffer never adopts by itself.
    if ("conversation" in e && e.conversation) {
      const corr = e.conversation;
      if (
        corr.conversationId !== activeConversationId.value ||
        corr.topicId !== activeTopicId.value
      ) {
        return;
      }

      // An open drawer follows the committed trace: live frames schedule one
      // throttled fetch; the durable tail is the drawer's source of truth.
      // Follow by correlation identity, not by ownership, so a drawer opened
      // on a buffered peer Run still streams.
      const follow = directTraceFollow;
      if (follow && corr.runId === follow.runId && corr.memberTurnId === follow.memberTurnId
        && (corr.attempt === undefined || corr.attempt === follow.attempt)) {
        flushDirectTraceFollow(e.type === "turn-finished");
      }

      if (e.type === "plan") {
        if (corr.runId) {
          planByRunId.value = { ...planByRunId.value, [corr.runId]: e.entries };
          // Own pre-accept plans (no standing owner, no foreign race in
          // progress) keep the legacy immediate projection so the panel and
          // the stream follower update before the accept lands. A buffered
          // foreign race only converges on discovery adoption.
          const discoveryPending = ownershipUncertain.value || !topicReady.value;
          if (activeRun.value?.id === corr.runId || (!activeRun.value && !discoveryPending)) {
            latestPlanRunId.value = corr.runId;
            const live = ensureLiveTurn(corr.runId);
            live.revision += 1;
          } else {
            const buf = pendingLiveFor(corr.runId, corr.memberTurnId, corr.attempt);
            buf.revision += 1;
          }
        }
        return;
      }
      if (!corr.runId) {
        if (!liveTurn.value) {
          liveTurn.value = { parts: [], status: "working", startedAt: Date.now(), revision: 0 };
        }
        if (e.type === "turn-started") {
          liveTurn.value.startedAt = e.startedAt ?? Date.now();
        } else if (e.type === "turn-finished") {
          liveTurn.value.status = "working";
        }
        liveTurn.value.revision += 1;
        return;
      }
      if (activeRun.value?.id === corr.runId) {
        // Owned: project first, then mutate through the ref proxy so the
        // timeline follower observes every append.
        const live = ensureLiveTurn(corr.runId);
        if (corr.memberTurnId !== undefined) live.memberTurnId = corr.memberTurnId;
        if (corr.attempt !== undefined) live.attempt = corr.attempt;
        if (e.type === "turn-started") {
          live.startedAt = e.startedAt ?? Date.now();
        } else if (e.type === "turn-output") {
          appendText(live.parts, e.chunk);
          live.status = "streaming";
        } else if (e.type === "turn-thought") {
          appendReasoning(live.parts, e.chunk);
        } else if (e.type === "tool-event") {
          upsertTool(live.parts, e.step);
        } else if (e.type === "turn-finished") {
          live.status = "working";
          if (live.parts.length) {
            lastLiveParts = { runId: corr.runId, parts: [...live.parts] };
          }
        }
        live.revision += 1;
        return;
      }
      if (!activeRun.value && !ownershipUncertain.value && topicReady.value) {
        // No standing owner and no foreign race in progress: legacy immediate
        // projection (own pre-accept streams, reconnect snapshots). The
        // projection doubles as the buffer via ensureLiveTurn, so a later
        // adoption keeps every frame.
        const live = ensureLiveTurn(corr.runId);
        if (corr.memberTurnId !== undefined) live.memberTurnId = corr.memberTurnId;
        if (corr.attempt !== undefined) live.attempt = corr.attempt;
        if (e.type === "turn-started") {
          live.startedAt = e.startedAt ?? Date.now();
        } else if (e.type === "turn-output") {
          appendText(live.parts, e.chunk);
          live.status = "streaming";
        } else if (e.type === "turn-thought") {
          appendReasoning(live.parts, e.chunk);
        } else if (e.type === "tool-event") {
          upsertTool(live.parts, e.step);
        } else if (e.type === "turn-finished") {
          live.status = "working";
          if (live.parts.length) {
            lastLiveParts = { runId: corr.runId, parts: [...live.parts] };
          }
        }
        live.revision += 1;
        return;
      }
      // Foreign or owner-unknown: buffer only. Discovery adopting this Run
      // restores the buffer into liveTurn.
      const pending = pendingLiveFor(corr.runId, corr.memberTurnId, corr.attempt);
      if (e.type === "turn-started") {
        pending.startedAt = e.startedAt ?? Date.now();
      } else if (e.type === "turn-output") {
        appendText(pending.parts, e.chunk);
        pending.status = "streaming";
      } else if (e.type === "turn-thought") {
        appendReasoning(pending.parts, e.chunk);
      } else if (e.type === "tool-event") {
        upsertTool(pending.parts, e.step);
      } else if (e.type === "turn-finished") {
        pending.status = "working";
        if (pending.parts.length) {
          lastLiveParts = { runId: corr.runId, parts: [...pending.parts] };
        }
      }
      pending.revision += 1;
    }
  }

  return {
    instanceId,
    selectedBotId,
    activeConversationId,
    activeTopicId,
    botPanesByKey,
    getBotPaneState,
    botsByInstance,
    botDetails,
    loadingBots,
    loadingBotsByInstance,
    botsLoaded,
    conversationsByInstance,
    conversationDetails,
    topicsByConversation,
    messages,
    oldestSeq,
    newestSeq,
    contiguousNewestSeq,
    hasMoreBefore,
    hasMoreAfter,
    loadingHistory,
    loadingOlder,
    historyError,
    historyErrorDetail,
    topicReady,
    activeRun,
    liveCompletedRunId,
    activeMemberTurn,
    liveTurn,
    planEntries,
    planByRunId,
    // Background split-column scope: per-topic live/run state + explicit send/stop.
    liveTurnForTopic,
    activeRunForTopic,
    activeMemberTurnForTopic,
    topicRevisionFor,
    isPromptInFlightFor,
    promptErrorForTopic,
    ensureBotPaneScope,
    discoverScopedRun,
    sendPromptTo,
    cancelRunFor,
    cancellingRunId,
    cancelUncertaintyRunId,
    directTracePages,
    clearDirectTracePages,
    directTraceScopeKey,
    directTracePageKey,
    protectDirectTraceScope,
    ensureDirectTracePage,
    setDirectTraceFollow,
    clearDirectTraceFollow,
    currentDraftRequestId,
    lastPromptText,
    promptInFlight,
    firstSendPending,
    promptError,
    promptErrorDetail,
    pendingInteraction,
    pendingSessionInteractionFor,
    sessionQuestionPendingFor,
    // How many retired forms this tab is still holding an explanation for. The
    // terminal set is bounded (see TERMINAL_INTERACTION_LIMIT), and this makes the
    // bound observable rather than an internal implementation detail.
    terminalInteractionCount,
    // The UX1 cross-instance inbox: every open interaction under the account,
    // oldest deadline first, plus the badge count. Read-only views over
    // `pendingInteractions` — the store keeps no second copy.
    openInteractions,
    openInteractionCount,
    inboxNowMs,
    startInboxClock,
    stopInboxClock,
    requestStillHeld,
    interactionForMember,
    terminalInteractionOutcome,
    setInteractionAnswer,
    submitInteraction,
    declineInteraction,
    cancelInteraction,
    dismissResolvedInteraction,
    cancelError,
    generalError,
    generalErrorCode,
    ownershipUncertain,
    ownerUnconfirmed,
    retryDiscovery,
    isBotSelected,
    currentBots,
    currentBot,
    currentTopics,
    currentTopic,
    isRunActive,
    queuedRuns,
    isRunQueued,
    loadBots,
    loadBotDetail,
    isBotDetailHydrated,
    createBot,
    updateBot,
    deleteBot,
    previewBotRemoval,
    removeBot,
    getLifecycleOperation,
    loadConversations,
    loadTopics,
    createTopic,
    updateTopic,
    archiveTopic,
    forkDirectTopic,
    setTopicSwitch,
    cancelTopicSwitch,
    topicPendingSwitch,
    topicEffectiveTarget,
    restoreTopic,
    previewTopic,
    teardownTopic,
    abandonRun,
    clearTopic,
    loadHistory,
    loadOlder,
    selectBot,
    switchTopic,
    clearSelection,
    preparePromptRequestId,
    sendPrompt,
    cancelCurrentRun,
    stopCurrentAndQueued,
    reconcileOnReconnect,
    reconcileOwnedInstanceNegative,
    applyEvent,
    botPaneKeyFor,
  };
});
