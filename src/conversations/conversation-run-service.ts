import { assertDirectReplay, assertPromptReplay, type ResolvedDirectMention, type DirectInputMetadata } from "./direct-input-metadata";
import { validAgentMentions, validPromptAttachments } from "@ganglion/xacpx-relay-protocol";
import type { AgentMention, PromptAttachmentRef } from "@ganglion/xacpx-relay-protocol";
import { snapshotBotProfile, snapshotGroupMemberProfile, type BotProfile } from "../bots/bot-types";
import { MAX_ROUNDTABLE_MEMBER_TURNS, MAX_ROUNDTABLE_ROUNDS, MIN_ROUNDTABLE_SPEAKERS, planRoundtable } from "./conversation-roundtable";
import { BotError } from "../bots/bot-error";
import type { BotRuntimeManager } from "../bots/bot-runtime-manager";
import {
  classifyDirectBotBindingSessionLink,
  classifyDirectBotRuntimeBindingOwnership,
  classifyDirectBotSessionOwnership,
  classifyGroupMemberBindingOwnership,
  classifyGroupMemberBindingSessionLink,
  type BotService,
  type DirectBotRuntimeBinding,
  type GroupMemberRuntimeBinding,
} from "../bots/bot-service";
import { classifyConversationRoot } from "./conversation-roots";
import { planDirectConversation, presentDefaultDirectTopic, presentDirectConversation } from "./direct-conversation";
import {
  topicContextGeneration,
  topicLifecycleFrom,
  transitionTopic,
  type TopicRole,
} from "./topic-lifecycle";
import { createDirectBindingId, createDirectConversationId, createDirectTopicId, createScopedGroupMemberBindingId, createTopicId } from "../domain/ids";
import { AsyncMutex } from "../orchestration/async-mutex";
import { MAX_BOT_ID_LENGTH, MAX_GROUP_TARGET_MEMBERS } from "@ganglion/xacpx-relay-protocol";
import type { ReleaseOwnedSession } from "../sessions/owned-session-release";
import type { SessionService } from "../sessions/session-service";
import { replaceRuntimeState } from "../state/replace-runtime-state";
import type { StateStore } from "../state/state-store";
import type { AppState } from "../state/types";
import type { LogicalSession } from "../state/types";

/**
 * Storage identity for LogicalSessions is the sessions-map key:
 * SessionService removes/releases by key, so every destructive ownership
 * scan must release by key. A row whose inner alias disagrees with its key
 * lets a second row masquerade as the primary (same record.alias,
 * different key) and defeat exactly-one checks — or sends physical release
 * at the wrong key on retry. Load quarantines such rows from ownership
 * (see parseSessions); any that still reach teardown fail closed here.
 */
function assertSessionKeyMatchesAlias(key: string, session: LogicalSession): void {
  if (session.alias !== key) {
    throw new ConversationError(
      "runtime_ownership_conflict",
      `session map key "${key}" does not match record alias "${session.alias}"; ownership cannot be attributed`,
      { key, alias: session.alias, owner: session.owner },
    );
  }
}
import { refusesMultiMemberSlash } from "./advertised-commands";
import { ConversationError } from "./conversation-error";
import { lifecycleOperationId, transitionLifecycleOperation, type LifecycleOperationKind } from "./lifecycle-operation";
import { assertAcceptedPolicies, assertPolicySelection, parseMemberPolicies, type ConversationMemberPolicy } from "./conversation-effect-request";
import { memberConcurrencyLimit, type TopicSchedulingOptions } from "./conversation-scheduling-policy";
import type { ConversationDispatcher } from "./conversation-dispatcher";
import type { ConversationRouterEngine, RoutingAttemptOutcome } from "./conversation-router-engine";
import { parseHumanIngress } from "./conversation-execution";
import {
  emitConversationProductEvent,
  type ConversationProductEventSink,
} from "./conversation-product-events";
import type { AcceptRequestInput, AcceptRequestResult, ConversationStore, ListMessagesQuery } from "./conversation-store";
import { isRunCancelling, MAX_AUTOMATIC_MEMBER_TURNS } from "./conversation-store";
import type {
  ConversationMessage,
  ConversationPeerScope,
  ConversationRecord,
  ConversationRun,
  ConversationTopic,
  ExecutionTarget,
  HumanIngressContext,
  MemberTurnRecord,
  ThreadForkSourcePoint,
  WorkspaceIsolationPolicy,
} from "./conversation-types";
import { groupWorkspaceMode, MAX_FORK_MESSAGES, resolveGroupDefaultRouting, TERMINAL_MEMBER_STATES, TERMINAL_RUN_STATES } from "./conversation-types";
import {
  projectConversationTimeline,
  type ConversationLiveTurnsByMember,
  type ConversationTimeline,
} from "./conversation-timeline";
import { renderTopicForkHandoff } from "./topic-fork-handoff";
import type { SwitchTarget } from "../handoff/switch-intent";
import type { PendingTopicSwitch } from "./conversation-store";

export interface ConversationRunServiceOptions {
  worktrees?: import("./conversation-worktree-manager").ConversationWorktreeManager;
  beforeWorktreeCleanup?: (conversationId: string, topicId?: string) => Promise<void>;
  now?: () => Date;
  createTopicId?: () => string;
  stateMutex?: AsyncMutex;
  beforeAcceptPersist?: () => Promise<void>;
  /** Test-only seam: runs between the Group accept gate-set probe and gate
   *  acquisition, so tests can deterministically interleave a racing
   *  membership commit. Never wired in production. */
  beforeGroupAcceptGatesAcquired?: () => Promise<void>;
  /** Test-only seam: runs between the archive gate-set probe and gate
   *  acquisition, so tests can deterministically interleave a racing
   *  membership commit. Never wired in production. */
  beforeArchiveGatesAcquired?: () => Promise<void>;
  beforeTeardownFinalize?: () => Promise<void>;
  afterTeardownMarkedDeleting?: () => Promise<void>;
  autoKick?: boolean;
  /** PR8 stateless automatic Router. Absent disables automatic mode entirely
   *  (`automatic_unsupported`), which keeps the PR7 behavior for every
   *  deployment that has not opted in. */
  routerEngine?: ConversationRouterEngine;
  /** Verified physical+logical release. Required; never LogicalSession-only. */
  releaseOwnedSession: ReleaseOwnedSession;
  onProductEvent?: ConversationProductEventSink;
  /** First fatal lease or background-kick failure. Invoked once, synchronously,
   *  with the original value (`undefined` included). Must not throw. */
  onSchedulingFailure?: (error: unknown) => void;
  onBeforeStoreClose?: () => void;
}

export interface ConversationHistoryPage {
  messages: ConversationMessage[];
  oldestSeq?: number;
  newestSeq?: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

type SessionWriter = Pick<StateStore, "save"> & { saveNow?: (state: AppState) => Promise<void> };

export class ConversationRunService {
  private mentionResolver?: (botId: string, mentions: AgentMention[]) => ResolvedDirectMention[];
  setMentionResolver(resolve: (botId: string, mentions: AgentMention[]) => ResolvedDirectMention[]): void { this.mentionResolver = resolve; }
  private readonly worktrees?: import("./conversation-worktree-manager").ConversationWorktreeManager;
  private readonly beforeWorktreeCleanup?: (conversationId: string, topicId?: string) => Promise<void>;
  private readonly now: () => Date;
  private readonly createTopicIdFn: () => string;
  private readonly stateMutex: AsyncMutex;
  private readonly beforeAcceptPersist?: () => Promise<void>;
  private readonly beforeGroupAcceptGatesAcquired?: () => Promise<void>;
  private readonly beforeArchiveGatesAcquired?: () => Promise<void>;
  private readonly beforeTeardownFinalize?: () => Promise<void>;
  private readonly afterTeardownMarkedDeleting?: () => Promise<void>;
  private readonly autoKick: boolean;
  /** Present only when a capability-provable Router is configured; automatic
   *  mode is unsupported without it (fail closed). Replaced wholesale by
   *  `setRouterEngine` when the switch flips at runtime; an in-flight routing
   *  step keeps the engine it captured, and the next one sees the new value. */
  private routerEngine?: ConversationRouterEngine;
  /** `pending` until the first successful post-lock kick; `unavailable` is sticky
   *  fail-closed after that kick throws so accept cannot pile up unconsumed work. */
  private activation: "pending" | "activated" | "unavailable" = "pending";
  /** Automatic routing steps currently in flight. The accept path and the
   *  batch-settle hook fire routing without awaiting; this set lets callers
   *  settle the pending work deterministically (tests, shutdown). */
  private readonly inFlightRouting = new Map<string, Promise<void>>();
  private readonly routingAbortControllers = new Map<string, AbortController>();
  private readonly releaseOwnedSession: ReleaseOwnedSession;
  private readonly onProductEvent?: ConversationProductEventSink;
  private readonly onSchedulingFailure?: (error: unknown) => void;
  private readonly onBeforeStoreClose?: () => void;
  private closed = false;

  constructor(
    private readonly store: ConversationStore,
    private readonly bots: BotService,
    private readonly runtime: BotRuntimeManager,
    private readonly dispatcher: ConversationDispatcher,
    private readonly sessions: Pick<SessionService, "getLogicalSessionRecord">,
    private readonly state: AppState,
    private readonly stateStore: SessionWriter,
    options: ConversationRunServiceOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    this.worktrees = options.worktrees;
    this.beforeWorktreeCleanup = options.beforeWorktreeCleanup;
    this.createTopicIdFn = options.createTopicId ?? (() => createTopicId());
    this.stateMutex = options.stateMutex ?? new AsyncMutex();
    this.beforeAcceptPersist = options.beforeAcceptPersist;
    this.beforeGroupAcceptGatesAcquired = options.beforeGroupAcceptGatesAcquired;
    this.beforeArchiveGatesAcquired = options.beforeArchiveGatesAcquired;
    this.beforeTeardownFinalize = options.beforeTeardownFinalize;
    this.afterTeardownMarkedDeleting = options.afterTeardownMarkedDeleting;
    this.autoKick = options.autoKick ?? true;
    this.routerEngine = options.routerEngine;
    this.releaseOwnedSession = options.releaseOwnedSession;
    this.onProductEvent = options.onProductEvent;
    this.onSchedulingFailure = options.onSchedulingFailure;
    this.onBeforeStoreClose = options.onBeforeStoreClose;
    this.bots.setConversationWork(this.store);
    this.dispatcher.setFatalSchedulingHandler((error) => {
      this.markConsumerUnavailable();
      try {
        this.onSchedulingFailure?.(error);
      } catch {
        // Reporting the root cause must not replace the stored failure.
      }
    });
  }

  /** Sticky fail-closed after activation or a later scheduling failure. */
  private markConsumerUnavailable(): void {
    if (this.closed) return;
    this.activation = "unavailable";
  }

  /** Accept-time and routing wakes. `autoKick: false` leaves accepted work queued. */
  private kickInBackground(): void {
    if (!this.autoKick || this.closed || this.activation !== "activated") return;
    void this.dispatcher.kick().catch(() => {});
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new ConversationError("store_closed", "conversation store is closed");
    }
  }

  stop(): void {
    this.closed = true;
    this.dispatcher.stop();
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.dispatcher.stop();
    for (const controller of this.routingAbortControllers.values()) {
      controller.abort(new ConversationError("router_shutdown", "Conversation consumer is shutting down"));
    }
    // Drain local attempts without failing resumable routing work. Activation
    // will recompute uncommitted decisions under a new generation.
    // In-flight provider turns are awaited inside dispatcher.shutdown before
    // it reports a saved lease-keeper error. SQLite still closes afterward.
    let shutdownFailed = false;
    let shutdownError: unknown;
    try {
      await this.awaitRouting();
      await this.dispatcher.shutdown();
    } catch (error) {
      shutdownFailed = true;
      shutdownError = error;
    }
    try {
      try {
        this.onBeforeStoreClose?.();
      } finally {
        this.store.close();
      }
    } catch (error) {
      if (!shutdownFailed) {
        shutdownFailed = true;
        shutdownError = error;
      }
    }
    if (shutdownFailed) throw shutdownError;
  }

  /**
   * Start durable Conversation consume after this process holds the daemon
   * consumer lock. `buildApp` must not call this. Accept-time `autoKick`
   * stays inert until this kick succeeds. A failed first drain leaves the
   * consumer unavailable — not activated — so later accept cannot enqueue
   * work the dispatcher cannot move.
   */
  async activateAfterConsumerLock(): Promise<void> {
    this.assertOpen();
    try {
      await this.worktrees?.reconcile();
      await this.recoverRootlessGroupMemberSessions();
      this.assertNoAmbiguousGroupMemberSessions();
      this.assertNonterminalWorkHasAuthority();
      // The exclusive consumer lock proves any previous dispatcher is gone:
      // converge its surviving `claimed` rows NOW instead of waiting for
      // their old leases to expire into lease-driven recovery. Graceful
      // shutdown already retires its own holds; survivors are crash orphans
      // or failed-retire leftovers, and neither may stall the first drain.
      // Unstarted rows return to `pending` with provenance verbatim (orderly
      // handoff); started rows seal to `indeterminate` with
      // `started_result_unknown` in the same transaction (unproven side
      // effects — never re-executed); terminal-run rows finish their
      // dispatch. The lock is stronger death evidence than lease expiry.
      this.store.convergePreviousOwnerClaims(this.dispatcher.ownerId, this.now().toISOString());
      // A pause intent whose last attempt settled before the crash must
      // reopen as `paused`, not as a `running` Run with nothing to do and
      // nothing to replay.
      this.store.reconcilePauseIntents(this.now().toISOString());
      // Membership lives in AppState; public memory lives in SQLite. A crash
      // between those writes used to leak Group history into an ex-member's
      // Direct prompt with no later heal. Align now, before the first drain.
      this.retainGroupPublicMemoryToMembership();
      await this.dispatcher.kick();
      // PR8 crash recovery for automatic Runs: a Run that died between
      // "Router asked" and "decision committed" restarts with a durable
      // routing state but no in-process memory. Re-ask every automatic Run
      // that durable rows prove still owes a decision, AFTER the dispatcher
      // drain settles prior batches — so a recovered batch terminal is what
      // triggers the next decision, exactly like a live one.
      await this.recoverRoutableAutomaticRuns();
    } catch (error) {
      this.activation = "unavailable";
      throw error;
    }
    this.activation = "activated";
    this.kickInBackground();
  }

  isConsumerActivated(): boolean {
    return this.activation === "activated";
  }

  /** Drop public-memory rows for Bots that are no longer members of a Group. */
  private retainGroupPublicMemoryToMembership(): void {
    for (const conversation of Object.values(this.state.conversations)) {
      if (conversation.kind !== "group") continue;
      this.store.retainGroupMemberMemory(conversation.id, conversation.botIds);
    }
  }

  /** Wake pending durable work (e.g. after a Bot re-enables or a handoff).
   *  Independent of `autoKick`: that flag only suppresses accept-time and
   *  routing kicks. An unavailable or closed consumer stays parked. */
  wakePendingWork(): void {
    if (this.closed || this.activation !== "activated") return;
    void this.dispatcher.kick().catch(() => {});
  }
  private assertAccepting(): void {
    this.assertOpen();
    if (this.activation === "unavailable") {
      throw new ConversationError(
        "conversations_unavailable",
        "Conversation consumer is unavailable; new work is not accepted",
      );
    }
  }

  /**
   * PR8: automatic mode is available only with a configured Router. The
   * Router's OWN capability restriction is not re-checked here: the engine
   * refuses an unprovable Router at routing time, and `bindRouter` only
   * returns capability-restricted implementations, so a configured engine
   * means a configured+provable Router in practice. Both layers fail closed.
   */
  private routerAvailable(): boolean {
    return this.routerEngine?.available === true;
  }

