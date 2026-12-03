import { BotError } from "./bot-error";
import { CLAUDE_READ_ONLY_POLICY, type EnforcedExecutionPolicy, type RequestedFilesystemPolicy } from "../adapters/conversation-effect-policy";
import {
  groupPublicMemoryProjection,
  type MemberTurnRecord,
} from "../conversations/conversation-types";
import { memberConcurrencyLimit } from "../conversations/conversation-scheduling-policy";
import {
  classifyDirectBotBindingSessionLink,
  classifyDirectBotRuntimeBindingOwnership,
  classifyDirectBotSessionOwnership,
  classifyGroupMemberBindingOwnership,
  classifyGroupMemberBindingSessionLink,
  classifyGroupMemberSessionOwnership,
  type BotService,
  type DirectBotRuntimeBinding,
  type GroupMemberRuntimeBinding,
} from "./bot-service";
import { sessionMatchesExecution, type BotProfile, type BotProfileExecution, type BotRuntimeBinding } from "./bot-types";
import { planDirectConversation } from "../conversations/direct-conversation";
import {
  groupWorkspaceMode,
  type ConversationTopic,
  type GroupWorkspaceMode,
  type WorkspaceIsolationPolicy,
} from "../conversations/conversation-types";
import {
  createDirectBindingId,
  createDirectConversationId,
  createDirectTopicId,
  createScopedDirectBindingId,
  createScopedGroupMemberBindingId,
  ownedDirectSessionAlias,
  ownedGroupMemberSessionAlias,
} from "../domain/ids";
import { AsyncMutex } from "../orchestration/async-mutex";
import type { ReleaseOwnedSession } from "../sessions/owned-session-release";
import type { SessionService } from "../sessions/session-service";
import type { ParkedEngineAnchor } from "../handoff/parked-engines";
import type { SwitchCapabilities, SwitchTarget } from "../handoff/switch-intent";
import { replaceRuntimeState } from "../state/replace-runtime-state";
import type { StateStore } from "../state/state-store";
import { createBotDirectOwner, createGroupMemberOwner, type AppState, type LogicalSession } from "../state/types";

export interface BotRuntimeManagerOptions {
  now?: () => Date;
  stateMutex?: AsyncMutex;
  /** Stable local instance identity used by Topic switch classification.
   *  A function is re-read so a Relay instance id learned after startup is honored. */
  instanceId?: string | (() => string);
  /** Adapter-owned hot-switch/resume capabilities. Absent is conservative. */
  switchCapabilities?: (agent: string) => SwitchCapabilities;
  /** Optional eager native resume seam. Returning false or throwing falls back
   *  to a fresh session plus the persisted full handoff. */
  resumeDirectEngine?: (input: ResumeDirectEngineInput) => Promise<DirectBotRuntimeBinding | false>;
  /** Validate a resolved switch target before committing a Topic boundary. */
  validateDirectTarget?: (target: SwitchTarget, workspace: string) => Promise<void>;
  /** Open/verify the materialized Direct worker before committing a boundary. */
  verifyDirectEngine?: (binding: DirectBotRuntimeBinding, assertStillDispatchable?: () => void) => Promise<void>;
  afterDirectSnapshot?: (bot: BotProfile) => Promise<void>;
  /** Verified physical+logical release. Required; never LogicalSession-only. */
  releaseOwnedSession: ReleaseOwnedSession;
  /** Release only the old worker before a switch rebuild. Native session state
   *  must remain intact for parked-engine resume. */
  releaseDirectWorker?: (binding: DirectBotRuntimeBinding, assertStillDispatchable?: () => void) => Promise<void>;
  /** Fired after a direct binding is durably published (fresh or adopted).
   *  Composition routes this to a bots-changed product event so Web clients
   *  converge Bot lifecycle even when execution-start never follows (e.g.
   *  cancel in the materialize/start window). Must never throw: product
   *  projection must not affect dispatch fencing. */
  onRuntimeMaterialized?: (botId: string) => void;
  /** Durable read of Direct fork handoffs. Injected so the injected-history
   *  decision lives here, in one place, instead of in each caller that can
   *  reach the store. Absent means this process serves no Direct fork. */
  forkHandoffs?: ForkHandoffReader;
}

export interface ResumeDirectEngineInput {
  binding: DirectBotRuntimeBinding;
  anchor: ParkedEngineAnchor;
  target: SwitchTarget;
  execution: BotProfileExecution;
  executionPolicy?: EnforcedExecutionPolicy;
  assertStillDispatchable?: () => void;
}

export interface DirectBindingSnapshot {
  binding: DirectBotRuntimeBinding;
  session: LogicalSession;
}

/** The durable reads the injection window needs, and nothing else. */
export interface ForkHandoffReader {
  getTopicForkHandoff(topicId: string): { conversationId: string; text: string; consumedAt?: string } | undefined;
}

type SessionWriter = Pick<StateStore, "save"> & { saveNow?: (state: AppState) => Promise<void> };

export class BotRuntimeManager {
  private readonly now: () => Date;
  private readonly stateMutex: AsyncMutex;
  private readonly afterDirectSnapshot?: (bot: BotProfile) => Promise<void>;
  private readonly releaseOwnedSession: ReleaseOwnedSession;
  private readonly releaseDirectWorker?: (binding: DirectBotRuntimeBinding, assertStillDispatchable?: () => void) => Promise<void>;
  private readonly onRuntimeMaterialized?: (botId: string) => void;
  private readonly forkHandoffs?: ForkHandoffReader;
  private readonly instanceIdProvider?: () => string;
  private readonly switchCapabilities?: (agent: string) => SwitchCapabilities;
  private readonly resumeDirectEngine?: (input: ResumeDirectEngineInput) => Promise<DirectBotRuntimeBinding | false>;
  private readonly validateDirectTarget?: BotRuntimeManagerOptions["validateDirectTarget"];
  private readonly verifyDirectEngine?: BotRuntimeManagerOptions["verifyDirectEngine"];

  constructor(
    private readonly bots: BotService,
    private readonly sessions: Pick<
      SessionService,
      "createSession" | "getLogicalSessionRecord" | "getLogicalSessionById" | "setSessionModel" | "setSessionEffort" | "removeSession" | "rollbackSessionRecord"
    > & Partial<Pick<SessionService, "supportsConversationReadOnly" | "buildFreshTransportSession" | "resolveSession" | "replaceSessionSwitchBinding">>,
    private readonly state: AppState,
    private readonly stateStore: SessionWriter,
    options: BotRuntimeManagerOptions,
  ) {
    this.now = options.now ?? (() => new Date());
    this.stateMutex = options.stateMutex ?? new AsyncMutex();
    this.afterDirectSnapshot = options.afterDirectSnapshot;
    this.forkHandoffs = options.forkHandoffs;
    this.releaseOwnedSession = options.releaseOwnedSession;
    this.releaseDirectWorker = options.releaseDirectWorker;
    this.onRuntimeMaterialized = options.onRuntimeMaterialized;
    const providedInstanceId = options.instanceId;
    this.instanceIdProvider = typeof providedInstanceId === "function"
      ? providedInstanceId
      : providedInstanceId ? () => providedInstanceId : undefined;
    this.switchCapabilities = options.switchCapabilities;
    this.resumeDirectEngine = options.resumeDirectEngine;
    this.validateDirectTarget = options.validateDirectTarget;
    this.verifyDirectEngine = options.verifyDirectEngine;
  }

  get instanceId(): string {
    return this.instanceIdProvider?.() ?? "local";
  }

  getBot(botId: string): BotProfile {
    return this.bots.getBot(botId);
  }

  switchCapabilitiesFor(agent: string): SwitchCapabilities {
    return this.switchCapabilities?.(agent) ?? { hotModelSwitch: true, resumable: false };
  }

  canResumeDirectEngine(agent: string): boolean {
    return this.resumeDirectEngine !== undefined && this.switchCapabilitiesFor(agent).resumable;
  }

  getDirectBinding(input: { conversationId: string; topicId: string; botId: string }): DirectBotRuntimeBinding | undefined {
    return this.findScopedBinding(input.conversationId, input.topicId, input.botId);
  }

  async setDirectSessionModelEffort(
    binding: DirectBotRuntimeBinding,
    target: Pick<BotProfileExecution, "model" | "effort">,
    assertStillDispatchable?: () => void,
  ): Promise<DirectBotRuntimeBinding> {
    return this.bots.runLifecycle(binding.botId, async () => {
      assertStillDispatchable?.();
      await this.alignSessionRuntime(binding, target);
      assertStillDispatchable?.();
      // Apply the live change before the turn commits. A remote lease that
      // cannot take the new model/effort throws here, letting the switch fall
      // back to a rebuild instead of succeeding with a stale engine.
      await this.verifyDirectEngine?.(binding, assertStillDispatchable);
      return binding;
    });
  }

  async resumeDirectBinding(input: ResumeDirectEngineInput): Promise<DirectBotRuntimeBinding | false> {
    if (!this.resumeDirectEngine) return false;
    return this.resumeDirectEngine(input);
  }

