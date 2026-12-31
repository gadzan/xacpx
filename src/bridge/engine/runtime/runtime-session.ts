import { randomUUID } from "node:crypto";

import { ELICITATION_RPC_TIMEOUT_MS } from "../../../interactions/elicitation-interaction-broker.js";
import type { AcpClientFactory } from "../../../acp/native-acp-runtime";
import { surfaceAcpError, type AcpRuntimeEvent } from "../../../acp/acp-client";
import { parseSessionEffortRecord } from "../../../transport/session-effort";
import { raceWithTimeout } from "../../../util/async.js";
import {
  buildInteractionElicitationRequest,
  isAgentInteractionQuestion,
  readInteractionAnswerOptionId,
} from "./agent-interaction-question";
import { bindElicitationAbort } from "./elicitation-abort-binding";
import { RuntimeSessionRpcError } from "./runtime-session-errors";
import { createXacpxRuntimeAdapter, type XacpxElicitationHandler, type XacpxPermissionDecision, type XacpxPermissionRequest, type XacpxRuntimeAdapter } from "./runtime-adapter";
import { RuntimeAgentLeaseStore, createAgentLifecycleHooks } from "./runtime-agent-lease";
import type { RuntimeErrorCode, XacpxConfigSnapshot, XacpxRuntimeEvent, XacpxRuntimeSessionHandle, XacpxTurnHandle } from "./runtime-contract";
import { mapRuntimeError } from "./runtime-contract";
import { buildRuntimeMcpServers } from "./runtime-mcp";
import {
  configFromRaw,
  readToolInputFromReq,
  RuntimePermissionResolver,
  type EvaluatedPermissionDecision,
  type RuntimePermissionConfig,
  type RuntimePermissionRequest,
} from "./runtime-permission-resolver";
import {
  OFFERED_PERMISSION_KINDS,
  readOfferedPermissionOptions,
  toUpstreamPermissionDecision,
} from "./runtime-permission-decision";
import { normalizeToolCallForAutoReview } from "../../../acp/auto-review-normalize";
import { parseXacpxPermissionPolicy } from "./runtime-permission-policy";
import {
  buildAutoPermissionReviewPrompt,
  preReviewGate,
  type AutoReviewDecision,
} from "./auto-review-reviewer";
import { routeAutoReview } from "./auto-review-router";
import { redactAndTruncate } from "./auto-review-redact";
import { buildAutoReviewUserIntent } from "./auto-review-intent";
import { AutoReviewUnavailableNotifier } from "./auto-review-notice";
import type {
  RuntimeElicitationDecision,
  RuntimeSessionEnsureParams,
  RuntimeSessionElicitationRequestPayload,
  RuntimeSessionPermissionRequestPayload,
  RuntimeSessionPermissionUpdate,
  RuntimeSessionPromptParams,
} from "./runtime-session-types";
import { claudePluginsIdentityKey } from "./runtime-session-types";
import type { XacpxTurnResult } from "./runtime-contract";
import type { TeamToolsHost } from "./team-tools";

export type RuntimeSessionLifecycle = "starting" | "ready" | "busy" | "idle" | "cooling" | "stopped" | "failed";

export interface RuntimeSessionRef {
  pid: number;
  logicalSessionId: string;
  startedAt: string;
  generation: string;
  creationDate?: string | null;
  jobName?: string;
  jobAttested?: boolean;
  supervisorPid?: number;
  supervisorCreationDate?: string | null;
}