  async acceptDirectPrompt(input: {
    agentMentions?: AgentMention[];
    media?: PromptAttachmentRef[];
    peerInput?: DirectInputMetadata;
    beforeCommit?: () => void;
    memberPolicies?: ConversationMemberPolicy[];
    channelAbortSignal?: AbortSignal;
    externalRequest?: AcceptRequestInput["externalRequest"];
    botId: string;
    requestId: string;
    content: string;
    conversationId?: string;
    topicId?: string;
    humanIngress?: HumanIngressContext;
  }): Promise<AcceptRequestResult> {
    this.assertAccepting();
    if (input.media !== undefined && !validPromptAttachments(input.media)) throw new ConversationError("invalid-media", "invalid prompt attachments");
    if (input.agentMentions !== undefined && !validAgentMentions(input.content, input.agentMentions)) throw new ConversationError("invalid-agent-mentions", "invalid reference ranges");
    if (input.peerInput && input.humanIngress) throw new ConversationError("invalid-peer-origin", "peer messages cannot carry human ingress");
    const memberPolicies = input.memberPolicies === undefined ? undefined : parseMemberPolicies(input.memberPolicies);
    const accepted = await this.bots.runLifecycle(input.botId, async () => {
      const bot = this.bots.getBot(input.botId);
      const timestamp = this.now().toISOString();
      const planned = this.planDirect(bot);
      const conversationId = input.conversationId ?? planned.conversation.id;
      if (conversationId !== planned.conversation.id) {
        throw new BotError("conversation_mismatch", "direct Bot conversation does not match this Bot");
      }
      const topicId = input.topicId ?? planned.topic.id;
      const privateTopic = this.state.conversation_topics[topicId]?.peerScope;
      if (privateTopic || (input.peerInput && !input.peerInput.peer)) throw new ConversationError("topic_not_found", "private peer Topic is not a public prompt target");
      const existing = this.store.getAcceptedRequest(conversationId, topicId, input.requestId);
      if (existing) {
        if (input.externalRequest) throw new ConversationError("external_request_conflict", "external request id exists without its platform receipt");
        assertAcceptedPolicies(existing, memberPolicies);
        assertDirectReplay(existing.message, input.content, input.agentMentions, input.media);
        return existing;
      }
      if (this.store.hasRetiredPrompt(conversationId, topicId, input.requestId)) {
        throw new ConversationError("request_retired", "request was retired with its topic context");
      }
      if (!bot.enabled) {
        throw new BotError("bot_disabled", `bot "${input.botId}" is disabled`);
      }
      this.bots.assertAcceptsWork(bot.id);
      const storedTopic = this.state.conversation_topics[topicId];
      const topic = storedTopic && storedTopic.conversationId === conversationId
        ? storedTopic
        : topicId === planned.topic.id
          ? planned.topic
          : undefined;
      if (!topic) {
        throw new BotError("topic_not_found", `topic "${topicId}" does not belong to this Bot conversation`);
      }
      if (topic.peerScope || (input.peerInput && !input.peerInput.peer)) throw new ConversationError("topic_not_found", "private peer Topic is not a public prompt target");
      if (topic.status !== "active") {
        throw new ConversationError("topic_not_active", `topic "${topicId}" is not active`);
      }
      if (
        this.store.isConversationDeleting(conversationId)
        || this.store.isTopicDeleting(topicId)
        || this.store.isTopicResetting(topicId)
      ) {
        throw new ConversationError(
          this.store.isTopicResetting(topicId) ? "topic_resetting" : "conversation_deleting",
          "conversation is deleting",
        );
      }
      const snapshot = snapshotBotProfile(bot, timestamp);
      const committed = this.store.getLatestTopicAgentSwitch(topicId);
      if (committed) {
        snapshot.execution = {
          agent: committed.toTarget.agent,
          workspace: snapshot.execution.workspace,
          ...(committed.toTarget.instanceId && committed.toTarget.instanceId !== this.runtime.instanceId
            ? { executionInstanceId: committed.toTarget.instanceId }
            : {}),
          ...(committed.toTarget.model !== undefined ? { model: committed.toTarget.model } : {}),
          ...(committed.toTarget.effort !== undefined ? { effort: committed.toTarget.effort } : {}),
        };
      }
      assertPolicySelection([bot.id], memberPolicies);
      const effect = this.runtime.resolveMemberEffect(snapshot.execution.agent, memberPolicies?.[0]?.filesystem);
      if(effect.effect === "read-only" && input.agentMentions?.length)throw new ConversationError("mentions_unavailable","restricted Direct execution cannot use Agent Messaging");
      await this.beforeAcceptPersist?.();
      if (input.channelAbortSignal?.aborted) throw new ConversationError("external_request_aborted", "channel request stopped before acceptance");
      const humanIngress = parseHumanIngress(input.humanIngress);
      this.assertAccepting();
      input.beforeCommit?.();
      const mentions = input.agentMentions?.length ? this.mentionResolver?.(bot.id, input.agentMentions) : undefined;
      if (input.agentMentions?.length && !mentions) throw new ConversationError("mentions_unavailable", "Direct mention resolution is unavailable");
      const created = this.store.acceptRequest({
        shape: "single",
        ...(input.peerInput ? { inputMetadata: input.peerInput } : mentions ? { inputMetadata: { version: 1, mentions } } : {}),
        ...(input.externalRequest ? { externalRequest: input.externalRequest } : {}),
        conversationId,
        topicId,
        requestId: input.requestId,
        botId: bot.id,
        content: input.content,
        ...(input.media?.length ? { media: input.media } : {}),
        profileSnapshot: snapshot,
        primaryMember: {...effect,...(input.peerInput?.peer ? {provenance:"handoff" as const} : {})},
        now: timestamp,
        ...(humanIngress
          ? { authorityEpoch: this.dispatcher.authorityEpoch, humanIngress }
          : {}),
      });
      return created;
    });
    // The store may reuse an acceptance committed during the final await,
    // including its SQLite unique-key fallback. Validate before acknowledgement.
    // Policies first: a competing durable accept with a different ceiling
    // must surface effect_policy_conflict, not payload mismatch.
    assertAcceptedPolicies(accepted, memberPolicies);
    assertDirectReplay(accepted.message, input.content, input.agentMentions, input.media);
    if (!accepted.reused) {
      this.emitAcceptProjection(accepted);
    }
    this.kickInBackground();
    return accepted;
  }
  /**
   * PR7 explicit Group accept. Structured target only: `members` selects
   *  unique Bot IDs (duplicates and cross-variant key mixes are rejected
   *  with invalid-target; caller order is preserved) or `everyone` expands
   *  to current eligible members. An absent target is the implicit lead,
   *  re-derived from the live record inside the held gates (retrying when the
   *  live lead is uncovered). Linearized against membership edits with the same
   *  probe → acquire → re-verify → retry-with-widen pattern as updateGroup:
   *  targeted mode holds selected Bot gates; everyone mode retries when the
   *  live set widens beyond held gates. Per-member snapshots use
   *  snapshotGroupMemberProfile (Topic workspace wins); disabled/missing
   *  members fail closed at accept, and dispatch re-checks authoritatively.
   *
   *  PR8 `automatic` mode: accepted with ZERO members — no human selected
   *  anyone, so the durable Run carries no MemberTurn and the Router decides
   *  the first batch. Automatic mode is available only when a Router whose
   *  capability restriction is PROVABLE before execution is configured;
   *  otherwise accept fails closed with `automatic_unsupported` (never a
   *  partially-routed Run).
   */
  async acceptGroupPrompt(input: {
    media?: PromptAttachmentRef[];
    memberPolicies?: ConversationMemberPolicy[];
    channelAbortSignal?: AbortSignal;
    externalRequest?: AcceptRequestInput["externalRequest"];
    /** Internal channel name assertion, never a public prompt field. */
    externalAddress?: { botId: string; name: string };
    conversationId: string;
    topicId: string;
    requestId: string;
    text: string;
    target?: { botId: string } | { mode: "members"; botIds: string[] } | { mode: "everyone" } | { mode: "automatic" } | { mode: "roundtable"; botIds: string[]; rounds?: number };
    humanIngress?: HumanIngressContext;
  }): Promise<AcceptRequestResult> {
    this.assertAccepting();
    if (input.media !== undefined && !validPromptAttachments(input.media)) throw new ConversationError("invalid-media", "invalid prompt attachments");
    const memberPolicies = input.memberPolicies === undefined ? undefined : parseMemberPolicies(input.memberPolicies);
    // Durable replay precedes mutable Router/configuration and live-state gates.
    const alreadyAccepted = this.store.getAcceptedRequest(input.conversationId, input.topicId, input.requestId);
    if (alreadyAccepted) {
      if (input.externalRequest) throw new ConversationError("external_request_conflict", "external request id exists without its platform receipt");
      assertAcceptedPolicies(alreadyAccepted, memberPolicies);
      if (alreadyAccepted.run.mode !== "automatic") assertPromptReplay(alreadyAccepted.message, input.text, input.media);
      return alreadyAccepted;
    }
    if (this.store.hasRetiredPrompt(input.conversationId, input.topicId, input.requestId)) {
      throw new ConversationError("request_retired", "request was retired with its topic context");
    }
    const conversation = this.requireConversation(input.conversationId);
    if (conversation.kind !== "group") {
      throw new ConversationError("conversation_not_group", `conversation "${input.conversationId}" is not a Group`);
    }
    const parsed = this.parseGroupTarget(input.target);
    if (memberPolicies && parsed.kind === "automatic") throw new ConversationError("invalid-effect-policy", "effect policy requires explicit members");
    // PR8 capability gate, BEFORE any durable write: automatic mode requires
    // a Router that can prove its capability restriction up front. An
    // unprovable configuration is unsupported, never "accepted and hoped".
    if (parsed.kind === "automatic" && !this.routerAvailable()) {
      throw new ConversationError(
        "automatic_unsupported",
        "automatic Group routing requires a capability-restricted Router, which is not configured",
      );
    }
    for (;;) {
      const probeIds = this.groupMemberCandidates(input.conversationId, parsed);
      const gateSet = new Set(probeIds);
      await this.beforeGroupAcceptGatesAcquired?.();
      const accepted = await this.bots.runLifecycleAll([...gateSet], async () => {
        const live = this.requireConversation(input.conversationId);
        if (live.kind !== "group") {
          throw new ConversationError("conversation_not_group", `conversation "${input.conversationId}" is not a Group`);
        }
        const topic = this.requireGroupTopic(input.conversationId, input.topicId);
        if (topic.status !== "active") {
          throw new ConversationError("topic_not_active", `topic "${input.topicId}" is not active`);
        }
        if (
          this.store.isConversationDeleting(input.conversationId)
          || this.store.isTopicDeleting(input.topicId)
          || this.store.isTopicResetting(input.topicId)
        ) {
          throw new ConversationError(
            this.store.isTopicResetting(input.topicId) ? "topic_resetting" : "conversation_deleting",
            "conversation is deleting",
          );
        }
        // A plain prompt resolves through the Group's default send setting,
        // read from the same in-gate record so a concurrent updateGroup (which
        // holds every member gate) cannot commit a torn mode. An addressed
        // channel prompt keeps the pre-setting semantics — the Lead — so an
        // external @Bot message never turns into an automatic Run.
        const chosen = parsed.kind === "default"
          ? this.resolveDefaultGroupTarget(live, input.externalAddress !== undefined, memberPolicies !== undefined)
          : parsed;
        // Automatic admission snapshots only a carrier, never a MemberTurn.
        // Re-derive it under the probed gate and retry if its identity changed.
        // The implicit Lead re-derives the same way: it is read from the
        // in-gate live record, never the pre-gate probe, and a live lead the
        // held gates do not cover returns null so the existing retry loop
        // widens the gates — the same probe → acquire → re-verify loop as
        // everyone. A live record with no lead throws target_required instead
        // of executing a stale lead.
        const selected = chosen.kind === "automatic"
          ? this.groupEligibleMembers(live).slice(0, 1)
          : this.resolveGroupMembers(
            live,
            chosen.kind === "lead"
              ? { kind: "members" as const, botIds: [this.groupLeadBotId(live)] }
              : chosen,
          );
        if (chosen.kind === "automatic" && selected.length === 0) {
          throw new ConversationError("empty_target", "Group has no eligible member for automatic routing");
        }
        // Widen detection: `selected` is re-derived from live membership
        // inside the held gates. Targeted mode holds exactly its selection,
        // so this is trivially covered; everyone mode retries when live
        // membership widened beyond the probed gate set. Shrink races need
        // no retry: a remover holds every removed Bot's gate (old ∪ new),
        // so it cannot commit between this re-read and the durable write
        // below — accept either sees the member (remover then fails
        // group_member_has_work) or misses it (accept rejects not-member).
        const uncovered = selected.filter((botId) => !gateSet.has(botId));
        if (uncovered.length > 0) {
          return null;
        }
        const explicitSingleMember = (chosen.kind === "members" || chosen.kind === "lead") && selected.length === 1;
        const slashIdentities = (explicitSingleMember ? selected : this.groupEligibleMembers(live)).map((botId) => ({
          conversationId: input.conversationId,
          topicId: input.topicId,
          botId,
        }));
        if (refusesMultiMemberSlash(input.text, explicitSingleMember, slashIdentities)) {
          throw new ConversationError(
            "slash_requires_single_member",
            "an adapter slash command runs for one selected member",
          );
        }
        const existing = this.store.getAcceptedRequest(input.conversationId, input.topicId, input.requestId);
        if (existing) {
          if (input.externalRequest) throw new ConversationError("external_request_conflict", "external request id exists without its platform receipt");
          assertAcceptedPolicies(existing, memberPolicies);
          assertPromptReplay(existing.message, input.text, input.media);
          return existing;
        }
        const timestamp = this.now().toISOString();
        // The Group mode is the authority; a stale Topic target is inert.
        const mode = groupWorkspaceMode(live);
        const target = mode === "shared" ? topic.executionTarget : undefined;
        if (mode === "shared" && !target) {
          throw new ConversationError("execution_target_missing", `topic "${input.topicId}" has no execution target`);
        }
        const worktreeBase = target?.isolation === "worktree-per-member"
          ? await (this.worktrees?.preflight(target.workspace) ?? Promise.reject(new ConversationError("worktree_unprovisioned", "worktree manager unavailable"))) : undefined;
        const snapshots = selected.map((botId) => {
          const bot = this.bots.getBot(botId);
          if (!bot.enabled) {
            throw new BotError("bot_disabled", `bot "${botId}" is disabled`);
          }
          this.bots.assertAcceptsWork(botId);
          return snapshotGroupMemberProfile(bot, target, timestamp);
        });
        assertPolicySelection(selected, memberPolicies);
        const effects = snapshots.map((snapshot, index) => this.runtime.resolveMemberEffect(snapshot.execution.agent,
          memberPolicies?.find((p) => p.botId === selected[index])?.filesystem));
        await this.beforeAcceptPersist?.();
        if (input.channelAbortSignal?.aborted) throw new ConversationError("external_request_aborted", "channel request stopped before acceptance");
        const humanIngress = parseHumanIngress(input.humanIngress);
        // Target gates pin membership and selected profiles, but sibling names
        // can change independently. Check the all-member predicate after the
        // final await; no yield may separate it from synchronous SQLite accept.
        if (input.externalAddress) {
          const address = input.externalAddress;
          const matches = live.botIds.filter((botId) => this.bots.getBot(botId).name === address.name);
          if (matches.length !== 1 || matches[0] !== address.botId || selected.length !== 1 || selected[0] !== address.botId) {
            throw new ConversationError("external_target_changed", "addressed Group member changed before acceptance");
          }
        }
        // Automatic Runs are accepted with the FIRST eligible member as the
        // durable snapshot carrier (the Run's own execution identity) but with
        // NO MemberTurn: no human selected anyone, so nothing may execute
        // until the Router decides. `members: []` means the durable Run owns
        // zero members and `mode: "automatic"` carries the 24-turn budget
        // default. Routing begins only after this transaction commits.
        if (chosen.kind === "automatic") {
          this.assertAccepting();
          return this.store.acceptRequest({
            ...(worktreeBase ? { worktreeBase } : {}),
            ...(input.externalRequest ? { externalRequest: input.externalRequest } : {}),
            conversationId: input.conversationId,
            topicId: input.topicId,
            requestId: input.requestId,
            botId: selected[0]!,
            content: input.text,
            ...(input.media?.length ? { media: input.media } : {}),
            profileSnapshot: snapshots[0]!,
            mode: "automatic",
            members: [],
            now: timestamp,
            ...(humanIngress
              ? { authorityEpoch: this.dispatcher.authorityEpoch, humanIngress }
              : {}),
          });
        }
        if (chosen.kind === "roundtable") {
          // One user prompt, one Run, every planned turn pre-generated in this
          // transaction. There is no later accept and no in-memory cursor: the
          // claim floor reads the durable rows.
          const plan = planRoundtable({
            botIds: selected,
            rounds: chosen.rounds,
            ...(live.leadBotId ? { leadBotId: live.leadBotId } : {}),
          });
          const effectByBot = new Map(selected.map((botId, index) => [botId, effects[index]]));
          const planned = plan.turns.map((turn) => {
            const index = selected.indexOf(turn.botId);
            return {
              botId: turn.botId,
              profileSnapshot: snapshots[index]!,
              ...effectByBot.get(turn.botId),
              roundIndex: turn.roundIndex,
              speakerIndex: turn.speakerIndex,
            };
          });
          const [primary, ...rest] = planned;
          if (!primary) {
            throw new ConversationError("empty_target", "a roundtable selects no speakers");
          }
          this.assertAccepting();
          return this.store.acceptRequest({
            ...(worktreeBase ? { worktreeBase } : {}),
            ...(input.externalRequest ? { externalRequest: input.externalRequest } : {}),
            conversationId: input.conversationId,
            topicId: input.topicId,
            requestId: input.requestId,
            botId: primary.botId,
            content: input.text,
            ...(input.media?.length ? { media: input.media } : {}),
            profileSnapshot: primary.profileSnapshot,
            primaryMember: {
              ...(primary.effect ? { effect: primary.effect } : {}),
              ...(primary.effectProvenance ? { effectProvenance: primary.effectProvenance } : {}),
              roundIndex: primary.roundIndex,
              speakerIndex: primary.speakerIndex,
            },
            members: rest,
            shape: "roundtable",
            rounds: plan.rounds,
            leadBotId: plan.leadBotId,
            maxMemberTurns: plan.turns.length,
            now: timestamp,
            ...(humanIngress
              ? { authorityEpoch: this.dispatcher.authorityEpoch, humanIngress }
              : {}),
          });
        }
        const [firstId, ...restIds] = selected;
        const [firstSnapshot, ...restSnapshots] = snapshots;
        if (!firstId || !firstSnapshot) {
          throw new ConversationError("empty_target", "explicit Group target selects no members");
        }
        // Effect is always `unknown` here: no read-only capability is
        // enforceably proven in PR7, so the scheduler must serialize under
        // shared-single-writer. Persisted explicitly (not omitted) so a later
        // caller that CAN prove read-only has a visible seam to extend.
        this.assertAccepting();
        const created = this.store.acceptRequest({
          shape: "fanout",
          ...(worktreeBase ? { worktreeBase } : {}),
          ...(input.externalRequest ? { externalRequest: input.externalRequest } : {}),
          conversationId: input.conversationId,
          topicId: input.topicId,
          requestId: input.requestId,
          botId: firstId,
          content: input.text,
          ...(input.media?.length ? { media: input.media } : {}),
          profileSnapshot: firstSnapshot,
          primaryMember: effects[0],
          // Headroom is a guardrail, never automatic continuation. Explicit
          // Runs still settle their accepted members when no handoff occurs.
          maxMemberTurns: Math.max(selected.length, MAX_AUTOMATIC_MEMBER_TURNS),
          ...(restIds.length > 0
            ? {
              members: restIds.map((botId, index) => ({
                botId,
                profileSnapshot: restSnapshots[index]!,
                ...effects[index + 1],
              })),
            }
            : {}),
          now: timestamp,
          ...(humanIngress
            ? { authorityEpoch: this.dispatcher.authorityEpoch, humanIngress }
            : {}),
        });
        return created;
      });
      if (accepted !== null) {
        assertAcceptedPolicies(accepted, memberPolicies);
        assertPromptReplay(accepted.message, input.text, input.media);
        if (!accepted.reused) {
          this.emitAcceptProjection(accepted);
        }
        this.kickInBackground();
        // PR8: an automatic Run's first dispatch decision is the Router's.
        // Routed AFTER the accept transaction commits and after the accept
        // projection, so a Router failure surfaces as a Run-level failure the
        // client can see — never as a half-accepted request. `reused` replays
        // do not re-route: the durable Run already carries its outcome.
        if (accepted.run.mode === "automatic" && !accepted.reused) {
          this.trackRouting(accepted.run.id, /* kick */ true);
        }
        return accepted;
      }
    }
  }


  async acceptConversationPrompt(input: {
    agentMentions?: AgentMention[];
    media?: PromptAttachmentRef[];
    memberPolicies?: ConversationMemberPolicy[];
    channelAbortSignal?: AbortSignal;
    externalRequest?: AcceptRequestInput["externalRequest"];
    externalAddress?: { botId: string; name: string };
    conversationId: string;
    topicId: string;
    requestId: string;
    text: string;
    targetBotId?: string;
    target?: { botId: string } | { mode: "members"; botIds: string[] } | { mode: "everyone" } | { mode: "automatic" } | { mode: "roundtable"; botIds: string[]; rounds?: number };
    humanIngress?: HumanIngressContext;
  }): Promise<AcceptRequestResult> {
    this.assertOpen();
    const conversation = this.requireConversation(input.conversationId);
    if (conversation.kind === "group") {
      if (input.agentMentions?.length) throw new ConversationError("invalid-agent-mentions", "Direct references cannot grant Group messaging capabilities");
      return this.acceptGroupPrompt({
        ...(input.memberPolicies ? { memberPolicies: input.memberPolicies } : {}),
        ...(input.channelAbortSignal ? { channelAbortSignal: input.channelAbortSignal } : {}),
        ...(input.externalRequest ? { externalRequest: input.externalRequest } : {}),
        ...(input.externalAddress ? { externalAddress: input.externalAddress } : {}),
        conversationId: input.conversationId,
        topicId: input.topicId,
        requestId: input.requestId,
        text: input.text,
        ...(input.media !== undefined ? { media: input.media } : {}),
        ...(input.target ? { target: input.target } : {}),
        ...(input.humanIngress ? { humanIngress: input.humanIngress } : {}),
      });
    }
    const botId = this.resolveDirectBotId(input.conversationId);
    if (input.target !== undefined && !("botId" in input.target)) {
      throw new ConversationError(
        "conversation_target_mismatch",
        "Direct conversation accepts only a Bot-id target",
      );
    }
    // A Direct Conversation routes to exactly one Bot. Group-shaped structured
    // targets must be rejected rather than silently dropped: accepting
    // `{mode:"members"}` and then executing the owning Bot would run the
    // opposite of what the caller asked for, and `automatic` would quietly
    // become an explicit Direct Run.
    const legacyTarget = input.target && "botId" in input.target ? input.target.botId : input.targetBotId;
    if (legacyTarget && legacyTarget !== botId) {
      throw new ConversationError(
        "conversation_target_mismatch",
        "Direct conversation target must match the owning Bot",
      );
    }
    return this.acceptDirectPrompt({
      ...(input.memberPolicies ? { memberPolicies: input.memberPolicies } : {}),
      ...(input.channelAbortSignal ? { channelAbortSignal: input.channelAbortSignal } : {}),
      ...(input.externalRequest ? { externalRequest: input.externalRequest } : {}),
      botId,
      ...(input.agentMentions !== undefined ? { agentMentions: input.agentMentions } : {}),
      requestId: input.requestId,
      content: input.text,
      ...(input.media !== undefined ? { media: input.media } : {}),
      conversationId: input.conversationId,
      topicId: input.topicId,
      ...(input.humanIngress ? { humanIngress: input.humanIngress } : {}),
    });
  }

