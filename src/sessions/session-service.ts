import { randomBytes, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { isLegacyCodexCommand, resolveAgentCommand, resolveConfiguredAgentLaunch } from "../config/resolve-agent-command";
import { isAcpOutputGuardArgv, wrapAcpOutputGuardArgv } from "../adapters/acp-output-guard";
import { CLAUDE_READ_ONLY_POLICY, supportsEnforcedReadOnly, wrapReadOnlyAgentArgv, type EnforcedExecutionPolicy } from "../adapters/conversation-effect-policy";
import { ConversationError } from "../conversations/conversation-error";
import {
  classifyRecordedPreinstalledAdapterCommand,
  isManagedAdapterCommand,
} from "../adapters/adapter-catalog";
import { isDefaultHermesCommand, isHermesShimCommand } from "../adapters/hermes-shim";
import { deriveAgentAlias, isDerivedAgentArgv, renderAgentArgvIdentity, type AgentLaunchSpec } from "../config/agent-launch";
import { resolveConfigPathForCurrentEnv } from "../config/config-path";
import { ENFORCED_READ_ONLY_EXECUTOR_VERSION } from "../adapters/conversation-effect-policy";
import type { AgentConfig, AppConfig, WechatReplyMode } from "../config/types";
import { t } from "../i18n/index.js";
import { assertEligibleForRuntimePermissionChange } from "../bridge/engine/runtime/runtime-permission-policy";
import { AsyncMutex } from "../orchestration/async-mutex";
import { sameCoordinatorSession, stableCoordinatorSession } from "../orchestration/coordinator-identity";
import { resolveWorkerAgentLaunch, shouldGuardWorkerAcpOutput } from "../orchestration/worker-launch";
import type { WorkerBindingRecord } from "../orchestration/orchestration-types";
import type { StateStore } from "../state/state-store";
import { replaceRuntimeState } from "../state/replace-runtime-state";
import type { AppState, BackgroundResult, ChatContextState, LogicalSession, LogicalSessionOwner, SessionTransportEngine } from "../state/types";
import { isHiddenProductSessionOwner } from "../state/types";
import type { SessionResourceLifecyclePublishInput } from "./session-resource-catalog";
import type { AgentSession, ResolvedSession } from "../transport/types";
import { physicalLifecycleKeyForResolvedSession } from "../bridge/engine/runtime/physical-session-identity";
import {
  buildDefaultTransportSession,
  getChannelIdFromChatKey,
  isSessionAliasVisibleInChannel,
  resolveSessionAliasForInput,
  toDisplaySessionAlias,
} from "../channels/channel-scope";
import { expandHome } from "../util/path.js";
import { registerSwitchIntent, type SwitchIntentRecord, type SwitchTarget } from "../handoff/switch-intent";
import { parkedEngineKeyOf, type ParkedEngineAnchor } from "../handoff/parked-engines";

interface SessionListItem {
  alias: string;
  internalAlias: string;
  agent: string;
  workspace: string;
  isCurrent: boolean;
}

export interface SessionSwitchResult {
  alias: string;
  agent: string;
  workspace: string;
  previousAlias?: string;
}

export type FuzzyAliasResult =
  | { kind: "match"; alias: string }
  | { kind: "ambiguous"; candidates: Array<{ alias: string; agent: string; workspace: string }> }
  | { kind: "none" };

interface NativeSessionAttachmentInput {
  alias: string;
  agent: string;
  workspace: string;
  transportSession: string;
  transportAgentCommand?: string;
  /** Positional acpx agent for structured launches (overlay alias or driver). */
  transportAcpxAgent?: string;
  transportAgentArgv?: string[];
  agentSessionId?: string;
  executionInstanceId?: string;
  title?: string | null;
  updatedAt?: string;
}

interface NativeSessionListInput {
  agent: string;
  workspace?: string;
  cwd: string;
  sessions: AgentSession[];
  nextCursor?: string | null;
}

interface NativeSessionListResult {
  agent: string;
  workspace?: string;
  cwd: string;
  sessions: AgentSession[];
  nextCursor?: string | null;
}

interface SessionServiceOptions {
  stateMutex?: AsyncMutex;
  now?: () => number;
  /** Injectable for tests; defaults to the real platform. */
  platform?: NodeJS.Platform;
  /** Trusted root for classifying persisted preinstalled adapter identities. */
  runtimeRoot?: string;
  /** Whether interactive permission confirmation is available. */
  permissionInteractionCapable?: boolean;
  /** Trusted local instance identity; persisted equal ids are local, not remote. */
  localInstanceId?: () => string;
}

export interface ResolveSessionOptions {
  /** Guard a newly-created structured launch before it reaches official acpx. Defaults to true. */
  guardAcpOutput?: boolean;
  /** Remote target identity; allows agents that exist only on that instance. */
  executionInstanceId?: string;
}

export interface SessionStateWriter extends Pick<StateStore, "save"> {
  saveNow?(state: AppState): Promise<void>;
}

export interface SessionLockedTransaction {
  setTransportAgentCommandDurably(alias: string, transportAgentCommand: string | undefined): Promise<void>;
}

/**
 * State-level invariant: any persisted Runtime affinity, whether on a logical
 * session or an orchestration worker binding. Permission transitions, startup
 * gates, and health checks must consult this — never sessions alone.
 */
export function hasPersistedRuntimeBindings(state: AppState): boolean {
  for (const session of Object.values(state.sessions)) {
    if (session.transport_engine === "runtime") {
      return true;
    }
  }
  for (const binding of Object.values(state.orchestration.workerBindings)) {
    if (binding.transportEngine === "runtime") {
      return true;
    }
  }
  return false;
}

export class SessionService {
  private conversationWorktreeResolver?: (session: LogicalSession) => string;
  setConversationWorktreeResolver(resolver: (session: LogicalSession) => string): void {
    this.conversationWorktreeResolver = resolver;
  }
  private readonly stateMutex: AsyncMutex;
  private readonly now: () => number;
  private readonly platform: NodeJS.Platform;
  private readonly runtimeRoot: string;
  /**
   * The executor this daemon attests for enforced read-only Runs: the released
   * xacpx build itself, which spawns the agent from its own pinned adapter. A
   * custom or PATH-resolved executor cannot be attested by version.
   */
  private readonly readOnlyExecutor = Object.freeze({
    source: "bundled" as const,
    packageVersion: ENFORCED_READ_ONLY_EXECUTOR_VERSION,
  });
  private readonly permissionInteractionCapable?: boolean;
  private readonly localInstanceId: () => string;
  /**
   * Platform every launch spec in this service was resolved under. Callers that
   * re-resolve an agent launch (native session listing/attach) must use this,
   * not the ambient process.platform, or they compute a different catalog
   * identity than the sessions they are guarding.
   */
  get resolvedPlatform(): NodeJS.Platform {
    return this.platform;
  }
  private readonly pendingSessionAliasOperations = new Set<string>();
  private lifecyclePublisher: ((input: SessionResourceLifecyclePublishInput) => void) | undefined;
  constructor(
    private readonly config: AppConfig,
    private readonly stateStore: SessionStateWriter,
    private readonly state: AppState,
    options: SessionServiceOptions = {},
  ) {
    this.stateMutex = options.stateMutex ?? new AsyncMutex();
    this.now = options.now ?? (() => Date.now());
    this.platform = options.platform ?? process.platform;
    this.runtimeRoot = options.runtimeRoot ?? dirname(resolveConfigPathForCurrentEnv());
    this.permissionInteractionCapable = options.permissionInteractionCapable;
    this.localInstanceId = options.localInstanceId ?? (() => "local");
  }

  /**
   * Engine affinity for a NEW session. There is exactly one engine now (the
   * native ACP Runtime); the value is still recorded on the session so
   * persisted identity tuples and legacy rows keep comparing like with like.
   */
  resolveEngineForNewSession(_input: { alias: string; agent: string; workspace: string }): SessionTransportEngine {
    // One engine, no fallback: a permission tuple the Runtime cannot honour must
    // refuse creation here (before any row is persisted) instead of producing a
    // session whose every turn is doomed.
    assertEligibleForRuntimePermissionChange(
      true,
      {
        permissionPolicy: this.config.transport.permissionPolicy,
        nonInteractivePermissions: this.config.transport.nonInteractivePermissions,
      },
      { interactionAvailable: this.permissionInteractionCapable === true },
    );
    return "runtime";
  }

  supportsConversationReadOnly(agent: string): boolean {
    return supportsEnforcedReadOnly(this.config.agents[agent], this.config.transport, this.readOnlyExecutor);
  }

  async createSession(
    alias: string,
    agent: string,
    workspace: string,
    options?: { owner?: LogicalSessionOwner; model?: string; effort?: string; executionPolicy?: EnforcedExecutionPolicy; executionWorktree?: LogicalSession["execution_worktree"]; transportSession?: string; executionInstanceId?: string },
  ): Promise<ResolvedSession> {
    // One engine means one eligibility rule: a permission tuple the Runtime
    // cannot honour refuses creation here, before anything is persisted.
    assertEligibleForRuntimePermissionChange(
      true,
      {
        permissionPolicy: this.config.transport.permissionPolicy,
        nonInteractivePermissions: this.config.transport.nonInteractivePermissions,
      },
      { interactionAvailable: this.permissionInteractionCapable === true },
    );
    return await this.createLogicalSession(
      alias,
      agent,
      workspace,
      options?.transportSession ?? `${workspace}:${alias}`,
      undefined,
      undefined,
      undefined,
      undefined,
      options,
    );
  }

  /**
   * All currently-known logical sessions resolved to transport sessions, deduped by
   * the composite identity acpx keys its session records on (agent + agent command +
   * cwd + transport session name). Two aliases sharing a transport-session *name*
   * but differing in agent/cwd (possible via /session attach) resolve to different
   * acpx records with their own warm queue owners, so both must survive. Sessions
   * whose agent or workspace is no longer registered are skipped (toResolvedSession
   * would throw). Used by startup/shutdown cleanup to reap warm acpx queue owners;
   * never throws.
   */
  listAllResolvedSessions(): ResolvedSession[] {
    const seen = new Set<string>();
    const resolved: ResolvedSession[] = [];
    for (const session of Object.values(this.state.sessions)) {
      let candidate: ResolvedSession;
      try {
        candidate = this.toResolvedSession(session);
      } catch {
        // Agent/workspace de-registered since this session was created — skip it.
        continue;
      }
      // Same composite key as reapQueueOwners/defaultResolveRecordId; JSON.stringify
      // so cwd values with arbitrary characters cannot collide.
      const key = JSON.stringify([
        candidate.agent,
        candidate.agentCommand ?? null,
        candidate.cwd,
        candidate.transportSession,
      ]);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      resolved.push(candidate);
    }
    return resolved;
  }

  /**
   * Every logical session for one configured agent and workspace, including
   * product-owned runtimes. Callers that build a public DTO must not copy
   * `resolved.alias` onto it.
   */
  listCapabilityTargets(agent: string, workspace: string): Array<{
    productOwned: boolean;
    botId?: string;
    scope?: "bot-direct" | "group-member" | "group-controller";
    resolved: ResolvedSession;
  }> {
    const targets = [];
    for (const session of Object.values(this.state.sessions)) {
      if (session.agent !== agent || session.workspace !== workspace) continue;
      let resolved: ResolvedSession;
      try {
        resolved = this.toResolvedSession(session);
      } catch {
        continue;
      }
      const productOwned = isHiddenProductSessionOwner(session.owner);
      targets.push({
        productOwned,
        ...(session.owner?.botId ? { botId: session.owner.botId } : {}),
        ...(session.owner?.kind ? { scope: session.owner.kind } : {}),
        resolved,
      });
    }
    return targets;
  }


  /**
   * One entry per persisted logical session — NO physical dedupe. This is the
   * recovery catalog for the Runtime durable queue (`runtime-queue/<LID>.json`
   * is keyed by logical id): two logical aliases sharing one physical acpx
   * session have independent journals and both must be primed on restart.
   * Physical owner cleanup keeps using listAllResolvedSessions().
   */
  listAllResolvedLogicalSessions(): ResolvedSession[] {
    const resolved: ResolvedSession[] = [];
    for (const session of Object.values(this.state.sessions)) {
      try {
        resolved.push(this.toResolvedSession(session));
      } catch {
        // Agent/workspace de-registered since this session was created — skip it.
        continue;
      }
    }
    return resolved;
  }

  /** True when any persisted binding (logical session or orchestration worker binding) selects the Runtime engine. */
  hasPersistedRuntimeBindings(): boolean {
    return hasPersistedRuntimeBindings(this.state);
  }

  /**
   * Resolve an orchestration worker binding to the same ResolvedSession shape
   * production dispatch uses (main.ts resolveWorkerRuntimeSession): workspace
   * cwd from config, launch fields from the worker agent resolution, and the
   * binding's own persisted logicalSessionId/transportEngine. Returns null
   * when the binding cannot be resolved (unknown agent/workspace without an
   * explicit cwd) or carries no persisted identity — fail closed, never guess.
   *
   * Pathless/ephemeral bindings keep working after their workspace
   * registration is removed: when `binding.cwd` is present it IS the physical
   * target (the workspace name is provenance only), so the workspace config
   * is required only to derive a default cwd. This mirrors
   * resolveWorkerRuntimeSession's explicit-cwd branch; requiring registration
   * here would make restart prime, queue recovery, and physical-group scans
   * silently drop a worker that dispatch can still resolve.
   */
  resolveWorkerBindingSession(workerSession: string): ResolvedSession | null {
    const binding: WorkerBindingRecord | undefined =
      this.state.orchestration.workerBindings[workerSession];
    if (!binding) {
      return null;
    }
    if (!binding.logicalSessionId || !binding.transportEngine) {
      return null;
    }
    const agentConfig: AgentConfig | undefined = this.config.agents[binding.targetAgent];
    if (!agentConfig) {
      return null;
    }
    const workspaceConfig = this.config.workspaces[binding.workspace];
    // A blank cwd is not an explicit target (staging treats it the same way).
    // No usable explicit cwd: the physical target can only come from the
    // registered workspace. Both missing means nothing resolvable remains.
    const explicitCwd = binding.cwd !== undefined && binding.cwd.trim().length > 0;
    const rawCwd = explicitCwd ? binding.cwd : workspaceConfig?.cwd;
    if (rawCwd === undefined) {
      return null;
    }
    const cwd = expandHome(rawCwd);
    const launch = resolveWorkerAgentLaunch(agentConfig, this.config.transport, binding);
    return {
      alias: workerSession,
      agent: binding.targetAgent,
      driver: agentConfig.driver,
      settingsPolicy: agentConfig.settingsPolicy,
      ...(launch.agentCommand ? { agentCommand: launch.agentCommand } : {}),
      ...(launch.acpxAgent ? { acpxAgent: launch.acpxAgent } : {}),
      ...(launch.rawCommand ? { rawCommand: launch.rawCommand } : {}),
      ...(launch.agentArgv ? { agentArgv: launch.agentArgv } : {}),
      model: agentConfig.model,
      workspace: binding.workspace,
      transportSession: workerSession,
      // Physical identity must match production dispatch: a worker binding
      // persists its own cwd (delegate request), which overrides the
      // workspace default. Recovering with the default would acquire/ensure
      // a DIFFERENT physical Runtime session for the same logical journal.
      cwd,
      logicalSessionId: binding.logicalSessionId,
      transportEngine: binding.transportEngine,
    };
  }

  /**
   * Full Runtime queue recovery catalog: every persisted logical session plus
   * every resolvable orchestration worker binding. Journals are keyed by
   * logical id on both paths, so restart prime must see both — a worker
   * journal stranded outside this catalog would never auto-drain.
   */
  listRuntimeQueueRecoverySessions(): ResolvedSession[] {
    const recovered = this.listAllResolvedLogicalSessions();
    for (const workerSession of Object.keys(this.state.orchestration.workerBindings)) {
      const resolved = this.resolveWorkerBindingSession(workerSession);
      if (resolved) {
        recovered.push(resolved);
      }
    }
    return recovered;
  }

  resolveSession(
    alias: string,
    agent: string,
    workspace: string,
    transportSession: string,
    options: ResolveSessionOptions = {},
  ): ResolvedSession {
    this.validateSession(alias, agent, workspace, undefined, options.executionInstanceId);
    const existing = this.state.sessions[alias];
    const sameAgentExisting = existing && existing.agent === agent ? existing : undefined;
    return this.toResolvedSession({
      alias,
      agent,
      workspace,
      transport_session: transportSession,
      // Transient (never persisted by this method): carry the live session's id
      // when one exists; the placeholder is discarded on the next real create.
      logical_session_id: existing?.logical_session_id ?? randomUUID(),
      transport_engine:
        sameAgentExisting?.transport_engine ??
        this.resolveEngineForNewSession({ alias, agent, workspace }),
      transport_agent_command: sameAgentExisting?.transport_agent_command,
      transport_acpx_agent: sameAgentExisting?.transport_acpx_agent,
      transport_agent_argv: sameAgentExisting?.transport_agent_argv,
      // same model that gets persisted (keeps acpx and state in agreement).
      model: sameAgentExisting?.model,
      model_reset: sameAgentExisting?.model_reset,
      effort: sameAgentExisting?.effort,
      execution_instance_id: options.executionInstanceId ?? sameAgentExisting?.execution_instance_id,
      execution_driver: sameAgentExisting?.execution_instance_id === (options.executionInstanceId ?? sameAgentExisting?.execution_instance_id)
        ? sameAgentExisting?.execution_driver
        : undefined,
      created_at: existing?.created_at ?? new Date().toISOString(),
      last_used_at: new Date().toISOString(),
    }, { ...options, guardAcpOutput: options.guardAcpOutput ?? true });
  }

  async attachSession(
    alias: string,
    agent: string,
    workspace: string,
    transportSession: string,
    transportAgentCommand?: string,
    transportAcpxAgent?: string,
    transportAgentArgv?: string[],
    executionInstanceId?: string,
  ): Promise<ResolvedSession> {
    return await this.createLogicalSession(
      alias,
      agent,
      workspace,
      transportSession,
      transportAgentCommand,
      undefined,
      transportAcpxAgent,
      transportAgentArgv,
      { ...(executionInstanceId ? { executionInstanceId } : {}) },
    );
  }

  async attachNativeSession(input: NativeSessionAttachmentInput): Promise<ResolvedSession> {
    return await this.createLogicalSession(
      input.alias,
      input.agent,
      input.workspace,
      input.transportSession,
      input.transportAgentCommand,
      {
        source: "agent-side",
        agentSessionId: input.agentSessionId,
        title: input.title,
        updatedAt: input.updatedAt,
      },
      input.transportAcpxAgent,
      input.transportAgentArgv,
      { ...(input.executionInstanceId ? { executionInstanceId: input.executionInstanceId } : {}) },
    );
  }

  async getSession(alias: string): Promise<ResolvedSession | null> {
    const session = this.state.sessions[alias];
    if (!session) {
      return null;
    }

    return this.toResolvedSession(session);
  }

  /** Persist driver identity only after the target instance's directory confirmed it. */
  async setExecutionDriver(
    alias: string,
    driver: string,
    expected: { agent: string; executionInstanceId: string },
  ): Promise<ResolvedSession> {
    const normalized = driver.trim();
    if (!normalized) throw new Error("remote driver must not be empty");
    return await this.mutate(async () => {
      const current = this.state.sessions[alias];
      if (!current) throw new Error(`session "${alias}" does not exist`);
      if (current.agent !== expected.agent || current.execution_instance_id !== expected.executionInstanceId
        || current.execution_instance_id === this.localInstanceId()) {
        throw new Error(`session "${alias}" no longer targets the confirmed remote agent`);
      }
      const nextState = structuredClone(this.state);
      nextState.sessions[alias]!.execution_driver = normalized;
      if (typeof this.stateStore.saveNow === "function") await this.stateStore.saveNow(nextState);
      else await this.stateStore.save(nextState);
      replaceRuntimeState(this.state, nextState);
      return this.toResolvedSession(this.state.sessions[alias]!);
    });
  }

  /**
   * Synchronously resolve a session by its internal alias (as stored in state).
   * Returns null if the alias is unknown or if the referenced agent/workspace is
   * no longer registered (i.e. toResolvedSession would throw).
   *
   * Used by handlePrompt to honour a `boundSessionAlias` captured at dispatch
   * time without requiring an async state mutation.
   */
  getResolvedSessionByInternalAlias(alias: string): ResolvedSession | null {
    const session = this.state.sessions[alias];
    if (!session) {
      return null;
    }
    try {
      return this.toResolvedSession(session);
    } catch {
      return null;
    }
  }

  // Read-only peek at the chat's current internal session alias. Unlike
  // getCurrentSession it does NOT touch last_used_at or persist, so it is safe to
  // call on the hot dispatch path for every inbound message.
  peekCurrentSessionAlias(chatKey: string): string | undefined {
    return this.state.chat_contexts[chatKey]?.current_session;
  }

  async getPreferredSessionForTransport(transportSession: string): Promise<ResolvedSession | null> {
    const target = stableCoordinatorSession(transportSession);
    const matches = Object.values(this.state.sessions)
      .filter((session) => stableCoordinatorSession(session.transport_session) === target)
      .sort((left, right) => right.last_used_at.localeCompare(left.last_used_at));

    const expectedAlias = target.split(":").at(-1);
    const expectedWorkspace = target.split(":")[0];
    const preferred =
      matches.find(
        (session) => session.alias === expectedAlias && session.workspace === expectedWorkspace,
      ) ?? matches[0];
    return preferred ? this.toResolvedSession(preferred) : null;
  }

  async findAttachedNativeSession(
    chatKey: string,
    agent: string,
    agentSessionId: string,
  ): Promise<ResolvedSession | null> {
    const channelId = getChannelIdFromChatKey(chatKey);
    for (const session of Object.values(this.state.sessions)) {
      if (session.source !== "agent-side") {
        continue;
      }
      if (isHiddenProductSessionOwner(session.owner)) {
        continue;
      }
      if (session.agent !== agent || session.agent_session_id !== agentSessionId) {
        continue;
      }
      if (!isSessionAliasVisibleInChannel(session.alias, channelId)) {
        continue;
      }
      return this.toResolvedSession(session);
    }
    return null;
  }

  async useSession(chatKey: string, alias: string): Promise<SessionSwitchResult> {
    return await this.mutate(async () => {
      const channelId = getChannelIdFromChatKey(chatKey);
      const internalAlias = resolveSessionAliasForInput(channelId, alias, Object.keys(this.state.sessions));
      const session = this.state.sessions[internalAlias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }

      // Automatic restore is a durability-gated lifecycle transition: apply the
      // whole mutation copy-on-write, publish it only after saveNow succeeds,
      // then emit exactly one `restored` event. A plain switch (nothing to
      // restore) keeps the cheap debounced in-place persist and emits nothing.
      if (session.archived) {
        const nextState = structuredClone(this.state);
        const result = this.applyUseSession(nextState, chatKey, internalAlias);
        await this.commitLifecycleTransition(nextState);
        this.publishLifecycleEvent("restored", nextState.sessions[internalAlias]!);
        return result;
      }

      const result = this.applyUseSession(this.state, chatKey, internalAlias);
      await this.persist();
      return result;
    });
  }

  /** Apply the use-session mutation (switch, plus restore when archived). */
  private applyUseSession(state: AppState, chatKey: string, internalAlias: string): SessionSwitchResult {
    const session = state.sessions[internalAlias]!;
    const prevCtx = state.chat_contexts[chatKey];
    const previousCurrent = prevCtx?.current_session;
    const carriedPrevious =
      previousCurrent && previousCurrent !== internalAlias ? previousCurrent : prevCtx?.previous_session;

    session.last_used_at = new Date().toISOString();
    // Sending a message to (or selecting) an archived session restores it.
    if (session.archived) {
      delete session.archived;
      delete session.archived_at;
    }
    // Spread the previous context so unread background_results (and any other
    // per-chat state) survive the switch; only current/previous change.
    const nextCtx: ChatContextState = { ...prevCtx, current_session: internalAlias };
    if (carriedPrevious) {
      nextCtx.previous_session = carriedPrevious;
    } else {
      delete nextCtx.previous_session;
    }
    state.chat_contexts[chatKey] = nextCtx;

    return {
      alias: toDisplaySessionAlias(session.alias),
      agent: session.agent,
      workspace: session.workspace,
      previousAlias: carriedPrevious ? toDisplaySessionAlias(carriedPrevious) : undefined,
    };
  }

  async usePreviousSession(chatKey: string): Promise<SessionSwitchResult | null> {
    return await this.mutate(async () => {
      const ctx = this.state.chat_contexts[chatKey];
      const prevInternal = ctx?.previous_session;
      if (!prevInternal) {
        return null;
      }
      const prevSession = this.state.sessions[prevInternal];
      if (!prevSession) {
        if (ctx) {
          delete ctx.previous_session;
          await this.persist();
        }
        return null;
      }

      const currentInternal = ctx?.current_session;
      prevSession.last_used_at = new Date().toISOString();
      // Preserve background_results and other per-chat state on toggle.
      const nextCtx: ChatContextState = { ...ctx, current_session: prevInternal };
      if (currentInternal && currentInternal !== prevInternal) {
        nextCtx.previous_session = currentInternal;
      } else {
        delete nextCtx.previous_session;
      }
      this.state.chat_contexts[chatKey] = nextCtx;
      await this.persist();

      return {
        alias: toDisplaySessionAlias(prevSession.alias),
        agent: prevSession.agent,
        workspace: prevSession.workspace,
        previousAlias:
          currentInternal && currentInternal !== prevInternal ? toDisplaySessionAlias(currentInternal) : undefined,
      };
    });
  }

  async setBackgroundResult(chatKey: string, alias: string, result: BackgroundResult): Promise<void> {
    await this.mutate(async () => {
      const ctx = this.state.chat_contexts[chatKey] ?? { current_session: "" };
      const results = { ...(ctx.background_results ?? {}), [alias]: result };
      this.state.chat_contexts[chatKey] = { ...ctx, background_results: results };
      await this.persist();
    });
  }

  async takeBackgroundResult(chatKey: string, alias: string): Promise<BackgroundResult | null> {
    return await this.mutate(async () => {
      const ctx = this.state.chat_contexts[chatKey];
      const found = ctx?.background_results?.[alias];
      if (!ctx || !found) return null;
      const remaining = { ...ctx.background_results };
      delete remaining[alias];
      if (Object.keys(remaining).length > 0) {
        this.state.chat_contexts[chatKey] = { ...ctx, background_results: remaining };
      } else {
        const { background_results: _omit, ...rest } = ctx;
        this.state.chat_contexts[chatKey] = rest;
      }
      await this.persist();
      return found;
    });
  }

  // Read-only; no persistence.
  listBackgroundResultAliases(chatKey: string): string[] {
    const results = this.state.chat_contexts[chatKey]?.background_results;
    return results ? Object.keys(results) : [];
  }

  resolveFuzzyAlias(chatKey: string, fragment: string): FuzzyAliasResult {
    const channelId = getChannelIdFromChatKey(chatKey);
    const frag = fragment.trim();
    const items = Object.values(this.state.sessions)
      .filter((session) => isSessionAliasVisibleInChannel(session.alias, channelId))
      .filter((session) => !isHiddenProductSessionOwner(session.owner))
      .map((session) => ({
        display: toDisplaySessionAlias(session.alias),
        agent: session.agent,
        workspace: session.workspace,
      }));

    const toCandidate = (item: { display: string; agent: string; workspace: string }) => ({
      alias: item.display,
      agent: item.agent,
      workspace: item.workspace,
    });

    const exact = items.find((item) => item.display === frag);
    if (exact) {
      return { kind: "match", alias: exact.display };
    }

    const prefix = items.filter((item) => item.display.startsWith(frag));
    if (prefix.length === 1) {
      return { kind: "match", alias: prefix[0]!.display };
    }
    if (prefix.length > 1) {
      return { kind: "ambiguous", candidates: prefix.map(toCandidate) };
    }

    const substring = items.filter((item) => item.display.includes(frag));
    if (substring.length === 1) {
      return { kind: "match", alias: substring[0]!.display };
    }
    if (substring.length > 1) {
      return { kind: "ambiguous", candidates: substring.map(toCandidate) };
    }

    return { kind: "none" };
  }

  async resolveAliasForChat(chatKey: string, displayAlias: string): Promise<string> {
    return this.resolveAliasForChatNow(chatKey, displayAlias);
  }

  resolveAliasForChatNow(chatKey: string, displayAlias: string): string {
    const channelId = getChannelIdFromChatKey(chatKey);
    return resolveSessionAliasForInput(channelId, displayAlias, Object.keys(this.state.sessions));
  }

  hasPendingSessionSwitch(chatKey: string, displayAlias: string): boolean {
    return this.state.sessions[this.resolveAliasForChatNow(chatKey, displayAlias)]?.pending_switch !== undefined;
  }

  buildDefaultTransportSessionForChat(chatKey: string, displayAlias: string): string {
    return buildDefaultTransportSession(getChannelIdFromChatKey(chatKey), displayAlias);
  }

  /**
   * Claim an alias before any transport side effects begin. The claim is synchronous,
   * so concurrent create entry points cannot both pass an existence check and orphan
   * one of two newly-created transport sessions.
   */
  tryReserveNewSessionAlias(alias: string): (() => void) | null {
    if (this.state.sessions[alias]) {
      return null;
    }
    return this.tryReserveSessionAliasOperation(alias);
  }

  /** Exclusively claim any lifecycle operation that can replace an alias binding. */
  tryReserveSessionAliasOperation(alias: string): (() => void) | null {
    if (this.pendingSessionAliasOperations.has(alias)) {
      return null;
    }
    this.pendingSessionAliasOperations.add(alias);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.pendingSessionAliasOperations.delete(alias);
    };
  }

  /**
   * Derive a free internal alias for a new session. When `desiredAlias` is already
   * taken (by an active OR archived session), append `-2`, `-3`, … until a free
   * slot is found.
   *
   * The alias may carry a channel prefix (`relay:demo`, `weixin:chat123/demo`); the
   * numeric suffix is always appended to the last path segment after the rightmost
   * `:` so prefix semantics are preserved (e.g. `relay:demo-2`, never `relay-2:demo`).
   */
  deriveFreeAlias(desiredAlias: string): string {
    const taken = Object.keys(this.state.sessions);
    const takenSet = new Set(taken);
    if (!takenSet.has(desiredAlias)) return desiredAlias;
    const sep = desiredAlias.lastIndexOf(":");
    const prefix = sep >= 0 ? desiredAlias.slice(0, sep + 1) : "";
    const base = sep >= 0 ? desiredAlias.slice(sep + 1) : desiredAlias;
    // If the base already carries a numeric suffix (e.g. "demo-2"), start
    // incrementing from that suffix instead of stacking a new one ("demo-2-2").
    const suffixMatch = /-(\d+)$/.exec(base);
    let startN = 2;
    let stem = base;
    if (suffixMatch) {
      startN = Number(suffixMatch[1]) + 1;
      stem = base.slice(0, -suffixMatch[0].length);
    }
    for (let n = startN; n <= 9999; n += 1) {
      const candidate = `${prefix}${stem}-${n}`;
      if (!takenSet.has(candidate)) return candidate;
    }
    // Extremely defensive fallback — 9999 collisions would require an absurd number
    // of sessions sharing the same base alias.
    throw new Error(`could not derive a free alias for "${desiredAlias}" after 9999 attempts`);
  }

  /**
   * Convenience: atomically derive a free alias (see `deriveFreeAlias`) AND
   * reserve it via `tryReserveNewSessionAlias`. If the derived alias loses the
   * race between the derive step and the reserve step (extremely rare because
   * callers typically run this while holding the state mutex), retry up to a
   * small, bounded number of times.
   *
   * Returns the chosen alias together with the reservation release callback, or
   * `null` if no reservation could be obtained.
   */
  tryReserveFreeSessionAlias(desiredAlias: string): { alias: string; release: () => void } | null {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const alias = this.deriveFreeAlias(desiredAlias);
      const release = this.tryReserveNewSessionAlias(alias);
      if (release) return { alias, release };
    }
    return null;
  }

  /**
   * Allocate a fresh acpx transport incarnation while preserving a stable logical
   * coordinator identity. Explicit "new session" paths use this; archive/restore
   * deliberately keep the transport already stored on the logical session.
   */
  buildFreshTransportSession(stableTransportSession: string): string {
    // Timestamp keeps names diagnosable; a full 64-bit random nonce prevents reuse
    // across daemon restarts, clock rollback, and independent SessionService instances.
    const timestamp = Math.max(0, Math.trunc(this.now()));
    const nonce = randomBytes(8).readBigUInt64BE().toString().padStart(20, "0");
    const generation = `${timestamp}${nonce}`;
    return `${stableTransportSession}:reset-${generation}`;
  }

  listInternalAliases(): string[] {
    return Object.keys(this.state.sessions);
  }

  /**
   * Read-only access to the persisted logical session record by internal alias.
   * Returns the LIVE record — callers must treat it as immutable. Exists for
   * consumers (the session resource catalog) that need fields ResolvedSession
   * does not carry (immutable logical_session_id, archived flag).
   */
  getLogicalSessionRecord(alias: string): LogicalSession | null {
    return this.state.sessions[alias] ?? null;
  }

  getLogicalSessionById(logicalSessionId: string): LogicalSession | null {
    return Object.values(this.state.sessions).find((session) => session.logical_session_id === logicalSessionId) ?? null;
  }

  /** Register or replace the selection that the next admitted send will apply. */
  async registerSessionSwitchIntent(
    alias: string,
    target: SwitchTarget,
    reason?: string,
  ): Promise<SwitchIntentRecord> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) throw new Error(`session "${alias}" does not exist`);
      if (!target.agent.trim()) throw new Error("switch target agent is required");
      session.parked_engines ??= {};
      session.clear_epoch ??= 0;
      session.switch_revision = Math.max(
        session.switch_revision ?? 0,
        session.pending_switch?.revision ?? 0,
      ) + 1;
      session.pending_switch = registerSwitchIntent(session.pending_switch, target, {
        clearEpoch: session.clear_epoch,
        revision: session.switch_revision,
        ...(reason !== undefined ? { reason } : {}),
      });
      session.last_used_at = new Date(this.now()).toISOString();
      await this.persist();
      return structuredClone(session.pending_switch);
    });
  }

  /** Atomic send-boundary claim. A reselection after this read wins next time. */
  async claimSessionSwitchIntent(
    alias: string,
    expectedRevision: number,
    expectedClearEpoch: number,
  ): Promise<SwitchIntentRecord | null> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      const pending = session?.pending_switch;
      if (!session || !pending
        || pending.revision !== expectedRevision
        || pending.clearEpoch !== expectedClearEpoch
        || (session.clear_epoch ?? 0) !== expectedClearEpoch) return null;
      return structuredClone(pending);
    });
  }

  /** Cancel only the revision the caller observed; never erase a newer reselection. */
  async cancelSessionSwitchIntent(alias: string, expectedRevision?: number): Promise<boolean> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session?.pending_switch
        || (expectedRevision !== undefined && session.pending_switch.revision !== expectedRevision)) return false;
      delete session.pending_switch;
      await this.persist();
      return true;
    });
  }

  /** Retire an applied intent only after its send was accepted. */
  async consumeSessionSwitchIntent(
    alias: string,
    expectedRevision: number,
    expectedClearEpoch: number,
  ): Promise<boolean> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session?.pending_switch
        || session.pending_switch.revision !== expectedRevision
        || session.pending_switch.clearEpoch !== expectedClearEpoch
        || (session.clear_epoch ?? 0) !== expectedClearEpoch) return false;
      delete session.pending_switch;
      session.consumed_switch_revision = Math.max(session.consumed_switch_revision ?? 0, expectedRevision);
      await this.persist();
      return true;
    });
  }

  /** Persist a native resume anchor without releasing or deleting its history. */
  async parkSessionEngine(alias: string, anchor: ParkedEngineAnchor): Promise<string> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) throw new Error(`session "${alias}" does not exist`);
      session.parked_engines ??= {};
      const key = parkedEngineKeyOf(anchor);
      session.parked_engines[key] = { ...anchor, parkedAt: new Date(this.now()).toISOString() };
      await this.persist();
      return key;
    });
  }

  async evictParkedSessionEngine(alias: string, key: string): Promise<boolean> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session?.parked_engines?.[key]) return false;
      delete session.parked_engines[key];
      await this.persist();
      return true;
    });
  }

  /** /clear invalidates every selection and resume anchor from the prior context. */
  async advanceSessionClearEpoch(alias: string): Promise<number> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) throw new Error(`session "${alias}" does not exist`);
      session.clear_epoch = (session.clear_epoch ?? 0) + 1;
      session.parked_engines = {};
      delete session.pending_switch;
      session.last_used_at = new Date(this.now()).toISOString();
      await this.persist();
      return session.clear_epoch;
    });
  }

  /**
   * Rebind an existing logical identity to a freshly prepared transport session.
   * Alias, LID, ownership and presentation survive; the old native record stays
   * on disk for resume/history and is released separately by the caller.
   */
  async replaceSessionSwitchBinding(
    alias: string,
    candidate: ResolvedSession,
    target: SwitchTarget,
    localInstanceId = "local",
  ): Promise<ResolvedSession> {
    return await this.mutate(async () => {
      const existing = this.state.sessions[alias];
      if (!existing) throw new Error(`session "${alias}" does not exist`);
      const nextState = structuredClone(this.state);
      const next = nextState.sessions[alias]!;
      next.agent = candidate.agent;
      next.execution_instance_id = target.instanceId === localInstanceId
        ? undefined
        : target.instanceId ?? existing.execution_instance_id;
      if (existing.agent !== candidate.agent || existing.execution_instance_id !== next.execution_instance_id) {
        delete next.execution_driver;
      }
      next.workspace = candidate.workspace;
      next.transport_session = candidate.transportSession;
      next.transport_agent_command = candidate.agentCommand;
      next.transport_acpx_agent = candidate.acpxAgent;
      next.transport_agent_argv = candidate.agentArgv ? [...candidate.agentArgv] : undefined;
      next.transport_engine = "runtime";
      next.source = undefined;
      next.agent_session_id = undefined;
      next.agent_session_title = undefined;
      next.agent_session_updated_at = undefined;
      next.attached_at = undefined;
      if (existing.agent !== candidate.agent) delete next.mode_id;
      next.model = target.resetModel
        ? undefined
        : Object.hasOwn(target, "model")
          ? target.model
          : existing.agent === candidate.agent ? existing.model : undefined;
      next.model_reset = target.resetModel
        ? true
        : target.model !== undefined || existing.agent !== candidate.agent
          ? undefined
          : existing.model_reset;
      next.effort = target.resetEffort
        ? undefined
        : Object.hasOwn(target, "effort")
          ? target.effort
          : existing.agent === candidate.agent ? existing.effort : undefined;
      next.parked_engines ??= {};
      next.clear_epoch ??= 0;
      next.last_used_at = new Date(this.now()).toISOString();
      if (typeof this.stateStore.saveNow === "function") await this.stateStore.saveNow(nextState);
      else await this.stateStore.save(nextState);
      replaceRuntimeState(this.state, nextState);
      return this.toResolvedSession(this.state.sessions[alias]!);
    });
  }

  async recordSessionNativeIdentity(alias: string, agentSessionId: string): Promise<void> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) throw new Error(`session "${alias}" does not exist`);
      session.agent_session_id = agentSessionId;
      await this.persist();
    });
  }

  /** Read-only view of every persisted logical session record, across all channels. */
  listLogicalSessionRecords(): LogicalSession[] {
    return Object.values(this.state.sessions);
  }

  async setCurrentSessionMode(chatKey: string, modeId: string | undefined): Promise<void> {
    await this.mutate(async () => {
      const currentAlias = this.state.chat_contexts[chatKey]?.current_session;
      if (!currentAlias) {
        throw new Error("no current session selected");
      }

      const session = this.state.sessions[currentAlias];
      if (!session) {
        throw new Error("no current session selected");
      }

      const normalizedModeId = modeId?.trim();
      if (normalizedModeId) {
        session.mode_id = normalizedModeId;
      } else {
        delete session.mode_id;
      }

      session.last_used_at = new Date().toISOString();
      await this.persist();
    });
  }

  async setCurrentSessionReplyMode(chatKey: string, replyMode: "stream" | "final" | "verbose" | undefined): Promise<void> {
    await this.mutate(async () => {
      const currentAlias = this.state.chat_contexts[chatKey]?.current_session;
      if (!currentAlias) {
        throw new Error("no current session selected");
      }

      const session = this.state.sessions[currentAlias];
      if (!session) {
        throw new Error("no current session selected");
      }

      if (replyMode) {
        session.reply_mode = replyMode;
      } else {
        delete session.reply_mode;
      }

      session.last_used_at = new Date().toISOString();
      await this.persist();
    });
  }

  async getCurrentSession(chatKey: string): Promise<ResolvedSession | null> {
    return await this.mutate(async () => {
      const currentAlias = this.state.chat_contexts[chatKey]?.current_session;
      if (!currentAlias) {
        return null;
      }

      const session = this.state.sessions[currentAlias];
      if (!session) {
        return null;
      }

      session.last_used_at = new Date().toISOString();
      await this.persist();
      return this.toResolvedSession(session);
    });
  }

  async listSessions(chatKey: string): Promise<SessionListItem[]> {
    const channelId = getChannelIdFromChatKey(chatKey);
    const currentAlias = this.state.chat_contexts[chatKey]?.current_session;
    return Object.values(this.state.sessions)
      .filter((session) => isSessionAliasVisibleInChannel(session.alias, channelId))
      .filter((session) => !isHiddenProductSessionOwner(session.owner))
      .map((session) => ({
        alias: toDisplaySessionAlias(session.alias),
        internalAlias: session.alias,
        agent: session.agent,
        workspace: session.workspace,
        isCurrent: session.alias === currentAlias,
      }));
  }

  countAliasesSharingTransport(transportSession: string, excludeAlias?: string): number {
    let count = 0;
    for (const session of Object.values(this.state.sessions)) {
      if (session.transport_session !== transportSession) {
        continue;
      }
      if (excludeAlias !== undefined && session.alias === excludeAlias) {
        continue;
      }
      count += 1;
    }
    return count;
  }

  /**
   * Finds every persisted owner that would contend for the SAME physical acpx
   * session as `session` (sessionKey + cwd + launch agent identity),
   * excluding the logical alias `excludeAlias`. Unlike countAliasesSharingTransport
   * (transport-name only), two aliases sharing a name but differing in
   * cwd/agent resolve to different physical records.
   *
   * The owner domain is daemon-wide: ordinary logical sessions AND
   * orchestration worker bindings. A worker binding persists its own
   * transportSession/cwd/launch identity and the RuntimeEngine, fence, and
   * queue-recovery paths all treat it as a real owner — membership that
   * ignored bindings would let a logical alias inherit a foreign engine or
   * hard-delete a physical record out from under a live worker.
   *
   * Fail-closed membership: transport-name mismatch proves a different
   * group without resolving (the name is part of the key), but same-name
   * rows whose agent/workspace is de-registered — or bindings without a
   * resolvable identity — cannot be proven in or out of the group. They are
   * reported as `indeterminateAliases` and lifecycle decisions MUST refuse
   * destructive last-owner operations while any remain — "cannot prove it
   * is outside" is never "proven outside".
   *
   * `excludeAlias` applies ONLY to the logical-alias namespace. Worker
   * bindings live in a separate namespace: a binding that shares its name
   * with the excluded logical alias is still a distinct owner and is never
   * excluded.
   */
  findPhysicalSiblings(
    session: ResolvedSession,
    excludeAlias?: string,
    excludeWorkerBinding?: string,
  ): { siblings: ResolvedSession[]; indeterminateAliases: string[] } {
    const key = physicalLifecycleKeyForResolvedSession(session);
    // Re-resolve rows with the SAME acp-output guard the incoming session
    // carries. On Windows an explicit agent `command` resolves to argv and the
    // guard wrapper becomes part of the physical identity, while on POSIX the
    // raw-command branch ignores the guard entirely. A guarded candidate
    // (worker bindings always guard) would never match its own unguarded row.
    const guardAcpOutput = isAcpOutputGuardArgv(session.agentArgv ?? []);
    const siblings: ResolvedSession[] = [];
    const indeterminateAliases: string[] = [];
    for (const row of Object.values(this.state.sessions)) {
      if (excludeAlias !== undefined && row.alias === excludeAlias) {
        continue;
      }
      if (row.transport_session !== session.transportSession) {
        continue;
      }
      let candidate: ResolvedSession;
      try {
        candidate = this.toResolvedSession(row, { guardAcpOutput });
      } catch {
        indeterminateAliases.push(row.alias);
        continue;
      }
      if (physicalLifecycleKeyForResolvedSession(candidate) === key) {
        siblings.push(candidate);
      }
    }
    for (const workerSession of Object.keys(this.state.orchestration.workerBindings)) {
      if (workerSession !== session.transportSession) {
        continue;
      }
      // A binding never inherits from itself: when resolving the engine FOR
      // a binding, its own (possibly still identity-less) record is not a
      // sibling. Every other owner still sees it — including as
      // indeterminate while its identity is missing.
      if (excludeWorkerBinding !== undefined && workerSession === excludeWorkerBinding) {
        continue;
      }
      const candidate = this.resolveWorkerBindingSession(workerSession);
      if (!candidate) {
        indeterminateAliases.push(workerSession);
        continue;
      }
      if (physicalLifecycleKeyForResolvedSession(candidate) === key) {
        siblings.push(candidate);
      }
    }
    return { siblings, indeterminateAliases };
  }

  /** Internal aliases of persisted sessions using workspace `name`. */
  aliasesUsingWorkspace(name: string): string[] {
    return Object.values(this.state.sessions)
      .filter((session) => session.workspace === name)
      .map((session) => session.alias);
  }

  /** Worker binding keys whose target agent is `name`. */
  workerBindingsUsingAgent(name: string): string[] {
    return Object.entries(this.state.orchestration.workerBindings)
      .filter(([, binding]) => binding.targetAgent === name)
      .map(([workerSession]) => workerSession);
  }

  /** Worker binding keys using workspace `name`. */
  workerBindingsUsingWorkspace(name: string): string[] {
    return Object.entries(this.state.orchestration.workerBindings)
      .filter(([, binding]) => binding.workspace === name)
      .map(([workerSession]) => workerSession);
  }

  /**
   * True when a persisted session or a worker binding still points at
   * workspace `name`. Call it only inside `withSessionLock` (`stateMutex.run`),
   * so both reads see one state snapshot. A bare call is for single-threaded
   * tests only.
   */
  isWorkspaceInUse(name: string): boolean {
    return this.aliasesUsingWorkspace(name).length > 0
      || this.workerBindingsUsingWorkspace(name).length > 0;
  }

  /** Internal aliases of persisted sessions using agent `name`. */
  aliasesUsingAgent(name: string): string[] {
    return Object.values(this.state.sessions)
      .filter((session) => session.agent === name)
      .map((session) => session.alias);
  }
  /**
 * Wire the sink for resource lifecycle events (production: the core
   * SessionResourceCatalog; the runtime calls this once after constructing
   * the catalog). Archive/restore/remove transitions report through it only
   * AFTER their state has been durably persisted — never before.
   */
  setSessionResourceLifecyclePublisher(publish: (input: SessionResourceLifecyclePublishInput) => void): void {
    this.lifecyclePublisher = publish;
  }

  private publishLifecycleEvent(type: SessionResourceLifecyclePublishInput["type"], record: LogicalSession): void {
    this.lifecyclePublisher?.({ type, record });
  }

  /**
   * Durability gate for lifecycle transitions: persist the copy-on-write
   * snapshot first (saveNow rejects on write failure, so the live state, chat
   * contexts and event stream all stay untouched), then publish the persisted
   * snapshot to the runtime state. Only after this resolves may the lifecycle
   * event be emitted.
   */
  private async commitLifecycleTransition(nextState: AppState): Promise<void> {
    // G11: must be crash-durable. Debounced save() is not enough.
    if (this.stateStore.saveNow) {
      await this.stateStore.saveNow(nextState);
    } else {
      await this.stateStore.save(nextState);
    }
    replaceRuntimeState(this.state, nextState);
  }

  async setArchived(alias: string, archived: boolean): Promise<void> {
    await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }
      // Only a genuine transition persists durably and publishes: re-archiving
      // an archived session (or unarchiving an active one) is a no-op, so each
      // logical operation produces at most one lifecycle event.
      const wasArchived = session.archived === true;
      if (wasArchived === archived) {
        return;
      }
      const nextState = structuredClone(this.state);
      const nextSession = nextState.sessions[alias]!;
      if (archived) {
        nextSession.archived = true;
        nextSession.archived_at = new Date(this.now()).toISOString();
      } else {
        delete nextSession.archived;
        delete nextSession.archived_at;
      }
      await this.commitLifecycleTransition(nextState);
      this.publishLifecycleEvent(archived ? "archived" : "restored", nextSession);
    });
  }

  async removeSession(alias: string): Promise<{ wasActive: boolean }> {
    return await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }
      // Pre-delete snapshot: the `removed` event must carry the session's
      // descriptor as it existed BEFORE deletion, so capture the record before
      // the copy-on-write transition drops it.
      const snapshot = structuredClone(session);

      const nextState = structuredClone(this.state);
      const wasActive = Object.values(nextState.chat_contexts).some(
        (ctx) => ctx.current_session === alias,
      );

      delete nextState.sessions[alias];

      for (const [chatKey, ctx] of Object.entries(nextState.chat_contexts)) {
        // Prune only references to the removed alias; keep the rest of the
        // chat context (other aliases' background_results, previous_session).
        if (ctx.previous_session === alias) {
          delete ctx.previous_session;
        }
        if (ctx.current_session === alias) {
          if (ctx.previous_session) {
            ctx.current_session = ctx.previous_session;
            delete ctx.previous_session;
          } else {
            ctx.current_session = "";
          }
        }
        if (ctx.background_results && alias in ctx.background_results) {
          delete ctx.background_results[alias];
          if (Object.keys(ctx.background_results).length === 0) {
            delete ctx.background_results;
          }
        }
        if (!ctx.current_session && !ctx.previous_session && !ctx.background_results) {
          delete nextState.chat_contexts[chatKey];
        }
      }

      await this.commitLifecycleTransition(nextState);
      this.publishLifecycleEvent("removed", snapshot);
      return { wasActive };
    });
  }

  async cacheNativeSessionList(chatKey: string, input: NativeSessionListInput): Promise<void> {
    await this.mutate(async () => {
      this.state.native_session_lists[chatKey] = {
        created_at: new Date(this.now()).toISOString(),
        agent: input.agent,
        ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
        cwd: input.cwd,
        sessions: input.sessions.map((session) => ({
          session_id: session.sessionId,
          ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
          ...(session.title !== undefined ? { title: session.title } : {}),
          ...(session.updatedAt !== undefined ? { updated_at: session.updatedAt } : {}),
        })),
        ...(input.nextCursor !== undefined ? { next_cursor: input.nextCursor } : {}),
      };
      await this.persist();
    });
  }

  async getNativeSessionList(chatKey: string, ttlMs = 10 * 60 * 1000): Promise<NativeSessionListResult | null> {
    const cached = this.state.native_session_lists[chatKey];
    if (!cached) {
      return null;
    }

    const createdAt = Date.parse(cached.created_at);
    if (Number.isNaN(createdAt)) {
      await this.deleteNativeSessionListIfCurrent(chatKey, cached);
      return null;
    }
    if (this.now() - createdAt > ttlMs) {
      await this.deleteNativeSessionListIfCurrent(chatKey, cached);
      return null;
    }

    return {
      agent: cached.agent,
      ...(cached.workspace !== undefined ? { workspace: cached.workspace } : {}),
      cwd: cached.cwd,
      sessions: cached.sessions.map((session) => ({
        sessionId: session.session_id,
        ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
        ...(session.title !== undefined ? { title: session.title } : {}),
        ...(session.updated_at !== undefined ? { updatedAt: session.updated_at } : {}),
      })),
      ...(cached.next_cursor !== undefined ? { nextCursor: cached.next_cursor } : {}),
    };
  }

  private async deleteNativeSessionListIfCurrent(
    chatKey: string,
    cached: AppState["native_session_lists"][string],
  ): Promise<void> {
    await this.mutate(async () => {
      if (this.state.native_session_lists[chatKey] !== cached) {
        return;
      }
      delete this.state.native_session_lists[chatKey];
      await this.persist();
    });
  }

  private toResolvedSession(session: LogicalSession, options: ResolveSessionOptions = {}): ResolvedSession {
    const localAgentConfig = this.config.agents[session.agent];
    const remoteTarget = session.execution_instance_id !== undefined
      && session.execution_instance_id !== this.localInstanceId();
    const remoteOnly = !localAgentConfig && remoteTarget;
    const agentConfig = localAgentConfig ?? (remoteOnly ? {} as AgentConfig : undefined);
    if (!agentConfig) {
      throw new Error(
        `session "${session.alias}" references agent "${session.agent}", but that agent is no longer registered`,
      );
    }

    const workspaceConfig = this.config.workspaces[session.workspace];
    if (!workspaceConfig) {
      throw new Error(
        `session "${session.alias}" references workspace "${session.workspace}", but that workspace is no longer registered`,
      );
    }

    // Relay/control and product-owned Conversation sessions ALWAYS use raw "stream"
    // reply mode and ignore every replyMode setting (per-session override AND
    // channel/global config).
    // replyMode — stream/verbose/final — only exists for TEXT channels (WeChat, Feishu)
    // that batch agent output into a limited number of discrete chat messages. The relay
    // web dashboard renders a single live markdown bubble and consumes the verbatim token
    // stream, so batched paragraph reconstruction would only shred multi-line markdown
    // (tables/headings). There is therefore no reason to ever run relay in another mode,
    // so it's hardcoded here rather than routed through resolve-reply-mode.
    //
    // Conversation sessions are identified by owner metadata: their unscoped brt_
    // aliases have no relay prefix. They produce the same verbatim transcript for
    // the dashboard and durable public results, including external channel bindings.
    // Relay detection is by the alias's channel prefix (`session.alias` is the internal,
    // channel-prefixed key of `state.sessions`). The one false positive is a LEGACY
    // (unprefixed) WeChat session a user literally named "relay:…": it would be read as
    // relay and stream instead of batch. This is an accepted edge of the pre-existing
    // channel-scope ambiguity (legacy weixin aliases aren't namespaced); the only robust
    // fix is a per-session channel field / prefixing weixin aliases — a schema migration
    // not worth it for this. Worst case: that one oddly-named session streams.
    //
    // Ordinary non-relay sessions return `undefined` so their `replyMode ?? "verbose"`
    // resolution (including per-session overrides via `session.reply_mode`) is unchanged.
    const channelId = getChannelIdFromChatKey(session.alias);
    const effectiveReplyMode = channelId === "relay" || isHiddenProductSessionOwner(session.owner)
      ? "stream"
      : undefined;
    const launch = remoteOnly
      ? { agentCommand: session.agent, acpxAgent: session.agent, rawCommand: session.agent, agentArgv: undefined }
      : this.resolveLaunchSpec(session, agentConfig, this.platform, options);

    return {
      alias: session.alias,
      agent: session.agent,
      driver: remoteTarget ? session.execution_driver : agentConfig.driver,
      settingsPolicy: agentConfig.settingsPolicy,
      agentCommand: launch.agentCommand,
      acpxAgent: launch.acpxAgent,
      rawCommand: launch.rawCommand,
      agentArgv: launch.agentArgv,
      // Session-level model wins; an explicit reset suppresses the config default.
      model: session.model_reset ? undefined : session.model ?? agentConfig.model,
      effort: session.effort,
      displayName: session.display_name,
      executionInstanceId: session.execution_instance_id,
      executionPolicy: session.execution_policy,
      workspace: session.workspace,
      transportSession: session.transport_session,
      source: session.source,
      logicalSessionId: session.logical_session_id,
      transportEngine: session.transport_engine,
      agentSessionId: session.agent_session_id,
      agentSessionTitle: session.agent_session_title,
      agentSessionUpdatedAt: session.agent_session_updated_at,
      attachedAt: session.attached_at,
      modeId: session.mode_id,
      replyMode: session.reply_mode,
      effectiveReplyMode,
      cwd: session.execution_worktree
        ? this.conversationWorktreeResolver?.(session) ?? (() => { throw new ConversationError("worktree_identity_mismatch", "worktree resolver is unavailable"); })()
        : expandHome(workspaceConfig.cwd),
      archived: session.archived === true,
      archivedAt: session.archived_at,
    };
  }

  /**
   * The launch spec for a session. Precedence mirrors the historical command
   * resolution: explicit config overrides win over recorded launches; recorded
   * launches stay sticky only when genuinely custom. Derived launches (managed
   * adapter pins, hermes shim, local fallback) are recomputed on restart from the
   * current pin, so the acpx session identity follows the current pin.
   */
  private resolveLaunchSpec(
    session: LogicalSession,
    agentConfig: AgentConfig,
    platform: NodeJS.Platform = this.platform,
    options: ResolveSessionOptions = {},
  ): AgentLaunchSpec {
    if (session.execution_policy !== undefined) {
      if (session.execution_policy !== CLAUDE_READ_ONLY_POLICY || !isHiddenProductSessionOwner(session.owner)
        || !this.supportsConversationReadOnly(session.agent)) {
        throw new ConversationError("runtime_revision_mismatch", "accepted read-only runtime contract is unavailable");
      }
      const base = resolveConfiguredAgentLaunch(agentConfig, this.config.transport, {
        platform, runtimeRoot: this.runtimeRoot,
      });
      if (!base.agentArgv) throw new ConversationError("runtime_revision_mismatch", "restricted runtime requires structured managed argv");
      const argv = wrapReadOnlyAgentArgv(base.agentArgv);
      return { agentArgv: argv, agentCommand: renderAgentArgvIdentity(argv), acpxAgent: deriveAgentAlias(agentConfig.driver, argv) };
    }
    const current = resolveConfiguredAgentLaunch(agentConfig, this.config.transport, {
      platform,
      runtimeRoot: this.runtimeRoot,
      guardAcpOutput: options.guardAcpOutput,
    });
    // 1. Explicit config `command` wins over any recording. On Unix this is a
    // raw `--agent` override; on Windows a single-token command is synthesized
    // into argv — either way the CURRENT config command must beat sticky
    // recorded history so operators can intentionally rebind an agent.
    if (current.rawCommand || resolveAgentCommand(agentConfig.driver, agentConfig.command)) {
      return current;
    }
    // Guarded structured launches persist the wrapper in their exact argv
    // identity. Existing/persisted resolution is intentionally unguarded by
    // default, but must still restore a wrapper that belongs to a new session
    // instead of recomputing the old unguarded derived adapter command.
    if (session.transport_acpx_agent && isAcpOutputGuardArgv(session.transport_agent_argv ?? [])) {
      return {
        acpxAgent: session.transport_acpx_agent,
        agentCommand: session.transport_agent_command ?? renderAgentArgvIdentity(session.transport_agent_argv!),
        agentArgv: [...session.transport_agent_argv!],
      };
    }
    // 2. Recorded custom argv stays sticky (like recorded raw commands): a
    // session created under argv A must keep operating as A even if the config
    // later changes to B — otherwise the session silently jumps to B's alias
    // and its history is orphaned.
    const recordedArgv = isDerivedAgentArgv(
      agentConfig.driver,
      session.transport_agent_argv,
      this.runtimeRoot,
      platform,
    )
      ? undefined
      : session.transport_agent_argv;
    if (recordedArgv && session.transport_acpx_agent) {
      const effectiveArgv = options.guardAcpOutput
        ? wrapAcpOutputGuardArgv(recordedArgv)
        : recordedArgv;
      return {
        acpxAgent: options.guardAcpOutput
          ? deriveAgentAlias(agentConfig.driver, effectiveArgv)
          : session.transport_acpx_agent,
        agentCommand: options.guardAcpOutput
          ? renderAgentArgvIdentity(effectiveArgv)
          : session.transport_agent_command ?? renderAgentArgvIdentity(effectiveArgv),
        agentArgv: effectiveArgv,
      };
    }
    // 3. Explicit config `argv` (for sessions that have no recorded launch).
    if (agentConfig.argv) {
      return current;
    }
    // 4. Recorded legacy custom raw command stays sticky so a session launched
    // with a custom command keeps its identity even if config changed later.
    // Derived recorded commands (legacy codex paths, hermes shim, managed npx
    // pins) yield to the current resolution instead.
    const recordedIsDerived = Boolean(session.transport_agent_command) && (
      (agentConfig.driver === "codex" && isLegacyCodexCommand(session.transport_agent_command!)) ||
      (agentConfig.driver === "hermes" && (
        isDefaultHermesCommand(session.transport_agent_command!) ||
        isHermesShimCommand(session.transport_agent_command!)
      )) ||
      isManagedAdapterCommand(agentConfig.driver, session.transport_agent_command) ||
      classifyRecordedPreinstalledAdapterCommand(session.transport_agent_command, {
        runtimeRoot: this.runtimeRoot,
        platform,
      }) === agentConfig.driver
    );
    const recordedCommand = recordedIsDerived ? undefined : session.transport_agent_command;
    if (recordedCommand) {
      // Pass the historical raw string through as an acpx `--agent` selector on
      // every platform. Do NOT split or guess argv here: acpx 0.13 looks up the
      // old session by agent_command, backfills built-in agentArgv from the
      // record parser, and fail-closes custom raw history that cannot spawn.
      return { acpxAgent: agentConfig.driver, rawCommand: recordedCommand, agentCommand: recordedCommand };
    }
    // 5. Derived current resolution (managed pin, hermes shim, local fallback, bare driver).
    return current;
  }

  /** Persist (or clear) a session's model override by internal alias. */
  async setSessionModel(alias: string, modelId: string | undefined): Promise<void> {
    await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }

      const normalized = modelId?.trim();
      if (normalized) {
        session.model = normalized;
        delete session.model_reset;
      } else {
        delete session.model;
        delete session.model_reset;
      }

      session.last_used_at = new Date(this.now()).toISOString();
      await this.persist();
    });
  }

  /** Persist (or clear) a session's reasoning-effort preference by internal alias. */
  async setSessionEffort(alias: string, effort: string | undefined): Promise<void> {
    await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }

      const normalized = effort?.trim();
      if (normalized) {
        session.effort = normalized;
      } else {
        delete session.effort;
      }

      session.last_used_at = new Date(this.now()).toISOString();
      await this.persist();
    });
  }

  /** Set (or clear) a session's relay-web display label. Identity (`alias`) is untouched. */
  async setDisplayName(alias: string, name?: string): Promise<void> {
    await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }

      const normalized = name?.trim();
      if (normalized) {
        session.display_name = normalized;
      } else {
        delete session.display_name;
      }

      session.last_used_at = new Date(this.now()).toISOString();
      await this.persist();
    });
  }

  /** Persist (or clear) the model override of the chat's current session. */
  async setCurrentSessionModel(chatKey: string, modelId: string | undefined): Promise<void> {
    await this.mutate(async () => {
      const currentAlias = this.state.chat_contexts[chatKey]?.current_session;
      if (!currentAlias) {
        throw new Error("no current session selected");
      }

      const session = this.state.sessions[currentAlias];
      if (!session) {
        throw new Error("no current session selected");
      }

      const normalized = modelId?.trim();
      if (normalized) {
        session.model = normalized;
      } else {
        delete session.model;
      }

      session.last_used_at = new Date(this.now()).toISOString();
      await this.persist();
    });
  }

  async setSessionTransportAgentCommand(
    alias: string,
    transportAgentCommand: string | undefined,
    transportAcpxAgent?: string,
    transportAgentArgv?: string[],
  ): Promise<void> {
    await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }

      const normalized = transportAgentCommand?.trim();
      if (normalized) {
        session.transport_agent_command = normalized;
      } else {
        delete session.transport_agent_command;
      }
      // Structured launch fields are only ever UPDATED here, never cleared by
      // omission: refresh paths call with (alias, command) only, and deleting
      // the recorded alias/argv on such a call would orphan the session from
      // its exact launch identity right after attach recorded it.
      if (transportAcpxAgent !== undefined) {
        session.transport_acpx_agent = transportAcpxAgent;
      }
      if (transportAgentArgv !== undefined) {
        if (transportAgentArgv.length > 0) {
          session.transport_agent_argv = [...transportAgentArgv];
        } else {
          delete session.transport_agent_argv;
        }
      }

      session.last_used_at = new Date().toISOString();
      await this.persist();
    });
  }

  /**
   * Execute one non-reentrant session transaction. Callers may acquire narrower
   * locks (for example adapter-op) inside the callback, but must never call a
   * SessionService mutation from it; use the supplied transaction operations.
   */
  async withSessionLock<T>(critical: (transaction: SessionLockedTransaction) => Promise<T>): Promise<T> {
    return await this.stateMutex.run(async () => await critical({
      setTransportAgentCommandDurably: (alias, command) => this.setTransportAgentCommandDurablyUnlocked(alias, command),
    }));
  }

  private async setTransportAgentCommandDurablyUnlocked(alias: string, transportAgentCommand: string | undefined): Promise<void> {
    if (!this.state.sessions[alias]) throw new Error(`session "${alias}" does not exist`);
    const nextState = structuredClone(this.state);
    const nextSession = nextState.sessions[alias]!;
    const normalized = transportAgentCommand?.trim();
    if (normalized) nextSession.transport_agent_command = normalized;
    else delete nextSession.transport_agent_command;
    if (typeof this.stateStore.saveNow === "function") {
      await this.stateStore.saveNow(nextState);
    } else {
      await this.stateStore.save(nextState);
    }
    replaceRuntimeState(this.state, nextState);
  }
  /**
   * Durably roll back a session record to a previous logical session snapshot
   * (e.g. when ensure/check fails during session reset/replacement).
   */
  async rollbackSessionRecord(alias: string, snapshot: LogicalSession | null, options?: { restoreIntentState?: boolean; intentBaseline?: LogicalSession }): Promise<void> {
    await this.mutate(async () => {
      const nextState = structuredClone(this.state);
      if (snapshot) {
        const current = this.state.sessions[alias];
        const restored = structuredClone(snapshot);
        if (current) {
          // A reset rollback may restore the pre-reset intent state only when
          // nothing else changed it while the reset was in flight. A Set raised
          // a newer revision, or a Cancel removed the pending intent; either
          // one must survive and keeps the merge rules (max revision, current
          // pending, advanced clear epoch) authoritative.
          const intentChanged = current.pending_switch?.revision !== (options?.intentBaseline ?? snapshot).pending_switch?.revision
            || (current.switch_revision ?? 0) > ((options?.intentBaseline ?? snapshot).switch_revision ?? 0)
            || (current.consumed_switch_revision ?? 0) > ((options?.intentBaseline ?? snapshot).consumed_switch_revision ?? 0);
          if (!options?.restoreIntentState || intentChanged) {
            const switchRevisions = [snapshot.switch_revision, current.switch_revision]
              .filter((value): value is number => value !== undefined);
            if (switchRevisions.length > 0) restored.switch_revision = Math.max(...switchRevisions);
            else delete restored.switch_revision;
            const consumedRevisions = [snapshot.consumed_switch_revision, current.consumed_switch_revision]
              .filter((value): value is number => value !== undefined);
            if (consumedRevisions.length > 0) restored.consumed_switch_revision = Math.max(...consumedRevisions);
            else delete restored.consumed_switch_revision;
            restored.clear_epoch = Math.max(snapshot.clear_epoch ?? 0, current.clear_epoch ?? 0);
            if (current.pending_switch) restored.pending_switch = structuredClone(current.pending_switch);
            else delete restored.pending_switch;
          }
        }
        nextState.sessions[alias] = restored;
      } else {
        delete nextState.sessions[alias];
      }
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(nextState);
      } else {
        await this.stateStore.save(nextState);
      }
      replaceRuntimeState(this.state, nextState);
    });
  }

  /**
   * Durably update or clear a native agent session binding on an already-persisted
   * logical session (e.g. after a fresh agentSessionId is obtained post-reset).
   */
  async updateNativeAgentSessionId(
    alias: string,
    agentSessionId: string | undefined,
    updatedAt?: string,
  ): Promise<void> {
    await this.mutate(async () => {
      const session = this.state.sessions[alias];
      if (!session) {
        throw new Error(`session "${alias}" does not exist`);
      }
      const nextState = structuredClone(this.state);
      const nextSession = nextState.sessions[alias]!;
      if (agentSessionId) {
        nextSession.source = "agent-side";
        nextSession.agent_session_id = agentSessionId;
        if (updatedAt) {
          nextSession.agent_session_updated_at = updatedAt;
        }
      } else {
        delete nextSession.source;
        delete nextSession.agent_session_id;
        delete nextSession.agent_session_title;
        delete nextSession.agent_session_updated_at;
        delete nextSession.attached_at;
      }
      nextSession.last_used_at = new Date(this.now()).toISOString();
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(nextState);
      } else {
        await this.stateStore.save(nextState);
      }
      replaceRuntimeState(this.state, nextState);
    });
  }

  private async mutate<T>(critical: () => Promise<T>): Promise<T> {
    return await this.stateMutex.run(critical);
  }

  // Commits the state snapshot to the store; with the production
  // DebouncedStateStore this resolves at commit time (the disk write happens
  // debounced, off the mutex), so persisting inside mutate() is cheap.

  /**
   * Transient (never persisted) attach candidate, built exactly like the row
   * `attachSession` would durably write — same guarded candidate construction —
   * so an attach preflight checks the session the attach will really use.
   */
  resolveAttachCandidate(
    alias: string,
    agent: string,
    workspace: string,
    transportSession: string,
    options: ResolveSessionOptions = {},
  ): ResolvedSession {
    this.validateSession(alias, agent, workspace, undefined, options.executionInstanceId);
    const existing = this.state.sessions[alias];
    const sameAgentExisting = existing && existing.agent === agent ? existing : undefined;
    const now = new Date().toISOString();
    const candidate = this.toResolvedSession({
      alias,
      agent,
      workspace,
      transport_session: transportSession,
      logical_session_id: existing?.logical_session_id ?? randomUUID(),
      transport_engine: "runtime",
      transport_agent_command: sameAgentExisting?.transport_agent_command,
      transport_acpx_agent: sameAgentExisting?.transport_acpx_agent,
      transport_agent_argv: sameAgentExisting?.transport_agent_argv,
      model: sameAgentExisting?.model,
      model_reset: sameAgentExisting?.model_reset,
      effort: sameAgentExisting?.effort,
      execution_instance_id: options.executionInstanceId ?? sameAgentExisting?.execution_instance_id,
      execution_driver: sameAgentExisting?.execution_instance_id === (options.executionInstanceId ?? sameAgentExisting?.execution_instance_id)
        ? sameAgentExisting?.execution_driver
        : undefined,
      created_at: existing?.created_at ?? now,
      last_used_at: now,
    }, { ...options, guardAcpOutput: options.guardAcpOutput ?? true });
    return { ...candidate, transportEngine: "runtime" };
  }

  private async createLogicalSession(
    alias: string,
    agent: string,
    workspace: string,
    transportSession: string,
    transportAgentCommand?: string,
    native?: {
      source?: LogicalSession["source"];
      agentSessionId?: string;
      title?: string | null;
      updatedAt?: string;
    },
    transportAcpxAgent?: string,
    transportAgentArgv?: string[],
    extras?: { owner?: LogicalSessionOwner; model?: string; effort?: string; executionPolicy?: EnforcedExecutionPolicy; executionWorktree?: LogicalSession["execution_worktree"]; executionInstanceId?: string; executionDriver?: string },
  ): Promise<ResolvedSession> {
    return await this.mutate(async () => {
      this.validateSession(alias, agent, workspace, extras?.owner, extras?.executionInstanceId);
      if (extras?.executionPolicy !== undefined && (extras.executionPolicy !== CLAUDE_READ_ONLY_POLICY
        || !isHiddenProductSessionOwner(extras.owner) || !this.supportsConversationReadOnly(agent))) {
        throw new ConversationError("runtime_revision_mismatch", "restricted execution requires a supported owned runtime");
      }
      if (
        Object.keys(this.state.orchestration.externalCoordinators).some((coordinatorSession) =>
          sameCoordinatorSession(coordinatorSession, transportSession),
        )
      ) {
        throw new Error(`transport session "${transportSession}" conflicts with an external coordinator`);
      }
      const existingSession = this.state.sessions[alias];
      // Per-agent settings (cached transport command, mode, reply mode) are only
      // carried over when the alias is recreated with the same agent. A different
      // agent must start clean, otherwise prompts would go to the old agent binary.
      const sameAgentExisting =
        existingSession && existingSession.agent === agent ? existingSession : undefined;
      const now = new Date(this.now()).toISOString();
      const normalizedTransportAgentCommand = transportAgentCommand?.trim();
      const executionInstanceId = extras?.executionInstanceId ?? existingSession?.execution_instance_id;
      const remoteTarget = executionInstanceId !== undefined && executionInstanceId !== this.localInstanceId();
      const executionDriver = remoteTarget
        ? extras?.executionDriver ?? (existingSession?.agent === agent
            && existingSession.execution_instance_id === executionInstanceId
          ? existingSession.execution_driver
          : undefined)
        : undefined;
      const session: LogicalSession = {
        ...(extras?.executionWorktree ? { execution_worktree: extras.executionWorktree } : {}),
        ...(extras?.executionPolicy ? { execution_policy: extras.executionPolicy } : {}),
        ...(executionInstanceId ? { execution_instance_id: executionInstanceId } : {}),
        ...(executionDriver ? { execution_driver: executionDriver } : {}),
        alias,
        agent,
        workspace,
        transport_session: transportSession,
        // Fresh immutable identity for every create/attach. Deliberately NOT
        // carried over from an existing same-alias record: a deleted/recreated
        // alias is a new logical session and must get a new id.
        logical_session_id: randomUUID(),
        source: native?.source,
        agent_session_id: native?.agentSessionId,
        agent_session_title: native?.title ?? undefined,
        agent_session_updated_at: native?.updatedAt,
        attached_at: native ? now : undefined,
        ...(normalizedTransportAgentCommand
          ? { transport_agent_command: normalizedTransportAgentCommand }
          : sameAgentExisting?.transport_agent_command
            ? { transport_agent_command: sameAgentExisting.transport_agent_command }
            : {}),
        ...(transportAcpxAgent
          ? { transport_acpx_agent: transportAcpxAgent }
          : sameAgentExisting?.transport_acpx_agent
            ? { transport_acpx_agent: sameAgentExisting.transport_acpx_agent }
            : {}),
        ...(transportAgentArgv && transportAgentArgv.length > 0
          ? { transport_agent_argv: [...transportAgentArgv] }
          : sameAgentExisting?.transport_agent_argv
            ? { transport_agent_argv: [...sameAgentExisting.transport_agent_argv] }
            : {}),
        mode_id: sameAgentExisting?.mode_id,
        model: extras?.model ?? sameAgentExisting?.model,
        model_reset: extras?.model !== undefined || !sameAgentExisting?.model_reset ? undefined : true,
        effort: extras?.effort ?? sameAgentExisting?.effort,
        parked_engines: {},
        clear_epoch: existingSession?.clear_epoch ?? 0,
        switch_revision: existingSession?.switch_revision,
        consumed_switch_revision: existingSession?.consumed_switch_revision,
        ...(existingSession?.pending_switch
          ? { pending_switch: structuredClone(existingSession.pending_switch) }
          : {}),
        reply_mode: sameAgentExisting?.reply_mode,
        display_name: sameAgentExisting?.display_name,
        // One engine, one binding: persisted for identity comparisons with
        // existing rows, never a routing decision.
        transport_engine: "runtime",
        created_at: existingSession?.created_at ?? now,
        last_used_at: now,
        ...(extras?.owner ? { owner: extras.owner } : {}),
      };

      // G11 persist-before-owner: the session record (including
      // transport_engine / logical_session_id) must be CRASH-DURABLE
      // before the caller can launch a Runtime owner. Debounced save()
      // only resolves at "accepted" and may not have hit disk when the
      // process crashes; use copy-on-write + saveNow() so a new Host
      // never sees a Runtime record on disk without a matching state.json
      // binding, and a failed disk write leaves live state untouched.
      const nextState = structuredClone(this.state);
      nextState.sessions[alias] = session;
      if (typeof this.stateStore.saveNow === "function") {
        await this.stateStore.saveNow(nextState);
      } else {
        await this.stateStore.save(nextState);
      }
      replaceRuntimeState(this.state, nextState);
      // the same session object we just persisted.
      return this.toResolvedSession(this.state.sessions[alias]!);
    });
  }

  private async persist(): Promise<void> {
    await this.stateStore.save(this.state);
  }

  private validateSession(alias: string, agent: string, workspace: string, owner?: LogicalSessionOwner, executionInstanceId?: string): void {
    if (alias.trim().length === 0) {
      throw new Error("session alias must be a non-empty string");
    }

    if (agent.trim().length === 0) {
      throw new Error("agent must be a non-empty string");
    }

    if (workspace.trim().length === 0) {
      throw new Error("workspace must be a non-empty string");
    }

    if (!this.config.workspaces[workspace]) {
      throw new Error(t().misc.workspaceNotRegistered(workspace));
    }
    if (this.config.workspaces[workspace]?.dedicated === true
      && owner === undefined) {
      throw new Error(t().misc.workspaceDedicated(workspace));
    }

    if (!this.config.agents[agent] && !executionInstanceId) {
      throw new Error(t().misc.agentNotRegistered(agent));
    }
  }
}

function isRuntimeEngineAvailable(): boolean {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const candidates = [
      join(here, "../bridge/engine/runtime/runtime-worker-main.js"),
      resolvePath(here, "../../dist/bridge/engine/runtime/runtime-worker-main.js"),
      resolvePath(process.cwd(), "dist/bridge/engine/runtime/runtime-worker-main.js"),
    ];
    return candidates.some((p) => {
      try { return statSync(p).isFile(); } catch { return false; }
    });
  } catch { return false; }
}