  async validateDirectSwitchTarget(target: SwitchTarget, workspace: string): Promise<void> {
    await this.validateDirectTarget?.(target, workspace);
  }

  async verifyDirectBinding(binding: DirectBotRuntimeBinding, assertStillDispatchable?: () => void): Promise<void> {
    await this.verifyDirectEngine?.(binding, assertStillDispatchable);
  }

  /** Release only the logical owner during an engine switch. The caller parks
   *  the native anchor first; unlike teardown, this must never hard-delete it. */
  async releaseDirectBindingForSwitch(bindingId: string, assertStillDispatchable?: () => void): Promise<void> {
    const snapshot = this.state.bot_runtime_bindings[bindingId];
    if (snapshot?.scope !== "bot-direct") return;
    await this.bots.runLifecycle(snapshot.botId, async () => {
      assertStillDispatchable?.();
      await this.releaseDirectBindingForSwitchInternal(snapshot, bindingId, assertStillDispatchable);
    });
  }

  captureDirectBinding(bindingId: string): DirectBindingSnapshot | undefined {
    const binding = this.state.bot_runtime_bindings[bindingId];
    if (binding?.scope !== "bot-direct") return undefined;
    const session = this.sessions.getLogicalSessionRecord(binding.sessionAlias);
    return session ? { binding: structuredClone(binding), session: structuredClone(session) } : undefined;
  }

  async restoreDirectBinding(snapshot: DirectBindingSnapshot): Promise<void> {
    await this.bots.runLifecycle(snapshot.binding.botId, async () => {
      await this.sessions.rollbackSessionRecord(snapshot.binding.sessionAlias, snapshot.session);
      await this.stateMutex.run(async () => {
        this.state.bot_runtime_bindings[snapshot.binding.id] = structuredClone(snapshot.binding);
        await this.stateStore.save(this.state);
      });
    });
  }

  async releaseDirectWorkerForScope(botId: string, conversationId: string, topicId: string): Promise<void> {
    const bindingId = createScopedDirectBindingId(conversationId, topicId, botId);
    await this.releaseDirectWorkerForAlias(ownedDirectSessionAlias(bindingId));
  }

  /**
   * Full teardown for a Direct runtime that never became usable. Unlike a
   * switch release, nothing here is worth resuming: the failed logical
   * session, its binding, and any worker must all disappear so the next
   * retry cannot adopt a session pointed at the wrong target.
   */
  async discardDirectWorkerForScope(botId: string, conversationId: string, topicId: string): Promise<void> {
    await this.bots.runLifecycle(botId, () => this.discardDirectWorkerForScopeInternal(botId, conversationId, topicId));
  }

  private async discardDirectWorkerForScopeInternal(botId: string, conversationId: string, topicId: string): Promise<void> {
    const bindingId = createScopedDirectBindingId(conversationId, topicId, botId);
    const binding = this.state.bot_runtime_bindings[bindingId];
    if (binding?.scope === "bot-direct") {
      await this.releaseDirectBindingInternal(binding, binding.id);
      return;
    }
    const alias = ownedDirectSessionAlias(bindingId);
    const session = this.sessions.getLogicalSessionRecord(alias);
    if (
      session?.owner?.kind === "bot-direct"
      && session.owner.bindingId === bindingId
      && session.owner.botId === botId
      && session.owner.conversationId === conversationId
      && session.owner.topicId === topicId
    ) {
      await this.releaseOwnedSession(alias);
    }
  }

  async releaseDirectWorkerForAlias(sessionAlias: string, assertStillDispatchable?: () => void): Promise<void> {
    const binding = Object.values(this.state.bot_runtime_bindings).find((candidate) =>
      candidate.scope === "bot-direct" && candidate.sessionAlias === sessionAlias);
    if (binding?.scope === "bot-direct") {
      await this.releaseDirectBindingForSwitch(binding.id, assertStillDispatchable);
      return;
    }
    const session = this.sessions.getLogicalSessionRecord(sessionAlias);
    const owner = session?.owner;
    if (!session || owner?.kind !== "bot-direct") return;
    await this.bots.runLifecycle(owner.botId!, async () => {
      assertStillDispatchable?.();
      if (!this.releaseDirectWorker) {
        await this.sessions.removeSession(sessionAlias);
        return;
      }
      await this.releaseDirectWorker({
        id: owner.bindingId,
        botId: owner.botId!,
        conversationId: owner.conversationId!,
        topicId: owner.topicId!,
        sessionAlias,
        logicalSessionId: session.logical_session_id,
        createdAt: session.created_at,
        updatedAt: session.last_used_at,
        scope: "bot-direct",
      }, assertStillDispatchable);
    });
  }

  resolveMemberEffect(agent: string, requested?: RequestedFilesystemPolicy): Pick<MemberTurnRecord, "effect" | "effectProvenance"> {
    if (requested === undefined) return { effect: "unknown" };
    if (requested === "read-write") return { effect: "mutating" };
    if (requested !== "read-only" || !this.sessions.supportsConversationReadOnly?.(agent)) {
      throw new BotError("effect_policy_unsupported", "adapter cannot enforce the requested read-only execution");
    }
    return { effect: "read-only", effectProvenance: "declared-enforced" };
  }

  private assertExecutionPolicySupported(policy: EnforcedExecutionPolicy | undefined, agent: string): void {
    if (policy !== undefined && (policy !== CLAUDE_READ_ONLY_POLICY || !this.sessions.supportsConversationReadOnly?.(agent))) {
      throw new BotError("runtime_revision_mismatch", "restricted execution policy is no longer supported");
    }
  }

  executionPolicyFor(turn: Pick<MemberTurnRecord, "effect" | "effectProvenance">, agent: string): EnforcedExecutionPolicy | undefined {
    if (turn.effect !== "read-only") {
      if (turn.effectProvenance !== undefined) throw new BotError("runtime_revision_mismatch", "invalid accepted effect proof");
      return undefined;
    }
    if (turn.effectProvenance !== "declared-enforced" || !this.sessions.supportsConversationReadOnly?.(agent)) {
      throw new BotError("runtime_revision_mismatch", "accepted read-only ceiling cannot be enforced by this runtime");
    }
    return CLAUDE_READ_ONLY_POLICY;
  }

  /** Conversation kind for dispatcher routing. Unknown ids read as Direct
   *  so legacy rows keep the Direct materialization path. */
  conversationKind(conversationId: string): "bot" | "group" | undefined {
    return this.state.conversations[conversationId]?.kind;
  }

  /** Live Group scope for prompt composition: presentation only (title /
   *  description), never execution identity. Returns undefined for unknown
   *  or non-Group Conversations so the dispatcher never substitutes a stale
   *  or foreign record. The dispatcher reads it at each turn, so a Group
   *  rename/description edit takes effect on the next turn without a new Run. */
  getGroupScope(conversationId: string): { title?: string; description?: string } | undefined {
    const conversation = this.state.conversations[conversationId];
    if (!conversation || conversation.kind !== "group") return undefined;
    const title = conversation.title.trim();
    const description = conversation.description?.trim();
    return { ...(title ? { title } : {}), ...(description ? { description } : {}) };
  }

  /** Every Group whose projection is off, read from AppState each call. The
   *  memory read excludes these ids before applying its limit, so an off
   *  Group cannot crowd older visible rows out of a Bot's window. */
  publicMemoryProjectionOffGroupIds(): string[] {
    return Object.values(this.state.conversations)
      .filter((conversation) => conversation.kind === "group" && groupPublicMemoryProjection(conversation) === "off")
      .map((conversation) => conversation.id);
  }

  /**
   * The bounded history a Direct fork still owes its target Topic, or
   * undefined. The window is an explicit consumption marker, never a row
   * count: a command turn persists a bot reply, so deriving the window from
   * messages would close it before the first real prompt ever saw the history.
   */
  forkHandoff(topicId: string, conversationId: string): string | undefined {
    const handoffs = this.forkHandoffs;
    if (!handoffs) return undefined;
    const handoff = handoffs.getTopicForkHandoff(topicId);
    if (!handoff || handoff.conversationId !== conversationId || handoff.consumedAt !== undefined) return undefined;
    return handoff.text.trim() ? handoff.text : undefined;
  }

  /** Durable Topic scheduling metadata; no live execution counter. */
  topicConcurrencyLimits(): Record<string, number> {
    const limits: Record<string, number> = {};
    for (const topic of Object.values(this.state.conversation_topics)) {
      const limit = memberConcurrencyLimit(topic.maxConcurrentMemberTurns);
      if (limit !== undefined) {
        limits[topic.id] = limit;
      }
    }
    return limits;
  }

  /** Effective Topic isolation for Group scheduling. A `per-member` Group has
   *  no Topic work target, so a leftover one is inert. Absent durable target
   *  (pre-Group rows) reads as the conservative `shared-single-writer`,
   *  never as a default `shared` policy. */
  groupTopicIsolation(conversationId: string, topicId: string): WorkspaceIsolationPolicy {
    const topic = this.state.conversation_topics[topicId];
    if (topic?.conversationId !== conversationId) return "shared-single-writer";
    const conversation = this.state.conversations[conversationId];
    if (!conversation || groupWorkspaceMode(conversation) !== "shared") return "shared-single-writer";
    return topic.executionTarget?.isolation ?? "shared-single-writer";
  }