  getConversation(conversationId: string): ConversationRecord {
    this.assertOpen();
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind !== "bot") {
      throw new ConversationError(
        "conversation_not_direct",
        `conversation "${conversationId}" is not a Direct Bot conversation`,
      );
    }
    return this.presentDirect(conversation);
  }

  listConversations(filter?: { botId?: string }): ConversationRecord[] {
    this.assertOpen();
    // Direct-only by design: Group Conversations are invisible to the PR5
    // direct list (and its Web consumer). PR7 adds a separate group listing;
    // never merge kinds here — a group row would break the direct presenter
    // below, which assumes exactly one Bot.
    const byId = new Map<string, ConversationRecord>();
    for (const conversation of Object.values(this.state.conversations)) {
      if (conversation.kind !== "bot") {
        continue;
      }
      if (filter?.botId && !conversation.botIds.includes(filter.botId)) {
        continue;
      }
      byId.set(conversation.id, conversation);
    }
    for (const bot of this.bots.listBots()) {
      if (filter?.botId && bot.id !== filter.botId) {
        continue;
      }
      const planned = this.planDirect(bot);
      if (!byId.has(planned.conversation.id)) {
        byId.set(planned.conversation.id, planned.conversation);
      }
    }
    return [...byId.values()]
      .map((conversation) => this.presentDirect(conversation))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** PR7 separate Group listing surface. Direct-only list above is untouched. */
  listGroups(): ConversationRecord[] {
    this.assertOpen();
    return this.bots.listGroups();
  }

  listTopics(conversationId: string): ConversationTopic[] {
    this.assertOpen();
    const conversation = this.requireConversation(conversationId);
    const topics = Object.values(this.state.conversation_topics)
      .filter((topic) => topic.conversationId === conversationId && !topic.peerScope)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((topic) => this.withDurableGeneration(this.presentDefaultTopic(topic, conversation)));
    if (topics.length > 0) {
      return topics;
    }
    // Group Conversations have no synthetic default Topic: an empty group
    // lists zero topics until createGroupTopic persists one. Only direct
    // Conversations synthesize their deterministic default.
    if (conversation.kind !== "bot") {
      return [];
    }
    const botId = this.resolveDirectBotId(conversationId);
    const bot = this.bots.getBot(botId);
    return [this.withDurableGeneration(this.planDirect(bot).topic)];
  }

  defaultTopicId(conversationId: string): string | undefined {
    const conversation = this.requireConversation(conversationId);
    const botId = conversation.botIds[0];
    if (conversation.kind !== "bot" || !botId) {
      return undefined;
    }
    return createDirectTopicId(botId);
  }

  getRun(runId: string): { run: ConversationRun; memberTurns: MemberTurnRecord[] } {
    this.assertOpen();
    const run = this.store.getRun(runId);
    if (!run) {
      throw new ConversationError("run_not_found", `run "${runId}" does not exist`);
    }
    return { run, memberTurns: this.store.listMemberTurns(runId) };
  }

  listHistory(query: ListMessagesQuery): ConversationHistoryPage {
    this.assertOpen();
    this.requireConversation(query.conversationId);
    const topic = this.listTopics(query.conversationId).find((item) => item.id === query.topicId);
    if (!topic) {
      throw new BotError("topic_not_found", `topic "${query.topicId}" does not belong to this conversation`);
    }
    const messages = this.store.listMessages(query);
    const oldestSeq = messages[0]?.seq;
    const newestSeq = messages[messages.length - 1]?.seq;
    const hasMoreBefore = oldestSeq !== undefined
      && this.store.listMessages({
        conversationId: query.conversationId,
        topicId: query.topicId,
        beforeSeq: oldestSeq,
        limit: 1,
      }).length > 0;
    const hasMoreAfter = newestSeq !== undefined
      && this.store.listMessages({
        conversationId: query.conversationId,
        topicId: query.topicId,
        afterSeq: newestSeq,
        limit: 1,
      }).length > 0;
    return {
      messages,
      hasMoreBefore,
      hasMoreAfter,
      ...(oldestSeq !== undefined ? { oldestSeq } : {}),
      ...(newestSeq !== undefined ? { newestSeq } : {}),
    };
  }

  /**
   * The single Conversation read model (design §9.3): one message page, one
   * batched Run read and one batched MemberTurn read, projected by the pure
   * `projectConversationTimeline`. Non-terminal Runs are always carried, so a
   * page window can never hide live work; `conversation.history` stays exactly
   * as it was for old clients.
   */
  listTimeline(
    query: ListMessagesQuery,
    options?: { liveTurnsByMember?: ConversationLiveTurnsByMember },
  ): ConversationTimeline {
    this.assertOpen();
    this.requireConversation(query.conversationId);
    const topic = this.listTopics(query.conversationId).find((item) => item.id === query.topicId);
    if (!topic) {
      throw new BotError("topic_not_found", `topic "${query.topicId}" does not belong to this conversation`);
    }
    const messages = this.store.listMessages(query);
    const oldestSeq = messages[0]?.seq;
    const newestSeq = messages[messages.length - 1]?.seq;
    const hasMoreBefore = oldestSeq !== undefined
      && this.store.listMessages({
        conversationId: query.conversationId,
        topicId: query.topicId,
        beforeSeq: oldestSeq,
        limit: 1,
      }).length > 0;
    const hasMoreAfter = newestSeq !== undefined
      && this.store.listMessages({
        conversationId: query.conversationId,
        topicId: query.topicId,
        afterSeq: newestSeq,
        limit: 1,
      }).length > 0;

    const pageRunIds = [...new Set(messages.flatMap((message) => message.runId === undefined ? [] : [message.runId]))];
    const runs = this.store.listTimelineRuns({
      conversationId: query.conversationId,
      topicId: query.topicId,
      runIds: pageRunIds,
    });
    const memberTurns = this.store.listMemberTurnsForRuns(runs.map((run) => run.id));

    // Anchors the page cannot answer itself: Run request messages and the
    // trigger messages of member turns outside the window.
    const pageIds = new Set(messages.map((message) => message.id));
    const messageSeqById: Record<string, number> = {};
    for (const message of messages) messageSeqById[message.id] = message.seq;
    const anchorIds = [...new Set([
      ...runs.map((run) => run.requestMessageId),
      ...memberTurns.flatMap((turn) => turn.triggerMessageIds),
    ])].filter((id) => !pageIds.has(id));
    for (const row of this.store.listMessageSeqs(anchorIds)) messageSeqById[row.id] = row.seq;

    return projectConversationTimeline({
      conversationId: query.conversationId,
      topicId: query.topicId,
      messages,
      runs,
      memberTurns,
      messageSeqById,
      hasMoreBefore,
      hasMoreAfter,
      ...(options?.liveTurnsByMember !== undefined
        ? { liveTurnsByMember: options.liveTurnsByMember }
        : {}),
    });
  }

  listTopicRuns(conversationId: string, topicId: string, options?: { limit?: number }): { runs: ConversationRun[]; activeRunId?: string; activeRun?: ConversationRun } {
    this.assertOpen();
    this.requireConversation(conversationId);
    const limit = options?.limit ?? 50;
    const all = this.store.listRuns(conversationId, topicId);
    // Exactly one Run executes per Topic: a running/waiting-human Run owns the
    // Topic and later accepts stay queued in durable seq order. Select from the
    // full durable set: paging bounds the `runs` transport payload, never the
    // active identity. The owner is always returned (even outside the page) so
    // refresh/reconnect recovery cannot lose the executing or next-up Run.
    // A paused Run still owns the Topic (design §7): the owner is reported so
    // reconnect/restart shows the held Run with its Resume affordance.
    const executing = all.find((run) => run.state === "running" || run.state === "waiting-human" || run.state === "paused");
    const nextQueued = all.find((run) => run.state === "queued");
    const active = executing ?? nextQueued;
    const runs = all.slice(-limit);
    return { runs, ...(active ? { activeRunId: active.id, activeRun: active } : {}) };
  }

  async createDirectTopic(botId: string, title: string, options?: TopicSchedulingOptions): Promise<ConversationTopic> {
    this.assertOpen();
    const limit = memberConcurrencyLimit(options?.maxConcurrentMemberTurns);
    const topic = await this.bots.runLifecycle(botId, async () => {
      const bot = this.bots.getBot(botId);
      this.bots.assertAcceptsWork(botId);
      const timestamp = this.now().toISOString();
      const planned = this.planDirect(bot);
      this.assertConversationNotDeleting(planned.conversation.id);
      return await this.stateMutex.run(async () => {
        this.assertConversationNotDeleting(planned.conversation.id);
        const created: ConversationTopic = {
          id: this.nextTopicId(),
          conversationId: planned.conversation.id,
          title: title.trim() || "Topic",
          ...(limit !== undefined ? { maxConcurrentMemberTurns: limit } : {}),
          status: "active",
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        const next = structuredClone(this.state);
        next.conversations[planned.conversation.id] = next.conversations[planned.conversation.id] ?? planned.conversation;
        next.conversation_topics[planned.topic.id] = next.conversation_topics[planned.topic.id] ?? planned.topic;
        next.conversation_topics[created.id] = created;
        await this.persist(next);
        return created;
      });
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic });
    return topic;
  }

  /** Legacy private peer Topics remain hidden from every public read path. */
  isPeerTopic(topicId:string): boolean {return topicId.startsWith("topic_peer_") || !!this.state.conversation_topics[topicId]?.peerScope;}

  /** Peer orchestration now executes in the Bot's public default Direct Topic. */
  async ensurePeerTopic(targetBotId: string, _source: ConversationPeerScope): Promise<ConversationTopic> {
    const plan = this.planDirect(this.bots.getBot(targetBotId));
    return this.stateMutex.run(async () => {
      this.assertAccepting();
      const existing = this.state.conversation_topics[plan.topic.id];
      if (existing) return existing;
      const next = structuredClone(this.state);
      next.conversations[plan.conversation.id] ??= plan.conversation;
      next.conversation_topics[plan.topic.id] ??= plan.topic;
      await this.persist(next);
      return next.conversation_topics[plan.topic.id]!;
    });
  }

  /** Register a Topic-scoped engine selection without interrupting the active turn. */
  async setTopicSwitchIntent(
    conversationId: string,
    topicId: string | undefined,
    target: SwitchTarget,
    reason?: string,
  ): Promise<PendingTopicSwitch> {
    this.assertOpen();
    const botId = this.resolveDirectBotId(conversationId);
    const resolvedTopicId = topicId ?? this.defaultTopicId(conversationId)!;
    return this.bots.runLifecycle(botId, async () => {
      this.assertOpen();
      const bot = this.bots.getBot(botId);
      if (!bot.enabled) throw new BotError("bot_disabled", `bot "${botId}" is disabled`);
      this.bots.assertAcceptsWork(botId);
      this.requireDirectSwitchTopic(conversationId, resolvedTopicId);
      if (!target || typeof target.agent !== "string" || !target.agent.trim()) {
        throw new ConversationError("invalid_switch_target", "a switch target requires an agent");
      }
      for (const [field, value] of [["instanceId", target.instanceId], ["model", target.model], ["effort", target.effort]] as const) {
        if (value !== undefined && (typeof value !== "string" || !value.trim())) {
          throw new ConversationError("invalid_switch_target", `switch ${field} must be a non-empty string`);
        }
      }
      if ((target.resetModel && target.model !== undefined) || (target.resetEffort && target.effort !== undefined)) {
        throw new ConversationError("invalid_switch_target", "a switch cannot both set and reset the same field");
      }
      const instanceId = target.instanceId?.trim();
      const normalized: SwitchTarget = {
        ...(instanceId ? { instanceId } : {}),
        agent: target.agent.trim(),
        ...(target.model !== undefined ? { model: target.model.trim() } : {}),
        ...(target.effort !== undefined ? { effort: target.effort.trim() } : {}),
        ...(target.resetModel ? { resetModel: true } : {}),
        ...(target.resetEffort ? { resetEffort: true } : {}),
      };
      if (normalized.instanceId && normalized.instanceId !== this.runtime.instanceId) await this.runtime.validateDirectSwitchTarget(normalized, bot.workspace);
      else this.bots.assertAgentRegistered(normalized.agent);
      const pending = this.store.setPendingTopicSwitch({
        conversationId,
        topicId: resolvedTopicId,
        target: normalized,
        requestedAt: this.now().toISOString(),
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      });
      emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
      const topic = this.listTopics(conversationId).find((item) => item.id === resolvedTopicId);
      if (topic) emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic });
      return pending;
    });
  }

  /** Cancel a not-yet-committed Topic switch intent. */
  async cancelTopicSwitchIntent(
    conversationId: string,
    topicId?: string,
    expectedRevision?: number,
  ): Promise<{ cancelled: boolean; pending?: PendingTopicSwitch }> {
    this.assertOpen();
    const botId = this.resolveDirectBotId(conversationId);
    const resolvedTopicId = topicId ?? this.defaultTopicId(conversationId)!;
    return this.bots.runLifecycle(botId, async () => {
      this.assertOpen();
      this.bots.assertAcceptsWork(botId);
      this.requireDirectSwitchTopic(conversationId, resolvedTopicId);
      const pending = this.store.getPendingTopicSwitch(resolvedTopicId);
      if (!pending || (expectedRevision !== undefined && pending.revision !== expectedRevision)) {
        return { cancelled: false, ...(pending ? { pending } : {}) };
      }
      this.store.clearPendingTopicSwitchCas(resolvedTopicId, pending.revision);
      emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
      const topic = this.listTopics(conversationId).find((item) => item.id === resolvedTopicId);
      if (topic) emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic });
      return { cancelled: true };
    });
  }

  private requireDirectSwitchTopic(conversationId: string, topicId: string): ConversationTopic {
    const topic = this.directTopicOrPlanned(this.resolveDirectBotId(conversationId), conversationId, topicId);
    if (topic.peerScope) throw new ConversationError("topic_not_found", "private peer Topic is not a public switch target");
    if (topic.status !== "active") throw new ConversationError("topic_not_active", `topic "${topicId}" is not active`);
    if (this.store.isConversationDeleting(conversationId) || this.store.isTopicDeleting(topicId) || this.store.isTopicResetting(topicId)) {
      throw new ConversationError(
        this.store.isTopicResetting(topicId) ? "topic_resetting" : "conversation_deleting",
        "conversation is deleting",
      );
    }
    return topic;
  }

  async createTopic(conversationId: string, title: string, options?: TopicSchedulingOptions): Promise<ConversationTopic> {
    return this.createDirectTopic(this.resolveDirectBotId(conversationId), title, options);
  }
  /**
   * PR6 Group Topic lifecycle. A `shared` Group Topic carries an explicit
   * ExecutionTarget: the workspace must be registered, the isolation policy
   * is validated against the known enum, worktree mode requires the durable
   * manager, and arbitrary Topic cwd stays unsupported. A `per-member` Group
   * has no group work target, so its Topics carry no ExecutionTarget at all
   * and a supplied one is refused rather than silently dropped. Direct
   * Conversations keep resolving execution from the owning Bot profile and
   * never take this path.
   */
  async createGroupTopic(
    conversationId: string,
    title: string,
    target?: { workspace: string; cwd?: string; isolation: WorkspaceIsolationPolicy },
    options?: TopicSchedulingOptions,
  ): Promise<ConversationTopic> {
    this.assertOpen();
    const limit = memberConcurrencyLimit(options?.maxConcurrentMemberTurns);
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind !== "group") {
      throw new ConversationError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
    }
    this.assertConversationNotDeleting(conversationId);
    let executionTarget: ExecutionTarget | undefined;
    if (groupWorkspaceMode(conversation) === "shared") {
      if (!target) {
        throw new ConversationError("execution_target_missing", "a shared Group Topic requires an execution target");
      }
      executionTarget = this.requireExecutionTarget(target);
    } else if (target !== undefined) {
      throw new ConversationError(
        "execution_target_unexpected",
        "a per-member Group has no group workspace; its Topics take none",
      );
    }
    const timestamp = this.now().toISOString();
    const created = await this.stateMutex.run(async () => {
      this.assertConversationNotDeleting(conversationId);
      const live = this.state.conversations[conversationId];
      if (!live || live.kind !== "group") {
        throw new ConversationError("conversation_not_found", `conversation "${conversationId}" does not exist`);
      }
      const topic: ConversationTopic = {
        id: this.nextTopicId(),
        conversationId,
        title: title.trim() || "Topic",
        status: "active",
        ...(executionTarget ? { executionTarget } : {}),
        ...(limit !== undefined ? { maxConcurrentMemberTurns: limit } : {}),
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      const next = structuredClone(this.state);
      next.conversation_topics[topic.id] = topic;
      await this.persist(next);
      return topic;
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: created });
    return created;
  }
  /**
   * Fork a Group Topic from a settled Run (or the latest settled Run): copy
   * the source Topic's public history at or before that Run into a new
   * Topic. The new Topic owns its rows outright; later traffic on either
   * side never crosses. Pure-snapshot boundaries (a forked source with no
   * unsettled Runs and no settled Runs yet) copy up to the current max seq.
   */
  async forkGroupTopic(input: {
    conversationId: string;
    sourceTopicId: string;
    targetTopicId: string;
    requestId: string;
    sourcePoint?: ThreadForkSourcePoint;
    title?: string;
  }): Promise<ConversationTopic> {
    this.assertOpen();
    this.assertForkTargetTopicIdShape(input.sourceTopicId, input.targetTopicId);
    if (!input.requestId) {
      throw new ConversationError("invalid-payload", "a fork request requires a requestId");
    }
    const pendingTarget = this.state.conversation_topics[input.targetTopicId];
    if (pendingTarget && pendingTarget.forkedFrom?.requestId !== input.requestId) {
      throw new ConversationError("topic_exists", `topic "${input.targetTopicId}" already exists`);
    }
    const source = this.requireGroupTopic(input.conversationId, input.sourceTopicId);
    if (source.status !== "active" && source.status !== "archived") {
      throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this Group`);
    }
    if (source.peerScope) {
      throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this Group`);
    }
    this.assertConversationNotDeleting(input.conversationId);
    this.assertForkSourceNotTearingDown(input.conversationId, input.sourceTopicId);
    const point: ThreadForkSourcePoint = input.sourcePoint ?? { type: "latest_stable" };
    if (point.type !== "latest_stable" && point.type !== "run" && point.type !== "message") {
      throw new ConversationError("invalid-payload", "fork sourcePoint must be latest_stable, a run, or a message");
    }
    const forked = await this.stateMutex.run(async () => {
      const live = this.state.conversations[input.conversationId];
      if (!live || live.kind !== "group") {
        throw new ConversationError("conversation_not_found", `conversation "${input.conversationId}" does not exist`);
      }
      this.assertForkTargetTopicIdShape(input.sourceTopicId, input.targetTopicId);
      const liveSource = this.state.conversation_topics[input.sourceTopicId];
      if (!liveSource || liveSource.conversationId !== input.conversationId) {
        throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this Group`);
      }
      if (liveSource.status !== "active" && liveSource.status !== "archived") {
        throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this Group`);
      }
      if (liveSource.peerScope) {
        throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this Group`);
      }
      this.assertConversationNotDeleting(input.conversationId);
      this.assertForkSourceNotTearingDown(input.conversationId, input.sourceTopicId);
      const existingTarget = this.state.conversation_topics[input.targetTopicId];
      if (existingTarget) {
        if (existingTarget.forkedFrom?.requestId !== input.requestId) {
          throw new ConversationError("topic_exists", `topic "${input.targetTopicId}" already exists`);
        }
        // A replay is only the same fork when the target still holds every
        // copied row. A damaged target (partial loss, or a cleared fork) must
        // not be handed back as the finished result: the caller would show a
        // banner over missing history and believe the fork succeeded.
        const copiedRows = this.store.topicForkMessageCount(input.targetTopicId);
        if (copiedRows !== existingTarget.forkedFrom.copiedMessages) {
          throw new ConversationError(
            "topic_fork_history_missing",
            `fork target "${input.targetTopicId}" holds ${copiedRows} of ${existingTarget.forkedFrom.copiedMessages} copied messages; delete the damaged target and retry with a fresh id`,
          );
        }
        if (existingTarget.status === "deleting" || this.store.isTopicDeleting(input.targetTopicId)) {
          throw new ConversationError("topic_deleting", `topic "${input.targetTopicId}" is deleting`);
        }
        return existingTarget;
      }
      if (this.store.topicForkMessageCount(input.targetTopicId) > 0) {
        throw new ConversationError(
          "topic_fork_history_missing",
          `fork target "${input.targetTopicId}" holds a committed copy with no Topic record; retry with a fresh target id`,
        );
      }
      const boundary = this.resolveForkPoint(input.conversationId, liveSource, point);
      const copied = this.store.copyTopicForkMessages({
        conversationId: input.conversationId,
        ...(boundary.boundaryRunId !== undefined ? { boundaryRunId: boundary.boundaryRunId } : {}),
        sourceTopicId: input.sourceTopicId,
        targetTopicId: input.targetTopicId,
        throughSeq: boundary.throughSeq,
        limit: MAX_FORK_MESSAGES,
      });
      if (copied.copiedMessages === 0) {
        throw new ConversationError("topic_fork_empty", `topic "${input.sourceTopicId}" has no messages to fork`);
      }
      const timestamp = this.now().toISOString();
      const topic: ConversationTopic = {
        id: input.targetTopicId,
        conversationId: input.conversationId,
        title: input.title?.trim() ? input.title.trim() : `${liveSource.title} fork`,
        status: "active",
        ...(liveSource.executionTarget ? { executionTarget: { ...liveSource.executionTarget } } : {}),
        ...(liveSource.maxConcurrentMemberTurns !== undefined
          ? { maxConcurrentMemberTurns: liveSource.maxConcurrentMemberTurns }
          : {}),
        forkedFrom: {
          requestId: input.requestId,
          sourceConversationId: input.conversationId,
          sourceTopicId: input.sourceTopicId,
          sourceTitle: liveSource.title,
          ...(boundary.boundaryRunId !== undefined ? { sourceRunId: boundary.boundaryRunId } : {}),
          ...(boundary.boundaryMessageId !== undefined ? { sourceMessageId: boundary.boundaryMessageId } : {}),
          throughSeq: boundary.throughSeq,
          rootTopicId: liveSource.forkedFrom?.rootTopicId ?? input.sourceTopicId,
          copiedMessages: copied.copiedMessages,
          omittedMessages: copied.omittedMessages,
          createdAt: timestamp,
        },
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      const next = structuredClone(this.state);
      next.conversation_topics[topic.id] = topic;
      await this.persist(next);
      return topic;
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: forked });
    return forked;
  }

  /**
   * Fork a Direct Bot Topic as a one-time prompt handoff (design §4).
   *
   * A Direct turn rebuilds nothing from message rows — history reaches the
   * model through the persisted Agent session — so copying rows into the
   * target would be invisible to the provider. Instead the source history is
   * rendered once into `topic_fork_handoffs` and injected into the target's
   * first effective prompt.
   *
   * Replay resolves BEFORE the source read. Otherwise a retry after the source
   * Topic was deleted would answer `topic_not_found` for a fork that already
   * exists, and the client could only start over with fresh ids.
   */
  async forkDirectTopic(input: {
    conversationId: string;
    sourceTopicId: string;
    targetTopicId: string;
    requestId: string;
    sourcePoint?: ThreadForkSourcePoint;
    title?: string;
  }): Promise<ConversationTopic> {
    this.assertOpen();
    const botId = this.resolveDirectBotId(input.conversationId);
    this.assertForkTargetTopicIdShape(input.sourceTopicId, input.targetTopicId);
    // The Direct default Topic is synthesized from the Bot: a fork into it
    // would overwrite the Bot's own conversation and inject a stranger's
    // history into it.
    if (input.targetTopicId === createDirectTopicId(botId)) {
      throw new ConversationError("topic_exists", `topic "${input.targetTopicId}" already exists`);
    }
    if (!input.requestId) {
      throw new ConversationError("invalid-payload", "a fork request requires a requestId");
    }
    const point = input.sourcePoint ?? { type: "latest_stable" as const };
    if (point.type !== "latest_stable" && point.type !== "run" && point.type !== "message") {
      throw new ConversationError("invalid-payload", "fork sourcePoint must be latest_stable, a run, or a message");
    }
    this.assertConversationNotDeleting(input.conversationId);
    const replay = this.resolveDirectForkReplay(input);
    if (replay) return replay;

    const forked = await this.bots.runLifecycle(botId, async () => {
      this.assertConversationNotDeleting(input.conversationId);
      return await this.stateMutex.run(async () => {
        this.assertConversationNotDeleting(input.conversationId);
        // Re-resolved inside the lock: a concurrent first call may have
        // committed this exact target while this one waited for the mutex.
        const settled = this.resolveDirectForkReplay(input);
        if (settled) return settled;
        const liveSource = this.state.conversation_topics[input.sourceTopicId];
        if (!liveSource || liveSource.conversationId !== input.conversationId || liveSource.peerScope) {
          throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this conversation`);
        }
        if (liveSource.status !== "active" && liveSource.status !== "archived") {
          throw new ConversationError("topic_not_found", `topic "${input.sourceTopicId}" does not belong to this conversation`);
        }
        this.assertForkSourceNotTearingDown(input.conversationId, input.sourceTopicId);
        const boundary = this.resolveForkPoint(
          input.conversationId,
          liveSource,
          point,
        );
        const inBoundary = this.store.topicMessageCountThrough(
          input.conversationId,
          input.sourceTopicId,
          boundary.throughSeq,
        );
        if (inBoundary === 0) {
          throw new ConversationError("topic_fork_empty", `topic "${input.sourceTopicId}" has no messages to fork`);
        }
        const messages = this.store.listRecentMessages({
          conversationId: input.conversationId,
          topicId: input.sourceTopicId,
          throughSeq: boundary.throughSeq,
          limit: MAX_FORK_MESSAGES,
        });
        // Fork-of-fork: the source's own handoff text is the chain's oldest
        // block and travels inline, counts included. Without it the second
        // generation would silently lose everything the first one carried.
        const parent = liveSource.forkedFrom?.mode === "handoff"
          ? this.store.getTopicForkHandoff(input.sourceTopicId)
          : undefined;
        const rendered = renderTopicForkHandoff({
          sourceTitle: liveSource.title,
          throughSeq: boundary.throughSeq,
          messages,
          inBoundaryCount: inBoundary,
          ...(parent ? { parentText: parent.text, parentMessageCount: parent.messageCount, parentOmittedMessages: parent.omittedMessages } : {}),
        });
        if (!rendered.text) {
          throw new ConversationError("topic_fork_empty", `topic "${input.sourceTopicId}" has no messages to fork`);
        }
        const timestamp = this.now().toISOString();
        const topic: ConversationTopic = {
          id: input.targetTopicId,
          conversationId: input.conversationId,
          title: input.title?.trim() ? input.title.trim() : `${liveSource.title} fork`,
          status: "active",
          forkedFrom: {
            requestId: input.requestId,
            sourceConversationId: input.conversationId,
            sourceTopicId: input.sourceTopicId,
            sourceTitle: liveSource.title,
            mode: "handoff",
            ...(boundary.boundaryRunId !== undefined ? { sourceRunId: boundary.boundaryRunId } : {}),
            ...(boundary.boundaryMessageId !== undefined ? { sourceMessageId: boundary.boundaryMessageId } : {}),
            throughSeq: boundary.throughSeq,
            rootTopicId: liveSource.forkedFrom?.rootTopicId ?? input.sourceTopicId,
            copiedMessages: rendered.messageCount,
            omittedMessages: rendered.omittedMessages,
            createdAt: timestamp,
          },
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        // SQLite first, state second: a crash between them leaves orphan rows
        // that the replay's orphan check refuses, never a banner over missing
        // prompt text.
        this.store.putTopicForkHandoff({
          topicId: topic.id,
          conversationId: input.conversationId,
          text: rendered.text,
          throughSeq: boundary.throughSeq,
          messageCount: rendered.messageCount,
          omittedMessages: rendered.omittedMessages,
          createdAt: timestamp,
        });
        const next = structuredClone(this.state);
        // The fork may be the first write that materializes this Direct
        // conversation: record its plan alongside the Topic so the target has
        // an owner from its first read.
        const planned = this.planDirect(this.bots.getBot(botId));
        next.conversations[planned.conversation.id] = next.conversations[planned.conversation.id] ?? planned.conversation;
        next.conversation_topics[planned.topic.id] = next.conversation_topics[planned.topic.id] ?? planned.topic;
        next.conversation_topics[topic.id] = topic;
        await this.persist(next);
        return topic;
      });
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: forked });
    return forked;
  }

  /**
   * The replay answer for an existing fork target, or undefined when the target
   * is genuinely new. Reads only the target and its handoff row: a replay must
   * never touch the source, which may already be gone.
   */
  private resolveDirectForkReplay(input: {
    conversationId: string;
    sourceTopicId: string;
    targetTopicId: string;
    requestId: string;
  }): ConversationTopic | undefined {
    const existing = this.state.conversation_topics[input.targetTopicId];
    if (existing) {
      if (existing.conversationId !== input.conversationId || existing.forkedFrom?.requestId !== input.requestId) {
        throw new ConversationError("topic_exists", `topic "${input.targetTopicId}" already exists`);
      }
      // A snapshot target under the same request id is a Group fork, not this
      // one: adopting it would show a handoff banner over copied rows.
      if (existing.forkedFrom.mode !== "handoff") {
        throw new ConversationError("topic_exists", `topic "${input.targetTopicId}" already exists`);
      }
      const handoff = this.store.getTopicForkHandoff(input.targetTopicId);
      if (
        !handoff
        || !handoff.text.trim()
        || handoff.conversationId !== input.conversationId
        || handoff.throughSeq !== existing.forkedFrom.throughSeq
        || handoff.messageCount !== existing.forkedFrom.copiedMessages
        || handoff.omittedMessages !== existing.forkedFrom.omittedMessages
      ) {
        throw new ConversationError(
          "topic_fork_history_missing",
          `fork target "${input.targetTopicId}" has no matching handoff text; delete the damaged target and retry with a fresh id`,
        );
      }
      if (existing.status === "deleting" || this.store.isTopicDeleting(input.targetTopicId)) {
        throw new ConversationError("topic_deleting", `topic "${input.targetTopicId}" is deleting`);
      }
      if (this.store.isTopicResetting(input.targetTopicId)) {
        throw new ConversationError("topic_resetting", `topic "${input.targetTopicId}" is resetting`);
      }
      return existing;
    }
    // Handoff rows without a Topic record are the crash window between the two
    // writes. Fail closed instead of adopting rows the state never committed.
    if (this.store.getTopicForkHandoff(input.targetTopicId) || this.store.topicMessageCount(input.conversationId, input.targetTopicId) > 0) {
      throw new ConversationError(
        "topic_fork_history_missing",
        `fork target "${input.targetTopicId}" holds committed fork rows with no Topic record; retry with a fresh target id`,
      );
    }
    return undefined;
  }

  private assertForkTargetTopicIdShape(sourceTopicId: string, targetTopicId: string): void {
    if (typeof targetTopicId !== "string" || !targetTopicId.startsWith("topic_") || targetTopicId.startsWith("topic_peer_")) {
      throw new ConversationError("invalid-payload", `"${targetTopicId}" is not a forkable Topic id`);
    }
    if (targetTopicId === sourceTopicId) {
      throw new ConversationError("topic_exists", `topic "${targetTopicId}" already exists`);
    }
  }

  private resolveForkPoint(
    conversationId: string,
    source: ConversationTopic,
    point: ThreadForkSourcePoint,
  ): { throughSeq: number; boundaryRunId?: string; boundaryMessageId?: string } {
    if (point.type === "message") {
      const message = this.store.getMessage(point.messageId);
      // The boundary row must be visible history of this exact Topic. A row
      // from another conversation, another Topic, or a private peer-scope
      // Topic would fork text the reader was never meant to see.
      if (!message || message.conversationId !== conversationId || message.topicId !== source.id || this.isPeerTopic(message.topicId)) {
        throw new ConversationError("topic_not_found", `topic "${source.id}" does not contain message "${point.messageId}"`);
      }
      // `seq` is allocated inside the accept transaction and is strictly
      // monotonic per Topic, so `seq <= throughSeq` already excludes every Run
      // accepted later. Adding `boundaryRunId` here would additionally filter
      // to one Run's rows and silently drop the earlier Runs the reader asked
      // to keep, so a message boundary is seq-only by design.
      return { throughSeq: message.seq, boundaryMessageId: message.id };
    }
    if (point.type === "run") {
      const run = this.store.getRun(point.runId);
      if (!run || run.conversationId !== conversationId || run.topicId !== source.id) {
        throw new ConversationError("topic_not_found", `topic "${source.id}" does not belong to this Group`);
      }
      if (!TERMINAL_RUN_STATES.includes(run.state)) {
        throw new ConversationError("topic_fork_source_unsettled", `run "${run.id}" has not settled`);
      }
      const throughSeq = this.forkThroughSeq(run);
      if (throughSeq === undefined) {
        throw new ConversationError("topic_fork_source_changed", `run "${run.id}" changed while forking`);
      }
      return { throughSeq, boundaryRunId: run.id };
    }
    const terminal = this.store.listRuns(conversationId, source.id)
      .filter((run) => TERMINAL_RUN_STATES.includes(run.state));
    const latest = terminal[terminal.length - 1];
    if (latest) {
      const throughSeq = this.forkThroughSeq(latest);
      if (throughSeq === undefined) {
        throw new ConversationError("topic_fork_source_changed", `run "${latest.id}" changed while forking`);
      }
      return { throughSeq, boundaryRunId: latest.id };
    }
    const unsettled = this.store.listRuns(conversationId, source.id)
      .filter((run) => this.isUnsettledRun(run.state));
    if (unsettled.length > 0) {
      throw new ConversationError("topic_fork_source_unsettled", `topic "${source.id}" has no settled Run to fork`);
    }
    if (this.store.maxTopicSeq(conversationId, source.id) === 0) {
      throw new ConversationError("topic_fork_empty", `topic "${source.id}" has no messages to fork`);
    }
    if (!source.forkedFrom) {
      throw new ConversationError("topic_fork_source_unsettled", `topic "${source.id}" has no settled Run to fork`);
    }
    return { throughSeq: this.store.maxTopicSeq(conversationId, source.id) };
  }

  private forkThroughSeq(run: ConversationRun): number | undefined {
    const request = this.store.getMessage(run.requestMessageId);
    if (!request || request.conversationId !== run.conversationId || request.topicId !== run.topicId) {
      return undefined;
    }
    return Math.max(request.seq, this.store.maxRunSeq(run.id) ?? 0);
  }

  /**
   * Switch a Group Topic's isolation policy. `worktree-per-member` lifts the
   * same-Run single-writer slot, so dispatched members execute concurrently —
   * each in its own verified worktree, with distinct-cwd proof at physical
   * admission. `shared` and `shared-single-writer` keep serializing unproven
   * work exactly as before.
   *
   * The switch only reaches future dispatches: a Topic with unsettled Runs
   * keeps its current target, because those members are already bound to
   * today's directories and rebinding mid-flight would fail their claims.
   * Linearized like the other topic mutations: the write runs inside every
   * member Bot's lifecycle gate so no materializer can bind a session to the
   * target being replaced.
   */
  async setGroupTopicIsolation(
    conversationId: string,
    topicId: string,
    isolation: WorkspaceIsolationPolicy,
  ): Promise<ConversationTopic> {
    this.assertOpen();
    const current = this.requireGroupTopic(conversationId, topicId);
    const target = current.executionTarget;
    if (!target) {
      throw new ConversationError("execution_target_missing", `topic "${topicId}" has no execution target`);
    }
    // Barriers come before the no-op return: a request against a deleting Topic
    // must not report success just because the policy already matches.
    if (this.store.isConversationDeleting(conversationId) || this.store.isTopicDeleting(topicId)) {
      throw new ConversationError("topic_deleting", `topic "${topicId}" is deleting`);
    }
    if (target.isolation === isolation) return current;
    // Validate the request before reporting that the Topic is busy: an invalid
    // policy stays invalid once the Runs settle.
    this.requireExecutionTarget({
      workspace: target.workspace,
      ...(target.cwd !== undefined ? { cwd: target.cwd } : {}),
      isolation,
    });
    this.assertTopicSettled(conversationId, topicId, "switching isolation");
    for (;;) {
      const botIds = this.groupTopicMemberBotIds(conversationId, topicId);
      const gateSet = new Set(botIds);
      await this.beforeArchiveGatesAcquired?.();
      const updated = await this.bots.runLifecycleAll(botIds, async () => {
        const liveIds = this.groupTopicMemberBotIds(conversationId, topicId);
        if (liveIds.some((id) => !gateSet.has(id))) return null;
        const topic = this.requireGroupTopic(conversationId, topicId);
        if (this.store.isConversationDeleting(conversationId) || this.store.isTopicDeleting(topicId)) {
          throw new ConversationError("topic_deleting", `topic "${topicId}" is deleting`);
        }
        this.assertTopicSettled(conversationId, topicId, "switching isolation");
        const liveTarget = topic.executionTarget;
        if (!liveTarget || liveTarget.isolation === isolation) return topic;
        // Leaving worktree mode hides the only surface that previews, integrates
        // and cleans those worktrees (GroupPane mounts the panel on the live
        // isolation), while teardown keeps refusing while they exist. Refuse the
        // downgrade and name the Runs instead of stranding them.
        if (liveTarget.isolation === "worktree-per-member") {
          const pending = this.store.listWorktreeRunIds(conversationId, topicId);
          if (pending.length > 0) {
            throw new ConversationError(
              "worktree_runs_pending",
              `topic "${topicId}" still has unintegrated worktrees; integrate or drop them before leaving worktree mode`,
              { runIds: pending },
            );
          }
        }
        // Rebuild from the gate-held topic, never from the pre-gate read: a
        // concurrent mutation may have added fields this write must preserve.
        const executionTarget = this.requireExecutionTarget({
          workspace: liveTarget.workspace,
          ...(liveTarget.cwd !== undefined ? { cwd: liveTarget.cwd } : {}),
          isolation,
        });
        const stored: ConversationTopic = {
          ...topic,
          executionTarget,
          updatedAt: this.now().toISOString(),
        };
        // `persist` replaces whole runtime state slices, so this clone/write must
        // hold `stateMutex`, the write lock archive and teardown use; without it
        // a concurrent topic create is silently overwritten by this snapshot.
        // (`mutateGroupTopic` predates the mutex and is not covered by it.)
        return this.stateMutex.run(async () => {
          const next = structuredClone(this.state);
          next.conversation_topics[topicId] = stored;
          await this.persist(next);
          return stored;
        });
      });
      if (updated) {
        emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
        emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: updated });
        return updated;
      }
    }
  }

  /**
   * A Topic whose Runs are still in flight must not change phase or execution
   * target: settle or tear the work down first.
   */
  private assertTopicSettled(conversationId: string, topicId: string, action: string): void {
    const nonterminal = this.store.listRuns(conversationId, topicId).filter((run) => this.isUnsettledRun(run.state));
    if (nonterminal.length > 0) {
      throw new ConversationError(
        "conversation_not_settled",
        `topic "${topicId}" has unsettled runs; settle them before ${action}`,
        { runIds: nonterminal.map((run) => run.id) },
      );
    }
  }

  /**
   * Archive flips active → archived. Linearized like teardown/membership
   * update: the status flip runs inside every member Bot's lifecycle gate so
   * no materializer can be between session creation and binding publish when
   * the Topic stops being active — that window would publish-fail with
   * topic_deleting AFTER the session already persisted, stranding a
   * binding-less hidden runtime no orphan sweep owns (Group+Topic still
   * exist) and no archived-topic materialization can ever repair (identity
   * lock held until teardown). Nonterminal MemberTurn work refuses the
   * archive instead of stranding accepted work on a non-executing Topic.
   */
  async archiveGroupTopic(conversationId: string, topicId: string): Promise<ConversationTopic> {
    this.assertOpen();
    // Retry-with-widen (same pattern as updateGroup): the gate set is a
    // stale probe — a concurrent membership edit can commit after this read,
    // so re-verify inside the acquired gates. A materializer for a newly
    // added member must be gated before archive flips the barrier, otherwise
    // it can persist a binding-less hidden session past the flip. The widen
    // check ALSO covers a racing updateGroup still holding its own gates:
    // its target membership (old ∪ new) is part of the live root while it
    // runs, so archive retries until the edit commits or aborts.
    for (;;) {
      const botIds = this.groupTopicMemberBotIds(conversationId, topicId);
      const gateSet = new Set(botIds);
      await this.beforeArchiveGatesAcquired?.();
      const archived = await this.bots.runLifecycleAll(botIds, async () => {
        const liveIds = this.groupTopicMemberBotIds(conversationId, topicId);
        if (liveIds.some((id) => !gateSet.has(id))) {
          return null;
        }
        this.assertTopicSettled(conversationId, topicId, "archiving");
        const flipped = await this.stateMutex.run(async () => {
          const topic = this.requireGroupTopic(conversationId, topicId);
          if (topic.status !== "active") {
            return topic;
          }
          const next = structuredClone(this.state);
          next.conversation_topics[topicId] = {
            ...topic,
            status: "archived",
            updatedAt: this.now().toISOString(),
          };
          await this.persist(next);
          return next.conversation_topics[topicId]!;
        });
        return flipped;
      });
      if (archived !== null) {
        emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
        emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: archived });
        return archived;
      }
    }
  }

  async updateTopic(conversationId: string, topicId: string, title: string): Promise<ConversationTopic> {
    this.assertOpen();
    const role = this.topicRole(conversationId, topicId);
    if (role === "group") {
      return this.mutateGroupTopic(conversationId, topicId, (topic) => transitionTopic(topicLifecycleFrom(topic, "group"), { type: "rename", title }));
    }
    return this.mutateDirectTopic(conversationId, topicId, (topic, directRole) =>
      transitionTopic(topicLifecycleFrom(topic, directRole), { type: "rename", title }));
  }

  async archiveTopic(conversationId: string, topicId: string): Promise<ConversationTopic> {
    this.assertOpen();
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind === "group") {
      return this.archiveGroupTopic(conversationId, topicId);
    }
    return this.archiveDirectTopic(conversationId, topicId);
  }

  async restoreTopic(conversationId: string, topicId: string): Promise<ConversationTopic> {
    this.assertOpen();
    this.assertTopicHasNoIndeterminate(conversationId, topicId);
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind === "group") {
      return this.mutateGroupTopic(conversationId, topicId, (topic) => transitionTopic(topicLifecycleFrom(topic, "group"), { type: "restore" }));
    }
    return this.mutateDirectTopic(conversationId, topicId, (topic, role) =>
      transitionTopic(topicLifecycleFrom(topic, role), { type: "restore" }));
  }

  async teardownTopic(
    conversationId: string,
    topicId: string,
    options?: { requestId?: string; releaseBindings?: boolean },
  ): Promise<void> {
    this.assertOpen();
    const requestId = options?.requestId;
    const opRequest = requestId ?? `${conversationId}:${topicId}`;
    const operationId = lifecycleOperationId("topic-teardown", opRequest);
    const subjectId = `${conversationId}:${topicId}`;
    if (requestId && this.store.getOperationReceipt(conversationId, topicId, requestId, "teardown")) {
      await this.dropRetiredTopicMetadata(conversationId, topicId);
      this.completeLifecycle(operationId, "topic-teardown", subjectId, opRequest);
      return;
    }
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind === "bot" && topicId === this.defaultTopicId(conversationId)) {
      throw new ConversationError(
        "topic_clear_required",
        "the default topic stays; clear its context instead of deleting it",
      );
    }
    this.assertBindingsAck(conversationId, topicId, options?.releaseBindings === true);
    this.startLifecycle(operationId, "topic-teardown", subjectId, opRequest);
    try {
      if (conversation.kind === "group") {
        await this.teardownGroupTopic(conversationId, topicId, requestId);
      } else {
        await this.teardownDirectExtraTopic(conversationId, topicId, requestId);
      }
      this.completeLifecycle(operationId, "topic-teardown", subjectId, opRequest);
    } catch (error) {
      this.failLifecycle(operationId, error);
      throw error;
    }
  }

  async clearDefaultTopic(
    conversationId: string,
    topicId: string,
    options: { requestId: string; confirm: true; releaseBindings?: boolean },
  ): Promise<ConversationTopic> {
    this.assertOpen();
    if (options.confirm !== true) {
      throw new ConversationError("topic_clear_unconfirmed", "clearing the default topic requires confirm: true");
    }
    const botId = this.resolveDirectBotId(conversationId);
    if (topicId !== createDirectTopicId(botId)) {
      throw new ConversationError("topic_not_default", "only the default topic can be cleared");
    }
    const existing = this.store.getOperationReceipt(conversationId, topicId, options.requestId, "clear");
    const operationId = lifecycleOperationId("topic-clear", options.requestId);
    const subjectId = `${conversationId}:${topicId}`;
    if (existing) {
      const topic = this.convergeClearedTopic(conversationId, topicId, botId, existing.contextGeneration);
      this.completeLifecycle(operationId, "topic-clear", subjectId, options.requestId);
      return topic;
    }
    this.assertBindingsAck(conversationId, topicId, options.releaseBindings === true);
    this.startLifecycle(operationId, "topic-clear", subjectId, options.requestId);
    try {
      return await this.clearDefaultTopicBody(conversationId, topicId, botId, options, operationId, subjectId);
    } catch (error) {
      this.failLifecycle(operationId, error);
      throw error;
    }
  }

  private async clearDefaultTopicBody(
    conversationId: string,
    topicId: string,
    botId: string,
    options: { requestId: string; confirm: true; releaseBindings?: boolean },
    operationId: string,
    subjectId: string,
  ): Promise<ConversationTopic> {
    const timestamp = this.now().toISOString();
    await this.bots.runLifecycle(botId, async () => {
      transitionTopic(
        topicLifecycleFrom(this.directTopicOrPlanned(botId, conversationId, topicId), "default-direct"),
        { type: "begin-clear" },
      );
      this.directTopicAliases(botId, conversationId, topicId);
      this.store.markTopicResetting(topicId, conversationId, timestamp);
    });
    await this.afterTeardownMarkedDeleting?.();
    await this.cancelTopicRuns(conversationId, topicId);
    await this.releaseDirectTopicAliases(botId, conversationId, topicId);
    const cleared = await this.bots.runLifecycle(botId, async () => {
        await this.beforeTeardownFinalize?.();
        await this.releaseDirectTopicAliases(botId, conversationId, topicId);
        await this.beforeWorktreeCleanup?.(conversationId, topicId);
        const retired = this.store.retireTopicContext({
          conversationId,
          topicId,
          requestId: options.requestId,
          releaseBindings: options.releaseBindings === true,
          now: timestamp,
        });
        const topic = await this.stateMutex.run(async () => {
          const bot = this.bots.getBot(botId);
          const planned = this.planDirect(bot);
          const current = this.state.conversation_topics[topicId] ?? planned.topic;
          if (!retired.reused) {
            transitionTopic(topicLifecycleFrom(current, "default-direct"), { type: "finish-clear" });
          }
          const next = structuredClone(this.state);
          next.conversations[planned.conversation.id] = next.conversations[planned.conversation.id] ?? planned.conversation;
          // Clearing retires the context, so the Topic must also stop
          // claiming a fork: seq restarts at 1 and the handoff row is gone
          // (retireTopicContext deleted it). A surviving `forkedFrom` would
          // show a banner over a conversation that no longer descends from
          // anything.
          const stored: ConversationTopic = {
            ...current,
            conversationId,
            id: topicId,
            contextGeneration: retired.contextGeneration,
            managedAt: timestamp,
            updatedAt: timestamp,
          };
          delete stored.forkedFrom;
          next.conversation_topics[topicId] = stored;
          this.deleteDirectTopicBindings(next, conversationId, topicId);
          await this.persist(next);
          return next.conversation_topics[topicId]!;
        });
        this.store.clearTopicResetting(topicId);
        return topic;
      });
      const presented = this.presentDefaultTopic(cleared, this.requireConversation(conversationId));
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: presented });
    this.completeLifecycle(operationId, "topic-clear", subjectId, options.requestId);
    return presented;
  }

  /** Cancel this bot's direct runs. Group runs are left intact. */
  async cancelDirectExecution(botId: string): Promise<"clean" | "indeterminate"> {
    this.assertOpen();
    const conversationId = createDirectConversationId(botId);
    const runs = this.store.listRuns(conversationId);
    for (const run of runs) {
      if (this.isUnsettledRun(run.state)) {
        await this.cancelRun(run.id);
      }
    }
    await this.dispatcher.flushOwnedClaimLeases();
    this.store.recoverExpiredClaims(this.now().toISOString(), { conversationId });
    const remaining = this.store.listRuns(conversationId);
    const blocking = remaining.filter((run) => this.isUnsettledRun(run.state));
    if (blocking.length > 0) {
      throw new ConversationError("conversation_not_settled", "direct conversation has unsettled runs", {
        runIds: blocking.map((run) => run.id),
      });
    }
    if (this.blockingIndeterminate(remaining).length > 0) {
      return "indeterminate";
    }
    return "clean";
  }

  /** Release this bot's direct sessions and bindings. Transcript rows stay. */
  async releaseDirectExecution(botId: string, releaseBindings: boolean): Promise<void> {
    this.assertOpen();
    this.bots.getBot(botId);
    const conversationId = createDirectConversationId(botId);
    this.assertNoDirectControllerResidue(botId, conversationId);
    for (const alias of this.ownedAliases(botId, conversationId)) {
      if (this.sessions.getLogicalSessionRecord(alias)) {
        await this.releaseAlias(alias);
      }
    }
    await this.stateMutex.run(async () => {
      const next = structuredClone(this.state);
      for (const [id, binding] of Object.entries(next.bot_runtime_bindings)) {
        if (binding.scope === "bot-direct" && binding.botId === botId && binding.conversationId === conversationId) {
          delete next.bot_runtime_bindings[id];
        }
      }
      await this.persist(next);
    });
    if (releaseBindings) {
      this.store.deleteDirectIngress(conversationId);
    }
  }

  /**
   * Release sessions for a bot that has already left its groups. The group
   * transcript and runs stay. A still-member bot is refused.
   */
  async releaseDepartedMemberExecution(botId: string): Promise<"clean" | "indeterminate"> {
    this.assertOpen();
    const groups = Object.values(this.state.conversations).filter((conversation) =>
      conversation.kind === "group" && conversation.botIds.includes(botId));
    if (groups.length > 0) {
      throw new BotError("bot_in_group", `bot "${botId}" is still in a group`, {
        conversationIds: groups.map((group) => group.id),
      });
    }
    const directId = createDirectConversationId(botId);
    const turns = this.store.listBotMemberTurns(botId).filter((turn) => turn.conversationId !== directId);
    const live = turns.filter((turn) => turn.state === "queued" || turn.state === "dispatched" || turn.state === "running");
    if (live.length > 0) {
      throw new BotError("bot_member_unsettled", `bot "${botId}" still has group member work`, {
        runIds: [...new Set(live.map((turn) => turn.runId))],
      });
    }
    if (turns.some((turn) => this.isBlockingIndeterminateTurn(turn.runId, turn.state))) {
      return "indeterminate";
    }
    return await this.releaseDepartedMemberRuntime(botId);
  }

  private async releaseDepartedMemberRuntime(botId: string): Promise<"clean" | "indeterminate"> {
    const topics = new Map<string, { conversationId: string; topicId: string }>();
    for (const binding of Object.values(this.state.bot_runtime_bindings)) {
      if (binding.scope === "group-member" && binding.botId === botId) {
        topics.set(`${binding.conversationId}\0${binding.topicId}`, {
          conversationId: binding.conversationId,
          topicId: binding.topicId,
        });
      }
    }
    for (const session of Object.values(this.state.sessions)) {
      const owner = session.owner;
      if (owner?.kind === "group-member" && owner.botId === botId && owner.conversationId && owner.topicId) {
        topics.set(`${owner.conversationId}\0${owner.topicId}`, {
          conversationId: owner.conversationId,
          topicId: owner.topicId,
        });
      }
    }
    for (const topic of topics.values()) {
      for (const alias of this.groupMemberAliases(topic.conversationId, topic.topicId)) {
        if (!this.sessionBelongsToBot(alias, botId)) {
          continue;
        }
        if (this.sessions.getLogicalSessionRecord(alias)) {
          await this.releaseAlias(alias);
        }
      }
    }
    await this.stateMutex.run(async () => {
      const next = structuredClone(this.state);
      for (const [id, binding] of Object.entries(next.bot_runtime_bindings)) {
        if (binding.scope === "group-member" && binding.botId === botId) {
          delete next.bot_runtime_bindings[id];
        }
      }
      await this.persist(next);
    });
    return "clean";
  }

  /**
   * One departed member turn that keeps blocking the bot's removal: its result
   * is still unknown AND no human accepted that loss. An unreadable Run keeps
   * blocking, so a torn record cannot launder unknown work past the gate.
   */
  private isBlockingIndeterminateTurn(runId: string, state: string): boolean {
    if (state !== "indeterminate") {
      return false;
    }
    return this.store.getRun(runId)?.abandonedAt === undefined;
  }

  /** Delete one bot's direct transcript. Group messages that name the bot stay. */
  async eraseDirectHistory(botId: string): Promise<void> {
    this.assertOpen();
    const conversationId = createDirectConversationId(botId);
    this.store.deleteDirectIngress(conversationId);
    this.store.deleteConversationRows(conversationId);
    await this.stateMutex.run(async () => {
      const next = structuredClone(this.state);
      delete next.conversations[conversationId];
      for (const [id, topic] of Object.entries(next.conversation_topics)) {
        if (topic.conversationId === conversationId) {
          delete next.conversation_topics[id];
        }
      }
      await this.persist(next);
    });
  }

  private sessionBelongsToBot(alias: string, botId: string): boolean {
    const session = this.state.sessions[alias];
    const owner = session?.owner;
    if (!owner) {
      return false;
    }
    if (owner.botId === botId) {
      return true;
    }
    const binding = this.state.bot_runtime_bindings[owner.bindingId];
    return binding !== undefined && "botId" in binding && binding.botId === botId;
  }

  private startLifecycle(
    id: string,
    kind: LifecycleOperationKind,
    subjectId: string,
    requestId: string,
  ): void {
    const current = this.store.getLifecycleOperation(id);
    this.store.saveLifecycleOperation(transitionLifecycleOperation(current, {
      type: "start",
      id,
      kind,
      subjectId,
      requestId,
      at: this.now().toISOString(),
    }));
  }

  private completeLifecycle(
    id: string,
    kind: LifecycleOperationKind,
    subjectId: string,
    requestId: string,
  ): void {
    this.startLifecycle(id, kind, subjectId, requestId);
    const current = this.store.getLifecycleOperation(id);
    this.store.saveLifecycleOperation(transitionLifecycleOperation(current, {
      type: "complete",
      at: this.now().toISOString(),
    }));
  }

  private failLifecycle(id: string, error: unknown): void {
    const current = this.store.getLifecycleOperation(id);
    if (!current) {
      return;
    }
    const code = error instanceof ConversationError || error instanceof BotError
      ? error.code
      : "internal";
    const message = error instanceof Error ? error.message : String(error);
    const at = this.now().toISOString();
    this.store.saveLifecycleOperation(transitionLifecycleOperation(current, code === "conversation_indeterminate"
      ? { type: "indeterminate", error: { code, message }, at }
      : { type: "fail", error: { code, message }, at }));
  }

  previewTopic(conversationId: string, topicId: string): {
    unsettledRunIds: string[];
    indeterminateRunIds: string[];
    abandonableRunIds: string[];
    bindingChatKeys: string[];
    worktreeRunIds: string[];
  } {
    this.assertOpen();
    this.requireListedTopic(conversationId, topicId);
    const runs = this.store.listRuns(conversationId, topicId);
    return {
      unsettledRunIds: runs.filter((run) => this.isUnsettledRun(run.state)).map((run) => run.id),
      indeterminateRunIds: runs.filter((run) => run.state === "indeterminate").map((run) => run.id),
      abandonableRunIds: this.blockingIndeterminate(runs).map((run) => run.id),
      bindingChatKeys: this.topicBindingChatKeys(conversationId, topicId),
      worktreeRunIds: this.store.listWorktreeRunIds(conversationId, topicId),
    };
  }

  /** Normalize the wire target into an explicit selection. An absent target is
   *  the Group's default send behavior (`default`), resolved from the live
   *  record inside the accept gates: `lead` (the pre-setting behavior) or
   *  `automatic` when the Group's setting says so. Neither mode's members are
   *  resolved here — the accept loop re-derives them from the live record
   *  inside the held gates (retrying when the selection is uncovered), so a
   *  concurrent retarget can never commit a Run for a stale member. Control
   *  and the frontend selector stay non-load-bearing. Legacy Direct `{ botId }`
   *  on a Group path selects that single member. `automatic` selects nobody:
   *  the Router decides the first batch, so the parsed target carries no
   *  members (and the accept path requires a capability-restricted Router
   *  before admitting it). */
  private parseGroupTarget(
    target: { botId: string } | { mode: "members"; botIds: string[] } | { mode: "everyone" } | { mode: "automatic" } | { mode: "roundtable"; botIds: string[]; rounds?: number } | undefined,
  ): { kind: "default" } | { kind: "lead" } | { kind: "members"; botIds: string[] } | { kind: "everyone" } | { kind: "automatic" }
    | { kind: "roundtable"; botIds: string[]; rounds: number } {
    if (!target) {
      return { kind: "default" };
    }
    // The variants are a mutually exclusive union: mixed shapes are
    // ambiguous input and fail closed — never silently interpreted as
    // whichever variant is checked first (botId + mode:"automatic" would
    // otherwise downgrade the PR7 automatic refusal into a direct
    // execution of botId).
    const hasBotId = "botId" in target;
    const hasMode = "mode" in target;
    const hasBotIds = "botIds" in target;
    if ((hasBotId && (hasMode || hasBotIds))
      || (hasMode && hasBotIds && target.mode !== "members" && target.mode !== "roundtable")) {
      throw new ConversationError("invalid-target", "explicit Group target carries keys from multiple variants");
    }
    if (hasBotId) {
      if (typeof target.botId !== "string" || !target.botId) {
        throw new ConversationError("invalid-target", "explicit Group target member must be a Bot id");
      }
      return { kind: "members", botIds: [target.botId] };
    }
    if ("rounds" in target && (!("mode" in target) || target.mode !== "roundtable")) {
      throw new ConversationError("invalid-target", "rounds is a roundtable-only target field");
    }
    if (target.mode === "members") {
      if (!Array.isArray(target.botIds)) {
        throw new ConversationError("invalid-target", "explicit Group target members must be Bot ids");
      }
      // An explicit selection naming the same Bot twice is ambiguous
      // input: IDs are authority, so refuse it outright — never silently
      // normalize. Duplicates are refused before any gate or durable row.
      if (new Set(target.botIds).size !== target.botIds.length) {
        throw new ConversationError("invalid-target", "explicit Group target members must be unique");
      }
      for (const botId of target.botIds) {
        if (typeof botId !== "string" || !botId) {
          throw new ConversationError("invalid-target", "explicit Group target member must be a Bot id");
        }
      }
      return { kind: "members", botIds: [...target.botIds] };
    }
    if (target.mode === "roundtable") {
      if (!Array.isArray(target.botIds) || target.botIds.length < MIN_ROUNDTABLE_SPEAKERS) {
        throw new ConversationError("invalid-target", `a roundtable needs at least ${MIN_ROUNDTABLE_SPEAKERS} speakers`);
      }
      if (new Set(target.botIds).size !== target.botIds.length) {
        throw new ConversationError("invalid-target", "a roundtable speaker list must be unique");
      }
      for (const botId of target.botIds) {
        if (typeof botId !== "string" || !botId) {
          throw new ConversationError("invalid-target", "a roundtable speaker must be a Bot id");
        }
      }
      const rounds = target.rounds ?? 1;
      if (!Number.isInteger(rounds) || rounds < 1 || rounds > MAX_ROUNDTABLE_ROUNDS) {
        throw new ConversationError("invalid-target", `a roundtable holds between 1 and ${MAX_ROUNDTABLE_ROUNDS} rounds`);
      }
      if (target.botIds.length > MAX_ROUNDTABLE_MEMBER_TURNS
        || target.botIds.length * rounds > MAX_ROUNDTABLE_MEMBER_TURNS) {
        throw new ConversationError("invalid-target", `a roundtable plans at most ${MAX_ROUNDTABLE_MEMBER_TURNS} member turns`);
      }
      return { kind: "roundtable", botIds: [...target.botIds], rounds };
    }
    if (target.mode === "everyone") {
      return { kind: "everyone" };
    }
    if (target.mode === "automatic") {
      // Capability gating happens in acceptGroupPrompt (before any durable
      // write); here the target is simply "no human selection".
      return { kind: "automatic" };
    }
    throw new ConversationError("automatic_unsupported", "automatic Group routing is not available in this release");
  }

  /** The implicit target of a plain Group prompt, read from the live record
   *  inside the accept gates (never the pre-gate probe). A lead that is disabled
   *  or no longer a member is refused by the same enabled/membership gates an
   *  explicit target passes, so no path ever substitutes another member. */
  private groupLeadBotId(conversation: ConversationRecord): string {
    const leadBotId = conversation.leadBotId;
    if (!leadBotId) {
      throw new ConversationError(
        "target_required",
        `Group "${conversation.id}" has no lead Bot; a plain prompt requires a target`,
      );
    }
    return leadBotId;
  }

  /** A plain prompt's effective target, from the in-gate live record. The
   *  stored/migrated default decides `lead` vs `automatic`; explicit wire
   *  targets never reach this helper. An addressed channel prompt is forced
   *  to the Lead: the old behavior for an absent target, and the only shape
   *  whose single-member address assertion stays meaningful. */
  private resolveDefaultGroupTarget(
    conversation: ConversationRecord,
    addressedExternally: boolean,
    hasMemberPolicies: boolean,
  ): { kind: "lead" } | { kind: "automatic" } {
    if (addressedExternally) return { kind: "lead" };
    const routing = resolveGroupDefaultRouting(conversation, {
      routerAvailable: this.routerAvailable(),
      hasAutomaticRuns: this.store.conversationHasAutomaticRuns(conversation.id),
    });
    if (routing !== "automatic") return { kind: "lead" };
    if (hasMemberPolicies) {
      throw new ConversationError("invalid-effect-policy", "effect policy requires explicit members");
    }
    // Only an explicitly stored `automatic` reaches here without a Router: the
    // migrated derivation already required one. Fail closed with the same code
    // the explicit target uses rather than silently sending to the Lead.
    if (!this.routerAvailable()) {
      throw new ConversationError(
        "automatic_unsupported",
        "automatic Group routing requires a capability-restricted Router, which is not configured",
      );
    }
    return { kind: "automatic" };
  }

  /** Gate-set probe for accept linearization. Targeted mode probes selected
   *  IDs; everyone mode probes the ELIGIBLE membership — live membership
   *  filtered by the Bot being enabled — because that is exactly what this Run
   *  will acquire and execute. Probing the whole membership instead would
   *  refuse a Group whose disabled members push it past the budget even though
   *  the Run itself targets two enabled Bots. Deliberately NOT the
   *  teardown-residue union either: that also contains bindings for Bots already
   *  removed from the Group, and their runtime correctly outlives removal until
   *  Topic teardown, so charging it against the accept budget would refuse an
   *  Everyone whose actual target set is tiny. */
  private groupMemberCandidates(
    conversationId: string,
    parsed: { kind: "default" } | { kind: "lead" } | { kind: "members"; botIds: string[] } | { kind: "everyone" } | { kind: "automatic" } | { kind: "roundtable"; botIds: string[]; rounds: number },
  ): string[] {
    if (parsed.kind === "default") {
      // The mode is decided in-gate, so the probe must cover both candidates:
      // the live Lead and the first eligible member (the automatic carrier).
      // A superset only widens the gates; it never selects anyone. The in-gate
      // re-derivation retries if the chosen candidate is not covered.
      const conversation = this.requireConversation(conversationId);
      if (conversation.kind !== "group") {
        throw new ConversationError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
      }
      return [...new Set([
        ...(conversation.leadBotId ? [conversation.leadBotId] : []),
        ...this.groupEligibleMembers(conversation).slice(0, 1),
      ])];
    }
    if (parsed.kind === "automatic") {
      const conversation = this.requireConversation(conversationId);
      if (conversation.kind !== "group") {
        throw new ConversationError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
      }
      const carrier = this.groupEligibleMembers(conversation)[0];
      if (!carrier) {
        throw new ConversationError("empty_target", "Group has no enabled member for automatic routing");
      }
      // The explicit/everyone cap bounds selected dispatch members. An
      // automatic Run owns zero members until a budgeted Router decision.
      return [carrier];
    }
    if (parsed.kind === "lead") {
      // The implicit lead probes the best known candidate, exactly like the
      // everyone eligible probe: a concurrent retarget commits under its own
      // gates, the in-gate re-derivation sees the live lead, and an uncovered
      // live lead returns null so the loop retries with widened gates. A
      // missing lead probes no gate; the in-gate re-derivation throws
      // target_required.
      const conversation = this.requireConversation(conversationId);
      if (conversation.kind !== "group") {
        throw new ConversationError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
      }
      return conversation.leadBotId ? [conversation.leadBotId] : [];
    }
    if (parsed.kind === "members" || parsed.kind === "roundtable") {
      // Gate acquisition is process-lifetime state: `runLifecycleAll` creates a
      // permanent mutex entry per supplied id and never releases them. So the
      // wire cap bounds growth RATE but cannot bound the map — a caller can send
      // 64 fresh unknown ids per request forever. Refuse ids that are not
      // members right now, BEFORE any gate is taken.
      //
      // This is a fail-fast, not the authority: `resolveGroupMembers` still
      // revalidates live membership inside the held gates, so a member added
      // concurrently is either seen here (and the accept proceeds) or the
      // pre-check simply linearizes before that commit.
      if (parsed.botIds.length > MAX_GROUP_TARGET_MEMBERS) {
        throw new ConversationError(
          "invalid-target",
          `explicit Group target selects too many members (max ${MAX_GROUP_TARGET_MEMBERS})`,
        );
      }
      const live = this.state.conversations[conversationId];
      const membership = live?.kind === "group" ? live.botIds : [];
      // Keep the canonical codes distinct: an oversized id is malformed input
      // (`invalid-target`), while a well-formed id that simply is not a current
      // member keeps `group_member_not_member` so existing API and Web
      // classification semantics do not drift. Both are refused here, before any
      // gate is taken, so the resource bound is unaffected by the split.
      const malformed = parsed.botIds.filter((botId) => botId.length > MAX_BOT_ID_LENGTH);
      if (malformed.length > 0) {
        throw new ConversationError(
          "invalid-target",
          `explicit Group target member exceeds the maximum id length (max ${MAX_BOT_ID_LENGTH})`,
        );
      }
      const nonMember = parsed.botIds.filter((botId) => !membership.includes(botId));
      if (nonMember.length > 0) {
        throw new BotError(
          "group_member_not_member",
          `bot "${nonMember[0]}" is not a member of group "${conversationId}"`,
        );
      }
      return [...parsed.botIds];
    }
    // ACCEPT admission uses eligible membership only. `groupTopicMemberBotIds` is the
    // TEARDOWN sweep union (membership + member bindings + session owners), and a
    // removed member's runtime can legitimately outlive its membership until the
    // Topic is torn down. Charging that historical cleanup residue against this
    // Run's budget would refuse an Everyone whose actual target set is tiny.
    // Admission stays correct for widening without the residue: accept re-derives
    // the live selection inside the held gates and retries when the probed set
    // does not cover it, and updateGroup holds old ∪ new gates so it cannot
    // commit between the probe and the durable write.
    const conversation = this.state.conversations[conversationId];
    const membership = conversation?.kind === "group" ? conversation.botIds : [];
    // The budget counts what this Run will actually gate and execute: only
    // enabled members. A disabled Bot never gets a MemberTurn, so charging it
    // would refuse an Everyone whose real target is small. Enable/disable runs
    // under the same lifecycle mutex, so a flip that commits before the inner
    // resolve leaves the probed set uncovered and retries against the new
    // eligible set; a flip that commits after simply linearizes after us.
    const candidates = [...new Set(membership.filter((botId) => this.bots.getBot(botId).enabled))];
    // Enforce the mutual-exclusion budget on the set that is about to be
    // acquired, not on the eligible set computed later inside the gates: by then
    // runLifecycleAll has already pinned every candidate's mutex, and those
    // entries are process-lifetime. Checking here also covers the widen race —
    // a probe that grows past the budget during acquisition is retried, and the
    // next probe is refused before any further gate is taken.
    if (candidates.length > MAX_GROUP_TARGET_MEMBERS) {
      throw new ConversationError(
        "target_too_large",
        `explicit Group target selects more than ${MAX_GROUP_TARGET_MEMBERS} members`,
      );
    }
    return candidates;
  }

  /** Resolve the durable member list inside held gates. Everyone expands to
   *  the current eligible members — live membership filtered by the Bot being
   *  enabled — because a disabled Bot is never executable and Group membership
   *  deliberately tolerates disabled members. Targeted mode still rejects a
   *  disabled/non-member/removed selection outright (the human named that Bot
   *  explicitly); unknown selections and an empty eligible set reject. */
  private resolveGroupMembers(
    conversation: ConversationRecord,
    parsed: { kind: "members"; botIds: string[] } | { kind: "everyone" } | { kind: "roundtable"; botIds: string[]; rounds: number },
  ): string[] {
    const membership = [...conversation.botIds];
    if (parsed.kind === "everyone") {
      const eligible = membership.filter((botId) => this.bots.getBot(botId).enabled);
      if (eligible.length === 0) {
        throw new ConversationError("empty_target", "explicit Group target selects no members");
      }
      // Defensive invariant: the probe branch already enforced this budget on the
      // eligible set, so this can only fire if a disabled member was enabled, or
      // an enabled member was added, between the probe and the gate acquisition —
      // both retry against the new eligible set.
      if (eligible.length > MAX_GROUP_TARGET_MEMBERS) {
        throw new ConversationError(
          "target_too_large",
          `explicit Group target selects more than ${MAX_GROUP_TARGET_MEMBERS} members`,
        );
      }
      return eligible;
    }
    if (parsed.botIds.length === 0) {
      throw new ConversationError("empty_target", "explicit Group target selects no members");
    }
    for (const botId of parsed.botIds) {
      if (!membership.includes(botId)) {
        throw new BotError("group_member_not_member", `bot "${botId}" is not a member of group "${conversation.id}"`);
      }
      this.bots.getBot(botId);
    }
    return [...parsed.botIds];
  }

  private requireGroupTopic(conversationId: string, topicId: string): ConversationTopic {
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind !== "group") {
      throw new ConversationError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
    }
    const topic = this.state.conversation_topics[topicId];
    if (!topic || topic.conversationId !== conversationId) {
      throw new BotError("topic_not_found", `topic "${topicId}" does not belong to this Group`);
    }
    return topic;
  }
  private requireExecutionTarget(target: {
    workspace: string;
    cwd?: string;
    isolation: WorkspaceIsolationPolicy;
  }): ExecutionTarget {
    if (!target || typeof target.workspace !== "string" || !target.workspace) {
      throw new BotError("workspace_not_registered", "group Topic workspace must be a registered workspace");
    }
    this.bots.assertWorkspaceRegistered(target.workspace);
    if (target.isolation !== "shared"
      && target.isolation !== "shared-single-writer"
      && target.isolation !== "worktree-per-member") {
      throw new ConversationError("invalid-isolation", `unknown isolation policy "${target.isolation}"`);
    }
    // A known policy the composition cannot serve is not an unknown one: name
    // the missing manager so dispatch, accept and the switch all read alike.
    if (target.isolation === "worktree-per-member" && !this.worktrees) {
      throw new ConversationError("worktree_unprovisioned", "worktree manager unavailable");
    }
    // Topic cwd is not honored by member session materialization yet (the
    // resolved session cwd still comes from the workspace config). Persisting
    // a non-empty cwd would be a silent no-op: the Topic would look scoped to
    // /repo/subdir while execution runs in the workspace root. Fail closed
    // like Bot cwd until transport launch honors it.
    if (target.cwd !== undefined && target.cwd.trim() !== "") {
      throw new BotError("cwd_unsupported", "group Topic cwd is not supported until runtime launch honors it");
    }
    return {
      workspace: target.workspace,
      isolation: target.isolation,
    };
  }

  async cancelRun(runId: string): Promise<void> {
    this.assertOpen();
    await this.cancelRunAndAbortRouting(runId);
    this.trackReadyAutomaticRuns();
  }

  /**
   * Operator abandonment of a sealed `indeterminate` Run. `indeterminate` means
   * the side effects are unknown AND the provider will never prove them, which
   * previously left the Topic's `deleting` barrier with no exit: teardown fails
   * closed on unknown work forever. This records the human decision — the one
   * thing a late provider settle would otherwise supply — so the Run stops
   * blocking its own cleanup root. Nothing is reclassified: the Run stays
   * `indeterminate`, no member is retried, no dispatch reopens. Teardown's own
   * verified physical release is what actually stops a lingering turn, so it
   * must be the caller's next step. Refuses while the Topic still has unsettled
   * Runs: their sessions are about to be released, which is a different
   * decision than accepting a sealed unknown.
   */
  async abandonUnknownRun(runId: string): Promise<ConversationRun> {
    this.assertOpen();
    const run = this.store.getRun(runId);
    if (!run) {
      throw new ConversationError("run_not_found", `run "${runId}" does not exist`);
    }
    this.assertTopicSettled(run.conversationId, run.topicId, "abandoning its unknown result");
    const result = this.store.abandonUnknownRun({ runId, now: this.now().toISOString() });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-run-changed", run: result.run });
    return result.run;
  }

  async cancelMemberTurn(runId: string, memberTurnId: string): Promise<void> {
    this.assertOpen();
    await this.dispatcher.cancelMemberTurn(runId, memberTurnId);
    this.trackReadyAutomaticRuns();
  }

  /**
   * Authorized Pause. The store owns the state machine: a Run with nothing
   * executing pauses immediately, otherwise it drains until its last claimed
   * attempt settles and only then becomes `paused`. No dispatcher action is
   * needed — the claim fence already refuses new work for a pause intent.
   */
  pauseRun(input: { runId: string; requestId: string; controlRevision: number; reason?: string }): { run: ConversationRun; changed: boolean } {
    this.assertOpen();
    return this.store.pauseRun({
      runId: input.runId,
      requestId: input.requestId,
      expectedControlRevision: input.controlRevision,
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      now: this.now().toISOString(),
    });
  }

  /**
   * Authorized Resume. The store revalidates the Conversation/Topic and Topic
   * ownership before the Run becomes claimable again; the caller re-drives
   * automatic routing and the dispatcher afterwards.
   */
  resumeRun(input: { runId: string; requestId: string; controlRevision: number }): { run: ConversationRun; changed: boolean } {
    this.assertOpen();
    const result = this.store.resumeRun({
      runId: input.runId,
      requestId: input.requestId,
      expectedControlRevision: input.controlRevision,
      now: this.now().toISOString(),
    });
    if (result.changed) {
      if (result.run.mode === "automatic") this.trackReadyAutomaticRuns();
      this.kickInBackground();
    }
    return result;
  }

  private async cancelRunAndAbortRouting(runId: string): Promise<void> {
    // cancelRun seals durable state synchronously, then may await a dispatcher
    // wake. Abort the Router before that wake waits on a successor's provider.
    const cancellation = this.dispatcher.cancelRun(runId);
    this.routingAbortControllers.get(runId)?.abort();
    await cancellation;
  }

  /**
   * PR8: take one automatic routing step for a Run. Callable from the accept
   * path (first decision) and from the batch-settle hook (subsequent
   * decisions). Expected model/input failures are recorded with the attempt
   * fence; unexpected infrastructure failures propagate to activation.
   */
  routeAutomaticRun(runId: string, kick: boolean): Promise<void> {
    const existing = this.inFlightRouting.get(runId);
    if (existing) return existing;
    if (this.closed) return Promise.resolve();
    // Register ownership before invoking a Router, including synchronous re-entry.
    const controller = new AbortController();
    this.routingAbortControllers.set(runId, controller);
    const task = Promise.resolve().then(() => this.performAutomaticRouting(runId, kick, controller.signal)).finally(() => {
      if (this.inFlightRouting.get(runId) === task) this.inFlightRouting.delete(runId);
      if (this.routingAbortControllers.get(runId) === controller) this.routingAbortControllers.delete(runId);
    });
    this.inFlightRouting.set(runId, task);
    return task;
  }

  private async performAutomaticRouting(runId: string, kick: boolean, signal: AbortSignal): Promise<void> {
    const engine = this.routerEngine;
    if (!engine?.available) {
      const current = this.store.getRun(runId);
      if (!current || current.mode !== "automatic" || TERMINAL_RUN_STATES.includes(current.state) || isRunCancelling(current)) return;
      // No Router configured: automatic Runs were never admissible, so a
      // surviving one (config removed after accept) must fail closed rather
      // than sit nonterminal forever.
      const failed = this.store.failRun(runId, "automatic_unsupported", "failed", this.now().toISOString());
      this.emitRoutingOutcome({ run: failed, outcome: "failed", reason: "automatic_unsupported" });
      this.trackReadyAutomaticRuns();
      return;
    }
    const outcome = await engine.route(runId, signal);
    if (outcome.outcome === "dispatched" && kick) this.kickInBackground();
    this.emitRoutingOutcome(outcome);
    if (TERMINAL_RUN_STATES.includes(outcome.run.state)) {
      this.trackReadyAutomaticRuns();
      if (kick) this.kickInBackground();
    }
  }

  private trackReadyAutomaticRuns(): void {
    if (this.closed) return;
    for (const { run } of this.store.automaticRunsAwaitingRouting()) this.trackRouting(run.id, true);
  }

  /**
   * PR8 crash recovery for automatic Runs (plan §11.4 restart rule).
   *
   * The store's `automaticRunsAwaitingRouting` already applies the durable
   * predicates: automatic, nonterminal, no Topic-blocking active Run, and no
   * unsettled member in the ACTIVE batch. Everything left still owes a
   * decision that no in-process memory can supply. Decisions are settled
   * sequentially so a restart behaves exactly like the live loop.
   */
  private async recoverRoutableAutomaticRuns(): Promise<void> {
    for (const { run } of this.store.automaticRunsAwaitingRouting()) {
      if (TERMINAL_RUN_STATES.includes(run.state)) {
        continue;
      }
      await this.routeAutomaticRun(run.id, /* kick */ false);
    }
  }

  /**
   * Fire-and-forget automatic routing, tracked so `awaitRouting()` and
   * shutdown can settle it deterministically.
   */
  trackAutomaticRouting(runId: string): void {
    this.trackRouting(runId, /* kick */ true);
  }

  /**
   * Swap the automatic Router at runtime (`control.conversations.router.set`).
   * The accept path and the next routing step observe the new engine
   * immediately; a step already in flight finishes on the engine it captured.
   * Installing `undefined` is the documented disabled state: a surviving
   * automatic Run fails closed with `automatic_unsupported` instead of sitting
   * nonterminal, exactly as when the config is removed while the daemon is
   * down.
   */
  setRouterEngine(engine: ConversationRouterEngine | undefined): void {
    if (this.closed) return;
    this.routerEngine = engine;
  }

  /**
   * Fire-and-forget automatic routing, tracked so `awaitRouting()` and
   * shutdown can settle it deterministically.
   */
  private trackRouting(runId: string, kick: boolean): void {
    if (this.closed) return;
    void this.routeAutomaticRun(runId, kick).catch(() => {});
  }

  /**
   * Await every in-flight automatic routing step. The accept path and the
   * batch-settle hook fire routing without awaiting it, so tests (and any
   * caller that needs a deterministic durable outcome) can settle the pending
   * set before asserting.
   */
  async awaitRouting(): Promise<void> {
    for (;;) {
      const pending = [...this.inFlightRouting.values()];
      if (pending.length === 0) {
        return;
      }
      await Promise.allSettled(pending);
    }
  }

  /** Current eligible Group membership: live membership with enabled Bots.
   *  Automatic accepts use this to establish the Run's accepted execution
   *  identity; no member is selected for execution. */
  private groupEligibleMembers(conversation: ConversationRecord): string[] {
    return [...new Set(conversation.botIds.filter((botId) => this.bots.getBot(botId).enabled))];
  }

  /** Project the routing outcome to Web/Relay exactly like any other Run
   *  change: one run event (state/completion reason) plus member events for
   *  newly dispatched turns. */
  private emitRoutingOutcome(outcome: {
    run: ConversationRun;
    outcome: "dispatched" | "need-human" | "complete" | "rejected" | "failed" | "skipped";
    reason?: string;
    memberTurns?: MemberTurnRecord[];
  }): void {
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-run-changed", run: outcome.run });
    for (const memberTurn of outcome.memberTurns ?? []) {
      emitConversationProductEvent(this.onProductEvent, { type: "member-turn-started", run: outcome.run, memberTurn });
    }
  }

  async teardownDirectConversation(botId: string): Promise<void> {
    this.assertOpen();
    const bot = this.bots.getBot(botId);
    const timestamp = this.now().toISOString();
    const planned = this.planDirect(bot);
    const conversationId = planned.conversation.id;
    await this.bots.runLifecycle(botId, async () => {
      // Validate every ownership signal before making teardown externally visible.
      // A contradiction must leave the Conversation active and all physical state intact.
      // A group-controller row pointing at this Direct root is a cross-kind
      // contradiction: Direct teardown owns no controller release path, and
      // deleting the Direct metadata would orphan the hidden session.
      this.assertNoDirectControllerResidue(botId, conversationId);
      this.ownedAliases(botId, conversationId);
      this.store.markConversationDeleting(conversationId, timestamp);
      await this.markAppStateDeleting(conversationId);
    });
    await this.afterTeardownMarkedDeleting?.();

    const runs = this.store.listRuns(conversationId);
    for (const run of runs) {
      if (this.isUnsettledRun(run.state)) {
        await this.cancelRunAndAbortRouting(run.id);
      }
    }
    await this.dispatcher.flushOwnedClaimLeases();
    this.store.recoverExpiredClaims(this.now().toISOString(), { conversationId });
    const remaining = this.store.listRuns(conversationId);
    const indeterminate = this.blockingIndeterminate(remaining);
    if (indeterminate.length > 0) {
      throw new ConversationError("conversation_indeterminate", "conversation has indeterminate work", {
        runIds: indeterminate.map((run) => run.id),
      });
    }

    for (const alias of this.ownedAliases(botId, conversationId)) {
      if (this.sessions.getLogicalSessionRecord(alias)) {
        await this.releaseAlias(alias);
      }
    }

    await this.bots.runLifecycle(botId, async () => {
      await this.beforeTeardownFinalize?.();
      for (const alias of this.ownedAliases(botId, conversationId)) {
        if (this.sessions.getLogicalSessionRecord(alias)) {
          await this.releaseAlias(alias);
        }
      }
      await this.stateMutex.run(async () => {
        const next = structuredClone(this.state);
        for (const [id, binding] of Object.entries(next.bot_runtime_bindings)) {
          if (
            binding.scope === "bot-direct"
            && binding.botId === botId
            && binding.conversationId === conversationId
          ) {
            delete next.bot_runtime_bindings[id];
          }
        }
        for (const [id, topic] of Object.entries(next.conversation_topics)) {
          if (topic.conversationId === conversationId) {
            delete next.conversation_topics[id];
          }
        }
        delete next.conversations[conversationId];
        await this.persist(next);
      });
      this.store.deleteConversationRows(conversationId);
    });
  }
  /**
   * PR6 Group delete (§9.1 + §9.7): mark the Group deleting first (new Topics
   * and new Group work fail closed from there), teardown every remaining
   * Topic through the verified path, delete residual Conversation-store rows,
   * then remove the Group metadata record itself last. A Topic teardown that
   * throws (indeterminate work, release failure, ownership conflict) aborts
   * the delete with the Group row and the deleting barrier intact for retry.
   * `BotService.deleteGroup` is a separate fail-closed metadata-only API that
   * refuses while Topics/bindings/durable rows exist; this verified teardown
   * is the only path that removes the record after teardown, never
   * `BotService.deleteGroup`.
   */
  async teardownGroupConversation(conversationId: string): Promise<void> {
    const operationId = lifecycleOperationId("group-teardown", conversationId);
    this.startLifecycle(operationId, "group-teardown", conversationId, conversationId);
    try {
      await this.teardownGroupConversationBody(conversationId);
      this.completeLifecycle(operationId, "group-teardown", conversationId, conversationId);
    } catch (error) {
      this.failLifecycle(operationId, error);
      throw error;
    }
  }

  private async teardownGroupConversationBody(conversationId: string): Promise<void> {
    this.assertOpen();
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind !== "group") {
      throw new ConversationError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
    }
    // Pre-checks before anything destructive: the provisional controller
    // scope has no verified release path, so its residue must block the
    // delete while every Topic row and durable row still exists; likewise an
    // unattributable group-member owner proves nothing about which root
    // owns it, so deleting Topics/rows first could strand it. Both
    // re-check at finalize (a row could land mid-teardown).
    this.assertNoGroupControllerResidue(conversationId);
    this.assertNoUnattributableGroupMemberSessions();
    // Barrier first: once the Group is marked deleting, createGroupTopic and
    // any new Group work fail closed, so no Topic created concurrently can
    // outlive this teardown and become an orphan. Mirrors
    // teardownDirectConversation (SQLite barrier authoritative for
    // accept/dispatch; AppState lifecycle flag is bounded metadata).
    const timestamp = this.now().toISOString();
    this.store.markConversationDeleting(conversationId, timestamp);
    await this.markAppStateDeleting(conversationId);
    await this.afterTeardownMarkedDeleting?.();
    // Re-enumerate Topics after the barrier: a Topic created just before the
    // barrier landed is still torn down here instead of orphaned.
    const topics = Object.values(this.state.conversation_topics)
      .filter((topic) => topic.conversationId === conversationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const topic of topics) {
      await this.teardownGroupTopic(conversationId, topic.id);
    }
    // Ghost-topic durable work: runs whose Topic metadata is already gone
    // (missing-Topic rows) never entered teardownGroupTopic above. Cancel
    // every non-terminal run and reconcile to terminal before deleting rows —
    // deleting live work with the cleanup root would strand it with no
    // cancel/reconcile entrypoint.
    const ghostRuns = this.store.listRuns(conversationId)
      .filter((run) => this.isUnsettledRun(run.state));
    for (const run of ghostRuns) {
      await this.cancelRunAndAbortRouting(run.id);
    }
    await this.dispatcher.flushOwnedClaimLeases();
    this.store.recoverExpiredClaims(this.now().toISOString(), { conversationId });
    const unsettled = this.store.listRuns(conversationId)
      .filter((run) => this.isUnsettledRun(run.state));
    if (unsettled.length > 0) {
      throw new ConversationError("conversation_not_settled", "group has unsettled runs", {
        runIds: unsettled.map((run) => run.id),
      });
    }
    const ghostIndeterminate = this.blockingIndeterminate(this.store.listRuns(conversationId));
    if (ghostIndeterminate.length > 0) {
      throw new ConversationError("conversation_indeterminate", "group has indeterminate work", {
        runIds: ghostIndeterminate.map((run) => run.id),
      });
    }
    // releaseGroupResidue runs production strict physical release, which
    // can throw session_release_failed while the LogicalSession still
    // exists. Deleting ConversationStore rows first would make that
    // failure half-destructive (Group row + binding/session survive for
    // retry, but Run/message history is already gone). Release first so a
    // physical failure leaves durable history intact; a later row-cleanup
    // failure still leaves Group + barrier + rows for a clean retry.
    // Final residue fence: no group-member binding or owned session may
    // survive the Group record. Ghost-topic bindings/sessions (Topic row
    // already gone) and binding-less crash-window owners are all covered —
    // either verified-released here or fail closed with barrier intact.
    // (Controller residue was pre-checked before anything destructive and is
    // re-checked at finalize: a controller row landing mid-teardown still
    // blocks the Group record delete with the barrier intact.)
    await this.releaseGroupResidue(conversationId);
    await this.beforeWorktreeCleanup?.(conversationId);
    // Store rows AFTER verified release, BEFORE the Group record: if
    // deleteConversationRows throws (or the process crashes between the two
    // steps), the Group row and the deleting barrier are still present, so
    // teardown is retryable and the fail-closed BotService.deleteGroup guard
    // still sees the durable rows. Deleting the record first would strand
    // rows no guard can see.
    this.store.deleteConversationRows(conversationId);
    await this.stateMutex.run(async () => {
      await this.beforeTeardownFinalize?.();
      this.assertNoGroupResidue(conversationId);
      this.assertNoGroupControllerResidue(conversationId);
      this.assertNoUnattributableGroupMemberSessions();
      const next = structuredClone(this.state);
      delete next.conversations[conversationId];
      await this.persist(next);
    });
  }

  /**
   * Provisional group-controller bindings/sessions have no verified release
   * path (no controller runtime exists yet). Block the Group delete while
   * any reference this Group — by live binding row, by exact session owner,
   * by binding-resolved partial owner, or by a topicId that names a live
   * Topic of this Group — instead of orphaning hidden state the schema keeps
   * accepting.
   */
  private assertNoGroupControllerResidue(conversationId: string): void {
    // A controller owner that proves NO link to this Group is not this
    // Group's residue; one that proves nothing either way (no conversation,
    // no live binding, no live topic link) cannot be attributed — but it
    // also must never survive the loss of its possible cleanup roots. Fail
    // those closed globally so a delete can never drop a root silently.
    this.assertNoAmbiguousGroupControllerSessions();
    const bindings = Object.values(this.state.bot_runtime_bindings).filter(
      (binding) => binding.scope === "group-controller" && binding.conversationId === conversationId,
    );
    const groupTopicIds = new Set(
      Object.values(this.state.conversation_topics)
        .filter((topic) => topic.conversationId === conversationId)
        .map((topic) => topic.id),
    );
    const sessions = Object.values(this.state.sessions).filter((session) => {
      const owner = session.owner;
      if (owner?.kind !== "group-controller") {
        return false;
      }
      if (owner.conversationId !== undefined) {
        return owner.conversationId === conversationId;
      }
      const bound = owner.bindingId !== undefined
        ? this.state.bot_runtime_bindings[owner.bindingId]
        : undefined;
      if (bound !== undefined) {
        return bound.conversationId === conversationId;
      }
      // No conversation and no live binding to resolve through: a topicId
      // naming a live Topic of this Group still proves attribution.
      return owner.topicId !== undefined && groupTopicIds.has(owner.topicId);
    });
    if (bindings.length === 0 && sessions.length === 0) {
      return;
    }
    throw new ConversationError(
      "group_has_controller",
      `group "${conversationId}" has provisional controller runtime with no verified release path`,
      {
        bindingIds: bindings.map((binding) => binding.id),
        sessionAliases: sessions.map((session) => session.alias),
      },
    );
  }
  /**
   * Global fail-closed for unattributable controller owners: no
   * conversationId, no live binding to resolve through, and no topicId
   * naming a live Topic. Such an owner proves nothing about which Group it
   * belongs to — deleting ANY Group/Topic could strand it as a permanent
   * hidden session. Block every verified Group delete until an operator
   * repairs or explicitly releases it.
   */
  private assertNoAmbiguousGroupControllerSessions(): void {
    const blocked = Object.values(this.state.sessions).filter((session) => {
      const owner = session.owner;
      if (owner?.kind !== "group-controller") {
        return false;
      }
      if (owner.conversationId !== undefined) {
        return false;
      }
      const bound = owner.bindingId !== undefined
        ? this.state.bot_runtime_bindings[owner.bindingId]
        : undefined;
      if (bound !== undefined) {
        return false;
      }
      if (owner.topicId === undefined) {
        return true;
      }
      return this.state.conversation_topics[owner.topicId] === undefined;
    });
    if (blocked.length === 0) {
      return;
    }
    throw new ConversationError(
      "ambiguous_controller_ownership",
      `activation blocked: ${blocked.length} group-controller session(s) with unattributable ownership require operator recovery`,
      {
        sessions: blocked.map((session) => ({
          alias: session.alias,
          bindingId: session.owner?.bindingId,
          conversationId: session.owner?.conversationId,
          topicId: session.owner?.topicId,
        })),
      },
    );
  }
  /**
   * Topic-scoped controller fence: the same residue rules as the Group
   * fence, narrowed to one Topic. A controller binding on this exact
   * (conversation, topic) pair, an exact owner triple, a binding-resolved
   * partial owner, or a conversation-less partial owner naming this topicId
   * all block the Topic teardown — the Topic row is the only cleanup root a
   * topicId-linked partial owner can prove. The global ambiguous gate also
   * applies: an owner proving nothing either way blocks every verified
   * delete, Topic or Group.
   */
  private assertNoTopicControllerResidue(conversationId: string, topicId: string): void {
    this.assertNoAmbiguousGroupControllerSessions();
    const bindings = Object.values(this.state.bot_runtime_bindings).filter(
      (binding) => binding.scope === "group-controller"
        && binding.conversationId === conversationId
        && binding.topicId === topicId,
    );
    const sessions = Object.values(this.state.sessions).filter((session) => {
      const owner = session.owner;
      if (owner?.kind !== "group-controller") {
        return false;
      }
      if (owner.conversationId !== undefined) {
        if (owner.conversationId !== conversationId) {
          return false;
        }
        // Exact triple on this Group: an absent topicId cannot prove THIS
        // topic, so only an exact topicId match fences the Topic teardown.
        return owner.topicId === topicId;
      }
      const bound = owner.bindingId !== undefined
        ? this.state.bot_runtime_bindings[owner.bindingId]
        : undefined;
      if (bound !== undefined) {
        return bound.conversationId === conversationId && bound.topicId === topicId;
      }
      return owner.topicId !== undefined && owner.topicId === topicId;
    });
    if (bindings.length === 0 && sessions.length === 0) {
      return;
    }
    throw new ConversationError(
      "group_has_controller",
      `topic "${topicId}" has provisional controller runtime with no verified release path`,
      {
        bindingIds: bindings.map((binding) => binding.id),
        sessionAliases: sessions.map((session) => session.alias),
      },
    );
  }
  /**
   * Direct cross-kind contradiction fence: a group-controller row is only
   * valid against a Group root, so any controller binding/session that
   * resolves to this Direct Conversation (or one of its Topics) is corrupt
   * ownership. Verified Direct teardown owns no controller release path —
   * fail closed before the deleting barrier instead of orphaning the hidden
   * session when the Direct metadata is deleted. Runs inside the Bot gate
   * alongside ownedAliases so the check is linearizable with the barrier.
   * The global ambiguous gate applies too: an unattributable controller
   * owner blocks every verified delete, Direct included.
   */
  private assertNoDirectControllerResidue(botId: string, conversationId: string): void {
    this.assertNoAmbiguousGroupControllerSessions();
    const directTopicIds = new Set(
      Object.values(this.state.conversation_topics)
        .filter((topic) => topic.conversationId === conversationId)
        .map((topic) => topic.id),
    );
    const bindings = Object.values(this.state.bot_runtime_bindings).filter(
      (binding) => binding.scope === "group-controller"
        && (binding.conversationId === conversationId
          || (binding.topicId !== undefined && directTopicIds.has(binding.topicId))),
    );
    const sessions = Object.values(this.state.sessions).filter((session) => {
      const owner = session.owner;
      if (owner?.kind !== "group-controller") {
        return false;
      }
      if (owner.conversationId !== undefined) {
        // Conversation-exact fences, full stop: the Conversation row itself
        // is the cleanup root this teardown deletes. A stale/synthetic
        // topicId alongside is more contradiction evidence, never a pass —
        // same rule as the Group fence.
        return owner.conversationId === conversationId;
      }
      const bound = owner.bindingId !== undefined
        ? this.state.bot_runtime_bindings[owner.bindingId]
        : undefined;
      if (bound !== undefined) {
        return bound.conversationId === conversationId
          || (bound.topicId !== undefined && directTopicIds.has(bound.topicId));
      }
      return owner.topicId !== undefined && directTopicIds.has(owner.topicId);
    });
    if (bindings.length === 0 && sessions.length === 0) {
      return;
    }
    throw new ConversationError(
      "runtime_ownership_conflict",
      `direct conversation "${conversationId}" (bot "${botId}") has contradictory group-controller runtime with no verified release path`,
      {
        bindingIds: bindings.map((binding) => binding.id),
        sessionAliases: sessions.map((session) => session.alias),
      },
    );
  }
  /**
   * Release every group-member runtime residue for a Group whose Topics are
   * all gone: live bindings (alias+id verified), exact binding-less owners,
   * and legacy partial owners resolvable through a same-group binding.
   * Rootless orphans (missing Topic row, kept by load reconcile with their
   * ownership intact) sweep here too: their owner triple still names this
   * Group, so they release by alias instead of stranding. Contradictory or
   * unresolvable residue fails closed for retry.
   */
  private async releaseGroupResidue(conversationId: string): Promise<void> {
    // Validate-then-mutate: classify EVERY binding/session clue BEFORE
    // deleting any binding row. A stale-looking binding (both alias and
    // logical-id axes missing) may still be the only ownership clue for a
    // bindingId-only partial session — deleting it first would make the
    // later session scan (and the finalize assert) unable to attribute the
    // session, orphaning a hidden session under a deleted Group. So: plan
    // the full release set first, fail closed on any ambiguity, and only
    // then release/delete.
    const bindings = Object.values(this.state.bot_runtime_bindings).filter(
      (binding): binding is GroupMemberRuntimeBinding => binding.scope === "group-member"
        && binding.conversationId === conversationId,
    );
    for (const binding of bindings) {
      const ownership = classifyGroupMemberBindingOwnership(
        binding,
        binding.botId,
        binding.conversationId,
        binding.topicId,
      );
      if (ownership !== "owned") {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member binding ownership metadata is contradictory",
          { binding },
        );
      }
    }
    // Every group-member session naming a binding of THIS group — even
    // triple-less — is collected per binding. A binding row is an ownership
    // clue for ALL of its referrers, not just its primary session: the plan
    // below requires each binding to have exactly one referrer (its live
    // primary), so a hidden secondary owner can never be orphaned by
    // deleting the clue out from under it.
    const ownerRefsByBinding = new Map<string, string[]>();
    for (const [key, session] of Object.entries(this.state.sessions)) {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member" || owner.bindingId === undefined) {
        continue;
      }
      const bound = this.state.bot_runtime_bindings[owner.bindingId];
      if (bound?.scope === "group-member" && bound.conversationId === conversationId) {
        const list = ownerRefsByBinding.get(owner.bindingId) ?? [];
        list.push(key);
        ownerRefsByBinding.set(owner.bindingId, list);
      }
    }
    const ownerRefs = new Set(ownerRefsByBinding.keys());
    // delete closed (mirrors the controller ambiguous gate): no
    // conversationId, no live binding to resolve through, and no canonical
    // triple means no teardown path can prove which root owns them —
    // deleting any Group could strand them as permanent hidden sessions.
    this.assertNoUnattributableGroupMemberSessions();
    type ReleasePlan =
      | { kind: "stale-binding"; bindingId: string }
      | { kind: "release-session"; alias: string; bindingId: string };
    const plan: ReleasePlan[] = [];
    for (const binding of bindings) {
      const byAlias = this.sessions.getLogicalSessionRecord(binding.sessionAlias);
      const byIdMatches = Object.entries(this.state.sessions)
        .filter(([, session]) => session.logical_session_id === binding.logicalSessionId)
        .map(([key]) => key);
      if (!byAlias && byIdMatches.length === 0) {
        // Both axes missing is harmless ONLY when no session references
        // this binding: otherwise the binding row is the sole attribution
        // clue for a bindingId-only partial owner (validated above as
        // either exact/canonical or already failed closed).
        if (ownerRefs.has(binding.id)) {
          throw new ConversationError(
            "runtime_ownership_conflict",
            "group member binding is the sole ownership clue for a partial session and cannot be dropped",
            { binding },
          );
        }
        plan.push({ kind: "stale-binding", bindingId: binding.id });
        continue;
      }
      if (
        !byAlias
        || byIdMatches.length !== 1
        || byIdMatches[0] !== binding.sessionAlias
        || classifyGroupMemberBindingSessionLink(
          binding,
          byAlias,
          binding.id,
          binding.botId,
          binding.conversationId,
          binding.topicId,
        ) !== "owned"
      ) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member binding/session link is contradictory",
          { binding, sessionAlias: byAlias?.alias },
        );
      }
      // Every OTHER session naming this bindingId must not exist: a second
      // referrer (partial, shadow, or duplicate) would lose its only
      // attribution clue when the binding row is deleted after the release.
      // Fail closed with zero mutation. (The live primary always names its
      // own bindingId, so healthy bindings show exactly one extra
      // self-referrer beyond the primary itself — filter it out.)
      const referrers = (ownerRefsByBinding.get(binding.id) ?? []).filter(
        (key) => key !== binding.sessionAlias,
      );
      if (referrers.length > 0) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member binding has more than one session owner and cannot be released",
          { binding, referrers },
        );
      }
      plan.push({ kind: "release-session", alias: binding.sessionAlias, bindingId: binding.id });
    }
    for (const step of plan) {
      if (step.kind === "stale-binding") {
        await this.deleteBindingRow(step.bindingId);
      } else {
        await this.releaseAlias(step.alias);
        await this.deleteBindingRow(step.bindingId);
      }
    }
    await this.releaseGroupResidueSessions(conversationId);
  }

  /**
   * Global fail-closed for unattributable group-member owners: no
   * conversationId, no live binding to resolve through, and no canonical
   * triple. Mirrors assertNoAmbiguousGroupControllerSessions — such an
   * owner proves nothing about which Group it belongs to, so deleting any
   * Group could strand it as a permanent hidden session. Block every
   * destructive Group delete until an operator repairs or explicitly
   * releases it. (Activation already blocks these via
   * assertNoAmbiguousGroupMemberSessions; this is the destructive-path
   * counterpart.)
   */
  private assertNoUnattributableGroupMemberSessions(): void {
    const blocked = Object.entries(this.state.sessions).filter(([key, session]) => {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member") {
        return false;
      }
      if (owner.conversationId !== undefined) {
        return false;
      }
      const bound = owner.bindingId !== undefined
        ? this.state.bot_runtime_bindings[owner.bindingId]
        : undefined;
      if (bound !== undefined) {
        return false;
      }
      // Binding-less without a conversation proves nothing about which
      // Group owns the session — even a canonical-looking triple needs a
      // live Group/Topic row or binding to attribute it, and neither
      // exists here. (A session WITH a conversationId is that Group's
      // problem, handled by its own teardown; a session WITH a live
      // binding resolved above.)
      return true;
    });
    if (blocked.length === 0) {
      return;
    }
    throw new ConversationError(
      "ambiguous_group_ownership",
      `teardown blocked: ${blocked.length} group-member session(s) with unattributable ownership require operator recovery`,
      {
        sessions: blocked.map(([key, session]) => ({
          alias: key,
          bindingId: session.owner?.bindingId,
          botId: session.owner?.botId,
          conversationId: session.owner?.conversationId,
          topicId: session.owner?.topicId,
        })),
      },
    );
  }

  /**
   * Remove one binding row under the shared mutex. Callers hold no mutex
   * here (releaseAlias re-enters session removal); the re-check inside the
   * critical section keeps a concurrent deleter from resurrecting state.
   */
  private async deleteBindingRow(bindingId: string): Promise<void> {
    if (!this.state.bot_runtime_bindings[bindingId]) {
      return;
    }
    await this.stateMutex.run(async () => {
      if (!this.state.bot_runtime_bindings[bindingId]) {
        return;
      }
      const next = structuredClone(this.state);
      delete next.bot_runtime_bindings[bindingId];
      await this.persist(next);
    });
  }

  private async releaseGroupResidueSessions(conversationId: string): Promise<void> {
    // Re-read: releaseAlias mutates live state.
    for (const [key, session] of Object.entries(this.state.sessions)) {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member") {
        continue;
      }
      const inGroup = owner.conversationId === conversationId
        || (owner.conversationId === undefined
          && owner.bindingId !== undefined
          && this.state.bot_runtime_bindings[owner.bindingId]?.conversationId === conversationId);
      if (!inGroup) {
        continue;
      }
      // Exact binding-less crash-window owner: bindingId must be the
      // canonical id for its triple (destructive authority, same rule as
      // groupMemberAliases). Anything else fails closed. The Topic row may
      // be gone (rootless orphan kept by load reconcile): the triple still
      // names this Group, so release by alias — no Topic-row gate here,
      // only ownership proof.
      if (
        owner.botId === undefined
        || owner.conversationId === undefined
        || owner.topicId === undefined
        || owner.bindingId !== createScopedGroupMemberBindingId(owner.conversationId, owner.topicId, owner.botId)
      ) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member session ownership metadata is contradictory",
          { alias: session.alias, owner: session.owner },
        );
      }
      await this.releaseAlias(key);
    }
  }

  private assertNoGroupResidue(conversationId: string): void {
    const bindings = Object.values(this.state.bot_runtime_bindings).filter(
      (binding) => binding.scope === "group-member" && binding.conversationId === conversationId,
    );
    if (bindings.length > 0) {
      throw new ConversationError(
        "group_has_runtime",
        `group "${conversationId}" still has runtime bindings`,
        { bindingIds: bindings.map((binding) => binding.id) },
      );
    }
    const sessions = Object.values(this.state.sessions).filter((session) => {
      const owner = session.owner;
      if (owner?.kind !== "group-member") {
        return false;
      }
      if (owner.conversationId !== undefined) {
        return owner.conversationId === conversationId;
      }
      const bound = owner.bindingId !== undefined
        ? this.state.bot_runtime_bindings[owner.bindingId]
        : undefined;
      return bound !== undefined && bound.conversationId === conversationId;
    });
    if (sessions.length > 0) {
      throw new ConversationError(
        "group_has_runtime",
        `group "${conversationId}" still has member sessions`,
        { sessionAliases: sessions.map((session) => session.alias) },
      );
    }
  }
  /**
   * PR6 Group Topic teardown (§9.7): mark deleting → stop/settle active Runs
   * → release all member runtimes → remove bindings → remove
   * Conversation-store rows → remove Topic metadata. Failure at any step
   * leaves the deleting barrier in place so teardown is retryable. No Router
   * or controller session exists in PR6; only group-member bindings are
   * released. A contradictory binding/session link fails closed and leaves
   * everything in place for retry.
   */
  async teardownGroupTopic(conversationId: string, topicId: string, requestId?: string): Promise<void> {
    this.assertOpen();
    this.requireGroupTopic(conversationId, topicId);
    // Pre-checks before the deleting barrier: a provisional controller row
    // attributing to this Topic is that Topic's only cleanup root, and an
    // unattributable group-member owner could be stranded by deleting this
    // Topic's rows. The Group fence cannot help here — this is a public
    // Control/RPC path that never passes through it. Fail closed while the
    // Topic row still exists; the finalize gate re-checks rows landing
    // mid-teardown.
    this.assertNoTopicControllerResidue(conversationId, topicId);
    this.assertNoUnattributableGroupMemberSessions();
    const timestamp = this.now().toISOString();
    // Linearize against member materialization: hold every involved Bot
    // lifecycle gate WHILE setting the deleting barrier, so no materializer
    // can be inside session work when the barrier lands. A materializer that
    // already holds its gate runs first and its session is swept below; one
    // that arrives later queues behind the barrier section and then fails
    // closed on the deleting check. Gates are per-Bot and never hold the
    // shared daemon mutex, so session work inside cannot deadlock.
    const preBotIds = this.groupTopicMemberBotIds(conversationId, topicId);
    await this.bots.runLifecycleAll(preBotIds, async () => {
      this.groupMemberAliases(conversationId, topicId);
      this.store.markTopicDeleting(topicId, conversationId, timestamp);
      await this.stateMutex.run(async () => {
        const topic = this.state.conversation_topics[topicId];
        if (topic && topic.conversationId === conversationId && topic.status === "active") {
          const next = structuredClone(this.state);
          next.conversation_topics[topicId] = { ...topic, status: "deleting", updatedAt: timestamp };
          await this.persist(next);
        }
      });
    });
    await this.afterTeardownMarkedDeleting?.();
    const runs = this.store.listRuns(conversationId, topicId);
    for (const run of runs) {
      if (this.isUnsettledRun(run.state)) {
        await this.cancelRunAndAbortRouting(run.id);
      }
    }
    await this.dispatcher.flushOwnedClaimLeases();
    this.store.recoverExpiredClaims(this.now().toISOString(), { conversationId, topicId });
    const remaining = this.store.listRuns(conversationId, topicId);
    const blocking = remaining.filter((run) => this.isUnsettledRun(run.state));
    if (blocking.length > 0) {
      // Any non-terminal survivor (e.g. an automatic Run awaiting routing
      // after cancel, or a still-running member) fails closed: releasing
      // member sessions while a Run can still execute would strand or
      // orphan live runtime ownership.
      throw new ConversationError("conversation_not_settled", "topic has unsettled runs", {
        runIds: blocking.map((run) => run.id),
      });
    }
    const indeterminate = this.blockingIndeterminate(remaining);
    if (indeterminate.length > 0) {
      throw new ConversationError("conversation_indeterminate", "topic has indeterminate work", {
        runIds: indeterminate.map((run) => run.id),
      });
    }
    // Physical/session release runs OUTSIDE the shared daemon mutex: the
    // production release path re-enters it (SessionService.removeSession),
    // and the mutex is non-reentrant. The barrier section above already
    // drained in-flight materializers, so no new owned session can appear
    // here; a survivor is a late write from before the drain (release it
    // now) or contradictory metadata (throws, barrier stays for retry).
    for (const alias of this.groupMemberAliases(conversationId, topicId)) {
      if (this.sessions.getLogicalSessionRecord(alias)) {
        await this.releaseAlias(alias);
      }
    }
    await this.beforeTeardownFinalize?.();
    for (const alias of this.groupMemberAliases(conversationId, topicId)) {
      if (this.sessions.getLogicalSessionRecord(alias)) {
        await this.releaseAlias(alias);
      }
    }
    // Final metadata deletion holds every member gate (recomputed now, so a
    // membership edit or late materializer that landed after the barrier is
    // covered) and re-sweeps ownership inside the gate before deleting
    // metadata: a late session that appeared after the earlier sweeps is
    // released here, not orphaned. The section performs session release
    // OUTSIDE the shared mutex (non-reentrant production path); only the
    // final metadata write holds it.
    await this.bots.runLifecycleAll(
      this.groupTopicMemberBotIds(conversationId, topicId),
      async () => {
        for (const alias of this.groupMemberAliases(conversationId, topicId)) {
          if (this.sessions.getLogicalSessionRecord(alias)) {
            await this.releaseAlias(alias);
          }
        }
        await this.beforeWorktreeCleanup?.(conversationId, topicId);
        await this.stateMutex.run(async () => {
          // A controller row attributing to this Topic has no release path:
          // check INSIDE the final mutex with the Group path's atomicity — a
          // controller row written through the same mutex after the gate
          // check must still block the Topic row delete in the same critical
          // section. Fail closed before deleting the Topic row — the only
          // cleanup root a topicId-linked partial owner can prove. The
          // unattributable member gate joins it: deleting this Topic's rows
          // could strand an owner that proves nothing about any root.
          this.assertNoTopicControllerResidue(conversationId, topicId);
          this.assertNoUnattributableGroupMemberSessions();
          const next = structuredClone(this.state);
          for (const [id, binding] of Object.entries(next.bot_runtime_bindings)) {
            if (
              binding.scope === "group-member"
              && binding.conversationId === conversationId
              && binding.topicId === topicId
            ) {
              delete next.bot_runtime_bindings[id];
            }
          }
          this.store.deleteTopicRows(
            conversationId,
            topicId,
            requestId ? { requestId, now: this.now().toISOString() } : undefined,
          );
          delete next.conversation_topics[topicId];
          await this.persist(next);
        });
      },
    );
    // No per-topic tombstone exists: broadcast the coarse refetch so every
    // Relay/plugin consumer drops its stale Topic snapshot. Only after the
    // final gate succeeds — a throw above leaves metadata intact for retry.
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
  }

  /**
   * Every Bot whose lifecycle gate can mint a session for this Topic: bound
   * members, crash-window session owners, and the full group membership as a
   * backstop for members with no runtime yet.
   */
  private groupTopicMemberBotIds(conversationId: string, topicId: string): string[] {
    return [...new Set([
      ...Object.values(this.state.bot_runtime_bindings)
        .filter((binding): binding is GroupMemberRuntimeBinding => binding.scope === "group-member"
          && binding.conversationId === conversationId
          && binding.topicId === topicId)
        .map((binding) => binding.botId),
      ...Object.values(this.state.sessions)
        .filter((session) => session.owner?.kind === "group-member"
          && (session.owner.conversationId === undefined || session.owner.conversationId === conversationId)
          && (session.owner.topicId === undefined || session.owner.topicId === topicId)
          && session.owner.botId !== undefined)
        .map((session) => session.owner!.botId!),
      ...(this.state.conversations[conversationId]?.botIds ?? []),
    ])];
  }
  /**
   * Owned member aliases for one Group Topic. Mirrors direct `ownedAliases`:
   * pass 1 walks bindings with an alias+id cross-check (missing on both axes
   * is a harmless stale binding removed by finalization; a partial or
   * mismatched link fails closed), and pass 2 walks every session so a
   * binding-less crash-window owner (session persisted, binding never
   * published) is still released. Any contradiction throws and leaves all
   * physical state intact for retry.
   *
   * Destructive authority is deliberately narrow: a legacy owner that omits
   * scope fields ({ kind, bindingId } only) is NEVER sufficient to release.
   * Group has no safe default scope to guess, so a binding-less session must
   * carry complete botId/conversationId/topicId AND its bindingId must equal
   * the canonical id for that triple. When a binding row exists for the
   * owner's bindingId, that binding must classify as owned for the TARGET
   * triple — a foreign binding (another Group/Topic) is skipped, a conflict
   * fails closed. Otherwise Topic A could release Topic B's session through
   * a partial legacy owner while pass 1 correctly ignores B's binding.
   */
  private groupMemberAliases(conversationId: string, topicId: string): string[] {
    const aliases = new Set<string>();
    const allEntries = Object.entries(this.state.sessions);
    const allSessions = allEntries.map(([, session]) => session);
    for (const binding of Object.values(this.state.bot_runtime_bindings)) {
      if (
        binding.scope !== "group-member"
        || binding.conversationId !== conversationId
        || binding.topicId !== topicId
      ) {
        continue;
      }
      const ownership = classifyGroupMemberBindingOwnership(
        binding,
        binding.botId,
        conversationId,
        topicId,
      );
      if (ownership === "conflict") {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member binding ownership metadata is contradictory",
          { binding },
        );
      }
      if (ownership !== "owned") {
        continue;
      }
      const byAlias = this.state.sessions[binding.sessionAlias];
      const byIdMatches = allEntries
        .filter(([, session]) => session.logical_session_id === binding.logicalSessionId)
        .map(([key]) => key);
      if (!byAlias && byIdMatches.length === 0) {
        continue;
      }
      if (byAlias) {
        assertSessionKeyMatchesAlias(binding.sessionAlias, byAlias);
      }
      for (const key of byIdMatches) {
        assertSessionKeyMatchesAlias(key, this.state.sessions[key]!);
      }
      if (
        !byAlias
        || byIdMatches.length !== 1
        || byIdMatches[0] !== binding.sessionAlias
        || classifyGroupMemberBindingSessionLink(
          binding,
          byAlias,
          binding.id,
          binding.botId,
          conversationId,
          topicId,
        ) !== "owned"
      ) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member binding/session link is contradictory",
          { binding, sessionAlias: byAlias?.alias },
        );
      }
      aliases.add(binding.sessionAlias);
    }
    for (const [key, session] of allEntries) {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member") {
        continue;
      }
      const bound = this.state.bot_runtime_bindings[owner.bindingId];
      if (bound) {
        // A live binding row pins the true triple. Classify it against THIS
        // teardown target: foreign means another Topic's session — skip.
        // Conflict means contradictory metadata — fail closed for retry.
        // A non-group-member row under the same id is foreign by definition.
        if (bound.scope !== "group-member") {
          continue;
        }
        const targetOwnership = classifyGroupMemberBindingOwnership(bound, bound.botId, conversationId, topicId);
        if (targetOwnership !== "owned") {
          if (targetOwnership === "conflict") {
            throw new ConversationError(
              "runtime_ownership_conflict",
              "group member session binding metadata is contradictory",
              { alias: session.alias, owner: session.owner },
            );
          }
          continue;
        }
        // The binding belongs to this triple: the session must link to it
        // exactly, with complete scope fields — no legacy guessing.
        if (
          owner.botId === undefined
          || owner.conversationId === undefined
          || owner.topicId === undefined
          || classifyGroupMemberBindingSessionLink(
            bound,
            session,
            bound.id,
            bound.botId,
            conversationId,
            topicId,
          ) !== "owned"
        ) {
          throw new ConversationError(
            "runtime_ownership_conflict",
            "group member session ownership metadata is contradictory",
            { alias: session.alias, owner: session.owner },
          );
        }
        aliases.add(key);
        continue;
      }
      // A partial legacy owner ({ kind, bindingId } only) can never prove
      // which triple it belongs to, so it is skipped here — never released.
      if (
        owner.botId === undefined
        || owner.conversationId === undefined
        || owner.topicId === undefined
        || owner.conversationId !== conversationId
        || owner.topicId !== topicId
      ) {
        continue;
      }
      if (owner.bindingId !== createScopedGroupMemberBindingId(conversationId, topicId, owner.botId)) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "group member session ownership metadata is contradictory",
          { alias: session.alias, owner: session.owner },
        );
      }
      aliases.add(key);
    }
    return [...aliases];
  }

  private emitAcceptProjection(accepted: AcceptRequestResult): void {
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-message", message: accepted.message });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-run-changed", run: accepted.run });
  }

  private requireConversation(conversationId: string): ConversationRecord {
    const existing = this.state.conversations[conversationId];
    if (existing) {
      return existing;
    }
    for (const bot of this.bots.listBots()) {
      const planned = this.planDirect(bot);
      if (planned.conversation.id === conversationId) {
        return planned.conversation;
      }
    }
    throw new ConversationError("conversation_not_found", `conversation "${conversationId}" does not exist`);
  }

  private presentDirect(conversation: ConversationRecord): ConversationRecord {
    const botId = conversation.botIds[0];
    if (conversation.kind !== "bot" || !botId) {
      return conversation;
    }
    const bot = this.state.bots[botId];
    if (!bot) {
      return conversation;
    }
    return presentDirectConversation(conversation, bot);
  }

  private withDurableGeneration(topic: ConversationTopic): ConversationTopic {
    const durable = this.store.topicContextGeneration(topic.id);
    if (durable <= topicContextGeneration(topic)) {
      return topic;
    }
    return { ...topic, contextGeneration: durable };
  }

  private presentDefaultTopic(topic: ConversationTopic, conversation: ConversationRecord): ConversationTopic {
    const botId = conversation.botIds[0];
    if (conversation.kind !== "bot" || !botId) {
      return topic;
    }
    const bot = this.state.bots[botId];
    if (!bot) {
      return topic;
    }
    return presentDefaultDirectTopic(topic, bot);
  }

  private planDirect(bot: Pick<BotProfile, "id" | "name" | "createdAt" | "updatedAt">) {
    return planDirectConversation(this.state, {
      botId: bot.id,
      title: bot.name,
      createdAt: bot.createdAt,
      updatedAt: bot.updatedAt,
    });
  }

  private resolveDirectBotId(conversationId: string): string {
    const conversation = this.requireConversation(conversationId);
    const botId = conversation.botIds[0];
    if (conversation.kind !== "bot" || conversation.botIds.length !== 1 || !botId) {
      throw new ConversationError(
        "conversation_not_direct",
        "conversation is not a Direct Bot conversation",
      );
    }
    return botId;
  }

  private nextTopicId(): string {
    const id = this.createTopicIdFn();
    return id.startsWith("topic_") ? id : createTopicId(() => id);
  }

  private assertConversationNotDeleting(conversationId: string): void {
    if (
      this.store.isConversationDeleting(conversationId)
      || this.state.conversations[conversationId]?.lifecycle === "deleting"
    ) {
      throw new ConversationError("conversation_deleting", "conversation is deleting");
    }
  }

  private assertForkSourceNotTearingDown(conversationId: string, topicId: string): void {
    if (
      this.store.isConversationDeleting(conversationId)
      || this.store.isTopicDeleting(topicId)
      || this.store.isTopicResetting(topicId)
    ) {
      throw new ConversationError(
        this.store.isTopicResetting(topicId) ? "topic_resetting" : "conversation_deleting",
        "conversation is deleting",
      );
    }
  }

  private async markAppStateDeleting(conversationId: string): Promise<void> {
    await this.stateMutex.run(async () => {
      const conversation = this.state.conversations[conversationId];
      if (!conversation) {
        return;
      }
      const next = structuredClone(this.state);
      next.conversations[conversationId] = {
        ...conversation,
        lifecycle: "deleting",
        updatedAt: this.now().toISOString(),
      };
      for (const [id, topic] of Object.entries(next.conversation_topics)) {
        if (topic.conversationId === conversationId && topic.status === "active") {
          next.conversation_topics[id] = { ...topic, status: "deleting", updatedAt: this.now().toISOString() };
        }
      }
      await this.persist(next);
    });
  }

  private ownedAliases(botId: string, conversationId: string): string[] {
    const aliases = new Set<string>();
    const ownedBindingIds = new Set<string>([createDirectBindingId(botId)]);
    const ownedBindings: DirectBotRuntimeBinding[] = [];

    for (const binding of Object.values(this.state.bot_runtime_bindings)) {
      const ownership = classifyDirectBotRuntimeBindingOwnership(binding, botId, conversationId);
      if (ownership === "conflict") {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "direct runtime binding ownership metadata is contradictory",
          { botId, binding },
        );
      }
      if (ownership === "owned" && binding.scope === "bot-direct") {
        ownedBindingIds.add(binding.id);
        ownedBindings.push(binding);
      }
    }

    // A binding is only destructive authority when alias and logical id resolve to
    // one exact owned session. Missing on both axes is a harmless stale binding that
    // final cleanup may remove; any partial/mismatched link fails closed.
    // Storage identity is the map key: compare and collect keys, and fail
    // closed on key/alias disagreement before any release.
    const allEntries = Object.entries(this.state.sessions);
    for (const [key, session] of allEntries) {
      assertSessionKeyMatchesAlias(key, session);
    }
    for (const binding of ownedBindings) {
      const byAlias = this.state.sessions[binding.sessionAlias];
      const byIdMatches = allEntries
        .filter(([, session]) => session.logical_session_id === binding.logicalSessionId)
        .map(([key]) => key);
      if (!byAlias && byIdMatches.length === 0) {
        continue;
      }
      if (byAlias) {
        assertSessionKeyMatchesAlias(binding.sessionAlias, byAlias);
      }
      if (
        !byAlias
        || byIdMatches.length !== 1
        || byIdMatches[0] !== binding.sessionAlias
        || classifyDirectBotBindingSessionLink(binding, byAlias, ownedBindingIds) !== "owned"
      ) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "direct runtime binding/session link is contradictory",
          { botId, binding, sessionAlias: byAlias?.alias },
        );
      }
      aliases.add(binding.sessionAlias);
    }

    // Binding-less PR2 owners are still recoverable, but every ownership signal
    // must agree with the same target Bot/conversation.
    for (const [, session] of allEntries) {
      const ownership = classifyDirectBotSessionOwnership(
        session,
        botId,
        ownedBindingIds,
        conversationId,
      );
      if (ownership === "conflict") {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "direct session ownership metadata is contradictory",
          { botId, alias: session.alias, owner: session.owner },
        );
      }
      if (ownership === "owned") {
        aliases.add(session.alias);
      }
    }
    return [...aliases];
  }
  private async releaseAlias(alias: string): Promise<void> {
    try {
      await this.releaseOwnedSession(alias);
    } catch (error) {
      if (error instanceof ConversationError && error.code === "session_release_failed") {
        throw error;
      }
      throw new ConversationError(
        "session_release_failed",
        error instanceof Error ? error.message : String(error),
        { alias },
      );
    }
  }

  /**
   * Activation orphan sweep: release rootless group-member sessions whose
   * Conversation/Topic root is gone (load reconcile kept them with exact
   * canonical ownership as the physical cleanup handle). Runs inside
   * activateAfterConsumerLock BEFORE the first dispatcher kick, while the
   * daemon holds the consumer lock: no dispatcher can claim work for these
   * sessions, and no materializer can publish a binding for them. Any live
   * root — Group or Direct kind — exempts the candidate here: Group-rooted
   * owners belong to the ordinary teardown paths, and Direct-kind roots are
   * kind contradictions for the ambiguous gate below (never auto-release
   * under a contradiction).
   *
   * Destructive authority is the load-time canonical rule: kind +
   * botId + conversationId + topicId + canonical bindingId, with the triple
   * still rootless at sweep time (re-checked inside the Bot lifecycle gate,
   * so a concurrently recreated Group/Topic or repaired binding wins and
   * the session is left alone). The Bot gate serializes against a racing
   * materializer for the same Bot: either it publishes first (owner becomes
   * non-rootless or the alias disappears → skip) or the sweep releases
   * first (its later publish fence fails closed on the missing session).
   * Ambiguous owners (triple-less, non-canonical, or cross-kind Direct
   * root) never appear here: load keeps them hidden and
   * assertNoAmbiguousGroupMemberSessions (run right after this sweep) fails
   * activation on them instead — they need operator repair, not
   * auto-release. A release failure fails activation (consumer stays
   * unavailable) — never a silent skip.
   */
  private async recoverRootlessGroupMemberSessions(): Promise<void> {
    const candidates = Object.entries(this.state.sessions).filter(([key, session]) => {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member" || owner.botId === undefined) {
        return false;
      }
      const conversationId = owner.conversationId;
      const topicId = owner.topicId;
      if (conversationId === undefined || topicId === undefined) {
        return false;
      }
      if (owner.bindingId !== createScopedGroupMemberBindingId(conversationId, topicId, owner.botId)) {
        return false;
      }
      // Only a MISSING root is sweepable. Any live root — Group,
      // persisted-Direct, or synthetic-Direct — exempts: Group-rooted
      // owners belong to the ordinary teardown paths, and Direct-kind
      // roots (persisted or synthetic) are kind contradictions for the
      // ambiguous gate below (never auto-release under a contradiction).
      return classifyConversationRoot(this.state.conversations, this.state.conversation_topics, this.state.bots, conversationId, topicId) === "missing";
    });
    for (const [key, session] of candidates) {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member") {
        continue;
      }
      const botId = owner.botId;
      const conversationId = owner.conversationId;
      const topicId = owner.topicId;
      if (botId === undefined || conversationId === undefined || topicId === undefined) {
        continue;
      }
      const canonicalBindingId = createScopedGroupMemberBindingId(conversationId, topicId, botId);
      await this.bots.runLifecycle(botId, async () => {
        const live = this.sessions.getLogicalSessionRecord(key);
        if (!live) {
          return;
        }
        assertSessionKeyMatchesAlias(key, live);
        if (live.owner?.kind !== "group-member" || live.owner.botId !== botId) {
          return;
        }
        // Re-check rootlessness inside the gate: a concurrently recreated
        // Group/Topic (or repaired binding) restores the cleanup root, and
        // the ordinary teardown paths own it from there — never release
        // under a live root (Group, persisted-Direct, or synthetic-Direct).
        if (classifyConversationRoot(this.state.conversations, this.state.conversation_topics, this.state.bots, conversationId, topicId) !== "missing") {
          return;
        }
        if (
          live.owner?.conversationId !== conversationId
          || live.owner?.topicId !== topicId
          || live.owner?.bindingId !== canonicalBindingId
        ) {
          return;
        }
        await this.releaseAlias(key);
      });
    }
  }

  /**
   * Pre-kick authority check for durable nonterminal work (§21: the store
   * is canonical, but AppState owns the mutable authority roots). Every
   * nonterminal Run root must still have an owner that can execute it: a
   * Group root needs its live Group + Topic rows; a Direct root needs either
   * its persisted Conversation row or a live Bot planning it. A root whose
   * authority was quarantined at load (or deleted out of band) would poison
   * the drain — the dispatcher would claim it, fail materialize, and release
   * the claim back to pending forever. Fail activation with the actionable
   * roots instead; the operator restores the root or reconciles the work.
   */
  private assertNonterminalWorkHasAuthority(): void {
    // Same shared classifier as the sweep/ambiguity gates. Kind and
    // authority are separate: persisted-direct-no-authority is still a
    // Direct-kind root (never sweepable, always a cross-kind contradiction
    // for group-member owners) but has no executor, so durable work on it
    // fails activation here before the first claim/requeue loop.
    const unrooted = this.store.listNonterminalRunRoots().filter((root) => {
      const kind = classifyConversationRoot(this.state.conversations, this.state.conversation_topics, this.state.bots, root.conversationId, root.topicId);
      return kind !== "group" && kind !== "persisted-direct" && kind !== "synthetic-direct";
    });
    if (unrooted.length > 0) {
      throw new ConversationError(
        "conversation_work_unrooted",
        `activation blocked: ${unrooted.length} nonterminal run root(s) reference missing Group/Topic/Bot authority`,
        { roots: unrooted },
      );
    }
  }

  /**
   * Fail-closed gate for ambiguous group-member ownership. Runs right after
   * the canonical orphan sweep in activateAfterConsumerLock: any
   * triple-less, non-canonical, or cross-kind-Direct group-member owner
   * still present (load keeps it verbatim-hidden, so it never auto-releases)
   * blocks activation
   * with an actionable error — alias, bindingId, and the recorded
   * conversation/topic triple (or its absence). The consumer stays
   * unavailable until an operator repairs the triple from the quarantine
   * backup or explicitly releases the alias. Canonical rootless owners never
   * reach this gate (the sweep above released them); live-rooted owners are
   * owned by the ordinary teardown paths, not by activation.
   */
  private assertNoAmbiguousGroupMemberSessions(): void {
    const blocked = Object.entries(this.state.sessions).filter(([key, session]) => {
      assertSessionKeyMatchesAlias(key, session);
      const owner = session.owner;
      if (owner?.kind !== "group-member") {
        return false;
      }
      const conversationId = owner.conversationId;
      const topicId = owner.topicId;
      if (conversationId === undefined || topicId === undefined || owner.botId === undefined) {
        return true;
      }
      if (owner.bindingId !== createScopedGroupMemberBindingId(conversationId, topicId, owner.botId)) {
        return true;
      }
      // Canonical-but-still-rootless here means the sweep above skipped it
      // (repaired-then-reripped triple, or the alias vanished and reappeared
      // under the gate): that is ambiguous NOW, so block rather than assume.
      // Live-GROUP-rooted owners return false — the ordinary teardown paths
      // own them. A Direct-kind root (persisted OR synthetic) is a kind
      // contradiction: block.
      const kind = classifyConversationRoot(this.state.conversations, this.state.conversation_topics, this.state.bots, conversationId, topicId);
      if (kind !== "group") {
        return true;
      }
      return false;
    });
    if (blocked.length === 0) {
      return;
    }
    throw new ConversationError(
      "ambiguous_group_ownership",
      `activation blocked: ${blocked.length} group-member session(s) with ambiguous ownership require operator recovery`,
      {
        sessions: blocked.map(([key, session]) => ({
          alias: key,
          bindingId: session.owner?.bindingId,
          botId: session.owner?.botId,
          conversationId: session.owner?.conversationId,
          topicId: session.owner?.topicId,
        })),
      },
    );
  }

  private topicRole(conversationId: string, topicId: string): TopicRole {
    const conversation = this.requireConversation(conversationId);
    if (conversation.kind === "group") {
      return "group";
    }
    return topicId === this.defaultTopicId(conversationId) ? "default-direct" : "extra-direct";
  }

  private directTopicOrPlanned(botId: string, conversationId: string, topicId: string): ConversationTopic {
    const existing = this.state.conversation_topics[topicId];
    if (existing && existing.conversationId === conversationId) {
      return existing;
    }
    const planned = this.planDirect(this.bots.getBot(botId));
    if (topicId === planned.topic.id && planned.topic.conversationId === conversationId) {
      return planned.topic;
    }
    throw new ConversationError("topic_not_found", `topic "${topicId}" does not belong to this conversation`);
  }

  private requireListedTopic(conversationId: string, topicId: string): ConversationTopic {
    const topic = this.listTopics(conversationId).find((item) => item.id === topicId);
    if (!topic) {
      throw new ConversationError("topic_not_found", `topic "${topicId}" does not belong to this conversation`);
    }
    return topic;
  }

  private isUnsettledRun(state: ConversationRun["state"]): boolean {
    // `paused` still owns its Topic and may resume into more work, so a
    // teardown/clear must see it exactly like a queued or running Run.
    return state === "queued" || state === "running" || state === "waiting-human" || state === "paused";
  }

  /**
   * Sealed unknown work that still blocks destroying its own cleanup root. A
   * human who abandoned the unknown result (`abandonUnknownRun`) has accepted
   * the loss, so the Run neither blocks teardown nor shelters anything: it
   * cannot execute, and the teardown that follows is what performs the
   * verified physical release.
   */
  private blockingIndeterminate(runs: ConversationRun[]): ConversationRun[] {
    return runs.filter((run) => run.state === "indeterminate" && run.abandonedAt === undefined);
  }

  private assertTopicHasNoIndeterminate(conversationId: string, topicId: string): void {
    const indeterminate = this.store.listRuns(conversationId, topicId).filter((run) => run.state === "indeterminate");
    if (indeterminate.length > 0) {
      throw new ConversationError("conversation_indeterminate", "topic has indeterminate work", {
        runIds: indeterminate.map((run) => run.id),
      });
    }
  }

  private topicBindingChatKeys(conversationId: string, topicId: string): string[] {
    return this.store.listConversationBindings()
      .filter((binding) => binding.conversationId === conversationId && binding.topicId === topicId)
      .map((binding) => binding.chatKey);
  }

  private assertBindingsAck(conversationId: string, topicId: string, releaseBindings: boolean): void {
    const chatKeys = this.topicBindingChatKeys(conversationId, topicId);
    if (chatKeys.length > 0 && !releaseBindings) {
      throw new ConversationError(
        "topic_bindings_present",
        "topic has external bindings; confirm before disconnecting them",
        { chatKeys },
      );
    }
  }

  private async mutateGroupTopic(
    conversationId: string,
    topicId: string,
    apply: (topic: ConversationTopic) => ReturnType<typeof transitionTopic>,
  ): Promise<ConversationTopic> {
    for (;;) {
      const botIds = this.groupTopicMemberBotIds(conversationId, topicId);
      const gateSet = new Set(botIds);
      await this.beforeArchiveGatesAcquired?.();
      const updated = await this.bots.runLifecycleAll(botIds, async () => {
        const liveIds = this.groupTopicMemberBotIds(conversationId, topicId);
        if (liveIds.some((id) => !gateSet.has(id))) {
          return null;
        }
        const topic = this.requireGroupTopic(conversationId, topicId);
        if (this.store.isConversationDeleting(conversationId) || this.store.isTopicDeleting(topicId)) {
          throw new ConversationError("topic_deleting", `topic "${topicId}" is deleting`);
        }
        const nextState = apply(topic);
        if (topic.status === nextState.phase && topic.title === nextState.title) {
          return topic;
        }
        const timestamp = this.now().toISOString();
        const stored: ConversationTopic = {
          ...topic,
          status: nextState.phase,
          title: nextState.title,
          updatedAt: timestamp,
        };
        const next = structuredClone(this.state);
        next.conversation_topics[topicId] = stored;
        await this.persist(next);
        return stored;
      });
      if (updated) {
        emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
        emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: updated });
        return updated;
      }
    }
  }

  private async mutateDirectTopic(
    conversationId: string,
    topicId: string,
    apply: (topic: ConversationTopic, role: TopicRole) => ReturnType<typeof transitionTopic>,
    options?: { requireSettled?: boolean },
  ): Promise<ConversationTopic> {
    const botId = this.resolveDirectBotId(conversationId);
    const updated = await this.bots.runLifecycle(botId, async () => {
      this.assertConversationNotDeleting(conversationId);
      if (this.store.isTopicDeleting(topicId) || this.store.isTopicResetting(topicId)) {
        throw new ConversationError("topic_deleting", `topic "${topicId}" is deleting`);
      }
      if (options?.requireSettled) {
        this.assertTopicSettled(conversationId, topicId, "archiving");
      }
      return this.stateMutex.run(async () => {
        const role = this.topicRole(conversationId, topicId);
        const current = this.directTopicOrPlanned(botId, conversationId, topicId);
        const nextState = apply(current, role);
        const unchanged = this.state.conversation_topics[topicId]
          && current.status === nextState.phase
          && current.title === nextState.title
          && topicContextGeneration(current) === nextState.contextGeneration;
        if (unchanged) {
          return this.presentDefaultTopic(current, this.requireConversation(conversationId));
        }
        const timestamp = this.now().toISOString();
        const stored: ConversationTopic = {
          ...current,
          status: nextState.phase,
          title: nextState.title,
          updatedAt: timestamp,
          ...(nextState.contextGeneration > 1 ? { contextGeneration: nextState.contextGeneration } : {}),
          ...(role === "default-direct" ? { managedAt: timestamp } : {}),
        };
        const next = structuredClone(this.state);
        const planned = this.planDirect(this.bots.getBot(botId));
        next.conversations[planned.conversation.id] = next.conversations[planned.conversation.id] ?? planned.conversation;
        next.conversation_topics[topicId] = stored;
        await this.persist(next);
        return this.presentDefaultTopic(stored, this.requireConversation(conversationId));
      });
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
    emitConversationProductEvent(this.onProductEvent, { type: "conversation-topic-changed", topic: updated });
    return updated;
  }

  private async archiveDirectTopic(conversationId: string, topicId: string): Promise<ConversationTopic> {
    return this.mutateDirectTopic(
      conversationId,
      topicId,
      (topic, role) => transitionTopic(topicLifecycleFrom(topic, role), { type: "archive" }),
      { requireSettled: true },
    );
  }

  private async cancelTopicRuns(conversationId: string, topicId: string): Promise<void> {
    const runs = this.store.listRuns(conversationId, topicId);
    for (const run of runs) {
      if (this.isUnsettledRun(run.state)) {
        await this.cancelRunAndAbortRouting(run.id);
      }
    }
    await this.dispatcher.flushOwnedClaimLeases();
    this.store.recoverExpiredClaims(this.now().toISOString(), { conversationId, topicId });
    const remaining = this.store.listRuns(conversationId, topicId);
    const blocking = remaining.filter((run) => this.isUnsettledRun(run.state));
    if (blocking.length > 0) {
      throw new ConversationError("conversation_not_settled", "topic has unsettled runs", {
        runIds: blocking.map((run) => run.id),
      });
    }
    const indeterminate = this.blockingIndeterminate(remaining);
    if (indeterminate.length > 0) {
      throw new ConversationError("conversation_indeterminate", "topic has indeterminate work", {
        runIds: indeterminate.map((run) => run.id),
      });
    }
  }

  private async releaseDirectTopicAliases(botId: string, conversationId: string, topicId: string): Promise<void> {
    for (const alias of this.directTopicAliases(botId, conversationId, topicId)) {
      if (this.sessions.getLogicalSessionRecord(alias)) {
        await this.releaseAlias(alias);
      }
    }
  }

  private deleteDirectTopicBindings(next: AppState, conversationId: string, topicId: string): void {
    for (const [id, binding] of Object.entries(next.bot_runtime_bindings)) {
      if (binding.conversationId === conversationId && binding.topicId === topicId) {
        delete next.bot_runtime_bindings[id];
      }
    }
  }

  private async dropRetiredTopicMetadata(conversationId: string, topicId: string): Promise<void> {
    if (!this.state.conversation_topics[topicId] && !Object.values(this.state.bot_runtime_bindings).some(
      (binding) => binding.conversationId === conversationId && binding.topicId === topicId,
    )) {
      return;
    }
    await this.stateMutex.run(async () => {
      const next = structuredClone(this.state);
      delete next.conversation_topics[topicId];
      this.deleteDirectTopicBindings(next, conversationId, topicId);
      await this.persist(next);
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
  }

  private async convergeClearedTopic(
    conversationId: string,
    topicId: string,
    botId: string,
    contextGeneration: number,
  ): Promise<ConversationTopic> {
    const topic = await this.bots.runLifecycle(botId, async () => {
      this.store.clearTopicResetting(topicId);
      return this.stateMutex.run(async () => {
        const planned = this.planDirect(this.bots.getBot(botId));
        const current = this.state.conversation_topics[topicId] ?? planned.topic;
        if (topicContextGeneration(current) === contextGeneration && this.state.conversation_topics[topicId]) {
          return this.presentDefaultTopic(current, this.requireConversation(conversationId));
        }
        const timestamp = this.now().toISOString();
        const next = structuredClone(this.state);
        next.conversations[planned.conversation.id] = next.conversations[planned.conversation.id] ?? planned.conversation;
        const cleared: ConversationTopic = {
          ...current,
          conversationId,
          id: topicId,
          contextGeneration,
          managedAt: current.managedAt ?? timestamp,
          updatedAt: current.updatedAt,
        };
        // Same rule as the first pass: a cleared Topic keeps its id but no
        // longer descends from a fork, and its handoff row is already gone.
        delete cleared.forkedFrom;
        next.conversation_topics[topicId] = cleared;
        this.deleteDirectTopicBindings(next, conversationId, topicId);
        await this.persist(next);
        return this.presentDefaultTopic(next.conversation_topics[topicId]!, this.requireConversation(conversationId));
      });
    });
    return topic;
  }

  private async teardownDirectExtraTopic(conversationId: string, topicId: string, requestId?: string): Promise<void> {
    const botId = this.resolveDirectBotId(conversationId);
    const existing = this.state.conversation_topics[topicId];
    if (!existing || existing.conversationId !== conversationId) {
      throw new ConversationError("topic_not_found", `topic "${topicId}" does not belong to this conversation`);
    }
    transitionTopic(topicLifecycleFrom(existing, "extra-direct"), { type: "begin-teardown" });
    const timestamp = this.now().toISOString();
    await this.bots.runLifecycle(botId, async () => {
      this.directTopicAliases(botId, conversationId, topicId);
      this.store.markTopicDeleting(topicId, conversationId, timestamp);
      await this.stateMutex.run(async () => {
        const live = this.state.conversation_topics[topicId];
        if (live && live.conversationId === conversationId && live.status !== "deleting") {
          const next = structuredClone(this.state);
          next.conversation_topics[topicId] = { ...live, status: "deleting", updatedAt: timestamp };
          await this.persist(next);
        }
      });
    });
    await this.afterTeardownMarkedDeleting?.();
    await this.cancelTopicRuns(conversationId, topicId);
    await this.releaseDirectTopicAliases(botId, conversationId, topicId);
    await this.bots.runLifecycle(botId, async () => {
      await this.beforeTeardownFinalize?.();
      await this.releaseDirectTopicAliases(botId, conversationId, topicId);
      await this.beforeWorktreeCleanup?.(conversationId, topicId);
      await this.stateMutex.run(async () => {
        this.store.deleteTopicRows(
          conversationId,
          topicId,
          requestId ? { requestId, now: timestamp } : undefined,
        );
        const next = structuredClone(this.state);
        this.deleteDirectTopicBindings(next, conversationId, topicId);
        delete next.conversation_topics[topicId];
        await this.persist(next);
      });
    });
    emitConversationProductEvent(this.onProductEvent, { type: "conversations-changed" });
  }

  private directTopicAliases(botId: string, conversationId: string, topicId: string): string[] {
    const aliases = new Set<string>();
    const ownedBindingIds = new Set<string>();
    if (topicId === createDirectTopicId(botId)) {
      ownedBindingIds.add(createDirectBindingId(botId));
    }
    const ownedBindings: DirectBotRuntimeBinding[] = [];
    for (const binding of Object.values(this.state.bot_runtime_bindings)) {
      if (binding.topicId !== topicId) {
        continue;
      }
      const ownership = classifyDirectBotRuntimeBindingOwnership(binding, botId, conversationId);
      if (ownership === "conflict") {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "direct runtime binding ownership metadata is contradictory",
          { botId, binding },
        );
      }
      if (ownership === "owned" && binding.scope === "bot-direct") {
        ownedBindingIds.add(binding.id);
        ownedBindings.push(binding);
      }
    }
    const allEntries = Object.entries(this.state.sessions);
    for (const [key, session] of allEntries) {
      assertSessionKeyMatchesAlias(key, session);
    }
    for (const binding of ownedBindings) {
      const byAlias = this.state.sessions[binding.sessionAlias];
      const byIdMatches = allEntries
        .filter(([, session]) => session.logical_session_id === binding.logicalSessionId)
        .map(([key]) => key);
      if (!byAlias && byIdMatches.length === 0) {
        continue;
      }
      if (byAlias) {
        assertSessionKeyMatchesAlias(binding.sessionAlias, byAlias);
      }
      if (
        !byAlias
        || byIdMatches.length !== 1
        || byIdMatches[0] !== binding.sessionAlias
        || classifyDirectBotBindingSessionLink(binding, byAlias, ownedBindingIds) !== "owned"
      ) {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "direct runtime binding/session link is contradictory",
          { botId, binding, sessionAlias: byAlias?.alias },
        );
      }
      aliases.add(binding.sessionAlias);
    }
    for (const [key, session] of allEntries) {
      const owner = session.owner;
      if (owner?.kind !== "bot-direct") {
        continue;
      }
      if (owner.topicId !== undefined && owner.topicId !== topicId) {
        continue;
      }
      if (owner.topicId === undefined) {
        const bound = owner.bindingId ? this.state.bot_runtime_bindings[owner.bindingId] : undefined;
        if (bound && bound.topicId !== topicId) {
          continue;
        }
        if (!bound && topicId !== createDirectTopicId(botId)) {
          continue;
        }
        if (!bound && owner.bindingId !== createDirectBindingId(botId)) {
          throw new ConversationError(
            "runtime_ownership_conflict",
            "direct session has no topic scope",
            { alias: session.alias, owner },
          );
        }
      }
      const ownership = classifyDirectBotSessionOwnership(session, botId, ownedBindingIds, conversationId);
      if (ownership === "conflict") {
        throw new ConversationError(
          "runtime_ownership_conflict",
          "direct session ownership metadata is contradictory",
          { botId, alias: session.alias, owner },
        );
      }
      if (ownership === "owned") {
        aliases.add(key);
      }
    }
    return [...aliases];
  }

  private async persist(next: AppState): Promise<void> {
    if (typeof this.stateStore.saveNow === "function") {
      await this.stateStore.saveNow(next);
    } else {
      await this.stateStore.save(next);
    }
    replaceRuntimeState(this.state, next);
  }
}