/** Host-side answers a RuntimeSession needs; never crosses a process boundary. */
export interface RuntimeSessionHost {
  resolvePermissionRequest(
    payload: RuntimeSessionPermissionRequestPayload,
    signal: AbortSignal,
  ): Promise<{ outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel" }>;
  resolveElicitationRequest(
    payload: RuntimeSessionElicitationRequestPayload,
    signal: AbortSignal,
  ): Promise<RuntimeElicitationDecision>;
  onSessionUpdate?(logicalSessionId: string, event: AcpRuntimeEvent): void;
  /** Host-owned Lead team-tools binding; read once when the ACP adapter is created. */
  getTeamToolsHost?(): TeamToolsHost | undefined;
  /** PR-2: Tier-2 auto-review host (direct config + pooled ACP reviewer). */
  getAutoReviewHost?(): import("../runtime-engine").RuntimeEngineOptions["autoReview"];
  /** PR-2: hard-reject guard for pooled reviewer sessions (zero tools). */
  guardAutoReviewerPermission?(logicalSessionId: string | undefined): "reject" | undefined;
  /** PR-2: SQLite thread store for intent projection (daemon-wired). */
  db?: import("../../../threads/db").DbService;
}

export class RuntimeSessionError extends RuntimeSessionRpcError {
  constructor(
    code: RuntimeErrorCode | string,
    message: string,
  ) {
    super(code, message);
    this.name = "RuntimeSessionError";
  }
}

interface PendingPermission {
  controller: AbortController;
  generation: number;
}

interface PendingElicitation {
  promptRequestId: string;
  generation: string;
  abort: AbortController;
}

interface RuntimeSessionState {
  adapter?: XacpxRuntimeAdapter;
  handle?: XacpxRuntimeSessionHandle;
  ensureParams?: RuntimeSessionEnsureParams;
  activeTurn?: XacpxTurnHandle;
  shuttingDown: boolean;
  permissionSnapshot?: RuntimePermissionConfig;
  permissionGeneration: number;
  reviewContextGeneration: number;
  workspaceGeneration: number;
  stopGeneration: number;
  pendingPermissions: Map<string, PendingPermission>;
  pendingElicitations: Map<string, PendingElicitation>;
  workerGeneration: string;
  activeInteractionId?: string;
  activePromptRequestId?: string;
  activeRequestingAgentName?: string;
  ensureInFlight?: { identityKey: string; promise: Promise<void> };
  initFailed?: boolean;
  agentLeases?: RuntimeAgentLeaseStore;
  /** PR-2: current prompt's intent-projection identity + authority. */
  activeThreadId?: string;
  activeTurnId?: string;
  activeRequesterAuthority?: "owner" | "guest" | "unknown";
  activeRequesterSource?: "direct" | "group";
}

function ensureIdentityKey(p: RuntimeSessionEnsureParams): string {
  return JSON.stringify([
    p.sessionKey,
    p.agent,
    p.cwd ?? null,
    p.stateDir,
    p.agentOverrides ?? null,
    p.mcpCoordinatorSession ?? null,
    p.mcpSourceHandle ?? null,
    p.agentProcessEnv ? Object.entries(p.agentProcessEnv).sort() : null,
    p.agentProcessEnvAllow ? [...p.agentProcessEnvAllow].sort() : null,
    p.agentProcessEnvBlock ? [...p.agentProcessEnvBlock].sort() : null,
    // CP-005 R2 (P1-3): mirror the host construction identity — plugin set
    // (already stripped upstream, so the same key function applies) and
    // the plugin state root are construction state on this side too.
    claudePluginsIdentityKey(
      p.claudePlugins && p.claudePlugins.length > 0 ? p.claudePlugins : undefined,
      p.claudePluginsFingerprint,
    ),
    p.claudePluginStateRoot ?? null,
  ]);
}

function sameEnsureParams(a: RuntimeSessionEnsureParams | undefined, b: RuntimeSessionEnsureParams): boolean {
  return a !== undefined && ensureIdentityKey(a) === ensureIdentityKey(b);
}

async function applySessionEffort(
  adapter: XacpxRuntimeAdapter,
  handle: XacpxRuntimeSessionHandle,
  effort: string,
): Promise<void> {
  const status = await adapter.getStatus(handle);
  const details = (status as { details?: { configOptions?: unknown } }).details;
  const parsed = parseSessionEffortRecord(JSON.stringify({ acpx: { config_options: details?.configOptions ?? [] } }));
  if (!parsed) throw new Error("the active agent does not advertise a reasoning-effort option");
  if (!parsed.available.includes(effort)) {
    throw new Error(`reasoning effort "${effort}" is not advertised by the active agent`);
  }
  await adapter.setConfigOption(handle, parsed.configId, effort);
}

/**
 * One logical Runtime session, hosted in the daemon process.
 *
 * This is the former per-session worker state machine without stdin/stdout,
 * process fences or a second JSON-RPC protocol. The only remaining child is the
 * ACP agent process owned by NativeAcpRuntime.
 */
export class RuntimeSession {
  readonly ref: RuntimeSessionRef;
  lifecycle: RuntimeSessionLifecycle = "starting";
  alive = true;
  isBootstrapVerified = false;
  hasInFlight = 0;

  private readonly state: RuntimeSessionState;
  private readonly permissionResolver = new RuntimePermissionResolver();
  private readonly initializationAbort = new AbortController();
  private shutdownTask?: Promise<void>;

  constructor(
    logicalSessionId: string,
    private readonly host: RuntimeSessionHost,
    generation = randomUUID(),
    private readonly clientFactory?: AcpClientFactory,
  ) {
    this.state = {
      shuttingDown: false,
      permissionGeneration: 0,
      reviewContextGeneration: 0,
      workspaceGeneration: 0,
      stopGeneration: 0,
      pendingPermissions: new Map(),
      pendingElicitations: new Map(),
      workerGeneration: generation,
    };
    this.ref = {
      pid: process.pid,
      logicalSessionId,
      startedAt: new Date().toISOString(),
      generation,
      creationDate: null,
    };
  }