  isRestrictedDirectSession(input: {botId:string;conversationId:string;topicId:string}): boolean {
    const binding = this.findScopedBinding(input.conversationId,input.topicId,input.botId);
    return !!binding && !!this.sessions.getLogicalSessionRecord(binding.sessionAlias)?.execution_policy;
  }

  async prepareDirectSession<T>(input: {botId:string;conversationId:string;topicId:string}, prepare:(binding:BotRuntimeBinding)=>Promise<T>): Promise<T> {
    return this.bots.runLifecycle(input.botId, async () => {
      const existing = this.findScopedBinding(input.conversationId,input.topicId,input.botId);
      const reusable = existing && this.sessions.getLogicalSessionRecord(existing.sessionAlias)?.execution_policy
        ? existing
        : undefined;
      let created = false;
      try {
        if (reusable) return await prepare(reusable);
        const binding = await this.materializeDirectSession(input, () => { created = true; });
        return await prepare(binding);
      } catch (error) {
        if (created) {
          await this.discardDirectWorkerForScopeInternal(input.botId, input.conversationId, input.topicId).catch(() => {});
        }
        throw error;
      }
    });
  }

  async getOrCreateDirectSession(input: {
    botId: string;
    conversationId?: string;
    topicId?: string;
    execution?: BotProfileExecution;
    /** Trusted Topic switch target: the Bot profile may still name the old agent. */
    allowAgentSwitch?: boolean;
    /** Rebuild must open a new native session instead of resuming the parked one. */
    freshTransportSession?: boolean;
    /** Complete resolved switch target, including explicit local/default-reset intent. */
    switchTarget?: SwitchTarget;
    executionPolicy?: EnforcedExecutionPolicy;
    /** Runs inside the Bot lifecycle gate before any Session/AppState mutation. */
    assertStillDispatchable?: () => void;
  }): Promise<BotRuntimeBinding> {
    this.requireEnabledBot(input.botId);
    // Every caller enters the per-Bot gate and runs its own claim fence.
    // Do not coalesce onto another caller's authorization promise: a later
    // generation must re-check dispatch/owner/generation/lease and deleting.
    return await this.bots.runLifecycle(input.botId, () => this.materializeDirectSession(input));
  }

  /**
   * PR6 Group member binding. Mirrors the direct path but scopes to an
   * explicit Group Conversation/Topic and a member Bot: the Conversation must
   * be kind=group, the Bot must belong to its membership, and the Topic must
   * belong to the Conversation. The member Bot must be enabled. No Router or
   * controller session is created here — PR7 routing calls this per selected
   * member.
   *
   * Effective execution is Bot agent/model/effort + Topic workspace/cwd: the
   * Topic owns the work target (§9.2), so a Topic on `frontend` runs the
   * member session there even when the Bot default is `backend`. Sticky
   * identity is agent + resolved workspace. An explicit per-member
   * `execution` override wins entirely (PR7+ explicit target path).
   */
  async getOrCreateGroupMemberSession(input: {
    botId: string;
    conversationId: string;
    topicId: string;
    execution?: BotProfileExecution;
    executionPolicy?: EnforcedExecutionPolicy;
    executionWorktree?: LogicalSession["execution_worktree"];
    assertStillDispatchable?: () => void;
  }): Promise<BotRuntimeBinding> {
    this.requireEnabledBot(input.botId);
    return await this.bots.runLifecycle(input.botId, () => this.materializeGroupMemberSession(input));
  }

  private assertAcceptedStickyIdentity(bot: BotProfile, execution?: BotProfileExecution, allowAgentSwitch = false): void {
    if (!execution) {
      return;
    }
    if ((!allowAgentSwitch && (bot.agent !== execution.agent || bot.executionInstanceId !== execution.executionInstanceId)) || bot.workspace !== execution.workspace) {
      throw new BotError(
        "runtime_revision_mismatch",
        `bot "${bot.id}" sticky identity no longer matches the accepted execution`,
      );
    }
  }

  async releaseDirectBinding(bindingId: string): Promise<void> {
    const snapshot = this.state.bot_runtime_bindings[bindingId];
    if (!snapshot || snapshot.scope !== "bot-direct") {
      return;
    }
    this.assertBindingIdentity(snapshot);
    await this.bots.runLifecycle(snapshot.botId, async () => {
      await this.releaseDirectBindingInternal(snapshot, bindingId);
    });
  }

  private async releaseDirectBindingInternal(snapshot: DirectBotRuntimeBinding, bindingId: string): Promise<void> {
    const live = this.state.bot_runtime_bindings[bindingId];
    if (!live || live.scope !== "bot-direct") {
      return;
    }
    this.assertBindingIdentity(live);
    if (
      live.botId !== snapshot.botId
      || live.conversationId !== snapshot.conversationId
      || live.topicId !== snapshot.topicId
      || live.sessionAlias !== snapshot.sessionAlias
      || live.logicalSessionId !== snapshot.logicalSessionId
    ) {
      throw this.bindingConflict(live.botId, live);
    }
    const byAlias = this.sessions.getLogicalSessionRecord(live.sessionAlias);
    const byId = this.sessions.getLogicalSessionById(live.logicalSessionId);
    if (byAlias || byId) {
      if (
        !byAlias
        || !byId
        || byAlias.logical_session_id !== byId.logical_session_id
        || byAlias.alias !== byId.alias
      ) {
        throw this.bindingConflict(live.botId, live);
      }
      this.assertBindingOwnsSession(live, byAlias);
      await this.releaseOwnedSession(live.sessionAlias);
    }
    await this.removeDirectBindingRow(bindingId, live.sessionAlias, live.logicalSessionId);
  }

  private async releaseDirectBindingForSwitchInternal(
    snapshot: DirectBotRuntimeBinding,
    bindingId: string,
    assertStillDispatchable?: () => void,
  ): Promise<void> {
    const live = this.state.bot_runtime_bindings[bindingId];
    if (!live || live.scope !== "bot-direct") return;
    this.assertBindingIdentity(live);
    if (
      live.botId !== snapshot.botId
      || live.conversationId !== snapshot.conversationId
      || live.topicId !== snapshot.topicId
      || live.sessionAlias !== snapshot.sessionAlias
      || live.logicalSessionId !== snapshot.logicalSessionId
    ) {
      throw this.bindingConflict(live.botId, live);
    }
    const byAlias = this.sessions.getLogicalSessionRecord(live.sessionAlias);
    const byId = this.sessions.getLogicalSessionById(live.logicalSessionId);
    if (byAlias || byId) {
      if (!byAlias || !byId || byAlias.logical_session_id !== byId.logical_session_id || byAlias.alias !== byId.alias) {
        throw this.bindingConflict(live.botId, live);
      }
      this.assertBindingOwnsSession(live, byAlias);
      await this.releaseDirectWorker?.(live, assertStillDispatchable);
      if (!this.releaseDirectWorker) await this.sessions.removeSession(live.sessionAlias);
    }
    assertStillDispatchable?.();
    await this.removeDirectBindingRow(bindingId, live.sessionAlias, live.logicalSessionId);
  }