  async request<T>(method: string, params?: unknown, options?: { onEvent?: (payload: unknown) => void }): Promise<T> {
    this.hasInFlight += 1;
    try {
      switch (method) {
        case "ensure":
          return { ready: true, ...(await this.ensure(params as RuntimeSessionEnsureParams)) } as T;
        case "prompt": {
          // A new user turn is a new review context: gray-zone verdicts
          // still being classified for an earlier prompt are stale.
          this.state.reviewContextGeneration += 1;
          return (await this.runPrompt(params as RuntimeSessionPromptParams, options?.onEvent)) as T;
        }
        case "setMode": {
          const { mode } = params as { mode: string };
          await this.requireAdapter().setMode(this.requireHandle(), mode);
          return {} as T;
        }
        case "setModel": {
          const { model } = params as { model: string };
          await this.requireAdapter().setModel(this.requireHandle(), model);
          return {} as T;
        }
        case "setConfigOption": {
          const { key, value } = params as { key: string; value: string };
          let snapshot: XacpxConfigSnapshot | undefined;
          if (key === "effort") {
            await applySessionEffort(this.requireAdapter(), this.requireHandle(), value);
          } else {
            snapshot = await this.requireAdapter().setConfigOption(this.requireHandle(), key, value);
          }
          return (snapshot ? { snapshot } : {}) as T;
        }
        case "status":
          return (await this.requireAdapter().getStatus(this.requireHandle())) as T;
        case "listSessions": {
          const { cursor } = (params ?? {}) as { cursor?: string };
          return (await this.requireAdapter().listSessions(this.requireHandle(), {
            ...(cursor ? { cursor } : {}),
          })) as T;
        }
        case "cancel": {
          const turn = this.state.activeTurn;
          if (!turn) return { cancelled: false } as T;
          await turn.cancel();
          return { cancelled: true } as T;
        }
        case "close": {
          if (this.state.adapter && this.state.handle) {
            await this.state.adapter.close(this.state.handle, { discardPersistentState: true });
            this.state.handle = undefined;
          }
          this.isBootstrapVerified = false;
          return {} as T;
        }
        case "permission.update":
          return (await this.updatePermissionPolicy(params as RuntimeSessionPermissionUpdate)) as T;
        default:
          throw new RuntimeSessionError("RUNTIME_ENGINE_UNSUPPORTED", `unsupported runtime session method: ${method}`);
      }
    } catch (error) {
      if (error instanceof RuntimeSessionError) throw error;
      const mapped = mapRuntimeError(error);
      throw new RuntimeSessionError(mapped.code, mapped.message);
    } finally {
      this.hasInFlight -= 1;
    }
  }

  get shuttingDown(): boolean {
    return this.state.shuttingDown || this.lifecycle === "cooling";
  }

  shutdown(): Promise<void> {
    this.shutdownTask ??= this.performShutdown();
    return this.shutdownTask;
  }

  private async performShutdown(): Promise<void> {
    if (!this.alive && this.lifecycle === "stopped") return;
    this.state.shuttingDown = true;
    this.state.stopGeneration += 1;
    this.initializationAbort.abort();
    this.lifecycle = "cooling";
    const turn = this.state.activeTurn;
    if (turn) await turn.cancel().catch(() => {});
    await this.closeAdapter(false).catch(() => {});
    this.alive = false;
    this.lifecycle = "stopped";
    this.isBootstrapVerified = false;
  }

  async terminate(): Promise<void> {
    await this.shutdown();
  }

  async cancelElicitation(elicitationRequestId: string, promptRequestId: string): Promise<boolean> {
    const pending = this.state.pendingElicitations.get(elicitationRequestId);
    if (!pending || pending.promptRequestId !== promptRequestId) return false;
    pending.abort.abort();
    return true;
  }

  private requireAdapter(): XacpxRuntimeAdapter {
    if (!this.state.adapter) throw new RuntimeSessionError("RUNTIME_INIT_FAILED", "runtime session not ensured");
    return this.state.adapter;
  }

  private requireHandle(): XacpxRuntimeSessionHandle {
    if (!this.state.handle) throw new RuntimeSessionError("RUNTIME_INIT_FAILED", "runtime session not ensured");
    return this.state.handle;
  }

  private async ensure(params: RuntimeSessionEnsureParams): Promise<{ sessionKey: string; acpxRecordId?: string; agentSessionId?: string }> {
    if (this.state.initFailed) {
      throw new RuntimeSessionError(
        "RUNTIME_WORKER_POISONED_INIT",
        `runtime session for "${params.sessionKey}" previously failed initialization; refusing an in-process retry`,
      );
    }
    if (params.workerGeneration) this.state.workerGeneration = params.workerGeneration;
    const identityKey = ensureIdentityKey(params);
    if (this.state.ensureInFlight) {
      if (this.state.ensureInFlight.identityKey !== identityKey) {
        throw new RuntimeSessionError(
          "RUNTIME_INIT_FAILED",
          `runtime session for "${params.sessionKey}" received ensure params that differ from its in-flight initialization identity`,
        );
      }
      await this.state.ensureInFlight.promise;
    } else if (this.state.adapter && !sameEnsureParams(this.state.ensureParams, params)) {
      throw new RuntimeSessionError(
        "RUNTIME_INIT_FAILED",
        `runtime session for "${params.sessionKey}" received ensure params that differ from its immutable launch identity`,
      );
    } else if (!this.state.adapter || !this.state.handle) {
      const initializer = { identityKey, promise: Promise.resolve() as Promise<void> };
      this.state.ensureInFlight = initializer;
      initializer.promise = this.initialize(params).finally(() => {
        if (this.state.ensureInFlight === initializer) this.state.ensureInFlight = undefined;
      });
      try {
        await initializer.promise;
      } catch (error) {
        this.state.initFailed = true;
        const message = surfaceAcpError(error).message;
        throw new RuntimeSessionError(
          "RUNTIME_WORKER_POISONED_INIT",
          `runtime initialization failed for session "${params.sessionKey}": ${message}`,
        );
      }
    }
    if (params.effort && this.state.handle) {
      await applySessionEffort(this.requireAdapter(), this.state.handle, params.effort);
    }
    const handle = this.state.handle!;
    this.isBootstrapVerified = true;
    return {
      sessionKey: handle.sessionKey,
      ...(handle.acpxRecordId ? { acpxRecordId: handle.acpxRecordId } : {}),
      ...(handle.agentSessionId ? { agentSessionId: handle.agentSessionId } : {}),
    };
  }