  private async removeDirectBindingRow(bindingId: string, sessionAlias: string, logicalSessionId: string): Promise<void> {
    const remaining = this.state.bot_runtime_bindings[bindingId];
    if (!remaining || remaining.sessionAlias !== sessionAlias || remaining.logicalSessionId !== logicalSessionId) return;
    await this.stateMutex.run(async () => {
      const current = this.state.bot_runtime_bindings[bindingId];
      if (!current || current.sessionAlias !== sessionAlias || current.logicalSessionId !== logicalSessionId) return;
      const next = structuredClone(this.state);
      delete next.bot_runtime_bindings[bindingId];
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(next);
      } else {
        await this.stateStore.save(next);
      }
      replaceRuntimeState(this.state, next);
    });
  }

  async releaseGroupMemberBinding(bindingId: string): Promise<void> {
    const binding = this.state.bot_runtime_bindings[bindingId];
    if (binding?.scope !== "group-member") return;
    await this.bots.runLifecycle(binding.botId, () => this.releaseGroupMemberBindingInternal(binding, bindingId));
  }

  private async releaseGroupMemberBindingInternal(
    snapshot: GroupMemberRuntimeBinding,
    bindingId: string,
  ): Promise<void> {
    const live = this.state.bot_runtime_bindings[bindingId];
    if (!live || live.scope !== "group-member") {
      return;
    }
    this.assertGroupMemberBindingIdentity(live);
    if (
      live.botId !== snapshot.botId
      || live.conversationId !== snapshot.conversationId
      || live.topicId !== snapshot.topicId
      || live.sessionAlias !== snapshot.sessionAlias
      || live.logicalSessionId !== snapshot.logicalSessionId
    ) {
      throw this.groupMemberBindingConflict(live.botId, live);
    }
    const { byAlias, byIdMatches } = this.resolveGroupMemberBindingSession(live);
    if (byAlias || byIdMatches.length > 0) {
      if (
        !byAlias
        || byIdMatches.length !== 1
        || byIdMatches[0]?.alias !== byAlias.alias
      ) {
        throw this.groupMemberBindingConflict(live.botId, live);
      }
      this.assertGroupMemberBindingOwnsSession(live, byAlias);
      await this.releaseOwnedSession(live.sessionAlias);
    }
    const remaining = this.state.bot_runtime_bindings[bindingId];
    if (
      !remaining
      || remaining.sessionAlias !== live.sessionAlias
      || remaining.logicalSessionId !== live.logicalSessionId
    ) {
      return;
    }
    await this.stateMutex.run(async () => {
      const current = this.state.bot_runtime_bindings[bindingId];
      if (
        !current
        || current.sessionAlias !== live.sessionAlias
        || current.logicalSessionId !== live.logicalSessionId
      ) {
        return;
      }
      const next = structuredClone(this.state);
      delete next.bot_runtime_bindings[bindingId];
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(next);
      } else {
        await this.stateStore.save(next);
      }
      replaceRuntimeState(this.state, next);
    });
  }

  private async materializeDirectSession(input: {
    botId: string;
    conversationId?: string;
    topicId?: string;
    execution?: BotProfileExecution;
    allowAgentSwitch?: boolean;
    executionPolicy?: EnforcedExecutionPolicy;
    assertStillDispatchable?: () => void;
    freshTransportSession?: boolean;
    switchTarget?: SwitchTarget;
  }, onFreshRuntime?: () => void): Promise<BotRuntimeBinding> {
    input.assertStillDispatchable?.();
    const bot = this.requireEnabledBot(input.botId);
    // Ownership first: a caller-supplied execution override must not land
    // another Bot's owned session on this dedicated workspace. Sticky-identity
    // drift is a separate concern checked next.
    if (input.execution) {
      this.bots.assertOwnsDedicatedWorkspace(bot.id, input.execution.workspace);
    }
    this.assertExecutionPolicySupported(input.executionPolicy, (input.execution ?? bot).agent);
    this.assertAcceptedStickyIdentity(bot, input.execution, input.allowAgentSwitch === true);
    const scope = this.resolveScope(bot.id, input);
    const scopedId = createScopedDirectBindingId(scope.conversationId, scope.topicId, bot.id);
    const existing = this.findScopedBinding(scope.conversationId, scope.topicId, bot.id);
    const generation = this.state.conversation_topics[scope.topicId]?.contextGeneration ?? 1;
    let freshTransportSession = input.freshTransportSession === true;
    if (existing && this.bindingSessionIsLive(existing) && (existing.contextGeneration ?? 1) !== generation) {
      await this.releaseDirectBindingInternal(existing, existing.id);
    } else if (existing && this.bindingSessionIsLive(existing)) {
      const session = this.sessions.getLogicalSessionRecord(existing.sessionAlias)
        ?? this.sessions.getLogicalSessionById(existing.logicalSessionId);
      const target = input.execution ?? bot;
      const targetEffort = target.effort;
      if (session && (session.execution_policy !== input.executionPolicy || (session.effort && !targetEffort) || session.execution_instance_id !== (target.executionInstanceId ?? undefined))) {
        await this.releaseDirectBindingInternal(existing, existing.id);
        freshTransportSession = true;
      } else {
        await this.alignSessionRuntime(existing, input.execution ?? bot);
        return existing;
      }
    }
    const adopted = this.findAdoptableLegacyBinding(bot.id, scope);
    if (adopted && this.bindingSessionIsLive(adopted) && generation > 1) {
      await this.releaseDirectBindingInternal(adopted, adopted.id);
    } else if (adopted && this.bindingSessionIsLive(adopted)) {
      const session = this.sessions.getLogicalSessionById(adopted.logicalSessionId)
        ?? this.findOwnedSession(adopted.id, bot.id, scope.conversationId);
      const target = input.execution ?? bot;
      const targetEffort = target.effort;
      if (session && (session.execution_policy !== input.executionPolicy || (session.effort && !targetEffort) || session.execution_instance_id !== (target.executionInstanceId ?? undefined))) {
        await this.releaseDirectBindingInternal(adopted, adopted.id);
        freshTransportSession = true;
      } else {
        await this.alignSessionRuntime(adopted, input.execution ?? bot);
        await this.afterDirectSnapshot?.(bot);
        return await this.publishAdoptedBinding(bot, adopted, scopedId, scope);
      }
    }
    await this.afterDirectSnapshot?.(bot);
    onFreshRuntime?.();
    const session = await this.ensureOwnedSession(bot, scopedId, scope, input.execution, input.executionPolicy, freshTransportSession, input.switchTarget);
    return await this.publishDirectRuntime(bot, session, scopedId, scope);
  }

  private async materializeGroupMemberSession(input: {
    botId: string;
    conversationId: string;
    topicId: string;
    execution?: BotProfileExecution;
    executionPolicy?: EnforcedExecutionPolicy;
    executionWorktree?: LogicalSession["execution_worktree"];
    assertStillDispatchable?: () => void;
  }): Promise<BotRuntimeBinding> {
    input.assertStillDispatchable?.();
    const bot = this.requireEnabledBot(input.botId);
    const scope = this.resolveGroupMemberScope(bot.id, input.conversationId, input.topicId, input.executionWorktree);
    const effective = this.resolveGroupMemberExecution(bot, scope.mode, scope.topic, input.execution);
    this.assertExecutionPolicySupported(input.executionPolicy, effective.agent);
    // Ownership first, same as the direct path: the resolved execution must
    // not land this member on another Bot's dedicated workspace.
    this.bots.assertOwnsDedicatedWorkspace(bot.id, effective.workspace);
    this.assertGroupMemberStickyIdentity(bot, scope.mode, scope.topic, input.execution);
    const scopedId = createScopedGroupMemberBindingId(scope.conversationId, scope.topicId, bot.id);
    const existing = this.findScopedGroupMemberBinding(scope.conversationId, scope.topicId, bot.id);
    if (existing && !this.groupMemberBindingHasAnySession(existing)) {
      // Fully-missing stale binding (crash between session release and
      // binding-row delete): skip reuse AND the liveness conflict — publish
      // repairs the row below after ensure mints the new owned session.
    } else if (existing && this.groupMemberBindingSessionIsLive(existing)) {
      // Reuse crosses the same commit-time fence as fresh publish: the
      // barrier may have landed after scope resolution (topic deleting, group
      // deleting, bot removed/disabled). Returning a stale binding past the
      // barrier would hand dispatch a session teardown is about to release.
      await this.assertGroupMemberReuseDispatchable(bot, scope);
      const session = this.sessions.getLogicalSessionRecord(existing.sessionAlias)
        ?? this.sessions.getLogicalSessionById(existing.logicalSessionId);
      if (session && (session.execution_policy !== input.executionPolicy || (session.effort && !effective.effort)
        || JSON.stringify(session.execution_worktree) !== JSON.stringify(input.executionWorktree))) {
        // Turn-boundary recreate mirrors direct: clearing effort from a set
        // value to default must not silently keep the old effort runtime.
        await this.releaseGroupMemberBindingInternal(existing, existing.id);
      } else {
        await this.alignGroupMemberSessionRuntime(existing, effective);
        return existing;
      }
    }
    input.assertStillDispatchable?.();
    const session = await this.ensureGroupMemberOwnedSession(bot, scopedId, scope, effective, input.executionPolicy, input.executionWorktree);
    input.assertStillDispatchable?.();
    return await this.publishGroupMemberRuntime(bot, session, scopedId, scope);
  }

  /**
   * A `shared` Group's Topic owns the work target; a `per-member` Group has
   * none, so the Bot's own workspace is it (the Direct rule). An explicit
   * override replaces the whole combination.
   */
  private resolveGroupMemberExecution(
    bot: BotProfile,
    mode: GroupWorkspaceMode,
    topic: ConversationTopic,
    execution?: BotProfileExecution,
  ): BotProfileExecution {
    if (execution) {
      return execution;
    }
    if (mode === "per-member") {
      return {
        agent: bot.agent,
        workspace: bot.workspace,
        ...(bot.model ? { model: bot.model } : {}),
        ...(bot.effort ? { effort: bot.effort } : {}),
      };
    }
    // A missing target on a `shared` Topic is unknown policy (legacy, damaged
    // row), never the Bot default.
    const target = topic.executionTarget;
    if (!target) {
      throw new BotError("execution_target_missing", `topic "${topic.id}" has no execution target`);
    }
    return {
      agent: bot.agent,
      workspace: target.workspace,
      ...(bot.model ? { model: bot.model } : {}),
      ...(bot.effort ? { effort: bot.effort } : {}),
    };
  }

  /**
   * Sticky identity is agent + resolved workspace. Under `shared` the Topic
   * resolves it, so a Topic override is not drift; under `per-member` the Bot
   * owns it, so the check is the Direct one. cwd has no session axis yet and
   * never triggers mismatch here.
   */
  private assertGroupMemberStickyIdentity(
    bot: BotProfile,
    mode: GroupWorkspaceMode,
    topic: ConversationTopic,
    execution?: BotProfileExecution,
  ): void {
    if (!execution) {
      return;
    }
    if (mode === "per-member") {
      this.assertAcceptedStickyIdentity(bot, execution);
      return;
    }
    const target = topic.executionTarget;
    if (!target) {
      throw new BotError("execution_target_missing", `topic "${topic.id}" has no execution target`);
    }
    if (bot.agent !== execution.agent || target.workspace !== execution.workspace) {
      throw new BotError(
        "runtime_revision_mismatch",
        `bot "${bot.id}" group execution no longer matches the accepted target`,
      );
    }
  }

  private resolveGroupMemberScope(
    botId: string,
    conversationId: string,
    topicId: string,
    executionWorktree?: LogicalSession["execution_worktree"],
  ): { conversationId: string; topicId: string; topic: ConversationTopic; mode: GroupWorkspaceMode } {
    const conversation = this.state.conversations[conversationId];
    if (!conversation || conversation.kind !== "group") {
      throw new BotError("conversation_not_group", `conversation "${conversationId}" is not a Group`);
    }
    if (!conversation.botIds.includes(botId)) {
      throw new BotError("group_member_not_member", `bot "${botId}" is not a member of group "${conversationId}"`);
    }
    const topic = this.state.conversation_topics[topicId];
    if (!topic || topic.conversationId !== conversationId) {
      throw new BotError("topic_not_found", `topic "${topicId}" does not belong to group "${conversationId}"`);
    }
    // Fail closed while teardown is in flight: a Group delete marks the
    // Conversation lifecycle deleting and flips active Topics to deleting
    // before releasing anything. Materializing a member session past that
    // point would mint runtime the teardown just decided to release. Codes
    // match the run-service deleting barriers (callers match on .code).
    if (conversation.lifecycle === "deleting") {
      throw new BotError("conversation_deleting", `group "${conversationId}" is deleting`);
    }
    if (topic.status !== "active") {
      throw new BotError("topic_deleting", `topic "${topicId}" is deleting`);
    }
    // Group mode is the authority: a stale target on a `per-member` Group is
    // inert rather than a second source of truth.
    const target = topic.executionTarget;
    if (target && groupWorkspaceMode(conversation) === "shared") {
      this.bots.assertWorkspaceRegistered(target.workspace);
      // A worktree Topic requires the dispatcher's verified durable resource.
      // Falling back to the workspace root would downgrade directory isolation.
      if (target.isolation === "worktree-per-member" && !executionWorktree) {
        throw new BotError("worktree_unprovisioned", `topic "${topicId}" requires worktree-per-member provisioning`);
      }
      // A persisted non-empty cwd the launcher does not honor would silently
      // execute in the workspace root (legacy/damaged row reloaded after the
      // create-time cwd_unsupported gate). Fail closed like Bot cwd.
      if (target.cwd !== undefined && target.cwd.trim() !== "") {
        throw new BotError("cwd_unsupported", `topic "${topicId}" has an unsupported execution cwd`);
      }
    }
    return { conversationId, topicId, topic, mode: groupWorkspaceMode(conversation) };
  }
  private requireEnabledBot(botId: string): BotProfile {
    this.bots.assertAcceptsWork(botId);
    const bot = this.bots.getBot(botId);
    if (!bot.enabled) {
      throw new BotError("bot_disabled", `bot "${botId}" is disabled`);
    }
    return bot;
  }

  private resolveScope(botId: string, input: { conversationId?: string; topicId?: string }): {
    conversationId: string;
    topicId: string;
    topic: ConversationTopic;
  } {
    const bot = this.bots.getBot(botId);
    const planned = planDirectConversation(this.state, {
      botId,
      title: bot.name,
      createdAt: bot.createdAt,
      updatedAt: bot.updatedAt,
    });
    if (input.conversationId && input.conversationId !== planned.conversation.id) {
      throw new BotError("conversation_mismatch", "direct Bot conversation does not match this Bot");
    }
    if (!input.topicId || input.topicId === planned.topic.id) {
      return {
        conversationId: planned.conversation.id,
        topicId: planned.topic.id,
        topic: planned.topic,
      };
    }
    const requested = this.state.conversation_topics[input.topicId];
    if (!requested || requested.conversationId !== planned.conversation.id) {
      throw new BotError("topic_not_found", `topic "${input.topicId}" does not belong to this Bot conversation`);
    }
    return {
      conversationId: planned.conversation.id,
      topicId: requested.id,
      topic: requested,
    };
  }

  private findAdoptableLegacyBinding(
    botId: string,
    scope: { conversationId: string; topicId: string },
  ): DirectBotRuntimeBinding | undefined {
    if (scope.conversationId !== createDirectConversationId(botId) || scope.topicId !== createDirectTopicId(botId)) {
      return undefined;
    }
    const legacyId = createDirectBindingId(botId);
    const binding = this.state.bot_runtime_bindings[legacyId];
    if (binding) {
      if (binding.scope !== "bot-direct") {
        throw this.bindingConflict(botId, binding);
      }
      if (
        classifyDirectBotRuntimeBindingOwnership(binding, botId, scope.conversationId) !== "owned"
      ) {
        throw this.bindingConflict(botId, binding);
      }
      return binding;
    }
    const owned = this.findOwnedSession(legacyId, botId, scope.conversationId);
    if (!owned) {
      return undefined;
    }
    return {
      id: legacyId,
      scope: "bot-direct",
      conversationId: scope.conversationId,
      topicId: scope.topicId,
      botId,
      logicalSessionId: owned.logical_session_id,
      sessionAlias: owned.alias,
      createdAt: owned.created_at,
      updatedAt: owned.last_used_at,
    };
  }

  private async ensureOwnedSession(
    bot: BotProfile,
    bindingId: string,
    scope: { conversationId: string; topicId: string },
    execution?: BotProfileExecution,
    executionPolicy?: EnforcedExecutionPolicy,
    freshTransportSession = false,
    switchTarget?: SwitchTarget,
  ): Promise<LogicalSession> {
    const alias = ownedDirectSessionAlias(bindingId);
    const current = this.findOwnedSession(bindingId, bot.id, scope.conversationId);
    if (current) {
      if (current.execution_policy !== executionPolicy) throw new BotError("runtime_revision_mismatch", "binding-less session has a different capability ceiling");
      const owner = current.owner;
      if (
        owner?.kind !== "bot-direct"
        || (owner.topicId !== undefined && owner.topicId !== scope.topicId)
      ) {
        throw this.ownershipConflict(
          bot.id,
          current.alias,
          { bindingId, conversationId: scope.conversationId },
          current,
        );
      }
      if (!freshTransportSession) return current;
      if (this.sessions.resolveSession && this.sessions.replaceSessionSwitchBinding) {
        const stable = `${current.workspace}:${current.alias}`;
        const freshName = this.sessions.buildFreshTransportSession?.(stable) ?? `${stable}:switch-${Date.now()}`;
        const profileTarget = execution ?? bot;
        const candidate = this.sessions.resolveSession(current.alias, profileTarget.agent, profileTarget.workspace, freshName, { guardAcpOutput: true, ...(profileTarget.executionInstanceId ? { executionInstanceId: profileTarget.executionInstanceId } : {}) });
        const target: SwitchTarget = switchTarget ?? {
          agent: profileTarget.agent,
          ...(profileTarget.executionInstanceId ? { instanceId: profileTarget.executionInstanceId } : {}),
          ...(profileTarget.model !== undefined ? { model: profileTarget.model } : {}),
          ...(profileTarget.effort !== undefined ? { effort: profileTarget.effort } : {}),
        };
        const targetInstanceId = target.instanceId ?? profileTarget.executionInstanceId ?? current.execution_instance_id;
        await this.sessions.replaceSessionSwitchBinding(current.alias, candidate, {
          ...target,
          ...(targetInstanceId ? { instanceId: targetInstanceId } : {}),
        }, this.instanceId);
        return this.findOwnedSession(bindingId, bot.id, scope.conversationId)!;
      }
      await this.sessions.removeSession(current.alias);
    }
    const occupant = this.sessions.getLogicalSessionRecord(alias);
    if (occupant) {
      const ownership = classifyDirectBotSessionOwnership(
        occupant,
        bot.id,
        this.ownedBindingIdsFor(bot.id, bindingId),
        scope.conversationId,
      );
      if (
        ownership !== "owned"
        || occupant.owner?.kind !== "bot-direct"
        || occupant.owner.bindingId !== bindingId
        || (occupant.owner.topicId !== undefined && occupant.owner.topicId !== scope.topicId)
      ) {
        throw this.ownershipConflict(bot.id, alias, { bindingId, conversationId: scope.conversationId }, occupant);
      }
    }
    const target = execution ?? bot;
    const agent = target.agent;
    const workspace = target.workspace;
    const model = target.model;
    const effort = target.effort;
    if (!occupant) {
      const stable = `${workspace}:${alias}`;
      const transportSession = freshTransportSession
        ? (this.sessions.buildFreshTransportSession?.(stable) ?? `${stable}:switch-${Date.now()}`)
        : undefined;
      await this.sessions.createSession(alias, agent, workspace, {
        ...(executionPolicy ? { executionPolicy } : {}),
        ...(transportSession ? { transportSession } : {}),
        ...(target.executionInstanceId ? { executionInstanceId: target.executionInstanceId } : {}),
        owner: createBotDirectOwner({
          bindingId,
          botId: bot.id,
          conversationId: scope.conversationId,
          topicId: scope.topicId,
        }),
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
      });
    }
    const record = this.findOwnedSession(bindingId, bot.id, scope.conversationId);
    if (!record) {
      throw new BotError("session_missing", `failed to persist owned session for bot "${bot.id}"`);
    }
    return record;
  }
  private async ensureGroupMemberOwnedSession(
    bot: BotProfile,
    bindingId: string,
    scope: { conversationId: string; topicId: string },
    execution?: BotProfileExecution,
    executionPolicy?: EnforcedExecutionPolicy,
    executionWorktree?: LogicalSession["execution_worktree"],
  ): Promise<LogicalSession> {
    const alias = ownedGroupMemberSessionAlias(bindingId);
    const expected = execution ?? bot;
    const current = this.findOwnedGroupMemberSession(bindingId, bot.id, scope.conversationId, scope.topicId);
    if (current) {
      if (JSON.stringify(current.execution_worktree) !== JSON.stringify(executionWorktree)) {
        await this.releaseOwnedSession(current.alias);
        return this.ensureGroupMemberOwnedSession(bot, bindingId, scope, execution, executionPolicy, executionWorktree);
      }
      // Binding-less recovery must not resurrect an old-Agent session under a
      // changed identity: agent/workspace/model/effort all gate reuse, the
      // same axes the dispatcher checks post-materialize. A mismatch fails
      // closed instead of silently adopting stale Agent context.
      if (!sessionMatchesExecution(current, expected) || current.execution_policy !== executionPolicy) {
        throw new BotError(
          "runtime_revision_mismatch",
          `bot "${bot.id}" group execution no longer matches the persisted session`,
        );
      }
      return current;
    }
    const occupant = this.sessions.getLogicalSessionRecord(alias);
    if (occupant) {
      const ownership = classifyGroupMemberSessionOwnership(
        occupant,
        bot.id,
        bindingId,
        scope.conversationId,
        scope.topicId,
      );
      if (ownership !== "owned" || occupant.owner?.bindingId !== bindingId) {
        throw this.groupMemberOwnershipConflict(bot.id, alias, bindingId, scope.conversationId, occupant);
      }
    }
    const target = execution ?? bot;
    if (!occupant) {
      await this.sessions.createSession(alias, target.agent, target.workspace, {
        ...(executionWorktree ? { executionWorktree } : {}),
        ...(executionPolicy ? { executionPolicy } : {}),
        ...(target.executionInstanceId ? { executionInstanceId: target.executionInstanceId } : {}),
        owner: createGroupMemberOwner({
          bindingId,
          botId: bot.id,
          conversationId: scope.conversationId,
          topicId: scope.topicId,
        }),
        ...(target.model ? { model: target.model } : {}),
        ...(target.effort ? { effort: target.effort } : {}),
      });
    }
    const record = this.findOwnedGroupMemberSession(bindingId, bot.id, scope.conversationId, scope.topicId);
    if (!record) {
      throw new BotError("session_missing", `failed to persist owned session for bot "${bot.id}"`);
    }
    if (!sessionMatchesExecution(record, expected) || record.execution_policy !== executionPolicy) {
      throw new BotError(
        "runtime_revision_mismatch",
        `bot "${bot.id}" group execution no longer matches the persisted session`,
      );
    }
    return record;
  }

  private async publishGroupMemberRuntime(
    bot: BotProfile,
    session: LogicalSession,
    bindingId: string,
    scope: { conversationId: string; topicId: string; topic: ConversationTopic },
  ): Promise<BotRuntimeBinding> {
    return await this.stateMutex.run(async () => {
      // Commit-time revalidation: scope resolution ran before async session
      // work, so a Group delete may have landed in between (barrier set,
      // binding-less session swept, Group record removed). Re-read every
      // authority inside this critical section: a missing/deleting
      // Conversation or non-active Topic, a removed or disabled Bot, a
      // session that no longer resolves, or an owner link that no longer
      // matches all fail closed instead of resurrecting runtime metadata.
      const liveConversation = this.state.conversations[scope.conversationId];
      if (!liveConversation || liveConversation.kind !== "group") {
        throw new BotError("conversation_not_group", `conversation "${scope.conversationId}" is not a Group`);
      }
      if (!liveConversation.botIds.includes(bot.id)) {
        throw new BotError(
          "group_member_not_member",
          `bot "${bot.id}" is not a member of group "${scope.conversationId}"`,
        );
      }
      if (liveConversation.lifecycle === "deleting") {
        throw new BotError("conversation_deleting", `group "${scope.conversationId}" is deleting`);
      }
      const liveTopic = this.state.conversation_topics[scope.topicId];
      if (!liveTopic || liveTopic.conversationId !== scope.conversationId) {
        throw new BotError("topic_not_found", `topic "${scope.topicId}" does not belong to group "${scope.conversationId}"`);
      }
      if (liveTopic.status !== "active") {
        throw new BotError("topic_deleting", `topic "${scope.topicId}" is deleting`);
      }
      let liveBot: BotProfile;
      try {
        liveBot = this.bots.getBot(bot.id);
      } catch {
        throw new BotError("bot_not_found", `bot "${bot.id}" does not exist`);
      }
      if (!liveBot.enabled) {
        throw new BotError("bot_disabled", `bot "${bot.id}" is disabled`);
      }
      const current = this.sessions.getLogicalSessionRecord(session.alias)
        ?? this.sessions.getLogicalSessionById(session.logical_session_id);
      if (!current) {
        throw new BotError("session_missing", `owned session for bot "${bot.id}" no longer exists`);
      }
      if (
        current.alias !== session.alias
        || current.logical_session_id !== session.logical_session_id
      ) {
        throw this.groupMemberOwnershipConflict(bot.id, current.alias, bindingId, scope.conversationId, current);
      }
      this.assertGroupMemberBindingOwnsSession(
        {
          id: bindingId,
          scope: "group-member",
          conversationId: scope.conversationId,
          topicId: scope.topicId,
          botId: bot.id,
          logicalSessionId: current.logical_session_id,
          sessionAlias: current.alias,
          createdAt: current.created_at,
          updatedAt: current.last_used_at,
        },
        current,
      );
      const live = this.findScopedGroupMemberBinding(scope.conversationId, scope.topicId, bot.id);
      if (live) {
        // Re-check the OLD axes inside this critical section (not the
        // helper, which reads current state): the repair candidate (current)
        // is the newly-created session, so a helper call here would see the
        // NEW row on the alias axis and misread a fully-missing old binding
        // as a mismatch. Missing-both on the old axes + exact new-candidate
        // ownership below = safe repair; anything else defers to the
        // unified liveness rule.
        const oldByAlias = this.sessions.getLogicalSessionRecord(live.sessionAlias);
        const oldByIdMatches = Object.values(this.state.sessions).filter(
          (session) => session.logical_session_id === live.logicalSessionId,
        );
        const repairingFullyMissingOldSession = (
          (!oldByAlias || oldByAlias.alias === current.alias)
          && (oldByIdMatches.length === 0
            || (oldByIdMatches.length === 1 && oldByIdMatches[0]?.alias === current.alias))
          && current.alias === session.alias
          && current.logical_session_id === session.logical_session_id
        );
        if (repairingFullyMissingOldSession) {
          const owner = current.owner;
          if (
            owner?.kind !== "group-member"
            || owner.bindingId !== bindingId
            || owner.botId !== bot.id
            || owner.conversationId !== scope.conversationId
            || owner.topicId !== scope.topicId
          ) {
            throw this.groupMemberOwnershipConflict(bot.id, current.alias, bindingId, scope.conversationId, current);
          }
          // Safe stale-binding repair (mirrors direct): the old logical id
          // resolves nowhere, while this exact alias is the newly-created
          // owned candidate for the same deterministic binding. Fall
          // through and overwrite the stale row below, preserving createdAt.
        } else if (this.groupMemberBindingSessionIsLive(live, { allowFullyMissing: true })) {
          return live;
        } else {
          throw this.groupMemberBindingConflict(bot.id, live);
        }
      }
      const timestamp = this.now().toISOString();
      const binding: BotRuntimeBinding = {
        id: bindingId,
        scope: "group-member",
        conversationId: scope.conversationId,
        topicId: scope.topicId,
        botId: bot.id,
        logicalSessionId: current.logical_session_id,
        sessionAlias: current.alias,
        createdAt: live?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      const next = structuredClone(this.state);
      next.bot_runtime_bindings[bindingId] = binding;
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(next);
      } else {
        await this.stateStore.save(next);
      }
      replaceRuntimeState(this.state, next);
      const published = this.state.bot_runtime_bindings[bindingId]!;
      try {
        this.onRuntimeMaterialized?.(bot.id);
      } catch {
        // Product projection must not affect dispatch fencing.
      }
      return published;
    });
  }

  /**
   * Reuse-path commit fence: mirrors the publish critical-section checks
   * without the session/body work. Runs on the shared mutex so the read is
   * linearizable against a concurrent teardown finalization; the barrier set
   * just before this read still fails closed here.
   */
  private async assertGroupMemberReuseDispatchable(
    bot: BotProfile,
    scope: { conversationId: string; topicId: string },
  ): Promise<void> {
    await this.stateMutex.run(async () => {
      const liveConversation = this.state.conversations[scope.conversationId];
      if (!liveConversation || liveConversation.kind !== "group") {
        throw new BotError("conversation_not_group", `conversation "${scope.conversationId}" is not a Group`);
      }
      if (!liveConversation.botIds.includes(bot.id)) {
        throw new BotError(
          "group_member_not_member",
          `bot "${bot.id}" is not a member of group "${scope.conversationId}"`,
        );
      }
      if (liveConversation.lifecycle === "deleting") {
        throw new BotError("conversation_deleting", `group "${scope.conversationId}" is deleting`);
      }
      const liveTopic = this.state.conversation_topics[scope.topicId];
      if (!liveTopic || liveTopic.conversationId !== scope.conversationId) {
        throw new BotError("topic_not_found", `topic "${scope.topicId}" does not belong to group "${scope.conversationId}"`);
      }
      if (liveTopic.status !== "active") {
        throw new BotError("topic_deleting", `topic "${scope.topicId}" is deleting`);
      }
      let liveBot: BotProfile;
      try {
        liveBot = this.bots.getBot(bot.id);
      } catch {
        throw new BotError("bot_not_found", `bot "${bot.id}" does not exist`);
      }
      if (!liveBot.enabled) {
        throw new BotError("bot_disabled", `bot "${bot.id}" is disabled`);
      }
    });
  }

  private findScopedGroupMemberBinding(
    conversationId: string,
    topicId: string,
    botId: string,
  ): GroupMemberRuntimeBinding | undefined {
    const scopedId = createScopedGroupMemberBindingId(conversationId, topicId, botId);
    const scoped = this.state.bot_runtime_bindings[scopedId];
    if (!scoped) {
      return undefined;
    }
    if (scoped.scope !== "group-member") {
      throw this.groupMemberBindingConflict(botId, scoped);
    }
    if (classifyGroupMemberBindingOwnership(scoped, botId, conversationId, topicId) !== "owned") {
      throw this.groupMemberBindingConflict(botId, scoped);
    }
    return scoped;
  }

  private findOwnedGroupMemberSession(
    bindingId: string,
    botId: string,
    conversationId: string,
    topicId: string,
  ): LogicalSession | undefined {
    let owned: LogicalSession | undefined;
    for (const session of Object.values(this.state.sessions)) {
      if (session.owner?.kind !== "group-member" || session.owner.bindingId !== bindingId) {
        continue;
      }
      const ownership = classifyGroupMemberSessionOwnership(
        session,
        botId,
        bindingId,
        conversationId,
        topicId,
      );
      if (ownership === "conflict") {
        throw this.groupMemberOwnershipConflict(botId, session.alias, bindingId, conversationId, session);
      }
      if (ownership === "owned") {
        if (owned) {
          throw this.groupMemberOwnershipConflict(botId, session.alias, bindingId, conversationId, session);
        }
        owned = session;
      }
    }
    if (!owned) {
      return undefined;
    }
    // The owned hit must also be the unique logical-id holder: a shadow
    // session sharing the id is ambiguity, not a first-match win.
    const idHolders = Object.values(this.state.sessions).filter(
      (session) => session.logical_session_id === owned.logical_session_id,
    );
    if (idHolders.length !== 1 || idHolders[0]?.alias !== owned.alias) {
      throw this.groupMemberOwnershipConflict(botId, owned.alias, bindingId, conversationId, owned);
    }
    return owned;
  }

  /**
   * Unified binding/session resolver: the single cardinality rule for
   * reuse, publish, effort-clear release, and teardown. The logical-id axis
   * is fully scanned (never first-match): missing on both axes is
   * stale/absent, exactly one same-alias match with an owned link is live,
   * and anything else (single-axis presence, alias/id disagreement, or a
   * duplicated logical id) is a conflict with zero release and zero
   * binding mutation.
   */
  private resolveGroupMemberBindingSession(
    binding: GroupMemberRuntimeBinding,
  ): { byAlias?: LogicalSession; byIdMatches: LogicalSession[] } {
    const byAlias = this.sessions.getLogicalSessionRecord(binding.sessionAlias);
    const byIdMatches = Object.values(this.state.sessions).filter(
      (session) => session.logical_session_id === binding.logicalSessionId,
    );
    return { ...(byAlias ? { byAlias } : {}), byIdMatches };
  }

  private groupMemberBindingHasAnySession(binding: GroupMemberRuntimeBinding): boolean {
    return this.sessions.getLogicalSessionRecord(binding.sessionAlias) !== null
      || this.sessions.getLogicalSessionById(binding.logicalSessionId) !== null;
  }

  private groupMemberBindingSessionIsLive(
    binding: GroupMemberRuntimeBinding,
    options?: { allowFullyMissing?: boolean },
  ): boolean {
    this.assertGroupMemberBindingIdentity(binding);
    const { byAlias, byIdMatches } = this.resolveGroupMemberBindingSession(binding);
    if (!byAlias && byIdMatches.length === 0) {
      // Missing on both axes: stale in the reuse path (conflict — the
      // caller cannot know whether a repair candidate exists yet), but a
      // legal repair shape in publishGroupMemberRuntime, which has already
      // verified the newly-created owned candidate for the same binding.
      if (options?.allowFullyMissing === true) {
        return false;
      }
      throw this.groupMemberBindingConflict(binding.botId, binding);
    }
    if (
      !byAlias
      || byIdMatches.length !== 1
      || byIdMatches[0]?.alias !== byAlias.alias
    ) {
      throw this.groupMemberBindingConflict(binding.botId, binding);
    }
    this.assertGroupMemberBindingOwnsSession(binding, byAlias);
    return true;
  }
  private async alignGroupMemberSessionRuntime(
    binding: GroupMemberRuntimeBinding,
    bot: { model?: string; effort?: string },
  ): Promise<void> {
    const session = this.sessions.getLogicalSessionRecord(binding.sessionAlias);
    if (!session) {
      return;
    }
    this.assertGroupMemberBindingOwnsSession(binding, session);
    if (session.model !== bot.model) {
      await this.sessions.setSessionModel(binding.sessionAlias, bot.model);
    }
    if (session.effort !== bot.effort) {
      await this.sessions.setSessionEffort(binding.sessionAlias, bot.effort);
    }
  }

  private assertGroupMemberBindingIdentity(binding: GroupMemberRuntimeBinding): void {
    if (
      classifyGroupMemberBindingOwnership(
        binding,
        binding.botId,
        binding.conversationId,
        binding.topicId,
      ) !== "owned"
    ) {
      throw this.groupMemberBindingConflict(binding.botId, binding);
    }
  }

  private assertGroupMemberBindingOwnsSession(binding: GroupMemberRuntimeBinding, session: LogicalSession): void {
    this.assertGroupMemberBindingIdentity(binding);
    if (
      classifyGroupMemberBindingSessionLink(
        binding,
        session,
        binding.id,
        binding.botId,
        binding.conversationId,
        binding.topicId,
      ) !== "owned"
    ) {
      throw this.groupMemberOwnershipConflict(binding.botId, session.alias, binding.id, binding.conversationId, session);
    }
  }

  private groupMemberBindingConflict(botId: string, binding: BotRuntimeBinding): BotError {
    return new BotError(
      "runtime_ownership_conflict",
      "group member runtime binding ownership metadata is contradictory",
      { botId, binding },
    );
  }

  private groupMemberOwnershipConflict(
    botId: string,
    alias: string,
    bindingId: string,
    conversationId: string,
    session: LogicalSession,
  ): BotError {
    return new BotError(
      "runtime_ownership_conflict",
      `group member runtime ownership for session "${alias}" is contradictory`,
      { botId, binding: { bindingId, conversationId }, owner: session.owner },
    );
  }

  private async publishAdoptedBinding(
    bot: BotProfile,
    legacy: DirectBotRuntimeBinding,
    scopedId: string,
    scope: { conversationId: string; topicId: string; topic: ConversationTopic },
  ): Promise<BotRuntimeBinding> {
    const session = this.sessions.getLogicalSessionById(legacy.logicalSessionId)
      ?? this.findOwnedSession(legacy.id, bot.id, scope.conversationId);
    if (!session) {
      throw new BotError("session_missing", `failed to adopt owned session for bot "${bot.id}"`);
    }
    return await this.stateMutex.run(async () => {
      const live = this.findScopedBinding(scope.conversationId, scope.topicId, bot.id);
      if (live && this.bindingSessionIsLive(live)) {
        return live;
      }
      const timestamp = this.now().toISOString();
      const { conversation } = planDirectConversation(this.state, {
        botId: bot.id,
        title: bot.name,
        createdAt: bot.createdAt,
        updatedAt: bot.updatedAt,
      });
      const binding: BotRuntimeBinding = {
        id: scopedId,
        scope: "bot-direct",
        conversationId: conversation.id,
        topicId: scope.topicId,
        botId: bot.id,
        logicalSessionId: session.logical_session_id,
        sessionAlias: session.alias,
        createdAt: legacy.createdAt,
        updatedAt: timestamp,
      };
      const next = structuredClone(this.state);
      next.conversations[conversation.id] = next.conversations[conversation.id] ?? conversation;
      next.conversation_topics[scope.topic.id] = next.conversation_topics[scope.topic.id] ?? scope.topic;
      if (legacy.id !== scopedId) {
        delete next.bot_runtime_bindings[legacy.id];
      }
      const owned = next.sessions[session.alias];
      if (owned) {
        this.assertBindingOwnsSession(legacy, owned);
      }
      if (owned?.owner?.kind === "bot-direct") {
        owned.owner = createBotDirectOwner({
          bindingId: scopedId,
          botId: bot.id,
          conversationId: conversation.id,
          topicId: scope.topicId,
        });
      }
      next.bot_runtime_bindings[scopedId] = binding;
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(next);
      } else {
        await this.stateStore.save(next);
      }
      replaceRuntimeState(this.state, next);
      const published = this.state.bot_runtime_bindings[scopedId]!;
      try {
        this.onRuntimeMaterialized?.(bot.id);
      } catch {
        // Product projection must not affect dispatch fencing.
      }
      return published;
    });
  }

  private async publishDirectRuntime(
    bot: BotProfile,
    session: LogicalSession,
    bindingId: string,
    scope: { conversationId: string; topicId: string; topic: ConversationTopic },
  ): Promise<BotRuntimeBinding> {
    return await this.stateMutex.run(async () => {
      const live = this.findScopedBinding(scope.conversationId, scope.topicId, bot.id);
      if (live) {
        const oldById = this.sessions.getLogicalSessionById(live.logicalSessionId);
        const currentAlias = this.sessions.getLogicalSessionRecord(live.sessionAlias);
        const repairingFullyMissingOldSession = (
          !oldById
          && currentAlias?.logical_session_id === session.logical_session_id
          && currentAlias.alias === session.alias
        );
        if (repairingFullyMissingOldSession) {
          const owner = session.owner;
          const ownership = classifyDirectBotSessionOwnership(
            session,
            bot.id,
            this.ownedBindingIdsFor(bot.id, bindingId),
            scope.conversationId,
          );
          if (
            ownership !== "owned"
            || owner?.kind !== "bot-direct"
            || owner.bindingId !== bindingId
            || (owner.topicId !== undefined && owner.topicId !== scope.topicId)
          ) {
            throw this.ownershipConflict(
              bot.id,
              session.alias,
              { bindingId, conversationId: scope.conversationId },
              session,
            );
          }
          // Safe stale-binding repair: the old logical id no longer resolves
          // anywhere, while this exact alias is now the newly-created owned
          // candidate for the same deterministic binding.
        } else if (this.bindingSessionIsLive(live)) {
          return live;
        }
      }
      const timestamp = this.now().toISOString();
      const { conversation } = planDirectConversation(this.state, {
        botId: bot.id,
        title: bot.name,
        createdAt: bot.createdAt,
        updatedAt: bot.updatedAt,
      });
      if (scope.conversationId !== conversation.id) {
        throw new BotError("conversation_mismatch", "direct Bot conversation does not match this Bot");
      }
      const binding: BotRuntimeBinding = {
        id: bindingId,
        scope: "bot-direct",
        conversationId: conversation.id,
        topicId: scope.topicId,
        botId: bot.id,
        logicalSessionId: session.logical_session_id,
        sessionAlias: session.alias,
        createdAt: live?.createdAt ?? timestamp,
        updatedAt: timestamp,
        contextGeneration: this.state.conversation_topics[scope.topicId]?.contextGeneration ?? 1,
      };
      const next = structuredClone(this.state);
      next.conversations[conversation.id] = next.conversations[conversation.id] ?? conversation;
      next.conversation_topics[scope.topic.id] = next.conversation_topics[scope.topic.id] ?? scope.topic;
      next.bot_runtime_bindings[bindingId] = binding;
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(next);
      } else {
        await this.stateStore.save(next);
      }
      replaceRuntimeState(this.state, next);
      const published = this.state.bot_runtime_bindings[bindingId]!;
      try {
        this.onRuntimeMaterialized?.(bot.id);
      } catch {
        // Product projection must not affect dispatch fencing.
      }
      return published;
    });
  }

  private findScopedBinding(conversationId: string, topicId: string, botId: string): DirectBotRuntimeBinding | undefined {
    const scopedId = createScopedDirectBindingId(conversationId, topicId, botId);
    const scoped = this.state.bot_runtime_bindings[scopedId];
    if (!scoped) {
      return undefined;
    }
    if (
      scoped.scope !== "bot-direct"
      || scoped.topicId !== topicId
      || classifyDirectBotRuntimeBindingOwnership(scoped, botId, conversationId) !== "owned"
    ) {
      throw this.bindingConflict(botId, scoped);
    }
    return scoped;
  }

  private ownedBindingIdsFor(botId: string, includeId?: string): Set<string> {
    const ids = new Set<string>([createDirectBindingId(botId)]);
    if (includeId) {
      ids.add(includeId);
    }
    const conversationId = createDirectConversationId(botId);
    for (const binding of Object.values(this.state.bot_runtime_bindings)) {
      const ownership = classifyDirectBotRuntimeBindingOwnership(binding, botId, conversationId);
      if (ownership === "conflict") {
        throw this.bindingConflict(botId, binding);
      }
      if (ownership === "owned") {
        ids.add(binding.id);
      }
    }
    return ids;
  }

  private bindingConflict(botId: string, binding: BotRuntimeBinding): BotError {
    return new BotError(
      "runtime_ownership_conflict",
      "direct runtime binding ownership metadata is contradictory",
      { botId, binding },
    );
  }

  private ownershipConflict(
    botId: string,
    alias: string,
    binding: Pick<DirectBotRuntimeBinding, "id" | "conversationId"> | { bindingId: string; conversationId: string },
    session: LogicalSession,
  ): BotError {
    return new BotError(
      "runtime_ownership_conflict",
      `direct runtime ownership for session "${alias}" is contradictory`,
      { botId, binding, owner: session.owner },
    );
  }

  private assertBindingIdentity(binding: DirectBotRuntimeBinding): void {
    if (
      classifyDirectBotRuntimeBindingOwnership(
        binding,
        binding.botId,
        createDirectConversationId(binding.botId),
      ) !== "owned"
    ) {
      throw this.bindingConflict(binding.botId, binding);
    }
  }

  private assertBindingOwnsSession(binding: DirectBotRuntimeBinding, session: LogicalSession): void {
    this.assertBindingIdentity(binding);
    if (
      classifyDirectBotBindingSessionLink(
        binding,
        session,
        this.ownedBindingIdsFor(binding.botId, binding.id),
      ) !== "owned"
    ) {
      throw this.ownershipConflict(binding.botId, session.alias, binding, session);
    }
  }

  private findOwnedSession(bindingId: string, botId: string, conversationId: string): LogicalSession | undefined {
    for (const session of Object.values(this.state.sessions)) {
      if (session.owner?.kind !== "bot-direct" || session.owner.bindingId !== bindingId) {
        continue;
      }
      const ownership = classifyDirectBotSessionOwnership(
        session,
        botId,
        this.ownedBindingIdsFor(botId, bindingId),
        conversationId,
      );
      if (ownership === "conflict") {
        throw this.ownershipConflict(botId, session.alias, { bindingId, conversationId }, session);
      }
      if (ownership === "owned") {
        return session;
      }
    }
    return undefined;
  }

  private bindingSessionIsLive(binding: DirectBotRuntimeBinding): boolean {
    this.assertBindingIdentity(binding);
    const byId = this.sessions.getLogicalSessionById(binding.logicalSessionId);
    const byAlias = this.sessions.getLogicalSessionRecord(binding.sessionAlias);
    if (!byId && !byAlias) {
      return false;
    }
    if (
      !byId
      || !byAlias
      || byId.logical_session_id !== byAlias.logical_session_id
      || byId.alias !== byAlias.alias
    ) {
      throw this.bindingConflict(binding.botId, binding);
    }
    this.assertBindingOwnsSession(binding, byAlias);
    return true;
  }

  private async alignSessionRuntime(
    binding: DirectBotRuntimeBinding,
    bot: { model?: string; effort?: string },
  ): Promise<void> {
    const session = this.sessions.getLogicalSessionRecord(binding.sessionAlias);
    if (!session) {
      return;
    }
    this.assertBindingOwnsSession(binding, session);
    if (session.model !== bot.model) {
      await this.sessions.setSessionModel(binding.sessionAlias, bot.model);
    }
    if (session.effort !== bot.effort) {
      await this.sessions.setSessionEffort(binding.sessionAlias, bot.effort);
    }
  }
}