  private async initialize(params: RuntimeSessionEnsureParams): Promise<void> {
    const initialGeneration = typeof params.permissionGeneration === "number" ? params.permissionGeneration : 0;
    if (this.state.ensureParams?.cwd && params.cwd && this.state.ensureParams.cwd !== params.cwd) {
      this.state.workspaceGeneration += 1;
    }
    this.state.permissionSnapshot = configFromRaw(initialGeneration, {
      permissionMode: params.permissionMode,
      ...(params.threadPermissionMode ? { threadPermissionMode: params.threadPermissionMode } : {}),
      ...(params.nonInteractivePermissions ? { nonInteractivePermissions: params.nonInteractivePermissions } : {}),
      ...(params.permissionPolicy !== undefined && params.permissionPolicy !== null ? { permissionPolicy: params.permissionPolicy } : {}),
    });
    this.state.permissionGeneration = initialGeneration;
    let mcpServers: import("./runtime-adapter").XacpxMcpServers | undefined;
    if (params.mcpCoordinatorSession) {
      const servers = buildRuntimeMcpServers({
        mcpCoordinatorSession: params.mcpCoordinatorSession,
        mcpSourceHandle: params.mcpSourceHandle,
      });
      if (servers.length === 0) {
        throw new RuntimeSessionError("RUNTIME_INIT_FAILED", "MCP coordinator requires mcpServers but none were built");
      }
      mcpServers = servers as unknown as import("./runtime-adapter").XacpxMcpServers;
    }
    this.state.agentLeases ??= new RuntimeAgentLeaseStore(params.workerGeneration ?? this.state.workerGeneration);
    const agentLifecycle = createAgentLifecycleHooks({
      generation: () => this.state.workerGeneration,
      store: this.state.agentLeases,
    });
    // PR-2: pooled reviewer sessions never receive team tools (zero-tool
    // admission surface), regardless of the host binding.
    const teamToolsHost = params.autoReviewSession ? undefined : this.host.getTeamToolsHost?.();
    this.state.adapter = createXacpxRuntimeAdapter({
      stateDir: params.stateDir,
      permissionMode: params.permissionMode,
      ...(params.nonInteractivePermissions ? { nonInteractivePermissions: params.nonInteractivePermissions } : {}),
      processLifecycle: agentLifecycle,
      ...(params.permissionPolicy !== undefined && params.permissionPolicy !== null ? { permissionPolicy: params.permissionPolicy } : {}),
      ...(params.agentOverrides ? { agentOverrides: params.agentOverrides } : {}),
      ...(params.agentProcessEnv ? { agentProcessEnv: params.agentProcessEnv } : {}),
      ...(params.agentProcessEnvAllow !== undefined ? { agentProcessEnvAllow: params.agentProcessEnvAllow } : {}),
      ...(params.agentProcessEnvBlock !== undefined ? { agentProcessEnvBlock: params.agentProcessEnvBlock } : {}),
      ...(params.elicitationModes ? { elicitationModes: params.elicitationModes } : {}),
      ...(params.claudePlugins && params.claudePlugins.length > 0 ? { claudePlugins: params.claudePlugins } : {}),
      ...(mcpServers ? { mcpServers } : {}),
      ...(teamToolsHost ? { teamToolsHost } : {}),
      ...(this.clientFactory ? { clientFactory: this.clientFactory } : {}),
      onPermissionRequest: (req, ctx) => this.handlePermissionRequest(req, ctx),
      onSessionUpdate: (event) => this.host.onSessionUpdate?.(this.ref.logicalSessionId, event),
    });
    this.state.ensureParams = params;
    const adapter = this.state.adapter;
    if (!adapter || this.state.shuttingDown) {
      throw new RuntimeSessionError("RUNTIME_INIT_FAILED", "runtime session shut down during initialization");
    }
    const handle = await adapter.ensure({
      sessionKey: params.sessionKey,
      agent: params.agent,
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.resumeSessionId ? { resumeSessionId: params.resumeSessionId } : {}),
      ...(params.model ? { sessionOptions: { model: params.model } } : {}),
      ...(params.driver ? { driver: params.driver } : {}),
      ...(params.claudePlugins && params.claudePlugins.length > 0 ? { claudePlugins: params.claudePlugins } : {}),
      signal: this.initializationAbort.signal,
    });
    if (this.state.shuttingDown || this.state.adapter !== adapter) {
      await adapter.close(handle, { discardPersistentState: true }).catch(() => {});
      throw new RuntimeSessionError("RUNTIME_INIT_FAILED", "runtime session shut down during initialization");
    }
    this.state.handle = handle;
    this.lifecycle = "ready";
  }

  private async closeAdapter(discardPersistentState: boolean): Promise<void> {
    const adapter = this.state.adapter;
    const handle = this.state.handle;
    this.state.adapter = undefined;
    this.state.handle = undefined;
    if (adapter && handle) await adapter.close(handle, { discardPersistentState });
  }

  private async handlePermissionRequest(
    req: XacpxPermissionRequest,
    ctx: { signal: AbortSignal },
  ): Promise<XacpxPermissionDecision> {
    if (isAgentInteractionQuestion(req.raw)) {
      return await this.answerInteractionQuestion(req, ctx);
    }
    const offered = readOfferedPermissionOptions(req.raw);
    const snapshot = this.state.permissionSnapshot;
    if (!snapshot) return toUpstreamPermissionDecision("reject_once", offered);
    // PR-2 recursion/zero-tool guard: a pooled reviewer session's own
    // permission requests are always rejected before any resolver logic.
    if (this.state.ensureParams?.autoReviewSession) {
      this.host.guardAutoReviewerPermission?.(this.state.ensureParams.logicalSessionId);
      return toUpstreamPermissionDecision("reject_once", offered);
    }

    const generationsAtEntry = {
      reviewContext: this.state.reviewContextGeneration,
      workspace: this.state.workspaceGeneration,
      stop: this.state.stopGeneration,
    };
    const staleKindAfter = (): "stop" | "context" | undefined => {
      if (this.state.stopGeneration !== generationsAtEntry.stop) return "stop";
      if (
        this.state.reviewContextGeneration !== generationsAtEntry.reviewContext ||
        this.state.workspaceGeneration !== generationsAtEntry.workspace
      ) return "context";
      return undefined;
    };
    let evaluated: EvaluatedPermissionDecision;
    // PR-2 Tier-2 outcome carried into the human-card payload below.
    let tier2: { reason?: string; unavailableReason?: AutoReviewDecision["unavailableReason"] } | undefined;
    try {
      // AUTO-009 P3 closed: normalization (realpath IO) runs only inside
      // the double gate (gear auto + approve-reads baseline), exactly the
      // condition the resolver checks before consulting Tier-1.
      const autoGate = snapshot.threadPermissionMode === "auto" && snapshot.permissionMode === "approve-reads";
      if (autoGate) {
        const cwd = this.state.ensureParams?.cwd ?? "";
        const roots = cwd ? [cwd] : [];
        const normalize = () => normalizeToolCallForAutoReview(
          {
            raw: (req as { raw?: unknown }).raw,
            inferredKind: (req as { inferredKind?: unknown }).inferredKind as string | undefined,
          },
          { cwd, workspaceRoots: roots, writableRoots: roots, deviceHosted: false },
        );
        let action = normalize();
        // One re-normalization when intent/workspace moved mid-classify;
        // a second move escalates below instead of letting an expired
        // allow take effect (three-generation skeleton for PR-2 Tier-2).
        if (staleKindAfter() === "context") action = normalize();
        const stale = staleKindAfter();
        if (stale === "stop" || ctx.signal.aborted) return toUpstreamPermissionDecision("reject_once", offered);
        evaluated = stale === "context"
          ? { outcome: "needs_interaction" }
          : this.permissionResolver.evaluate(snapshot, req as unknown as RuntimePermissionRequest, {
              signal: ctx.signal,
              interactiveAvailable: true,
              autoReviewAction: action,
              workspaceRoots: roots,
            });
      } else {
        evaluated = this.permissionResolver.evaluate(snapshot, req as unknown as RuntimePermissionRequest, {
          signal: ctx.signal,
          interactiveAvailable: true,
        });
      }
    } catch {
      return toUpstreamPermissionDecision("reject_once", offered);
    }
    if (evaluated.outcome === "allow_once") return toUpstreamPermissionDecision("allow_once", offered);
    if (evaluated.outcome === "reject_once") return toUpstreamPermissionDecision("reject_once", offered);
    // PR-2 Tier-2: gray-zone (`needs_auto_review`) actions run the dual-route
    // reviewer with four freshness checks (AUTO-001 §7). An expired allow
    // NEVER takes effect; a semantic move triggers exactly one re-review,
    // a second move or a stop escalates/rejects fail-closed.
    if (evaluated.outcome === "needs_auto_review") {
      const cwd = this.state.ensureParams?.cwd ?? "";
      const roots = cwd ? [cwd] : [];
      let action = evaluated.action;
      let decision = await this.runTier2Review(action, roots, ctx.signal);
      // Checkpoints 1-2 (pre-send recheck happened inside runTier2Review
      // via generation captures) and 3 (post-return stale check):
      if (decision && staleKindAfter() === "context") {
        // Semantic move during review: discard and re-review exactly once
        // against a re-normalized action (checkpoint 2 retry bound).
        action = normalizeToolCallForAutoReview(
          { raw: (req as { raw?: unknown }).raw, inferredKind: (req as { inferredKind?: unknown }).inferredKind as string | undefined },
          { cwd, workspaceRoots: roots, writableRoots: roots, deviceHosted: false },
        );
        decision = await this.runTier2Review(action, roots, ctx.signal);
        if (decision && staleKindAfter() !== undefined) decision = null;
      }
      if (staleKindAfter() === "stop" || ctx.signal.aborted) {
        return toUpstreamPermissionDecision("reject_once", offered);
      }
      if (decision) {
        if (decision.verdict === "allow") return toUpstreamPermissionDecision("allow_once", offered);
        if (decision.verdict === "block") {
          // Checkpoint 4: the reason still belongs to the current context
          // (generations verified above); feed it back, never escalate.
          return this.blockWithReason(decision.reason, offered);
        }
        // ask (incl. unavailable): fall through to the human card with
        // the three metadata keys attached below.
        tier2 = {
          ...(decision.reason ? { reason: redactAndTruncate(decision.reason, 240) } : {}),
          ...(decision.unavailableReason ? { unavailableReason: decision.unavailableReason } : {}),
        };
        if (decision.unavailable) this.noteAutoReviewUnavailable(decision.unavailableReason);
      }
      // decision === null (no delegate / intent unavailable / second move):
      // fail closed into the human channel below (or reject when absent).
    }
    if (ctx.signal.aborted) return toUpstreamPermissionDecision("reject_once", offered);

    const activeInteractionId = this.state.activeInteractionId;
    if (!activeInteractionId) return toUpstreamPermissionDecision("reject_once", offered);

    const requestId = randomUUID();
    const asRecord = (value: unknown): Record<string, unknown> | undefined => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
      return value as Record<string, unknown>;
    };
    const rawValue = "raw" in req ? asRecord(req.raw) : undefined;
    const toolValue = rawValue?.toolCall ?? rawValue?.tool;
    const toolRecord = asRecord(toolValue);
    const readField = (holder: Record<string, unknown> | undefined, key: string): string | undefined => {
      if (!holder) return undefined;
      const value = holder[key];
      return typeof value === "string" && value.length > 0 ? value : undefined;
    };
    const toolCallId = readField(toolRecord, "toolCallId") ?? readField(toolRecord, "id") ?? requestId;
    const title = readField(rawValue, "title") ?? readField(toolRecord, "title");
    const inferredKind = "inferredKind" in req && typeof req.inferredKind === "string" && req.inferredKind
      ? req.inferredKind
      : undefined;
    const kind = inferredKind ?? readField(rawValue, "kind") ?? readField(toolRecord, "kind");
    const rawInput = readToolInputFromReq(req as unknown as RuntimePermissionRequest);
    // Always report the offered set, including an empty one: the thread UI
    // must be able to tell "this request offers no decision" apart from an
    // interaction that predates this field. `cancel` is never offered — it
    // dismisses the request instead of deciding it.
    // Red-line (`prompt-each-time`) requests must be confirmed every
    // time: the card never offers an `allow_always` shortcut for them.
    const redLine = evaluated.outcome === "needs_interaction" && evaluated.autoReviewVerdict === "prompt-each-time";
    const availableOutcomes = OFFERED_PERMISSION_KINDS.filter(
      (k) => offered.some((option) => option.kind === k) && !(redLine && k === "allow_always"),
    );
    const payload: RuntimeSessionPermissionRequestPayload = {
      logicalSessionId: this.state.ensureParams?.logicalSessionId ?? this.state.ensureParams?.sessionKey ?? "unknown",
      sessionKey: this.state.ensureParams?.sessionKey ?? "unknown",
      requestId,
      toolCallId,
      ...(title ? { title } : {}),
      ...(kind ? { kind } : {}),
      ...(rawInput !== undefined ? { rawInput } : {}),
      policyGeneration: this.state.permissionGeneration,
      workerGeneration: this.state.workerGeneration,
      interactionId: activeInteractionId,
      availableOutcomes,
      ...(tier2?.reason ? { autoReviewReason: tier2.reason } : {}),
      ...(tier2?.unavailableReason ? { autoReviewUnavailable: true, autoReviewUnavailableReason: tier2.unavailableReason } : {}),
    };
    const controller = new AbortController();
    const merged = AbortSignal.any([ctx.signal, controller.signal]);
    this.state.pendingPermissions.set(requestId, { controller, generation: this.state.permissionGeneration });
    try {
      const decision = await raceWithTimeout(
        this.host.resolvePermissionRequest(payload, merged),
        125_000,
        () => new Error("host permission timeout"),
      );
      if (
        decision.outcome !== "allow_once"
        && decision.outcome !== "allow_always"
        && decision.outcome !== "reject_once"
        && decision.outcome !== "reject_always"
        && decision.outcome !== "cancel"
      ) {
        return toUpstreamPermissionDecision("reject_once", offered);
      }
      if (payload.policyGeneration !== this.state.permissionGeneration) {
        return toUpstreamPermissionDecision("reject_once", offered);
      }
      return toUpstreamPermissionDecision(decision.outcome, offered);
    } catch {
      return toUpstreamPermissionDecision("reject_once", offered);
    } finally {
      this.state.pendingPermissions.delete(requestId);
    }
  }

  /**
   * PR-2 Tier-2 execution: evidence gate -> intent projection -> prompt ->
   * dual-route. Returns null when no delegate is wired or no trustworthy
   * intent exists (caller then fails closed to a human / reject). The
   * review runs on the caller's signal; stale-abort is checked by the
   * caller at each checkpoint, so a late allow can never take effect.
   */
  private async runTier2Review(
    action: import("./runtime-permission-classifier").ReviewableAction,
    roots: readonly string[],
    signal: AbortSignal,
  ): Promise<AutoReviewDecision | null> {
    const host = this.host.getAutoReviewHost?.();
    if (!host) return null;
    // Evidence/size gate first: never sent to a model (block/ask directly).
    const gated = preReviewGate(action);
    if (gated) return gated;
    const threadId = this.state.activeThreadId;
    const turnId = this.state.activeTurnId;
    if (!threadId || !turnId) return null;
    const db = (this.host as { db?: import("../../../threads/db").DbService }).db;
    if (!db) return null;
    let intent: Awaited<ReturnType<typeof buildAutoReviewUserIntent>>;
    try {
      intent = buildAutoReviewUserIntent(db, { threadId, turnId });
    } catch {
      return null;
    }
    if (!intent) return null;
    const cwd = this.state.ensureParams?.cwd ?? "";
    const prompt = buildAutoPermissionReviewPrompt({
      userIntent: intent,
      action,
      workspaceRoots: roots,
      writableRoots: roots,
      platform: process.platform,
      authorizationContext: {
        requesterAuthority: this.state.activeRequesterAuthority ?? "unknown",
        source: this.state.activeRequesterSource ?? "direct",
      },
    });
    let directConfig: import("./auto-review-direct").DirectAutoReviewConfig | undefined;
    try {
      directConfig = await host.getDirectConfig();
    } catch {
      directConfig = undefined;
    }
    const agent = this.state.ensureParams?.agent ?? "codex";
    const acpReviewer = host.acpReviewer?.portFor(agent, cwd);
    const outcome = await routeAutoReview(prompt, signal, {
      ...(directConfig ? { directConfig } : {}),
      ...(acpReviewer ? { acpReviewer } : {}),
      ...(host.deps ?? {}),
    });
    return outcome.decision;
  }

  /**
   * Feed a Tier-2 block back to the agent as reject_once. The ACP wire
   * carries only the outcome kind; the (redacted, <=240 char) reason rides
   * the session-update observer so hosts/logs can surface it without ever
   * widening the decision itself.
   */
  private blockWithReason(
    reason: string | undefined,
    offered: readonly import("./runtime-permission-decision").OfferedPermissionOption[],
  ): XacpxPermissionDecision {
    const safe = reason ? redactAndTruncate(reason, 240) : undefined;
    if (safe) {
      try {
        this.host.onSessionUpdate?.(this.ref.logicalSessionId, {
          type: "status",
          tag: "auto-review-blocked",
          text: safe,
        } as never);
      } catch { /* observability never changes the decision */ }
    }
    return toUpstreamPermissionDecision("reject_once", offered);
  }

  /** PR-2: sent-once-per-thread+turn unavailability notifier (host-observed). */
  private readonly autoReviewNotifier = new AutoReviewUnavailableNotifier((_scope, reason) => {
    this.host.onSessionUpdate?.(this.ref.logicalSessionId, {
      type: "status",
      tag: "auto-review-unavailable",
      text: reason,
    } as never);
  });

  private noteAutoReviewUnavailable(reason: AutoReviewDecision["unavailableReason"]): void {
    const scope = `${this.state.activeThreadId ?? "unknown"}:${this.state.activeTurnId ?? "unknown"}`;
    this.autoReviewNotifier.notify(scope, reason ?? "no_available_model");
  }

  private async answerInteractionQuestion(
    req: XacpxPermissionRequest,
    ctx: { signal: AbortSignal },
  ): Promise<XacpxPermissionDecision> {
    const promptRequestId = this.state.activePromptRequestId;
    const synthesized = buildInteractionElicitationRequest(req.raw);
    if (!promptRequestId || ctx.signal.aborted || !synthesized.ok) return { outcome: "cancel" };
    const elicitationRequestId = randomUUID();
    const payload: RuntimeSessionElicitationRequestPayload = {
      logicalSessionId: this.state.ensureParams?.logicalSessionId ?? this.state.ensureParams?.sessionKey ?? "unknown",
      sessionKey: this.state.ensureParams?.sessionKey ?? "unknown",
      promptRequestId,
      elicitationRequestId,
      acpRequestId: null,
      request: synthesized.request,
      ...(this.state.activeInteractionId ? { interactionId: this.state.activeInteractionId } : {}),
      ...(this.state.activeRequestingAgentName ? { agentName: this.state.activeRequestingAgentName } : {}),
      workerGeneration: this.state.workerGeneration,
    };
    const abort = new AbortController();
    const merged = AbortSignal.any([ctx.signal, abort.signal]);
    this.state.pendingElicitations.set(elicitationRequestId, {
      promptRequestId,
      generation: this.state.workerGeneration,
      abort,
    });
    try {
      const decision = await raceWithTimeout(
        this.host.resolveElicitationRequest(payload, merged),
        ELICITATION_RPC_TIMEOUT_MS,
        () => new Error("host interaction question timeout"),
      );
      if (decision.action !== "accept") return { outcome: "cancel" };
      const optionId = readInteractionAnswerOptionId(decision.content);
      return optionId === undefined ? { outcome: "cancel" } : { outcome: "selected", optionId };
    } catch {
      return { outcome: "cancel" };
    } finally {
      this.state.pendingElicitations.delete(elicitationRequestId);
    }
  }

  async runPrompt(
    params: RuntimeSessionPromptParams,
    onEvent?: (payload: unknown) => void,
  ): Promise<{ result: XacpxTurnResult; finalText: string }> {
    const adapter = this.requireAdapter();
    const handle = this.requireHandle();
    if (adapter.syncTeamTools) await adapter.syncTeamTools(handle);
    const requestId = randomUUID();
    const onElicitation: XacpxElicitationHandler = async (request, context) => {
      if (context.signal.aborted) throw new Error("elicitation cancelled");
      const elicitationRequestId = randomUUID();
      const payload: RuntimeSessionElicitationRequestPayload = {
        logicalSessionId: this.state.ensureParams?.logicalSessionId ?? this.state.ensureParams?.sessionKey ?? "unknown",
        sessionKey: this.state.ensureParams?.sessionKey ?? "unknown",
        promptRequestId: requestId,
        elicitationRequestId,
        acpRequestId: context.requestId,
        request,
        ...(this.state.activeInteractionId ? { interactionId: this.state.activeInteractionId } : {}),
        ...(this.state.activeRequestingAgentName ? { agentName: this.state.activeRequestingAgentName } : {}),
        workerGeneration: this.state.workerGeneration,
      };
      const requestCancel = new AbortController();
      const merged = AbortSignal.any([context.signal, requestCancel.signal]);
      this.state.pendingElicitations.set(elicitationRequestId, {
        promptRequestId: requestId,
        generation: this.state.workerGeneration,
        abort: requestCancel,
      });
      const abort = bindElicitationAbort(merged, () => {
        this.state.pendingElicitations.delete(elicitationRequestId);
      });
      try {
        return await raceWithTimeout(
          this.host.resolveElicitationRequest(payload, merged),
          ELICITATION_RPC_TIMEOUT_MS,
          () => new Error("host elicitation timeout"),
        );
      } catch (error) {
        if (merged.aborted) return { action: "cancel" };
        throw error;
      } finally {
        abort.release();
        this.state.pendingElicitations.delete(elicitationRequestId);
      }
    };
    const turn = adapter.startTurn({
      handle,
      text: params.text,
      ...(params.attachments && params.attachments.length > 0 ? { attachments: params.attachments } : {}),
      onElicitation,
    });
    this.state.activeTurn = turn;
    this.state.activePromptRequestId = requestId;
    const interactionId = params.interactionId;
    const requestingAgentName = params.requestingAgentName;
    if (interactionId) this.state.activeInteractionId = interactionId;
    if (requestingAgentName) this.state.activeRequestingAgentName = requestingAgentName;
    // PR-2: remember this prompt's intent identity for Tier-2 projection.
    this.state.activeThreadId = params.threadId;
    this.state.activeTurnId = params.turnId;
    this.state.activeRequesterAuthority = params.requesterAuthority;
    this.state.activeRequesterSource = params.requesterSource;
    try {
      await turn.promptStarted;
      let finalText = "";
      for await (const event of turn.events) {
        onEvent?.(event);
        if (event.type === "text_delta" && event.stream !== "thought") finalText += event.text;
      }
      const result = await turn.result;
      return { result: result as XacpxTurnResult, finalText };
    } finally {
      if (this.state.activeTurn === turn) this.state.activeTurn = undefined;
      if (this.state.activePromptRequestId === requestId) {
        this.state.activePromptRequestId = undefined;
        this.state.activeThreadId = undefined;
        this.state.activeTurnId = undefined;
        this.state.activeRequesterAuthority = undefined;
        this.state.activeRequesterSource = undefined;
      }
      if (interactionId && this.state.activeInteractionId === interactionId) this.state.activeInteractionId = undefined;
      if (requestingAgentName && this.state.activeRequestingAgentName === requestingAgentName) {
        this.state.activeRequestingAgentName = undefined;
      }
    }
  }

  private async updatePermissionPolicy(update: RuntimeSessionPermissionUpdate): Promise<{ generation: number; accepted: true }> {
    const generation = update.generation;
    if (typeof generation !== "number" || !Number.isInteger(generation) || generation <= this.state.permissionGeneration) {
      throw new RuntimeSessionError(
        "RUNTIME_INIT_FAILED",
        `stale generation ${String(generation)} current ${this.state.permissionGeneration}`,
      );
    }
    let parsedPolicy: import("./runtime-permission-policy").XacpxPermissionPolicy | undefined;
    const rawPolicy = update.permissionPolicy;
    if (rawPolicy !== undefined && rawPolicy !== null) {
      parsedPolicy = parseXacpxPermissionPolicy(rawPolicy);
    }
    const isClear = update.clearPermissionPolicy === true || rawPolicy === null;
    const next: RuntimePermissionConfig = {
      generation,
      permissionMode: update.permissionMode ?? this.state.permissionSnapshot?.permissionMode ?? "approve-all",
      nonInteractivePermissions: update.nonInteractivePermissions ?? this.state.permissionSnapshot?.nonInteractivePermissions ?? "deny",
      ...(update.threadPermissionMode === null
        ? {}
        : update.threadPermissionMode !== undefined
          ? { threadPermissionMode: update.threadPermissionMode }
          : this.state.permissionSnapshot?.threadPermissionMode
            ? { threadPermissionMode: this.state.permissionSnapshot.threadPermissionMode }
            : {}),
      ...(isClear
        ? {}
        : parsedPolicy
          ? { permissionPolicy: parsedPolicy }
          : update.permissionPolicy === undefined && this.state.permissionSnapshot?.permissionPolicy
            ? { permissionPolicy: this.state.permissionSnapshot.permissionPolicy }
            : {}),
    };
    this.state.permissionSnapshot = next;
    this.state.permissionGeneration = generation;
    // A permission-mode hot-switch is a new review context: in-flight
    // gray-zone classifications for the old gear are stale.
    this.state.reviewContextGeneration += 1;
    for (const [key, entry] of [...this.state.pendingPermissions.entries()]) {
      if (entry.generation !== generation) {
        entry.controller.abort();
        this.state.pendingPermissions.delete(key);
      }
    }
    return { generation, accepted: true };
  }
}
