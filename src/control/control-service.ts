import { Buffer } from "node:buffer";
import {createHash, randomUUID} from "node:crypto";
import { mkdir, readdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { allocateWorkspaceName, sanitizeWorkspaceName } from "../commands/workspace-name.js";
import { isWorkspaceRemovalRefused } from "../config/workspace-removal.js";
import { sameWorkspacePath } from "../commands/workspace-path.js";
import { resolveBotsHome } from "../bots/bots-home.js";
import { BotError } from "../bots/bot-error.js";
import {
  cleanupDedicatedWorkspace,
  evaluateDedicatedWorkspaceCleanup,
  type DedicatedWorkspaceReferences,
} from "../bots/dedicated-workspace-cleanup.js";
import type { BotProfile, DedicatedWorkspaceMarker } from "../bots/bot-types";
import { AsyncMutex } from "../orchestration/async-mutex.js";
import type { Agent as ChatAgent } from "../weixin/agent/interface";
import type { SessionService } from "../sessions/session-service";
import { AgentCapabilityService, type CapabilityAdvertisement, type CapabilityCacheStore } from "../agents/capability-discovery";
import type { AgentCommandRegistry } from "../config/agent-catalog";
import { advertisedCommandsFor, hasAdvertisedCommands, rememberAdvertisedCommands, markCommandRevision, markCommandAdapterRevision } from "../conversations/advertised-commands";
import type { ConversationCompletions } from "@ganglion/xacpx-relay-protocol";
import { emptyCapability, errorCapability, knownEfforts, readyCapability } from "@ganglion/xacpx-relay-protocol";
import type { RunsDetailsBatchPayload, RunsDetailsBatchResult, RunsTraceGetPayload, RunsTraceGetResult } from "@ganglion/xacpx-relay-protocol";
import type {
  AgentCapabilityState,
  ConversationRouterConfigState,
  ConversationRouterState,
  ConversationRouterUpdatePayload,
  FilesSettingsDto,
  JevSettingsDto,
  JevTestPayload,
  JevTestResult,
  JevUpdatePayload,
  RouterAvailability,
  TerminalSettingsDto,
  ThreadForkSourcePointDto,
} from "@ganglion/xacpx-relay-protocol";

import type {
  AgentSession,
  ResolvedSession,
  SessionTransport,
} from "../transport/types";
import type { SessionMessageReceipt } from "../transport/message-injection";
import {
  readSessionModelCatalog,
  type SessionModelReadOptions,
} from "../transport/session-model-catalog";
import type { ActiveTurnRegistry } from "../sessions/active-turn-registry";
import type {
  CreateScheduledTaskInput,
  ScheduledTaskService,
} from "../scheduled/scheduled-service";
import type { ScheduledTaskRecord } from "../scheduled/scheduled-types";
import type {
  CancelTaskInput,
  OrchestrationService,
  OrchestrationTaskFilter,
} from "../orchestration/orchestration-service";
import type { OrchestrationTaskRecord } from "../orchestration/orchestration-types";
import type {
  AgentMessageCompletion,
  AgentMessageMode,
} from "../orchestration/agent-messaging-types";
import { worktreeStatus } from "../conversations/conversation-worktree-types";
import {
  getChannelIdFromChatKey,
  isSessionAliasVisibleInChannel,
  resolveAddressableAlias,
  scopeDisplayAliasToInternal,
  toDisplaySessionAlias,
  toInternalSessionAlias,
} from "../channels/channel-scope";
import { AgentMessagingError } from "../orchestration/agent-messaging-error";
import type { PermissionInteractionOrigin } from "../permissions/permission-types.js";
import type {
  ConversationExecutionPort,
} from "../conversations/conversation-execution-port.js";
import { sanitizePublicConversationPrompt, sanitizePublicPromptInput } from "./public-control.js";
import type { ControlEventBus } from "./control-event-bus";
import {
  readNativeSessionHistory,
  readTransportSessionHistory,
  type NativeHistoryMessage,
} from "../transport/native-session-history";
import type { AgentCatalogEntry } from "../config/agent-catalog";
import {
  WorkspaceFs,
  browseDirectories as browseDirs,
  type BrowseDirsResult,
  type DirListing,
  type FileContent,
  type SearchOptions,
  type SearchResult,
  type WorkspaceDiff,
} from "./workspace-fs";
import {
  WorkspaceGit,
  type GitCheckoutOptions,
  type GitCommitResult,
  type GitPushOptions,
  type GitStatus,
  type GitWorktreeCreateOptions,
  type GitWorktreeCreateResult,
} from "./workspace-git";
import { renderSessionForkHandoff } from "../sessions/session-fork-handoff";
import { resolveSessionForkNode } from "../sessions/session-fork-node";
import {
  isSqliteUniqueViolation,
} from "../conversations/sql-driver";
import {
  isProductOwnedSessionAlias,
} from "../domain/ids";
import {
  resolveSessionForkStrategy,
  SessionForkError,
  type SessionForkRecord,
  type SessionForkSourcePoint,
  type SessionForkStore,
} from "../sessions/session-fork-store";
import type {
  AgentEndpointView,
  AgentMessageTraceRecord,
} from "../orchestration/agent-messaging-types";
import type { PromptAttachmentRef } from "@ganglion/xacpx-relay-protocol";
import {
  buildControlMetadata,
  type TurnIdleTimeoutDetail,
  type PeerTurnOrigin,
} from "./turn-support";
import type { PeerInterruptEvent } from "./turn-queue";
import type { UploadStore } from "./upload-store.js";
import { dedupeStreamedSuffix, SessionTurnRunner, type SessionTurnRunnerDeps, type TurnRequest } from "./session-turn-runner";
import { TurnQueue } from "./turn-queue";
import {
  BRIDGE_REQUEST_TIMEOUT_GRACE_MS,
  DEFAULT_MANAGEMENT_COMMAND_TIMEOUT_MS,
  DEFAULT_SESSION_INIT_TIMEOUT_MS,
  isCommandTimeoutError,
} from "../transport/command-timeouts";
import type { AppLogger } from "../logging/app-logger";
import type { ConversationRuntime } from "../conversations/conversation-composition";
import { ConversationError } from "../conversations/conversation-error";
import { lifecycleOperationId, transitionLifecycleOperation, type LifecycleOperation } from "../conversations/lifecycle-operation";
import type { TopicSchedulingOptions } from "../conversations/conversation-scheduling-policy";
import { parseHumanIngress } from "../conversations/conversation-execution";
import type { ConversationProductEvent } from "../conversations/conversation-product-events";
import type {
  ConversationAgentSwitchMetadata,
  ConversationRecord,
  ConversationRun,
  GroupDefaultRouting,
  GroupHandoffMemory,
  GroupPublicMemoryProjection,
  GroupWorkspaceMode,
  HumanIngressContext,
} from "../conversations/conversation-types";
import { resolveGroupDefaultRouting } from "../conversations/conversation-types";
import { assertOrdinarySessionAddressable } from "../sessions/ordinary-session-guard";
import { isHiddenProductSessionOwner } from "../state/types";
import { classifySwitchPlan, PendingHandoffRegistry, type SwitchIntentRecord, type SwitchTarget } from "../handoff/switch-intent";
import { buildAgentHandoff } from "../handoff/agent-handoff";
import { parkedEngineKeyOf, type ParkedEngineAnchor } from "../handoff/parked-engines";
import { stableCoordinatorSession } from "../orchestration/coordinator-identity";
import {
  toBotDetail,
  toBotSummary,
  toConversationMessage,
  toConversationRun,
  toConversationSummary,
  toGroupSummary,
  toMemberTurnSummary,
  toRunDetail,
  toLegacyRunHistoryDetail,
  toConversationTimelineDto,
  toTopicSummary,
  type BotCreateRequestDto,
  type BotRemovalPreviewDto,
  type BotUpdateRequestDto,
  type LifecycleOperationDto,
  type RemoveBotRequestDto,
  type ConversationHistoryRequestDto,
  type ConversationTimelineRequestDto,
  type ConversationPromptRequestDto,
  type ConversationPolicyPromptRequestDto,
  type ConversationPromptResponseDto,
  type ConversationTurnCorrelation,
  type GroupDetailDto,
  type GroupSummaryDto,
  type ExecutionTargetDto,
  type RunAbandonRequestDto,
  type RunControlRequestDto,
} from "./conversation-control-dtos";

/** Re-read cadence for a pending catalog, backing off to the ceiling; past the
 *  budget the wait ends and the next read starts a new one. */
const SESSION_CONTROLS_READY_FIRST_POLL_MS = 500;
const SESSION_CONTROLS_READY_MAX_POLL_MS = 4_000;
/** A worker `status` can queue behind a 60s supervisor handshake and a 120s
 *  session init; the wait must outlive both so a slow-but-successful refresh is
 *  still announced. */
const SESSION_CONTROLS_READY_BUDGET_MS = 2 * DEFAULT_SESSION_INIT_TIMEOUT_MS;
const MODEL_SET_SETTLE_BUDGET_MS = 2 * (DEFAULT_MANAGEMENT_COMMAND_TIMEOUT_MS + BRIDGE_REQUEST_TIMEOUT_GRACE_MS);

function sleepMs(ms: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const done = () => {
    signal.removeEventListener("abort", done);
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(done, ms);
  timer.unref?.();
  if (signal.aborted) resolve();
  else signal.addEventListener("abort", done, { once: true });
  return promise;
}

function normalizeAdvertisedEffortCurrent(observed: {
  current?: string;
  available: string[];
}): string | undefined {
  if (observed.available.length === 0) return observed.current;
  return observed.current && observed.available.includes(observed.current)
    ? observed.current
    : undefined;
}

export interface ModelSetRequestOptions {
  /** Connector-side deadline derived from the Hub request lifetime. */
  deadlineAt?: number;
}

export interface SessionSwitchState {
  current: { agent: string; model?: string; effort?: string; instanceId?: string };
  pending?: SwitchIntentRecord;
  /** Latest intent revision retired after a successful send. */
  consumedRevision?: number;
  /** Current committed engine selection. */
  effectiveTarget: SwitchTarget;
  parkedEngines: Record<string, ParkedEngineAnchor>;
  clearEpoch: number;
}

export interface ControlSessionInfo {
  alias: string;
  agent: string;
  /** The acpx driver backing `agent`, resolved from the agent's config at listing
   *  time. Lets the web render the brand icon without an agents-map lookup — which
   *  fails for sleeping sessions whose rows live outside the active session list.
   *  Optional: mirrors ResolvedSession.driver (custom agents always resolve one,
   *  but the type stays tolerant). */
  driver?: string;
  workspace: string;
  transportSession: string;
  running: boolean;
  archived: boolean;
  /** ISO timestamp when the session was archived. */
  archivedAt?: string;
  /** Whether the session's agent process is currently alive (next prompt responds
   *  without a cold start). Omitted when unknown — e.g. the transport can't observe
   *  liveness or the warmth tracker hasn't sampled this session yet. */
  warm?: boolean;
  /** True when this logical session was attached to an existing agent-side (native) rollout
   *  rather than freshly created. Mirrors LogicalSession.source === "agent-side"; omitted for
   *  fresh xacpx sessions so the wire stays minimal. */
  native?: boolean;
  /** The agent adapter command this session runs (acpx-recorded, or the agent's resolved
   *  default). Surfaced so the web can avoid seeding a new session's model picker from a
   *  session on a different adapter version (whose advertised model ids may be in an
   *  incompatible format). Omitted when unknown. */
  agentCommand?: string;
  /** Cosmetic relay-web display label; omitted when unset so the wire stays minimal. */
  displayName?: string;
  /** Selection waiting for the next send boundary; never mutates the live turn. */
  pendingSwitch?: SwitchIntentRecord;
  /** Latest switch intent revision retired after a successful send. */
  consumedRevision?: number;
  /** Current committed engine selection. */
  effectiveTarget?: SwitchTarget;
  /** Optional remote execution target; omitted means this daemon's machine. */
  executionInstanceId?: string;
}

export interface ControlAgentInfo {
  name: string;
  /** Undefined when the execution instance did not publish a trustworthy driver. */
  driver?: string;
}

/** An agent-native (acpx-owned) session available to attach as a new logical session. */
export interface ControlNativeSessionInfo {
  sessionId: string;
  title?: string | null;
  updatedAt?: string;
  cwd?: string;
}

/**
 * Recovered turns, in the agent's own neutral shape.
 *
 * The rows are handed over verbatim rather than re-encoded: the dashboard's
 * `session-history` event already maps this exact shape to wire rows, and a
 * second, narrower encoding here (`{ kind, text? }`) silently dropped the tool
 * event a `tool` part carries, so history recovered over this RPC rendered
 * without the agent's process.
 */
export interface ControlSessionHistoryResult {
  messages: NativeHistoryMessage[];
  hasMore: boolean;
}

/** Default page of recovered turns; a session can carry thousands. */
const DEFAULT_SESSION_HISTORY_LIMIT = 200;
const MAX_SESSION_HISTORY_LIMIT = 1000;

export interface ControlWorkspaceInfo {
  name: string;
  cwd: string;
  description?: string;
  /** True for a Bot's daemon-allocated workspace. Never served to UI pickers
   *  and never accepted as an explicit target for another Bot/session/Topic. */
  dedicated?: boolean;
}

export interface ControlServiceDeps {
  logger?: Pick<AppLogger, "error" | "debug">;
  /** Test seam for queue-deadline decisions. */
  now?: () => number;
  agent: Pick<ChatAgent, "chat">;
  sessions: Pick<
    SessionService,
    | "listAllResolvedSessions"
    | "removeSession"
    | "useSession"
    | "resolveAliasForChat"
    | "hasPendingSessionSwitch"
    | "getSession"
    | "setExecutionDriver"
    | "getResolvedSessionByInternalAlias"
    | "setSessionModel"
    | "setSessionEffort"
    | "setDisplayName"
    | "getLogicalSessionRecord"
    | "registerSessionSwitchIntent"
    | "claimSessionSwitchIntent"
    | "cancelSessionSwitchIntent"
    | "consumeSessionSwitchIntent"
    | "parkSessionEngine"
    | "evictParkedSessionEngine"
    | "replaceSessionSwitchBinding"
    | "recordSessionNativeIdentity"
    | "rollbackSessionRecord"
    | "resolveSession"
    | "buildFreshTransportSession"
    | "tryReserveSessionAliasOperation"
  > & {
    listCapabilityTargets?(agent: string, workspace: string): ReturnType<SessionService["listCapabilityTargets"]>;
  };
  // The active transport, for reading/switching a session's model and effort.
  // These controls are optional on the interface — absence is handled gracefully.
  transport: Pick<
    SessionTransport,
    "prepareSessionCommands" | "setModel" | "getSessionModel" | "setSessionEffort" | "getSessionEffort" | "probeAgentCapabilities"
    | "ensureSession" | "hasSession" | "resumeAgentSession" | "releaseLogicalSession" | "freeWarmProcess" | "getAgentSessionId"
    | "readNativeHistory" | "listRemoteAgents"
  >;
  // Full-lifecycle session creator (resolve → ensure acpx session → bind),
  // wired to CommandRouter.createSessionWithTransport in main.ts. Replaces the
  // logical-only sessions.createSession so control-created sessions are promptable.
  createSessionWithTransport: (
    internalAlias: string,
    agent: string,
    workspace: string,
    model?: string,
    executionInstanceId?: string,
  ) => Promise<ResolvedSession>;
  // Full-lifecycle session teardown/archival, wired to CommandRouter in main.ts so the
  // web path shares the chat path's shared-transport guard + acpx teardown.
  removeSessionWithTransport: (
    internalAlias: string,
  ) => Promise<{ wasActive: boolean }>;
  archiveSessionWithTransport: (internalAlias: string) => Promise<void>;
  unarchiveSession: (internalAlias: string) => Promise<void>;
  /**
   * Start a fresh context for one logical session, keeping its alias.
   *
   * Wired to the CommandRouter's `/clear` so the web path and the chat path run the
   * same reset: transport session swapped, runtime incarnation released, a native
   * (agent-side) session kept native, and every failure path rolling the alias back.
   * Absent ⇒ `control.sessions.clear` reports `not-supported` rather than inventing
   * a second, weaker reset here.
   */
  resetSessionContext?: (internalAlias: string) => Promise<string>;
  // List the agent-native sessions for an agent + workspace (web native-attach picker).
  listNativeSessions: (
    agent: string,
    workspace: string,
  ) => Promise<AgentSession[]>;
  // Bind a new logical session to an EXISTING agent-native session (resume), the web
  // counterpart of `/ssn` → select. Wired to CommandRouter.attachNativeSessionWithTransport.
  attachNativeSessionWithTransport: (
    internalAlias: string,
    agent: string,
    workspace: string,
    agentSessionId: string,
    nativeMeta?: { title?: string | null; updatedAt?: string },
    executionInstanceId?: string,
  ) => Promise<ResolvedSession>;
  activeTurns: Pick<ActiveTurnRegistry, "isActiveAnywhere">;
  /** Warmth tracker view for the cold-session indicator; absent ⇒ `warm` omitted from listings. */
  sessionWarmth?: Pick<
    import("./session-warmth-tracker").SessionWarmthTracker,
    "isWarm" | "markWarm" | "markCold"
  >;
  scheduled: Pick<
    ScheduledTaskService,
    "listPending" | "listRecentForChat" | "createTask" | "cancelPending"
  >;
  orchestration: Pick<
    OrchestrationService,
    "listTasks" | "getTask" | "requestTaskCancellation"
  >;
  events: ControlEventBus;
  /** Durable ordinary-session fork records + handoff text. Absent makes the
   *  `session.fork.handoff.v1` probe fail closed. */
  sessionForks?: SessionForkStore;
  /** Local instance identity used to reject cross-machine native resume. */
  instanceId?: string | (() => string);
  /** Test seam for the acpx-record history read; production uses the canonical scan. */
  readSessionForkHistory?: typeof readTransportSessionHistory;
  /**
   * Reads an ordinary session's prior transcript off the agent's own record.
   *
   * Injected so tests can stand in for the disk; production uses
   * `readTransportSessionHistory`.
   */
  readSessionHistory?: typeof readTransportSessionHistory;
  // Read-only config views + a persisting workspace creator. Supplied by main.ts
  // where the live AppConfig and ConfigStore are in scope; created workspaces are
  // written back into the live config so SessionService validation sees them.
  agents: {
    list(): ControlAgentInfo[];
    /**
     * Launch identity for capability discovery. Absent on test fakes that
     * never call `getAgentCapabilities`.
     */
    resolveCapabilityContext?(agent: string, workspace: string): import("../agents/capability-discovery").CapabilityContext | { error: string };
    /** acpx registry for bare-driver probes; absent on test fakes. */
    loadAgentRegistry?(): AgentCommandRegistry | null;
    catalog(): AgentCatalogEntry[];
    create(name: string, driver: string): Promise<ControlAgentInfo>;
    remove(name: string): Promise<void>;
  };
  workspaces: {
    list(): ControlWorkspaceInfo[];
    create(
      name: string,
      cwd: string,
      description?: string,
      options?: { dedicated?: boolean },
    ): Promise<ControlWorkspaceInfo>;
    /**
     * Remove a registry entry. `expectedCwd` rechecks that the live entry
     * still points at the directory the caller created before deleting it;
     * used by the Bot auto-workspace rollback so a same-name entry owned by
     * someone else is never touched.
     *
     * The production wiring (main.ts, direct and transaction remove) refuses
     * deletion with a `WorkspaceRemovalRefusedError`: `in_use` when a session
     * or worker binding references the workspace, `cwd_mismatch` when the
     * live or on-disk entry no longer points at `expectedCwd`.
     */
    remove(name: string, expectedCwd?: string): Promise<void>;
    transaction?<T>(fn: (workspaces: Pick<ControlServiceDeps["workspaces"], "list" | "create" | "remove">) => Promise<T>): Promise<T>;
  };
  // Automatic-collaboration switch. Persists `conversations.router.enabled`,
  // re-resolves the production router (capability probe included), hot-applies
  // it to the live conversation runtime, and emits the change event. `update`
  // patches any router key the same locked way and `readConfig` reports the
  // persisted section back. Wired in main.ts where ConfigStore, the live
  // config, and the runtime are in scope. Optional: embeddings that never flip
  // the switch leave it unset.
  conversationRouter?: {
    readConfig(): ConversationRouterConfigState;
    update(patch: ConversationRouterUpdatePayload): Promise<RouterAvailability>;
    setEnabled(enabled: boolean): Promise<RouterAvailability>;
  };
  // Per-instance Jev routing settings. The API key lives in a daemon-side
  // secrets file, so `get` masks it and `test` performs the live call here
  // rather than anywhere the key would have to travel. Wired in main.ts where
  // the store, the live config, and the router re-resolution are in scope.
  // Optional: embeddings that never configure Jev leave it unset.
  jev?: {
    get(): Promise<JevSettingsDto>;
    update(patch: JevUpdatePayload): Promise<JevSettingsDto>;
    test(payload: JevTestPayload): Promise<JevTestResult>;
  };
  relayTerminalSettings?: {
    get(): Promise<TerminalSettingsDto>;
    update(enabled: boolean): Promise<TerminalSettingsDto>;
  };
  // Per-instance file write settings. `get` reads the persisted flag; `update`
  // persists and hot-applies it to the live config, so no restart is needed.
  // Optional: embeddings that never manage files leave it unset.
  filesSettings?: {
    get(): Promise<FilesSettingsDto>;
    update(enabled: boolean): Promise<FilesSettingsDto>;
  };
  uploadStore: UploadStore;
  // Interactive terminal PTY manager (web terminal). Optional gate read from live config.
  terminal: import("./terminal-service").TerminalService;
  terminalEnabled: () => boolean;
  filesWriteEnabled: () => boolean;
  /** Test/embedding override; production defaults to ~/.xacpx/worktrees. */
  gitWorktreesRoot?: string;
  /** Test/embedding override; production defaults to ~/.xacpx/bots. Used to
   *  host auto-created default Bot workspaces. */
  botsHomeRoot?: string;
  // Inactivity watchdog threshold in ms for in-flight turns; absent ⇒ disabled. Wired in
  // main.ts from transport.turnIdleTimeoutSeconds. Optional so existing tests need no change.
  turnIdleTimeoutMs?: () => number;
  // Observability hook fired when the inactivity watchdog reclaims a wedged turn, carrying the
  // concrete threshold. main.ts wires this to the app logger. Optional ⇒ no logging.
  onTurnIdleTimeout?: (detail: TurnIdleTimeoutDetail) => void;
  // Test override for how long clearSession waits for an aborted turn to unwind before
  cancelDrainTimeoutMs?: number;
  // v0.3: forwarded to the TurnQueue — fires when a queued peer item carrying a
  // completion contract is removed before execution (cancel/clear/archive), so
  // the caller can resolve the source's contract with a terminal cancelled outcome.
  onQueuedPeerCancelled?: (detail: {
    chatKey: string;
    sessionAlias: string;
    peerOrigin: PeerTurnOrigin;
    promptRequestId?: string;
  }) => void;
  // v0.4: forwarded to the TurnQueue — structured peer-interrupt lifecycle
  // events (spec §17). main.ts wires this to the app logger.
  onPeerInterruptEvent?: (event: PeerInterruptEvent) => void;
  /**
   * Durable overlay for adapter model lists, keyed by capability fingerprint.
   * Optional: absent leaves discovery in-memory only (test embeddings).
   */
  capabilityCache?: CapabilityCacheStore;
  agentMessaging?: {
    deliverInbound(input: {
      sourceNodeId: string;
      sourceEndpointId: string;
      targetEndpointId: string;
      messageId: string;
      conversationId?: string;
      depth?: number;
      content: string;
      requestedMode: string;
      replyTo?: string;
      replyable: boolean;
    }): Promise<{
      messageId: string;
      status: "injected" | "queued" | "failed";
      modeUsed?: "steer" | "queue" | "interrupt" | "prompt";
      targetState?: "idle" | "running";
      errorCode?: string;
    }>;
    deliverInboundCompletion?(input: {
      requestMessageId: string;
      source: { nodeId: string; endpointId: string };
      target: { nodeId: string; endpointId: string };
      status: "completed" | "failed" | "cancelled";
      result?: string;
      error?: string;
      completedAt: number;
    }): Promise<{ ok: boolean; deduplicated?: boolean; error?: string }>;
    getPublishedEndpoints(): Promise<
      Array<{
        nodeId: string;
        endpointId: string;
        displayName?: string;
        sessionAlias?: string;
        agent: string;
        workspace?: string;
        state: "idle" | "running";
        activity?: {
          status: "idle" | "working" | "waiting";
          summary?: string;
        };
        capabilities: {
          receive: boolean;
          steer: boolean;
          queue: boolean;
          interrupt: boolean;
          conversation?: boolean;
          completion?: boolean;
        };
        labels?: string[];
        endpointKind?: "logical" | "worker" | "bot";
        botId?: string;
        channelId?: string;
        updatedAt: number;
      }>
    >;
    resolveTargetByHandle?(handle: string): Promise<{
      handle: string;
      displayName?: string;
      agent: string;
      workspace?: string;
    } | null>;
    updateRemoteEndpoints?(
      nodeId: string,
      endpoints: AgentEndpointView[],
    ): void;
    syncRemoteDirectorySnapshot?(
      endpoints: Array<{
        nodeId: string;
        endpointId: string;
        displayName?: string;
        sessionAlias?: string;
        agent: string;
        workspace?: string;
        state: "idle" | "running";
        activity?: {
          status: "idle" | "working" | "waiting";
          summary?: string;
        };
        capabilities: {
          receive: boolean;
          steer: boolean;
          queue: boolean;
          interrupt: boolean;
          conversation?: boolean;
          completion?: boolean;
        };
        /** Remote-published presentation context, preserved verbatim. */
        endpointKind?: "logical" | "worker" | "bot";
        botId?: string;
        channelId?: string;
      }>,
    ): void;
    getTraceRecords?(limit?: number): AgentMessageTraceRecord[];
  };
}

export interface ControlPromptInput {
  chatKey: string;
  sessionAlias: string;
  text: string;
  accountId?: string;
  senderId: string;
  isOwner?: boolean;
  media?: PromptAttachmentRef[];
  agentMentions?: Array<{ range: [number, number]; handle: string }>;
  /** Hub-issued pre-write correlation; threaded onto the queue item and the drained
   *  turn-started so the hub can tie a queued prompt back to its pre-written inbound
   *  row (see PromptPayload.promptRequestId). */
  promptRequestId?: string;
  /** Conversation pre-admission cancel. Checked after any config-tail wait and
   *  immediately before TurnQueue.submit so a cancelled Run never starts. */
  abortSignal?: AbortSignal;
}

export interface ControlPromptResult {
  ok: boolean;
  /** Core Group transport failed without proven terminal evidence. */
  unknown?: boolean;
  /** Structured execution evidence, produced from typed runtime permission failures. */
  blockedReason?: "human-authority-required" | "human-authority-unknown";
  text?: string;
  errorMessage?: string;
  /** Proven cancellation (AbortSignal / user Stop), not an error string match. */
  cancelled?: boolean;
  /** True when this prompt did not run immediately and was instead appended to the
   *  per-session server-side queue (a turn was already in flight). */
  queued?: boolean;
  /** Id of the queued item, present only when `queued` is true. Used to cancel it via
   *  `cancelQueuedItem` before it drains. */
  queueItemId?: string;
}

/**
 * Core-private Conversation execution + wiring. Not a ControlService method set;
 * channel plugins and plugin-api never receive this object.
 */
export interface ControlConversationKernel extends ConversationExecutionPort {
  bindConversationRuntime(runtime: ConversationRuntime): void;
  emitConversationProduct(event: ConversationProductEvent): void;
  /**
   * Trusted Direct Conversation accept. Ingress must already be overwritten by
   * an authenticating channel (Relay Hub). Public `promptConversation` never
   * takes this context.
   */
  promptConversationFromHumanIngress(
    input: ConversationPromptRequestDto,
    ingress: HumanIngressContext,
  ): Promise<ConversationPromptResponseDto>;
  promptConversationWithPolicyFromHumanIngress(
    input: ConversationPolicyPromptRequestDto,
    ingress: HumanIngressContext,
  ): Promise<ConversationPromptResponseDto>;
}

const conversationKernels = new WeakMap<ControlService, ControlConversationKernel>();

/** Core-private accessor. Not exported from `xacpx/plugin-api`. */
export function conversationKernel(control: ControlService): ControlConversationKernel {
  const kernel = conversationKernels.get(control);
  if (!kernel) {
    throw new Error("Conversation execution kernel is not bound to this ControlService");
  }
  return kernel;
}

/** A turn started by a fired scheduled task. Runs through the same agent + turn-event
 *  machinery as a normal prompt, so it streams live and persists to history — but it
 *  also carries the prompt text + schedule origin in turn-started, so the hub can
 *  persist the inbound message and the web can badge the run. */
export interface ControlScheduledTurnInput {
  chatKey: string;
  sessionAlias: string;
  promptText: string;
  taskId: string;
  executeAt: string;
  accountId?: string;
  abortSignal?: AbortSignal;
}

export interface ControlExecuteCommandInput {
  chatKey: string;
  text: string;
  accountId?: string;
  senderId: string;
  isOwner?: boolean;
}

function toLifecycleOperationDto(operation: LifecycleOperation): LifecycleOperationDto {
  return {
    id: operation.id,
    kind: operation.kind,
    subjectId: operation.subjectId,
    requestId: operation.requestId,
    phase: operation.phase,
    updatedAt: operation.updatedAt,
    ...(operation.error ? { error: operation.error } : {}),
    ...(operation.previewRevision ? { previewRevision: operation.previewRevision } : {}),
    ...(operation.params
      ? {
        clearDirectHistory: operation.params.clearDirectHistory,
        releaseDirectBindings: operation.params.releaseDirectBindings,
        ...(operation.params.deleteDedicatedWorkspace !== undefined
          ? { deleteDedicatedWorkspace: operation.params.deleteDedicatedWorkspace }
          : {}),
      }
      : {}),
    ...(operation.workspaceCleanup ? { workspaceCleanup: operation.workspaceCleanup } : {}),
  };
}

/** Reject an unknown fork source point instead of treating it as the head: a
 *  typo or an older client must not silently fork the latest state. */
function normalizeSessionForkSourcePoint(point: unknown): SessionForkSourcePoint {
  if (point === undefined) return { type: "latest_stable" };
  if (point && typeof point === "object" && "type" in point) {
    if (point.type === "latest_stable") return { type: "latest_stable" };
    if (
      point.type === "node"
      && "nodeId" in point
      && typeof point.nodeId === "string"
      && point.nodeId.length > 0
    ) {
      return { type: "node", nodeId: point.nodeId };
    }
  }
  throw new SessionForkError(
    "session-fork-unavailable",
    "a fork source point must be the latest stable head or one recorded node",
  );
}

function sameSessionForkSourcePoint(
  left: SessionForkSourcePoint,
  right: SessionForkSourcePoint,
): boolean {
  if (left.type === "latest_stable" || right.type === "latest_stable") {
    return left.type === right.type;
  }
  return left.nodeId === right.nodeId;
}

// Thin structured facade over core services for non-text consumers (the relay
// connector first). Holds no state of its own beyond in-flight turn tracking.
export class ControlService {
  private readonly completionResults = new Map<string, ConversationCompletions["commands"]>();
  private readonly completionPreparations = new Map<string, Promise<ConversationCompletions["commands"]>>();
  private readonly runner: SessionTurnRunner;
  private readonly sessionRunnerDeps: SessionTurnRunnerDeps;
  private readonly turnQueue: TurnQueue;
  /** Per-request-id fork serialization: overlapping same-id forks wait here so
   *  the second hits the replay path instead of racing target creation. */
  private readonly forkCreationTails = new Map<string, Promise<void>>();
  private readonly workspaceGit: WorkspaceGit;
  private readonly sessionConfigSetTails = new Map<string, Promise<void>>();
  private readonly pendingHandoffs = new PendingHandoffRegistry();
  /** Monotonic per-session model-selection generation; background reconciliation only
   *  persists while it still owns the newest user selection. */
  private readonly modelMutationGenerations = new Map<string, number>();
  /** One pending-catalog wait per session alias; repeated cold reads join it. */
  private readonly pendingControlAnnouncements = new Set<string>();
  /** Aborts the waits' sleeps and in-flight reads on shutdown. */
  private readonly pendingCatalogAborts = new Map<string, AbortController>();
  private backgroundMaintenanceStopped = false;
  /** Fire-and-forget maintenance (timeout reconciliation, pending-catalog waits)
   *  awaited by tests/shutdown. */
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly worktreeRegistrationTails = new Map<string, Promise<void>>();
  private readonly botWorkspaceMutex = new AsyncMutex();
  private conversationRuntime: ConversationRuntime | undefined;

  constructor(private readonly deps: ControlServiceDeps) {
    this.workspaceGit = new WorkspaceGit(
      () =>
        this.deps.workspaces.list().map((w) => ({ name: w.name, cwd: w.cwd })),
      {
        ...(deps.gitWorktreesRoot
          ? { managedWorktreesRoot: deps.gitWorktreesRoot }
          : {}),
      },
    );
    const resolveAgentTarget = deps.agentMessaging
      ? async (handle: string) => {
          if (deps.agentMessaging?.resolveTargetByHandle) {
            return await deps.agentMessaging.resolveTargetByHandle(handle);
          }
          if (deps.agentMessaging?.getPublishedEndpoints) {
            const endpoints = await deps.agentMessaging.getPublishedEndpoints();
            const match = endpoints.find(
              (e) => `agent:${e.nodeId}:${e.endpointId}` === handle,
            );
            if (match) {
              return {
                handle,
                displayName: match.displayName,
                agent: match.agent,
                workspace: match.workspace,
              };
            }
          }
          return null;
        }
      : undefined;
    this.sessionRunnerDeps = {
      agent: deps.agent,
      sessions: deps.sessions,
      events: deps.events,
      uploadStore: deps.uploadStore,
      ...(deps.sessionWarmth ? { sessionWarmth: deps.sessionWarmth } : {}),
      ...(deps.sessionForks ? { sessionForks: deps.sessionForks } : {}),
      ...(deps.agentMessaging ? { agentMessaging: deps.agentMessaging } : {}),
      ...(resolveAgentTarget ? { resolveAgentTarget } : {}),
    };
    this.runner = new SessionTurnRunner(this.sessionRunnerDeps);
    this.turnQueue = new TurnQueue({
      runTurn: (req, signal, onActivity) => {
        const switchAlias = req.boundSessionAlias ?? req.sessionAlias;
        const hasPendingSwitch = this.deps.sessions.hasPendingSessionSwitch?.(req.chatKey, req.sessionAlias)
          ?? this.deps.sessions.getLogicalSessionRecord?.(switchAlias)?.pending_switch !== undefined;
        return hasPendingSwitch
          ? this.runSessionSwitchTurn(req, signal, onActivity)
          : this.runner.run(req, signal, onActivity);
      },
      ...(this.deps.turnIdleTimeoutMs
        ? { turnIdleTimeoutMs: this.deps.turnIdleTimeoutMs }
        : {}),
      ...(this.deps.onTurnIdleTimeout
        ? { onIdleTimeout: this.deps.onTurnIdleTimeout }
        : {}),
      ...(this.deps.cancelDrainTimeoutMs !== undefined
        ? { cancelDrainTimeoutMs: this.deps.cancelDrainTimeoutMs }
        : {}),
      ...(this.deps.onQueuedPeerCancelled
        ? { onQueuedPeerCancelled: this.deps.onQueuedPeerCancelled }
        : {}),
      ...(this.deps.onPeerInterruptEvent
        ? { onPeerInterruptEvent: this.deps.onPeerInterruptEvent }
        : {}),
      emitQueueUpdated: (chatKey, sessionAlias, items) =>
        this.deps.events.emit({
          type: "queue-updated",
          chatKey,
          sessionAlias,
          items,
        }),
      detectSessionsChanged: async (detection) => {
        try {
          const after = await this.deps.sessions.getSession(
            detection.internalAlias,
          );
          if (
            after &&
            after.transportSession !== detection.priorTransportSession
          ) {
            this.deps.events.emit({ type: "sessions-changed" });
          }
        } catch {
          /* best-effort: no refresh on detection failure */
        }
      },
    });
    conversationKernels.set(this, {
      promptImmediate: (input) => this.#submitHumanPrompt(input, false),
      cancelTurnForPromptRequest: (chatKey, sessionAlias, promptRequestId) =>
        this.#cancelTurnForPromptRequest(chatKey, sessionAlias, promptRequestId),
      inspectPromptRequest: (chatKey, sessionAlias, promptRequestId) =>
        this.#inspectPromptRequest(chatKey, sessionAlias, promptRequestId),
      cancelQueuedConversationItem: (chatKey, sessionAlias, itemId) =>
        this.#cancelQueuedAtAlias(chatKey, sessionAlias, itemId),
      bindConversationRuntime: (runtime) => {
        this.conversationRuntime = runtime;
      },
      emitConversationProduct: (event) => this.#publishConversationProduct(event),
      promptConversationFromHumanIngress: async (input, ingress) => {
        const parsed = parseHumanIngress(ingress);
        if (!parsed) {
          throw new ConversationError(
            "human_ingress_invalid",
            "trusted conversation prompt requires complete human ingress",
          );
        }
        return this.#promptConversation(input, parsed);
      },
      promptConversationWithPolicyFromHumanIngress: async (input, ingress) => {
        const parsed = parseHumanIngress(ingress);
        if (!parsed) throw new ConversationError("human_ingress_invalid", "trusted policy prompt requires complete human ingress");
        const { parseMemberPolicies } = await import("../conversations/conversation-effect-request");
        return this.#promptConversation({ ...sanitizePublicConversationPrompt(input), memberPolicies: parseMemberPolicies(input.memberPolicies) }, parsed);
      },
    });
  }

  // Read-only workspace file browser, scoped to configured workspace roots. Lazily
  // reads the live workspace list so newly-created workspaces are immediately browsable.
  private readonly workspaceFs = new WorkspaceFs(() =>
    this.deps.workspaces.list().map((w) => ({ name: w.name, cwd: w.cwd })),
  );
  listDirectory(workspace: string, path?: string): Promise<DirListing> {
    return this.workspaceFs.listDirectory(workspace, path);
  }

  // Directory-only picker over the WHOLE instance host (not workspace-scoped) —
  // used by the relay-web "choose directory" dialog to pick a cwd for a new
  // workspace. Directory names only; capped at 1000; no file contents/metadata.
  browseDirectories(path?: string): Promise<BrowseDirsResult> {
    return browseDirs(path);
  }

  readWorkspaceFile(workspace: string, path: string): Promise<FileContent> {
    return this.workspaceFs.readFile(workspace, path);
  }

  workspaceGitDiff(workspace: string, path?: string): Promise<WorkspaceDiff> {
    return this.workspaceFs.gitDiff(workspace, path);
  }

  workspaceGitStatus(workspace: string): Promise<GitStatus> {
    return this.workspaceGit.status(workspace);
  }

  private async mutateWorkspaceGit<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.deps.filesWriteEnabled()) throw new Error("files-write-disabled");
    return operation();
  }

  private async withWorktreeRegistration<T>(
    workspaceName: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous =
      this.worktreeRegistrationTails.get(workspaceName) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => {}).then(() => current);
    this.worktreeRegistrationTails.set(workspaceName, tail);
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      if (this.worktreeRegistrationTails.get(workspaceName) === tail) {
        this.worktreeRegistrationTails.delete(workspaceName);
      }
    }
  }

  gitStage(workspace: string, paths: string[]): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.stage(workspace, paths),
    );
  }

  gitUnstage(workspace: string, paths: string[]): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.unstage(workspace, paths),
    );
  }

  gitUntrack(workspace: string, paths: string[]): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.untrack(workspace, paths),
    );
  }

  gitDiscard(workspace: string, paths: string[]): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.discard(workspace, paths),
    );
  }

  gitCommit(workspace: string, message: string): Promise<GitCommitResult> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.commit(workspace, message),
    );
  }

  gitFetch(workspace: string, remote?: string): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.fetch(workspace, remote),
    );
  }

  gitPull(workspace: string): Promise<void> {
    return this.mutateWorkspaceGit(() => this.workspaceGit.pull(workspace));
  }

  gitPush(workspace: string, options?: GitPushOptions): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.push(workspace, options),
    );
  }

  gitCheckout(workspace: string, options: GitCheckoutOptions): Promise<void> {
    return this.mutateWorkspaceGit(() =>
      this.workspaceGit.checkout(workspace, options),
    );
  }

  async gitCreateWorktree(
    workspace: string,
    input: GitWorktreeCreateOptions & { workspaceName: string },
  ): Promise<{
    worktree: GitWorktreeCreateResult;
    workspace: ControlWorkspaceInfo;
  }> {
    const workspaceName = input.workspaceName.trim();
    if (!workspaceName) throw new Error("workspace-name-required");
    return this.mutateWorkspaceGit(() =>
      this.withWorktreeRegistration(workspaceName, async () => {
        if (
          this.deps.workspaces
            .list()
            .some((item) => item.name === workspaceName)
        ) {
          throw new Error("workspace-name-exists");
        }
        const worktree = await this.workspaceGit.createWorktree(
          workspace,
          input,
        );
        try {
          const registered = await this.deps.workspaces.create(
            workspaceName,
            worktree.path,
            `Git worktree for ${worktree.branch}`,
          );
          return { worktree, workspace: registered };
        } catch (registrationError) {
          try {
            await this.workspaceGit.removeManagedWorktree(
              workspace,
              worktree.path,
            );
          } catch (rollbackError) {
            throw new AggregateError(
              [registrationError, rollbackError],
              "workspace-registration-rollback-failed",
            );
          }
          throw registrationError;
        }
      }),
    );
  }

  searchWorkspace(
    workspace: string,
    opts: SearchOptions,
  ): Promise<SearchResult> {
    return this.workspaceFs.search(workspace, opts);
  }

  async fsCreate(
    workspace: string,
    path: string,
    kind: "file" | "dir",
  ): Promise<{ path: string }> {
    if (!this.deps.filesWriteEnabled()) throw new Error("files-write-disabled");
    return kind === "dir"
      ? this.workspaceFs.createDir(workspace, path)
      : this.workspaceFs.createFile(workspace, path);
  }

  async fsRename(
    workspace: string,
    path: string,
    newName: string,
  ): Promise<{ path: string }> {
    if (!this.deps.filesWriteEnabled()) throw new Error("files-write-disabled");
    return this.workspaceFs.rename(workspace, path, newName);
  }

  async fsDelete(workspace: string, path: string): Promise<{ path: string }> {
    if (!this.deps.filesWriteEnabled()) throw new Error("files-write-disabled");
    return this.workspaceFs.remove(workspace, path);
  }

  async fsCopy(workspace: string, path: string): Promise<{ path: string }> {
    if (!this.deps.filesWriteEnabled()) throw new Error("files-write-disabled");
    return this.workspaceFs.duplicate(workspace, path);
  }

  async fsWrite(
    workspace: string,
    path: string,
    content: string,
    expected: { mtimeMs: number; size: number },
  ): Promise<{ path: string; mtimeMs: number; size: number }> {
    if (!this.deps.filesWriteEnabled()) throw new Error("files-write-disabled");
    return this.workspaceFs.writeFile(workspace, path, content, expected);
  }

  async fsDownload(
    workspace: string,
    path: string,
  ): Promise<{ path: string; base64: string; size: number; mimeType: string }> {
    return this.workspaceFs.readFileBytes(workspace, path); // read op — intentionally NOT gated
  }

  async uploadFile(input: {
    filename: string;
    content: string;
    mimeType: string;
  }): Promise<{
    id: string;
    path: string;
    filename: string;
    mimeType: string;
    size: number;
  }> {
    return this.deps.uploadStore.save(
      input.filename,
      input.content,
      input.mimeType,
    );
  }

  /** Read a session's current model and the agent-advertised available ids.
   *
   *  `options.refresh` bypasses the native-session read and cold-probes the
   *  session's exact launch, so a broken native session still yields a
   *  verified-fresh catalog. */
  async getSessionModel(
    chatKey: string,
    alias: string,
    options: SessionModelReadOptions = {},
  ): Promise<{ current?: string; available: string[] }> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) return { available: [] };
    const probe = this.deps.transport.probeAgentCapabilities?.bind(this.deps.transport);
    const read = this.deps.transport.getSessionModel?.bind(this.deps.transport);
    const observed = await readSessionModelCatalog({
      session,
      ...(read ? { read: () => read(session) } : {}),
      ...(probe ? { probe } : {}),
      ...(options.refresh ? { refresh: true } : {}),
    });
    if (observed.pending) this.announceSessionControlsWhenReady(session);
    return {
      ...(observed.current !== undefined ? { current: observed.current } : {}),
      available: observed.available,
    };
  }

  /** Switch a session's model (the adapter validates the id) and persist the override. */
  async setSessionModel(
    chatKey: string,
    alias: string,
    modelId: string,
    options: ModelSetRequestOptions = {},
  ): Promise<{ current?: string; applied: boolean; pending?: boolean }> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    const setModel = this.deps.transport.setModel?.bind(this.deps.transport);
    if (!setModel)
      throw new Error("the active transport does not support switching models");
    return await this.runSessionConfigSetExclusive(session.alias, async () => {
      if (
        typeof options.deadlineAt === "number" &&
        Number.isFinite(options.deadlineAt) &&
        (this.deps.now?.() ?? Date.now()) + MODEL_SET_SETTLE_BUDGET_MS >
          options.deadlineAt
      ) {
        throw new Error(
          "model switch deadline is too close to safely start the queued operation",
        );
      }
      const mutationGeneration = this.nextModelMutationGeneration(
        session.alias,
      );
      try {
        await setModel(session, modelId);
      } catch (error) {
        // A process timeout is ambiguous: acpx may have applied the model before it
        // stopped responding. Reconciling inline would spend a second full timeout
        // budget on an already-slow request, so report the ambiguity immediately and
        // adopt the authoritative transport state in the background.
        if (
          !isCommandTimeoutError(error) ||
          !this.deps.transport.getSessionModel
        )
          throw error;
        this.scheduleModelTimeoutReconcile(
          session,
          modelId,
          mutationGeneration,
          error,
        );
        return { current: undefined, applied: false, pending: true };
      }
      await this.deps.sessions.setSessionModel(session.alias, modelId);
      return { current: modelId, applied: true };
    });
  }

  /** Register a complete ordinary-session switch selection for the next send. */
  async setSessionSwitchIntent(
    chatKey: string,
    alias: string,
    target: SwitchTarget,
    reason?: string,
  ): Promise<{ pending: SessionSwitchState["pending"] }> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    const inheritedInstanceId = target.instanceId
      ?? this.deps.sessions.getLogicalSessionRecord?.(session.alias)?.execution_instance_id;
    for (const [field, value] of [["instanceId", target.instanceId], ["model", target.model], ["effort", target.effort]] as const) {
      if (value !== undefined && (typeof value !== "string" || !value.trim())) {
        throw new Error(`switch ${field} must be a non-empty string`);
      }
    }
    if ((target.resetModel && target.model !== undefined) || (target.resetEffort && target.effort !== undefined)) {
      throw new Error("a switch cannot both set and reset the same field");
    }
    const instanceId = inheritedInstanceId?.trim();
    const normalized: SwitchTarget = {
      agent: target.agent.trim(),
      ...(instanceId ? { instanceId } : {}),
      ...(target.model !== undefined ? { model: target.model.trim() } : {}),
      ...(target.effort !== undefined ? { effort: target.effort.trim() } : {}),
      ...(target.resetModel ? { resetModel: true } : {}),
      ...(target.resetEffort ? { resetEffort: true } : {}),
    };
    if ((target.resetModel && target.model !== undefined) || (target.resetEffort && target.effort !== undefined)) {
      throw new Error("a switch cannot both set and reset the same field");
    }
    if (instanceId && instanceId !== this.localInstanceId()) await this.assertRemoteAgentTarget(instanceId, normalized.agent, session.workspace, normalized.model, normalized.effort);
    else if (!this.deps.agents.list().some((entry) => entry.name === normalized.agent)) {
      throw new Error(`agent "${target.agent}" is not registered`);
    }
    const pending = await this.deps.sessions.registerSessionSwitchIntent(session.alias, normalized, reason);
    this.deps.events.emit({ type: "sessions-changed" });
    return { pending };
  }

  /** Register an agent selection, retaining any pending model/effort choice. */
  async setSessionAgentIntent(
    chatKey: string,
    alias: string,
    agent: string,
    reason?: string,
  ): Promise<{ current: string; applied: false; pending: SessionSwitchState["pending"] }> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    if (!this.deps.agents.list().some((entry) => entry.name === agent.trim())) {
      throw new Error(`agent "${agent}" is not registered`);
    }
    const previous = this.deps.sessions.getLogicalSessionRecord?.(session.alias)?.pending_switch?.target;
    const pending = await this.deps.sessions.registerSessionSwitchIntent(session.alias, {
      ...(previous?.instanceId !== undefined
        ? { instanceId: previous.instanceId }
        : this.deps.sessions.getLogicalSessionRecord?.(session.alias)?.execution_instance_id
          ? { instanceId: this.deps.sessions.getLogicalSessionRecord(session.alias)!.execution_instance_id }
          : {}),
      agent: agent.trim(),
      ...(previous?.resetModel
        ? { resetModel: true as const }
        : previous?.model !== undefined
          ? { model: previous.model }
          : agent.trim() === session.agent && session.model !== undefined ? { model: session.model } : {}),
      ...(previous?.resetEffort
        ? { resetEffort: true as const }
        : previous?.effort !== undefined
          ? { effort: previous.effort }
          : agent.trim() === session.agent && session.effort !== undefined ? { effort: session.effort } : {}),
    }, reason);
    this.deps.events.emit({ type: "sessions-changed" });
    return { current: session.agent, applied: false, pending };
  }

  /** Cancel only the observed selection revision; a newer reselection survives. */
  async cancelSessionSwitchIntent(
    chatKey: string,
    alias: string,
    expectedRevision?: number,
  ): Promise<{ cancelled: boolean; pending?: SessionSwitchState["pending"] }> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    const cancelled = await this.deps.sessions.cancelSessionSwitchIntent(session.alias, expectedRevision);
    if (cancelled) this.deps.events.emit({ type: "sessions-changed" });
    const pending = this.deps.sessions.getLogicalSessionRecord?.(session.alias)?.pending_switch;
    return { cancelled, ...(pending ? { pending: structuredClone(pending) } : {}) };
  }

  async getSessionSwitchState(chatKey: string, alias: string): Promise<SessionSwitchState> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    const record = this.deps.sessions.getLogicalSessionRecord?.(session.alias);
    return {
      current: this.currentSwitchTarget(session),
      effectiveTarget: this.currentSwitchTarget(session),
      ...(record?.consumed_switch_revision !== undefined ? { consumedRevision: record.consumed_switch_revision } : {}),
      ...(record?.pending_switch ? { pending: structuredClone(record.pending_switch) } : {}),
      parkedEngines: structuredClone(record?.parked_engines ?? {}),
      clearEpoch: record?.clear_epoch ?? 0,
    };
  }

  /** Read the reasoning-effort values advertised by the session's adapter. */
  async getSessionEffort(
    chatKey: string,
    alias: string,
  ): Promise<{ current?: string; available: string[] }> {
    const initialSession = await this.resolveControlSession(chatKey, alias);
    const getEffort = this.deps.transport.getSessionEffort?.bind(
      this.deps.transport,
    );
    if (!initialSession || !getEffort) return { available: [] };
    return await this.runSessionConfigSetExclusive(
      initialSession.alias,
      async () => {
        const session = await this.resolveControlSession(chatKey, alias);
        if (!session) return { available: [] };
        const observed = await getEffort(session);
        if (observed.pending) this.announceSessionControlsWhenReady(session);
        const observedCurrent = normalizeAdvertisedEffortCurrent(observed);
        let current =
          session.effort && observed.available.includes(session.effort)
            ? session.effort
            : observedCurrent;
        if (
          session.effort &&
          observed.available.length > 0 &&
          !observed.available.includes(session.effort)
        ) {
          await this.deps.sessions.setSessionEffort(
            session.alias,
            observedCurrent,
          );
          current = observedCurrent;
        }
        return {
          current,
          available: observed.available,
        };
      },
    );
  }

  /** Set the adapter-advertised reasoning effort for a session. */
  async setSessionEffort(
    chatKey: string,
    alias: string,
    effort: string,
  ): Promise<{ current?: string; applied: boolean }> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    const setEffort = this.deps.transport.setSessionEffort?.bind(
      this.deps.transport,
    );
    if (!setEffort)
      throw new Error(
        "the active transport does not support setting reasoning effort",
      );
    return await this.runSessionConfigSetExclusive(session.alias, async () => {
      try {
        await setEffort(session, effort);
      } catch (error) {
        const getEffort = this.deps.transport.getSessionEffort?.bind(
          this.deps.transport,
        );
        if (!isCommandTimeoutError(error) || !getEffort) throw error;
        let observed: { current?: string; available: string[] };
        try {
          observed = await getEffort(session);
        } catch {
          // Preserve the original timeout when authoritative reconciliation fails.
          throw error;
        }
        const observedCurrent = normalizeAdvertisedEffortCurrent(observed);
        await this.deps.sessions.setSessionEffort(
          session.alias,
          observedCurrent,
        );
        try {
          await this.deps.logger?.error(
            "control.session.effort.timeout_reconciled",
            "Effort switch timed out; adopted authoritative transport state",
            {
              sessionAlias: session.alias,
              requestedEffort: effort,
              observedEffort: observedCurrent ?? null,
              timeout: error instanceof Error ? error.message : String(error),
            },
          );
        } catch {
          // Logging is diagnostic only; reconciliation already succeeded.
        }
        return {
          current: observedCurrent,
          applied: observedCurrent === effort,
        };
      }
      await this.deps.sessions.setSessionEffort(session.alias, effort);
      return { current: effort, applied: true };
    });
  }

  /**
   * TurnQueue calls this after acquiring the session lane and before the runner.
   * Only the provider-facing request copy receives a handoff; req.text remains
   * the original human input used by persistence and fork identity.
   */
  private async runSessionSwitchTurn(
    req: TurnRequest,
    signal: AbortSignal,
    onActivity: () => void,
  ): Promise<Awaited<ReturnType<SessionTurnRunner["run"]>>> {
    const prepared = await this.prepareSessionSwitch(req);
    const emitBoundary = (consumedRevision?: number): void => {
      if (!prepared.switchBoundary) return;
      this.deps.events.emit({
        type: "session-agent-switch",
        chatKey: req.chatKey,
        sessionAlias: prepared.switchBoundary.sessionAlias,
        text: prepared.switchBoundary.text,
        agentSwitch: prepared.switchBoundary.agentSwitch,
        ...(consumedRevision !== undefined ? { consumedRevision } : {}),
      });
    };
    if (signal.aborted) {
      emitBoundary();
      return { ok: false, cancelled: true };
    }
    const runner = prepared.providerText === undefined
      ? this.runner
      : new SessionTurnRunner({
        ...this.sessionRunnerDeps,
        agent: {
          chat: (request) => this.deps.agent.chat({ ...request, text: prepared.providerText! }),
        },
      });
    const result = await runner.run(req, signal, onActivity);
    let consumedRevision: number | undefined;
    if (result.ok && prepared.consumed) {
      this.pendingHandoffs.markConsumed(prepared.consumed.alias, prepared.consumed.clearEpoch);
      const retired = await this.deps.sessions.consumeSessionSwitchIntent?.(
        prepared.consumed.alias,
        prepared.consumed.revision,
        prepared.consumed.clearEpoch,
      );
      if (retired) consumedRevision = prepared.consumed.revision;
      const current = await this.deps.sessions.getSession(prepared.consumed.alias);
      const record = this.deps.sessions.getLogicalSessionRecord?.(prepared.consumed.alias);
      if (current) {
        this.deps.events.emit({
          type: "sessions-changed",
          sessionAlias: req.sessionAlias,
          ...(consumedRevision !== undefined ? { consumedRevision } : {}),
          ...(record?.pending_switch ? { pendingSwitch: structuredClone(record.pending_switch) } : {}),
          effectiveTarget: this.currentSwitchTarget(current),
        });
      }
    }
    emitBoundary(consumedRevision);
    return result;
  }

  private async prepareSessionSwitch(req: TurnRequest): Promise<{
    providerText?: string;
    consumed?: { alias: string; revision: number; clearEpoch: number };
    switchBoundary?: {
      sessionAlias: string;
      text: string;
      agentSwitch: ConversationAgentSwitchMetadata;
    };
  }> {
    if (!this.deps.sessions.claimSessionSwitchIntent) return {};
    const alias = req.boundSessionAlias
      ?? await this.deps.sessions.resolveAliasForChat(req.chatKey, req.sessionAlias);
    const observed = this.deps.sessions.getLogicalSessionRecord?.(alias)?.pending_switch;
    if (!observed) return {};
    const clearEpoch = this.deps.sessions.getLogicalSessionRecord?.(alias)?.clear_epoch ?? 0;
    const intent = await this.deps.sessions.claimSessionSwitchIntent(alias, observed.revision, clearEpoch);
    if (!intent) return {};
    const current = await this.deps.sessions.getSession(alias);
    if (!current) return {};
    const consumed = { alias, revision: intent.revision, clearEpoch: intent.clearEpoch };
    const localInstanceId = (typeof this.deps.instanceId === "function" ? this.deps.instanceId() : this.deps.instanceId) ?? "local";
    const instanceId = current.executionInstanceId ?? localInstanceId;
    const target = intent.target;
    const targetInstanceId = target.instanceId ?? instanceId;
    const localTarget = targetInstanceId === localInstanceId;
    const targetLaunch = localTarget && this.deps.transport.resumeAgentSession
      ? this.deps.sessions.resolveSession(alias, target.agent, current.workspace, current.transportSession)
      : undefined;
    const targetKey = targetLaunch ? parkedEngineKeyOf({
      instanceId: localInstanceId,
      agent: targetLaunch.agent,
      agentLaunchKey: targetLaunch.agentCommand ?? targetLaunch.agent,
      cwd: targetLaunch.cwd,
    }) : undefined;
    const parked = targetKey
      ? this.deps.sessions.getLogicalSessionRecord?.(alias)?.parked_engines?.[targetKey]
      : undefined;
    const hotModelSwitch = Boolean(this.deps.transport.setModel && this.deps.transport.setSessionEffort);
    let plan = classifySwitchPlan({
      instanceId,
      agent: current.agent,
      ...(current.model !== undefined ? { model: current.model } : {}),
      ...(current.effort !== undefined ? { effort: current.effort } : {}),
    }, target, {
      hotModelSwitch,
      resumable: Boolean(this.deps.transport.resumeAgentSession),
    }, parked ? { agentSessionId: parked.agentSessionId, ...(parked.transportSession !== undefined ? { transportSession: parked.transportSession } : {}) } : undefined, localInstanceId);

    if (plan.kind === "noop") {
      if (!this.pendingHandoffs.peek(alias, clearEpoch)) return { consumed };
      return {
        providerText: this.pendingHandoffs.prependHandoffToUserMessage(alias, req.text, clearEpoch),
        consumed,
      };
    }

    if (plan.kind === "hot") {
      const changes = plan.changes;
      try {
        const applied = await this.runSessionConfigSetExclusive(alias, () => this.applyHotSwitch(current, target, changes));
        return applied ? { consumed } : {};
      } catch {
        plan = { kind: "rebuild", reason: "hot-switch-unsupported", fallback: "full-handoff" };
      }
    }

    const releaseAlias = this.deps.sessions.tryReserveSessionAliasOperation?.(alias);
    if (!releaseAlias) throw new Error(`session "${alias}" has another lifecycle operation in progress`);
    const observedRecord = this.deps.sessions.getLogicalSessionRecord?.(alias);
    const snapshot = observedRecord ? structuredClone(observedRecord) : null;
    let fresh: ResolvedSession | undefined;
    let committed = false;
    try {
      if (!snapshot) throw new Error(`session "${alias}" does not exist`);
      if (!this.deps.transport.releaseLogicalSession && !this.deps.transport.freeWarmProcess) {
        throw new Error("the active transport cannot release the previous session worker");
      }
      const history = await this.readHistoryForSession(current, { includeCwd: true, includeAgentCommand: true });
      const handoff = buildAgentHandoff({
        sourceTitle: current.alias,
        reason: intent.reason,
        workspaceCwd: current.cwd,
        ...(targetInstanceId !== instanceId
          ? { locationNote: `Execution location changes from "${instanceId}" to "${targetInstanceId}". Workspace files remain owned by the originating xacpx workspace; do not assume the new engine's local filesystem.` }
          : {}),
        history,
      });
      let nativeId = current.agentSessionId;
      if (!nativeId && this.deps.transport.getAgentSessionId) {
        try { nativeId = await this.deps.transport.getAgentSessionId(current); } catch { /* optional native identity */ }
      }
      if (nativeId && instanceId === localInstanceId) {
        await this.deps.sessions.parkSessionEngine(alias, {
          instanceId,
          agent: current.agent,
          agentLaunchKey: current.agentCommand ?? current.agent,
          cwd: current.cwd,
          agentSessionId: nativeId,
          transportSession: current.transportSession,
          anchorSeq: history.length,
          parkedAt: new Date().toISOString(),
        });
      }
      const freshName = this.deps.sessions.buildFreshTransportSession(stableCoordinatorSession(current.transportSession));
      const candidate = this.deps.sessions.resolveSession(alias, target.agent, current.workspace, freshName, { guardAcpOutput: true, ...(target.instanceId ? { executionInstanceId: target.instanceId } : {}) });
      const resumeAnchor = parked && !target.resetModel && !target.resetEffort ? { agentSessionId: parked.agentSessionId, transportSession: parked.transportSession } : undefined;
      fresh = await this.deps.sessions.replaceSessionSwitchBinding(alias, candidate, target, localInstanceId);
      let resumed = false;
      if (resumeAnchor && this.deps.transport.resumeAgentSession) {
        try {
          await this.deps.transport.resumeAgentSession(fresh, resumeAnchor.agentSessionId);
          resumed = true;
        } catch (error) {
          if (targetKey) await this.deps.sessions.evictParkedSessionEngine(alias, targetKey);
          await this.deps.logger?.debug("control.session.switch.resume_failed", "Native resume failed; using deterministic handoff", {
            sessionAlias: alias,
            targetAgent: target.agent,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (!resumed) await this.deps.transport.ensureSession(fresh);
      if (!await this.deps.transport.hasSession(fresh)) {
        throw new Error(`transport session "${fresh.transportSession}" could not be verified`);
      }
      await this.releaseSwitchWorker(current, alias);
      committed = true;
      const toTarget: SwitchTarget = { ...target, instanceId: targetInstanceId };
      const switchBoundary = {
        sessionAlias: alias,
        text: `Session engine switched from "${current.agent}" to "${target.agent}".`,
        agentSwitch: {
          switchId: `switch_${randomUUID()}`,
          fromTarget: {
            instanceId,
            agent: current.agent,
            ...(current.model !== undefined ? { model: current.model } : {}),
            ...(current.effort !== undefined ? { effort: current.effort } : {}),
          },
          toTarget,
          handoffMode: resumed ? "delta" as const : "full" as const,
          clearEpoch,
          resumeUsed: resumed,
        } satisfies ConversationAgentSwitchMetadata,
      };
      if (resumed) {
        const nativeId = this.deps.transport.getAgentSessionId
          ? await this.deps.transport.getAgentSessionId(fresh).catch(() => resumeAnchor?.agentSessionId)
          : resumeAnchor?.agentSessionId;
        if (nativeId) await this.deps.sessions.recordSessionNativeIdentity?.(alias, nativeId);
        this.deps.events.emit({ type: "sessions-changed" });
        return { consumed, switchBoundary };
      }
      this.pendingHandoffs.setPendingHandoff(alias, {
        text: handoff.text,
        clearEpoch,
        revision: intent.revision,
      });
      this.deps.events.emit({ type: "sessions-changed" });
      return {
        providerText: this.pendingHandoffs.prependHandoffToUserMessage(alias, req.text, clearEpoch),
        consumed,
        switchBoundary,
      };
    } catch (error) {
      if (!committed) {
        await this.deps.sessions.rollbackSessionRecord(alias, snapshot);
        if (fresh) await this.releaseSwitchWorker(fresh, alias).catch(() => {});
      }
      throw error;
    } finally {
      releaseAlias();
    }
  }

  private async applyHotSwitch(
    session: ResolvedSession,
    target: SwitchTarget,
    changes: Array<"model" | "effort">,
  ): Promise<boolean> {
    let applied = true;
    if (changes.includes("model") && target.model !== undefined) {
      const setModel = this.deps.transport.setModel!.bind(this.deps.transport);
      const mutationGeneration = this.nextModelMutationGeneration(session.alias);
      try {
        await setModel(session, target.model);
        await this.deps.sessions.setSessionModel(session.alias, target.model);
      } catch (error) {
        if (!isCommandTimeoutError(error) || !this.deps.transport.getSessionModel) throw error;
        this.scheduleModelTimeoutReconcile(session, target.model, mutationGeneration, error);
        applied = false;
      }
    }
    if (changes.includes("effort") && target.effort !== undefined) {
      const setEffort = this.deps.transport.setSessionEffort!.bind(this.deps.transport);
      try {
        await setEffort(session, target.effort);
        await this.deps.sessions.setSessionEffort(session.alias, target.effort);
      } catch (error) {
        const getEffort = this.deps.transport.getSessionEffort?.bind(this.deps.transport);
        if (!isCommandTimeoutError(error) || !getEffort) throw error;
        const observed = normalizeAdvertisedEffortCurrent(await getEffort(session));
        await this.deps.sessions.setSessionEffort(session.alias, observed);
        if (observed !== target.effort) applied = false;
      }
    }
    return applied;
  }

  private async releaseSwitchWorker(session: ResolvedSession, alias: string): Promise<void> {
    try {
      if (this.deps.transport.releaseLogicalSession) await this.deps.transport.releaseLogicalSession(session);
      else await this.deps.transport.freeWarmProcess?.(session);
    } catch (error) {
      await this.deps.logger?.error("control.session.switch.release_failed", "Failed to release switched session worker", {
        sessionAlias: alias,
        transportSession: session.transportSession,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /** Serialize adapter configuration mutations per logical session so stale operations cannot win last. */
  private async runSessionConfigSetExclusive<T>(
    sessionAlias: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous =
      this.sessionConfigSetTails.get(sessionAlias) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.catch(() => {}).then(() => gate);
    this.sessionConfigSetTails.set(sessionAlias, tail);

    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
      if (this.sessionConfigSetTails.get(sessionAlias) === tail) {
        this.sessionConfigSetTails.delete(sessionAlias);
      }
    }
  }

  private nextModelMutationGeneration(sessionAlias: string): number {
    const next = (this.modelMutationGenerations.get(sessionAlias) ?? 0) + 1;
    this.modelMutationGenerations.set(sessionAlias, next);
    return next;
  }

  /** Adopt the authoritative transport model after a timed-out switch, off the
   *  request path. A newer user selection supersedes this reconciliation, and a
   *  read failure keeps the last persisted value untouched. */
  private scheduleModelTimeoutReconcile(
    session: ResolvedSession,
    requestedModel: string,
    mutationGeneration: number,
    timeoutError: unknown,
  ): void {
    const task = this.reconcileModelAfterTimeout(
      session,
      requestedModel,
      mutationGeneration,
      timeoutError,
    ).catch(() => {});
    this.backgroundTasks.add(task);
    void task.finally(() => {
      this.backgroundTasks.delete(task);
    });
  }

  private async reconcileModelAfterTimeout(
    session: ResolvedSession,
    requestedModel: string,
    mutationGeneration: number,
    timeoutError: unknown,
  ): Promise<void> {
    const getSessionModel = this.deps.transport.getSessionModel?.bind(
      this.deps.transport,
    );
    if (!getSessionModel) return;
    const baseFields = {
      sessionAlias: session.alias,
      requestedModel,
      timeout:
        timeoutError instanceof Error ? timeoutError.message : String(timeoutError),
    };
    let observed: { current?: string; available: string[] };
    try {
      // `refresh` bypasses any runtime metadata cache: this read must reflect the
      // transport's real state after the timeout, not a stale snapshot.
      observed = await getSessionModel(session, { refresh: true });
    } catch (error) {
      await this.logModelTimeoutReconcile("failed", {
        ...baseFields,
        observedModel: null,
        reconcileError: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (!this.ownsModelSelection(session.alias, mutationGeneration)) {
      await this.logModelTimeoutReconcile("superseded", {
        ...baseFields,
        observedModel: observed.current ?? null,
      });
      return;
    }
    if (!observed.current) {
      // Session persistence reads an empty model as "forget the saved model", so
      // an untrustworthy empty read must never reach it: keep what is stored.
      await this.logModelTimeoutReconcile("failed", {
        ...baseFields,
        observedModel: null,
        reason: "empty-current",
      });
      return;
    }
    // Re-check inside the per-session queue so a switch that started while the
    // authoritative read was in flight still wins.
    await this.runSessionConfigSetExclusive(session.alias, async () => {
      if (!this.ownsModelSelection(session.alias, mutationGeneration)) {
        await this.logModelTimeoutReconcile("superseded", {
          ...baseFields,
          observedModel: observed.current ?? null,
        });
        return;
      }
      try {
        await this.deps.sessions.setSessionModel(
          session.alias,
          observed.current,
        );
      } catch (error) {
        await this.logModelTimeoutReconcile("failed", {
          ...baseFields,
          observedModel: observed.current ?? null,
          reconcileError: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      await this.logModelTimeoutReconcile("reconciled", {
        ...baseFields,
        observedModel: observed.current ?? null,
      });
      try {
        this.deps.events.emit({ type: "sessions-changed" });
      } catch {
        // Event fan-out is best-effort; persistence already succeeded.
      }
    });
  }

  private ownsModelSelection(
    sessionAlias: string,
    mutationGeneration: number,
  ): boolean {
    return (
      this.modelMutationGenerations.get(sessionAlias) ?? 0
    ) === mutationGeneration;
  }

  private async logModelTimeoutReconcile(
    outcome: "reconciled" | "superseded" | "failed",
    fields: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.deps.logger?.error(
        "control.session.model.timeout_reconciled",
        outcome === "reconciled"
          ? "Model switch timed out; adopted authoritative transport state"
          : outcome === "superseded"
            ? "Model switch timed out; reconciliation skipped because a newer selection won"
            : "Model switch timed out; background reconciliation did not persist",
        { ...fields, outcome },
      );
    } catch {
      // Logging is diagnostic only.
    }
  }

  /**
   * A cold, rotated or turn-end-stale snapshot reports `pending` and refreshes off
   * the request path (issue #524). Announce the session when that refresh lands, so
   * clients re-read its controls instead of keeping an empty catalog until an
   * unrelated turn or poll happens to refresh them.
   */
  private announceSessionControlsWhenReady(session: ResolvedSession): void {
    if (this.backgroundMaintenanceStopped) return;
    if (this.pendingControlAnnouncements.has(session.alias)) return;
    this.pendingControlAnnouncements.add(session.alias);
    const task = this.waitForSessionControls(session.alias).catch(() => {});
    this.backgroundTasks.add(task);
    void task.finally(() => {
      this.backgroundTasks.delete(task);
      this.pendingControlAnnouncements.delete(session.alias);
    });
  }

  private async waitForSessionControls(sessionAlias: string): Promise<void> {
    const readModel = this.deps.transport.getSessionModel?.bind(
      this.deps.transport,
    );
    const readEffort = this.deps.transport.getSessionEffort?.bind(
      this.deps.transport,
    );
    if (!readModel && !readEffort) return;
    const deadline = Date.now() + SESSION_CONTROLS_READY_BUDGET_MS;
    const abort = new AbortController();
    this.pendingCatalogAborts.set(sessionAlias, abort);
    const stopped = new Promise<void>((resolve) => {
      if (abort.signal.aborted) resolve();
      else abort.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    let wait = SESSION_CONTROLS_READY_FIRST_POLL_MS;
    try {
      while (Date.now() < deadline && !this.backgroundMaintenanceStopped) {
        await sleepMs(wait, abort.signal);
        if (this.backgroundMaintenanceStopped) return;
        wait = Math.min(wait * 2, SESSION_CONTROLS_READY_MAX_POLL_MS);
        // Re-resolved per round: a rotation or handoff replaces the transport
        // session, and the announcement must name the incarnation clients show.
        const resolved = await this.raceWithStop(this.deps.sessions.getSession(sessionAlias), stopped);
        if (resolved.status !== "done") return;
        const session = resolved.value;
        if (!session) return;
        let modelPending = false;
        if (readModel) {
          const model = await this.raceWithStop(readModel(session), stopped);
          if (model.status === "stopped") return;
          if (model.status === "failed") return; // the caller's error; never announce it
          modelPending = model.value.pending === true;
        }
        if (modelPending) continue;
        let effortPending = false;
        if (readEffort) {
          const effort = await this.raceWithStop(readEffort(session), stopped);
          if (effort.status === "stopped") return;
          // A transient effort failure must not keep the model picker disabled,
          // but a genuinely pending effort catalog is not ready yet.
          effortPending = effort.status === "done" && effort.value.pending === true;
        }
        if (this.backgroundMaintenanceStopped) return;
        if (effortPending) continue;
        this.deps.events.emit({
          type: "sessions-changed",
          readySessionAlias: toDisplaySessionAlias(session.alias),
          readyTransportSession: session.transportSession,
        });
        return;
      }
    } finally {
      this.pendingCatalogAborts.delete(sessionAlias);
    }
    if (!this.backgroundMaintenanceStopped) {
      await this.deps.logger?.debug(
        "control.session.controls.pending_unresolved",
        "Session controls stayed pending for the whole convergence budget; the next read restarts the wait",
        { sessionAlias },
      );
    }
  }

  /** Settle an awaited maintenance read as soon as shutdown starts, so a slow
   *  transport call cannot hold shutdown or announce afterwards. */
  private async raceWithStop<T>(
    promise: Promise<T>,
    stopped: Promise<void>,
  ): Promise<{ status: "done"; value: T } | { status: "failed"; error: unknown } | { status: "stopped" }> {
    return await Promise.race([
      promise.then(
        (value) => ({ status: "done" as const, value }),
        (error: unknown) => ({ status: "failed" as const, error }),
      ),
      stopped.then(() => ({ status: "stopped" as const })),
    ]);
  }

  /** Stop pending-catalog waits on daemon shutdown: their sleeps and any
   *  in-flight read must not hold shutdown open or announce a stale catalog. */
  cancelPendingCatalogWaits(): void {
    this.backgroundMaintenanceStopped = true;
    for (const abort of this.pendingCatalogAborts.values()) abort.abort();
  }

  /** Await in-flight background maintenance (timeout reconciliation, pending catalogs). */
  async whenBackgroundIdle(): Promise<void> {
    while (this.backgroundTasks.size > 0) {
      await Promise.all([...this.backgroundTasks]);
    }
  }

  /** Set (or clear) a session's relay-web display label and persist it. */
  async setSessionDisplayName(
    chatKey: string,
    alias: string,
    displayName: string,
  ): Promise<void> {
    const session = await this.resolveControlSession(chatKey, alias);
    if (!session) throw new Error("session not found");
    await this.deps.sessions.setDisplayName(session.alias, displayName);
    this.deps.events.emit({ type: "sessions-changed" });
  }

  /** Resolve a chat-scoped display alias to its ResolvedSession, or null. */
  private async resolveControlSession(
    chatKey: string,
    alias: string,
  ): Promise<ResolvedSession | null> {
    const internalAlias = await this.deps.sessions.resolveAliasForChat(
      chatKey,
      alias,
    );
    this.assertOrdinaryAddressedAlias(chatKey, alias);
    this.assertOrdinaryAddressedAlias(chatKey, internalAlias);
    return await this.deps.sessions.getSession(internalAlias);
  }

  /**
   * Ordinary Session APIs must not address product-owned LogicalSessions.
   * Lookup is by owner metadata (exact alias + channel-scoped form), never
   * `brt_` prefix. Missing records are not hidden — callers handle not-found.
   */
  private assertOrdinaryAddressedAlias(chatKey: string, alias: string): void {
    const channelId = getChannelIdFromChatKey(chatKey);
    const resolved = this.lookupInternalAlias(channelId, alias);
    const record =
      this.deps.sessions.getLogicalSessionRecord?.(resolved)
      ?? this.deps.sessions.getLogicalSessionRecord?.(alias)
      ?? this.deps.sessions.getLogicalSessionRecord?.(toInternalSessionAlias(channelId, alias));
    assertOrdinarySessionAddressable(record?.owner);
  }

  /**
   * The stored internal alias for a display alias addressed from `channelId`.
   *
   * Inside the shared session scope the record may carry the sibling channel's
   * prefix — the relay hub and the local web console list the same sessions, so an
   * action here must reach a session created there. One helper keeps every lookup
   * in agreement; before this, each site re-derived the prefix and they could not
   * all be fixed at once.
   */
  private lookupInternalAlias(channelId: string, displayAlias: string): string {
    return resolveAddressableAlias(channelId, displayAlias, (candidate) =>
      this.deps.sessions.getResolvedSessionByInternalAlias?.(candidate)?.alias,
    );
  }

  get events(): ControlEventBus {
    return this.deps.events;
  }

  // Sessions are keyed by a channel-scoped internal alias (e.g. `relay:demo`).
  // The relay's chatKey is `relay:<accountId>`, so create/list/remove all scope
  // to that channel — otherwise a session created here is invisible to a prompt,
  // which resolves the same alias scoped. Aliases cross the wire in display form.
  listSessions(chatKey: string): ControlSessionInfo[] {
    const channelId = getChannelIdFromChatKey(chatKey);
    return this.deps.sessions
      .listAllResolvedSessions()
      .filter((session) => {
        if (!isSessionAliasVisibleInChannel(session.alias, channelId)) {
          return false;
        }
        const record = this.deps.sessions.getLogicalSessionRecord?.(session.alias);
        return !isHiddenProductSessionOwner(record?.owner);
      })
      .map((session) => {
        const record = this.deps.sessions.getLogicalSessionRecord?.(session.alias);
        const running = this.deps.activeTurns.isActiveAnywhere(session.alias);
        const warm = running ? true : this.deps.sessionWarmth?.isWarm(session);
        return {
          alias: toDisplaySessionAlias(session.alias),
          agent: session.agent,
          ...(session.driver ? { driver: session.driver } : {}),
          workspace: session.workspace,
          transportSession: session.transportSession,
          running,
          archived: session.archived === true,
          ...(session.archivedAt ? { archivedAt: session.archivedAt } : {}),
          ...(warm !== undefined ? { warm } : {}),
          ...(session.source === "agent-side" ? { native: true } : {}),
          ...(session.agentCommand
            ? { agentCommand: session.agentCommand }
            : {}),
          ...(session.displayName ? { displayName: session.displayName } : {}),
          ...(session.executionInstanceId ? { executionInstanceId: session.executionInstanceId } : {}),
          effectiveTarget: this.currentSwitchTarget(session),
          ...(record?.consumed_switch_revision !== undefined ? { consumedRevision: record.consumed_switch_revision } : {}),
          ...(record?.pending_switch ? { pendingSwitch: structuredClone(record.pending_switch) } : {}),
        };
      });
  }

  listSessionsPage(
    chatKey: string,
    offset = 0,
    limit = 20,
    includeArchived = false,
    filters?: { archivedOnly?: boolean; workspace?: string; agent?: string },
  ): { sessions: ControlSessionInfo[]; hasMore: boolean; nextOffset: number } {
    const archivedVisible = (session: ControlSessionInfo): boolean => {
      if (filters?.archivedOnly) return session.archived;
      return includeArchived || !session.archived;
    };
    // Filters use !== undefined (not truthiness) so "" matches sessions lacking the field.
    const all = this.listSessions(chatKey).filter((session) => {
      if (!archivedVisible(session)) return false;
      if (
        filters?.workspace !== undefined &&
        (session.workspace ?? "") !== filters.workspace
      )
        return false;
      if (
        filters?.agent !== undefined &&
        (session.agent ?? "") !== filters.agent
      )
        return false;
      return true;
    });
    if (filters?.archivedOnly) {
      all.sort((a, b) => {
        const aTime = a.archivedAt ? new Date(a.archivedAt).getTime() : 0;
        const bTime = b.archivedAt ? new Date(b.archivedAt).getTime() : 0;
        if (aTime !== bTime) {
          return bTime - aTime;
        }
        return 0;
      });
    }
    const safeOffset = Math.max(0, Math.floor(offset));
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const sessions = all.slice(safeOffset, safeOffset + safeLimit);
    const nextOffset = safeOffset + sessions.length;
    return { sessions, hasMore: nextOffset < all.length, nextOffset };
  }

  /**
   * List the agent-native (acpx-owned) sessions for an agent + workspace, so the web
   * add-session dialog can offer "attach an existing native session". These are the
   * agent's own rollouts on disk (per-cwd), not chat-scoped — chatKey is accepted only
   * for call-shape symmetry with the other session control methods.
   */
  async listNativeSessions(
    _chatKey: string,
    agent: string,
    workspace: string,
  ): Promise<ControlNativeSessionInfo[]> {
    const sessions = await this.deps.listNativeSessions(agent, workspace);
    return sessions.map((s) => ({
      sessionId: s.sessionId,
      title: s.title ?? null,
      ...(s.updatedAt !== undefined ? { updatedAt: s.updatedAt } : {}),
      ...(s.cwd !== undefined ? { cwd: s.cwd } : {}),
    }));
  }

  /**
   * Recover an ordinary session's prior transcript from the agent's own record.
   *
   * The dashboard's cache only speeds up rendering; the daemon is the source of
   * truth. A session opened in a fresh browser, or one whose in-memory transcript
   * was lost, still has its turns on disk and this is the way back to them.
   *
   * Deliberately best-effort: an agent whose records this daemon cannot read
   * yields an empty transcript rather than an error, because a session without
   * recovered history is still a usable session.
   */
  async readSessionHistory(
    chatKey: string,
    sessionAlias: string,
    limit?: number,
  ): Promise<ControlSessionHistoryResult> {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias = this.lookupInternalAlias(channelId, sessionAlias);
    const record = this.deps.sessions.getLogicalSessionRecord?.(internalAlias);
    const transportSession = record?.transport_session;
    const session = await this.deps.sessions.getSession(internalAlias);
    if (!record || !transportSession || !session) {
      return { messages: [], hasMore: false };
    }
    const history = await this.readHistoryForSession(session);
    const cap = Math.min(Math.max(limit ?? DEFAULT_SESSION_HISTORY_LIMIT, 1), MAX_SESSION_HISTORY_LIMIT);
    const kept = history.length > cap ? history.slice(-cap) : history;
    return {
      messages: kept,
      hasMore: history.length > kept.length,
    };
  }

  private async readHistoryForSession(session: ResolvedSession, options?: { includeCwd?: boolean; includeAgentCommand?: boolean }): Promise<NativeHistoryMessage[]> {
    if (session.executionInstanceId && this.deps.transport.readNativeHistory) {
      return (await this.deps.transport.readNativeHistory(session)).messages;
    }
    return await (this.deps.readSessionHistory ?? readTransportSessionHistory)({
      transportSession: session.transportSession,
      ...(options?.includeCwd ? { cwd: session.cwd } : {}),
      ...(options?.includeAgentCommand && session.agentCommand ? { agentCommand: session.agentCommand } : {}),
      onDiagnostic: (diagnostic) =>
        this.deps.logger?.debug("control.session.history", diagnostic, {
          sessionAlias: session.alias,
        }),
    });
  }

  async createSession(
    chatKey: string,
    alias: string,
    agent: string,
    workspace: string,
    agentSessionId?: string,
    model?: string,
    executionInstanceId?: string,
  ): Promise<ControlSessionInfo> {
    executionInstanceId = this.normalizeInstanceId(executionInstanceId);
    const executionDriver = executionInstanceId
      ? await this.assertRemoteAgentTarget(executionInstanceId, agent, workspace, model, undefined)
      : undefined;
    const internalAlias = await this.deps.sessions.resolveAliasForChat(
      chatKey,
      alias,
    );
    // When an agentSessionId is supplied the user picked an existing native session to
    // resume; otherwise create a fresh transport session (the default `/session new`).
    // Native attach is refused when that ID is already product-owned (hidden Bot/Group
    // runtime). Resume reuses the source record and overwrites its conversation, so
    // ownership is checked in SessionControlService before resumeAgentSession.
    // Native history seed MUST happen BEFORE the attach — acpx's resume overwrites
    // the source record's conversation with an empty one, so reading afterwards
    // finds nothing. Best-effort: a read failure (no record, shape drift) must
    // never fail the attach itself.
    let nativeHistory: NativeHistoryMessage[] = [];
    if (agentSessionId) {
      try {
        nativeHistory = await readNativeSessionHistory({
          agentSessionId,
          // Diagnostics keep a missing record, an unreadable sessions dir, and
          // a real I/O failure distinguishable in the log instead of all
          // silently looking like "this session has no history".
          onDiagnostic: (diagnostic) =>
            this.deps.logger?.debug("control.session.native_history", diagnostic, {
              agentSessionId,
            }),
        });
      } catch {
        /* best-effort history seed */
      }
    }
    // `model` only applies to a fresh transport session; a native attach resumes the
    // agent-side rollout under its own recorded model and ignores the override.
    let session = agentSessionId
      ? await this.deps.attachNativeSessionWithTransport(
          internalAlias,
          agent,
          workspace,
          agentSessionId,
          undefined,
          executionInstanceId,
        )
      : await this.deps.createSessionWithTransport(
          internalAlias,
          agent,
          workspace,
          model,
          executionInstanceId,
        );
    if (executionInstanceId && executionDriver && this.deps.sessions.setExecutionDriver) {
      session = await this.deps.sessions.setExecutionDriver(session.alias, executionDriver, {
        agent: session.agent,
        executionInstanceId,
      });
    }
    this.deps.events.emit({
      type: "sessions-changed",
      readySessionAlias: toDisplaySessionAlias(session.alias),
      readyTransportSession: session.transportSession,
    });
    if (nativeHistory.length > 0) {
      // The emitted alias must match the ACTUALLY-created session (which may have
      // a `-2`/`-3` suffix derived from the original request when the desired alias
      // collided with an archived session). Using the user-supplied `alias` here
      // would drop the native history seed on a session that was never created.
      const historyAlias = toDisplaySessionAlias(session.alias);
      this.deps.events.emit({
        type: "session-history",
        chatKey,
        sessionAlias: historyAlias,
        messages: nativeHistory,
      });
    }
    return {
      alias: toDisplaySessionAlias(session.alias),
      agent: session.agent,
      ...(session.driver ? { driver: session.driver } : {}),
      workspace: session.workspace,
      transportSession: session.transportSession,
      running: false,
      archived: false,
    };
  }

  /**
   * Feature probe for connectors: ordinary-session fork records and the
   * one-time handoff are persisted here. An older core, or a test fake without
   * a store, advertises nothing so the Web never offers a dead entry.
   */
  supportsSessionForkHandoff(): boolean {
    return this.deps.sessionForks !== undefined;
  }

  /**
   * Feature probe for connectors: this core records a node id + prompt digest
   * per effective prompt and can cut a fork at one recorded turn. The store
   * that holds both the ledger and the fork records is the gate, exactly like
   * the head probe.
   */
  supportsSessionForkMessage(): boolean {
    return this.deps.sessionForks !== undefined;
  }

  /**
   * Feature probe for connectors: this core can fork an ordinary session onto
   * a different configured agent in the same workspace, handing off the same
   * bounded history. The store that holds the fork records is the gate,
   * exactly like the head probe.
   */
  supportsSessionForkAgent(): boolean {
    return this.deps.sessionForks !== undefined;
  }

  /**
   * Fork a stable ordinary session into an independent logical + transport
   * session. The source's recorded history is rendered once into a bounded
   * handoff; the first effective prompt of the target injects it and consumes
   * the record. Every fork resolves to the portable strategy.
   *
   * `sourcePoint` defaults to the latest settled head. A `node` point cuts the
   * recorded history at one prompt turn and its reply, so later source turns
   * never reach the target; the node is located by the prompt digest recorded
   * when that turn ran, never by position, and a reset/clear/rewrite fails
   * closed instead of handing off a different prefix.
   *
   * `targetAgent` names the configured agent that runs the new session branch.
   * Absent (or equal to the source agent) keeps the source agent, model, and
   * effort. A switch creates the target with the requested agent in the same
   * workspace, inherits no model, and copies no effort: provider settings do
   * not transfer across agents. The source session stays addressable; the
   * target is a new logical session branch, not a continuation of the same id.
   *
   * `modeId` and `replyMode` are explicit PR1 limits
   * (the fork starts with defaults; `createSessionWithTransport` has no mode
   * or reply-mode parameter). `settingsPolicy` needs no inheritance: it is
   * resolved live from the agent config, and a same-agent fork keeps the source agent.
   */
  async forkSession(input: {
    chatKey: string;
    sourceAlias: string;
    targetAlias: string;
    requestId: string;
    /** Head fork when absent. A `node` point cuts at one recorded prompt turn
     *  and never includes later source turns. */
    sourcePoint?: SessionForkSourcePoint;
    /** Switch target: a configured agent name. Absent keeps the source agent. */
    targetAgent?: string;
  }): Promise<ControlSessionInfo> {
    // Overlapping same-id forks serialize here (keyed by chat scope + request
    // id) so the second waits and then hits the replay path. The store's
    // request-id uniqueness stays as the backstop for anything the lock cannot
    // see (a second daemon on the same database file).
    const tailKey = `${input.chatKey}\0${input.requestId.trim()}`;
    return this.withForkCreationTail(tailKey, () => this.forkSessionLocked(input));
  }

  private async withForkCreationTail<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.forkCreationTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prior.then(() => mine);
    this.forkCreationTails.set(key, tail);
    await prior;
    try {
      return await fn();
    } finally {
      release();
      if (this.forkCreationTails.get(key) === tail) this.forkCreationTails.delete(key);
    }
  }

  private async forkSessionLocked(input: {
    chatKey: string;
    sourceAlias: string;
    targetAlias: string;
    requestId: string;
    sourcePoint?: SessionForkSourcePoint;
    targetAgent?: string;
  }): Promise<ControlSessionInfo> {
    const store = this.deps.sessionForks;
    if (!store) {
      throw new SessionForkError(
        "session-fork-unavailable",
        "this daemon does not persist ordinary-session forks",
      );
    }
    const requestId = input.requestId.trim();
    const targetAlias = input.targetAlias.trim();
    if (!requestId || !targetAlias) {
      throw new SessionForkError(
        "session-fork-unavailable",
        "a fork needs a request id and a target alias",
      );
    }
    const requestedPoint = normalizeSessionForkSourcePoint(input.sourcePoint);
    const requestedTargetAgent = input.targetAgent?.trim() ? input.targetAgent.trim() : undefined;

    this.assertOrdinaryAddressedAlias(input.chatKey, input.sourceAlias);
    const channelId = getChannelIdFromChatKey(input.chatKey);
    const targetInternal = this.lookupInternalAlias(channelId, targetAlias);

    // A replay must name the same scope and requested aliases: a reused request
    // id with a different payload is a client bug, not an idempotent retry.
    // Empty stored aliases are pre-alias legacy rows and match anything; the
    // logical-identity check below still applies when the source resolves.
    // The comparison uses the requested display aliases, never the materialized
    // target alias, so a daemon-side auto-suffix (`backend-fork` -> `backend-fork-2`)
    // still replays.
    const replay = store.getByRequestId(requestId);
    const requestedSourceAlias = input.sourceAlias.trim();
    if (
      replay
      && !this.forkReplayMatches(
        replay,
        input.chatKey,
        requestedSourceAlias,
        targetAlias,
        requestedPoint,
      )
    ) {
      throw new SessionForkError(
        "session-fork-request-mismatch",
        "this fork request id was already used with a different scope, source, or target",
      );
    }
    // An explicit switch target that contradicts the stored record is a client
    // bug, not a retry: fail here without needing the source.
    if (
      replay?.targetAgent
      && requestedTargetAgent
      && replay.targetAgent !== requestedTargetAgent
    ) {
      throw new SessionForkError(
        "session-fork-request-mismatch",
        "this fork request id was already used with a different target agent",
      );
    }
    // The source is resolved best-effort here so a replay survives source
    // deletion: when the source is gone but the record's target still exists,
    // the same request id returns that target instead of failing.
    let source: ResolvedSession | null = null;
    try {
      source = await this.resolveControlSession(input.chatKey, input.sourceAlias);
    } catch {
      source = null;
    }
    if (source) {
      this.assertOrdinaryAddressedAlias(input.chatKey, source.alias);
      if (replay && source.logicalSessionId && replay.sourceSessionId !== source.logicalSessionId) {
        throw new SessionForkError(
          "session-fork-request-mismatch",
          "this fork request id was already used for a different source session",
        );
      }
      // The stored effective agent must match the requested one: a head replay
      // of a switch record (or a switch replay of a same-agent record) is a
      // different request. Legacy rows carry no agent and count as same-agent
      // here, so an explicit switch against them mismatches.
      if (replay && !this.forkReplayTargetMatches(replay, requestedTargetAgent, source.agent)) {
        throw new SessionForkError(
          "session-fork-request-mismatch",
          "this fork request id was already used with a different target agent",
        );
      }
    }
    // A pending replay renders the STORED source point and verifies the anchor
    // recorded with it; it must never fall back to the requested head.
    let replaySourcePoint: SessionForkSourcePoint | undefined;
    let replayAnchor: string | undefined;
    if (replay) {
      if (replay.status === "pending") {
        // The fork never completed (a crash or a resolve failure between the
        // pending write and the resolve): remove any orphan target and the
        // pending row, then converge to a fresh attempt below, which needs a
        // live source.
        replaySourcePoint = replay.sourcePoint;
        replayAnchor = replay.sourceAnchor;
        await this.clearPendingForkReplay(store, replay);
      } else {
        return this.toControlSessionInfo(
          await this.resolveForkReplayTarget(replay, requestedTargetAgent, source?.agent),
        );
      }
    }
    if (!source) {
      throw new SessionForkError(
        "session-fork-unavailable",
        `session "${input.sourceAlias}" does not exist`,
      );
    }
    const sourceSessionId = source.logicalSessionId;
    if (!sourceSessionId) {
      throw new SessionForkError(
        "session-fork-unavailable",
        `session "${input.sourceAlias}" has no logical identity`,
      );
    }
    if (this.deps.activeTurns.isActiveAnywhere(source.alias)) {
      throw new SessionForkError(
        "session-fork-unstable",
        `session "${input.sourceAlias}" is still running; fork its latest settled state after it finishes`,
      );
    }
    // A hand-crafted target alias must never mint a session in the product-owned
    // namespace (`brt_…` aliases bypass channel scoping and join Conversation
    // bindings to sessions by exact key).
    if (isProductOwnedSessionAlias(targetAlias) || isProductOwnedSessionAlias(targetInternal)) {
      throw new SessionForkError(
        "session-fork-unavailable",
        `session "${targetAlias}" is not an ordinary session alias`,
      );
    }
    if (await this.deps.sessions.getSession(targetInternal)) {
      throw new SessionForkError(
        "session-fork-target-exists",
        `session "${targetAlias}" already exists; if a previous fork crashed before recording it, delete that orphan session or retry with a new request id`,
      );
    }
    const strategy = resolveSessionForkStrategy({ nativeSessionFork: false });
    if (strategy === "native") {
      throw new SessionForkError(
        "session-fork-native-unavailable",
        "native session fork is not implemented in this daemon",
      );
    }

    const history: NativeHistoryMessage[] = await (this.deps.readSessionForkHistory ?? readTransportSessionHistory)({
      transportSession: source.transportSession,
      cwd: source.cwd,
      ...(source.agentCommand ? { agentCommand: source.agentCommand } : {}),
      onDiagnostic: (diagnostic) =>
        this.deps.logger?.debug("control.session.fork_history", diagnostic, {
          sourceAlias: source.alias,
        }),
    });
    const sourcePoint = replaySourcePoint ?? requestedPoint;
    let renderedHistory = history;
    let sourceAnchor: string | undefined;
    if (sourcePoint.type === "node") {
      if (!store.getTurnNode(sourceSessionId, sourcePoint.nodeId)) {
        throw new SessionForkError(
          "session-fork-node-unavailable",
          `session "${input.sourceAlias}" has no recorded turn for this fork point; fork the latest head instead`,
        );
      }
      const resolved = resolveSessionForkNode({
        history,
        nodes: store.listTurnNodes(sourceSessionId),
        nodeId: sourcePoint.nodeId,
        ...(replayAnchor !== undefined ? { expectedAnchor: replayAnchor } : {}),
      });
      if (!resolved.ok) {
        if (resolved.reason === "node-ambiguous") {
          throw new SessionForkError(
            "session-fork-node-ambiguous",
            `session "${input.sourceAlias}" records identical text more than once at this fork point; fork a different message`,
          );
        }
        throw new SessionForkError(
          "session-fork-source-changed",
          resolved.reason === "node-unavailable"
            ? `session "${input.sourceAlias}" no longer records this fork point; the source was reset or replaced`
            : `session "${input.sourceAlias}" was reset, cleared, or rewritten at this fork point; fork the latest head instead`,
        );
      }
      renderedHistory = resolved.prefix;
      sourceAnchor = resolved.anchor;
    }
    const parentFork = store.getByForkSourceSessionId(sourceSessionId);
    const rendered = renderSessionForkHandoff({
      sourceTitle: source.displayName ?? toDisplaySessionAlias(source.alias),
      agent: source.agent,
      history: renderedHistory,
      ...(parentFork ? { parentFork } : {}),
      ...(parentFork ? { parentHandoff: store.getHandoff(parentFork.id) } : {}),
    });
    if (!rendered.text) {
      throw new SessionForkError(
        "session-fork-empty-history",
        `session "${input.sourceAlias}" has no recorded history to hand off`,
      );
    }

    const switchingAgent = requestedTargetAgent !== undefined && requestedTargetAgent !== source.agent;
    let effectiveTargetAgent = source.agent;
    let inheritedModel: string | undefined = source.model;
    if (switchingAgent) {
      const configured = this.deps.agents.list().some((agent) => agent.name === requestedTargetAgent);
      if (!configured) {
        throw new SessionForkError(
          "session-fork-agent-unavailable",
          `agent "${requestedTargetAgent}" is not configured on this instance; configure it before switching`,
        );
      }
      effectiveTargetAgent = requestedTargetAgent;
      // Provider settings do not transfer across agents: the switch target
      // starts with no inherited model and no copied effort.
      inheritedModel = undefined;
    }

    const created = await this.deps.createSessionWithTransport(
      targetInternal,
      effectiveTargetAgent,
      source.workspace,
      inheritedModel,
    );
    const targetSessionId = created.logicalSessionId;
    if (!targetSessionId) {
      await this.deps.removeSessionWithTransport(created.alias).catch(() => undefined);
      throw new SessionForkError(
        "session-fork-unavailable",
        "the forked session has no logical identity",
      );
    }
    const createdAt = new Date().toISOString();
    let pendingId: string | undefined;
    try {
      if (!switchingAgent && source.effort) {
        await this.deps.sessions.setSessionEffort(created.alias, source.effort);
      }
      let pending: SessionForkRecord;
      try {
        pending = store.createPending({
          requestId,
          chatKey: input.chatKey,
          sourceSessionId,
          targetSessionId,
          sourceAlias: requestedSourceAlias,
          targetAlias,
          createdAt,
          sourcePoint,
          ...(sourceAnchor !== undefined ? { sourceAnchor } : {}),
          targetAgent: effectiveTargetAgent,
        });
      } catch (error) {
        if (!isSqliteUniqueViolation(error)) throw error;
        // A concurrent fork with the same request id won the record: drop
        // this attempt's target and answer with the winner's target.
        return this.toControlSessionInfo(
          await this.adoptConcurrentForkWinner(store, {
            requestId,
            chatKey: input.chatKey,
            sourceSessionId,
            sourceAlias: requestedSourceAlias,
            targetAlias,
            sourcePoint,
            targetAgent: effectiveTargetAgent,
            sourceAgent: source.agent,
            requestedTargetAgent,
            createdAlias: created.alias,
          }),
        );
      }
      pendingId = pending.id;
      store.resolvePortable({
        forkId: pending.id,
        handoff: {
          text: rendered.text,
          messageCount: rendered.messageCount,
          omittedMessages: rendered.omittedMessages,
        },
        createdAt,
      });
    } catch (error) {
      if (pendingId !== undefined) {
        try {
          store.deleteForkById(pendingId);
        } catch {
          /* the session removal below is the recovery that matters */
        }
      }
      await this.deps.removeSessionWithTransport(created.alias).catch(() => undefined);
      throw error;
    }
    this.deps.events.emit({
      type: "sessions-changed",
      readySessionAlias: toDisplaySessionAlias(created.alias),
      readyTransportSession: created.transportSession,
    });
    return this.toControlSessionInfo(created);
  }

  /**
   * Whether a stored fork record may answer this request as a replay. Empty
   * stored aliases are pre-alias legacy rows and match anything; the
   * logical-identity check at the call site still applies when the source
   * resolves.
   */
  private forkReplayMatches(
    replay: SessionForkRecord,
    chatKey: string,
    requestedSourceAlias: string,
    requestedTargetAlias: string,
    requestedSourcePoint: SessionForkSourcePoint,
  ): boolean {
    if (replay.chatKey && replay.chatKey !== chatKey) return false;
    if (replay.sourceAlias && replay.sourceAlias !== requestedSourceAlias) return false;
    if (replay.targetAlias && replay.targetAlias !== requestedTargetAlias) return false;
    return sameSessionForkSourcePoint(replay.sourcePoint, requestedSourcePoint);
  }

  /**
   * Whether a stored fork record may answer this request's agent: the replay
   * must name the same effective agent. Absent `targetAgent` means the source
   * agent, so replaying a switch record without it (or replaying a same-agent
   * record as a switch) is a different request.
   *
   * Legacy rows predate the column and were always same-agent forks. With a
   * live source they replay only for the source agent; without one the caller
   * cannot compare, so `resolveForkReplayTarget` falls back to the resolved
   * target's own agent.
   */
  private forkReplayTargetMatches(
    replay: SessionForkRecord,
    requestedTargetAgent: string | undefined,
    sourceAgent: string | undefined,
  ): boolean {
    const expected = requestedTargetAgent ?? sourceAgent;
    const stored = replay.targetAgent ?? sourceAgent;
    if (expected === undefined || stored === undefined) return true;
    return stored === expected;
  }

  /**
   * The live target of a completed fork record, or a retry-with-new-id error.
   * The target must run the agent the request names. A legacy row has no
   * stored agent, so with no live source the live target's own agent is the
   * comparison; a target that no longer runs the recorded agent never answers
   * as a replay.
   */
  private async resolveForkReplayTarget(
    replay: SessionForkRecord,
    requestedTargetAgent?: string,
    sourceAgent?: string,
  ): Promise<ResolvedSession> {
    const alias = this.deps.sessions
      .listAllResolvedSessions()
      .find((session) => session.logicalSessionId === replay.targetSessionId)?.alias;
    const resolved = alias ? await this.deps.sessions.getSession(alias) : null;
    if (!resolved) {
      throw new SessionForkError(
        "session-fork-target-exists",
        "this fork request already created a session that no longer exists; retry with a new request id",
      );
    }
    const expected = requestedTargetAgent ?? sourceAgent;
    if (
      (expected !== undefined && (replay.targetAgent ?? resolved.agent) !== expected)
      || (replay.targetAgent !== undefined && resolved.agent !== replay.targetAgent)
    ) {
      throw new SessionForkError(
        "session-fork-request-mismatch",
        "this fork request id created a session that runs a different agent",
      );
    }
    return resolved;
  }

  /** Remove an orphan target and pending row so the same request id converges. */
  private async clearPendingForkReplay(store: SessionForkStore, replay: SessionForkRecord): Promise<void> {
    const orphanAlias = this.deps.sessions
      .listAllResolvedSessions()
      .find((session) => session.logicalSessionId === replay.targetSessionId)?.alias;
    if (orphanAlias) {
      await this.deps.removeSessionWithTransport(orphanAlias).catch(() => undefined);
    }
    try {
      store.deleteForkById(replay.id);
    } catch {
      /* the fresh attempt re-reads whatever survived */
    }
  }

  /**
   * Adopt the winner of a same-request-id race: this attempt's target is
   * removed and the winner's live target answers. A winner that cannot be
   * validated (different scope, source, or target) is a client bug, not a
   * replay; a winner that is still pending means the race is unresolved, so
   * the caller retries the same id.
   */
  private async adoptConcurrentForkWinner(
    store: SessionForkStore,
    input: {
      requestId: string;
      chatKey: string;
      sourceSessionId: string;
      sourceAlias: string;
      targetAlias: string;
      sourcePoint: SessionForkSourcePoint;
      targetAgent: string;
      sourceAgent: string;
      requestedTargetAgent?: string;
      createdAlias: string;
    },
  ): Promise<ResolvedSession> {
    await this.deps.removeSessionWithTransport(input.createdAlias).catch(() => undefined);
    const winner = store.getByRequestId(input.requestId);
    if (!winner || winner.status === "pending") {
      throw new SessionForkError(
        "session-fork-unavailable",
        "concurrent fork requests collided; retry with the same request id",
      );
    }
    if (
      !this.forkReplayMatches(
        winner,
        input.chatKey,
        input.sourceAlias,
        input.targetAlias,
        input.sourcePoint,
      )
      || winner.sourceSessionId !== input.sourceSessionId
    ) {
      throw new SessionForkError(
        "session-fork-request-mismatch",
        "this fork request id was already used with a different scope, source, or target",
      );
    }
    if ((winner.targetAgent ?? input.sourceAgent) !== input.targetAgent) {
      throw new SessionForkError(
        "session-fork-request-mismatch",
        "this fork request id was already used with a different target agent",
      );
    }
    return this.resolveForkReplayTarget(winner, input.requestedTargetAgent, input.sourceAgent);
  }

  private toControlSessionInfo(session: ResolvedSession): ControlSessionInfo {
    const record = this.deps.sessions.getLogicalSessionRecord?.(session.alias);
    return {
      alias: toDisplaySessionAlias(session.alias),
      agent: session.agent,
      ...(session.driver ? { driver: session.driver } : {}),
      workspace: session.workspace,
      transportSession: session.transportSession,
      running: false,
      archived: session.archived === true,
      ...(session.archivedAt ? { archivedAt: session.archivedAt } : {}),
      ...(session.agentCommand ? { agentCommand: session.agentCommand } : {}),
      ...(session.displayName ? { displayName: session.displayName } : {}),
      ...(session.executionInstanceId ? { executionInstanceId: session.executionInstanceId } : {}),
      effectiveTarget: this.currentSwitchTarget(session),
      ...(record?.consumed_switch_revision !== undefined ? { consumedRevision: record.consumed_switch_revision } : {}),
      ...(record?.pending_switch
        ? { pendingSwitch: structuredClone(record.pending_switch) }
        : {}),
    };
  }

  async removeSession(
    chatKey: string,
    alias: string,
  ): Promise<{ wasActive: boolean }> {
    this.assertOrdinaryAddressedAlias(chatKey, alias);
    const internalAlias = await this.deps.sessions.resolveAliasForChat(
      chatKey,
      alias,
    );
    this.assertOrdinaryAddressedAlias(chatKey, internalAlias);
    // Drop queued prompts and abort a running turn BEFORE tearing down the transport:
    // a drained turn starting mid-removal (or turn events landing after it) would write
    // history rows for a session that no longer exists. NOTE clearSession is destructive
    // even when it reports `cleared: false` — it has already aborted the turn and dropped
    // the queue — so this is a retry-able failure, not a no-op.
    const { cleared } = await this.turnQueue.clearSession(
      chatKey,
      alias,
      internalAlias,
    );
    if (!cleared) {
      throw new Error(
        `session "${alias}" is still finishing a stopped turn; retry in a moment`,
      );
    }
    // clearSession armed a teardown guard (busy gate rejects new turns); release it once
    // transport removal settles, success or failure, so the key never wedges as busy.
    try {
      const result = await this.deps.removeSessionWithTransport(internalAlias);
      this.deps.events.emit({ type: "sessions-changed" });
      return result;
    } finally {
      this.turnQueue.finishClear(chatKey, alias, internalAlias);
    }
  }

  /**
   * Start a fresh context for one session without removing it.
   *
   * Addressed by alias rather than by "the chat's current session": the web client
   * keeps its own selection and never writes it back to the chat key, so resolving
   * through `current_session` would clear whichever session the daemon happened to
   * hold — possibly a different one than the reader is looking at.
   */
  async clearSessionContext(
    chatKey: string,
    alias: string,
  ): Promise<{ output: string }> {
    if (!this.deps.resetSessionContext) {
      throw new Error("session reset is not available on this transport");
    }
    this.assertOrdinaryAddressedAlias(chatKey, alias);
    const internalAlias = await this.deps.sessions.resolveAliasForChat(
      chatKey,
      alias,
    );
    this.assertOrdinaryAddressedAlias(chatKey, internalAlias);
    const output = await this.deps.resetSessionContext(internalAlias);
    // The alias keeps its identity but now names a different transport session, so the
    // dashboard's transport/native binding columns are stale until it refreshes.
    this.deps.events.emit({ type: "sessions-changed" });
    return { output };
  }

  async archiveSession(chatKey: string, alias: string): Promise<void> {
    this.assertOrdinaryAddressedAlias(chatKey, alias);
    const internalAlias = await this.deps.sessions.resolveAliasForChat(
      chatKey,
      alias,
    );
    this.assertOrdinaryAddressedAlias(chatKey, internalAlias);
    // Queued prompts must not drain onto the session the user just archived — a drained
    // turn would cold-start a fresh queue owner and effectively undo the archive.
    // clearSession is destructive even on `cleared: false` (turn aborted, queue dropped),
    const { cleared } = await this.turnQueue.clearSession(
      chatKey,
      alias,
      internalAlias,
    );
    if (!cleared) {
      throw new Error(
        `session "${alias}" is still finishing a stopped turn; retry in a moment`,
      );
    }
    try {
      const priorSession = await this.deps.sessions.getSession(internalAlias).catch(() => null);
      await this.deps.archiveSessionWithTransport(internalAlias);
      if (priorSession && this.deps.sessionWarmth) {
        this.deps.sessionWarmth.markCold(priorSession);
      }
      this.deps.events.emit({ type: "sessions-changed" });
    } finally {
      this.turnQueue.finishClear(chatKey, alias, internalAlias);
    }
  }

  async unarchiveSession(chatKey: string, alias: string): Promise<void> {
    this.assertOrdinaryAddressedAlias(chatKey, alias);
    const internalAlias = await this.deps.sessions.resolveAliasForChat(
      chatKey,
      alias,
    );
    this.assertOrdinaryAddressedAlias(chatKey, internalAlias);
    await this.deps.unarchiveSession(internalAlias);
    this.deps.events.emit({ type: "sessions-changed" });
  }

  listAgents(): ControlAgentInfo[] {
    return this.deps.agents.list();
  }

  private localInstanceId(): string {
    return (typeof this.deps.instanceId === "function" ? this.deps.instanceId() : this.deps.instanceId) ?? "local";
  }

  private normalizeInstanceId(instanceId: string | undefined): string | undefined {
    if (!instanceId || instanceId === this.localInstanceId()) return undefined;
    return instanceId;
  }

  /** The local machine is the default destination and is never shown as an id. */
  private forDisplaySwitchTarget(target: SwitchTarget): SwitchTarget {
    const instanceId = this.normalizeInstanceId(target.instanceId);
    if (instanceId) return { ...target, instanceId };
    const { instanceId: _local, ...rest } = target;
    return rest;
  }

  private currentSwitchTarget(session: ResolvedSession): SwitchTarget {
    return {
      agent: session.agent,
      ...(session.executionInstanceId ? { instanceId: session.executionInstanceId } : {}),
      ...(session.model !== undefined ? { model: session.model } : {}),
      ...(session.effort !== undefined ? { effort: session.effort } : {}),
    };
  }

  async listAgentsForInstance(instanceId?: string): Promise<ControlAgentInfo[]> {
    const target = this.normalizeInstanceId(instanceId);
    if (!target) return this.deps.agents.list();
    const list = this.deps.transport?.listRemoteAgents;
    if (!list) throw new Error("remote agent discovery is unavailable");
    const remote = await list.call(this.deps.transport, target);
    // The execution machine owns driver identity. Never fill a missing remote
    // driver from A's same-named local agent: the adapters may differ.
    return remote.map((agent) => ({ name: agent.name, driver: agent.driver }));
  }

  private async assertRemoteAgentTarget(instanceId: string, agent: string, workspace: string, model?: string, effort?: string): Promise<string | undefined> {
    const allowed = await this.listAgentsForInstance(instanceId);
    const target = allowed.find((entry) => entry.name === agent);
    if (!target) throw new Error(`agent "${agent}" is not allowed on the selected instance`);
    if (model === undefined && effort === undefined) return target.driver;
    const probe = this.deps.transport.probeAgentCapabilities;
    if (!probe) throw new Error("remote model discovery is unavailable");
    const cwd = this.deps.workspaces?.list?.().find((entry) => entry.name === workspace)?.cwd ?? workspace;
    const result = await probe.call(this.deps.transport, { agent, cwd, executionInstanceId: instanceId });
    if (!result.ok) throw new Error(result.message);
    if (model !== undefined && !result.models.some((entry) => entry.modelId === model)) {
      throw new Error(`model "${model}" is not available on the selected instance`);
    }
    if (effort !== undefined && !result.efforts.includes(effort)) {
      throw new Error(`effort "${effort}" is not available on the selected instance`);
    }
    return target.driver;
  }

  /** UI-facing list: a Bot's dedicated workspace is never offered as a target.
   *  Runtime resolution reads `config.workspaces` directly and stays unaffected. */
  listWorkspaces(): ControlWorkspaceInfo[] {
    return this.deps.workspaces.list().filter((workspace) => workspace.dedicated !== true);
  }

  createWorkspace(
    name: string,
    cwd: string,
    description?: string,
  ): Promise<ControlWorkspaceInfo> {
    if (this.deps.workspaces.list().some((workspace) => workspace.name === name && workspace.dedicated === true)) {
      throw new Error(`workspace "${name}" is reserved for its Bot and cannot be replaced`);
    }
    return this.deps.workspaces.create(name, cwd, description);
  }

  listAgentCatalog(): AgentCatalogEntry[] {
    return this.deps.agents.catalog();
  }

  createAgent(name: string, driver: string): Promise<ControlAgentInfo> {
    return this.deps.agents.create(name, driver);
  }

  async removeAgent(name: string): Promise<void> {
    if (
      this.deps.sessions.listAllResolvedSessions().some((s) => s.agent === name)
    ) {
      throw new Error(`agent "${name}" is in use by an existing session`);
    }
    await this.deps.agents.remove(name);
  }

  async removeWorkspace(name: string): Promise<void> {
    if (
      this.deps.sessions
        .listAllResolvedSessions()
        .some((s) => s.workspace === name)
    ) {
      throw new Error(`workspace "${name}" is in use by an existing session`);
    }
    if (this.deps.workspaces.list().some((workspace) => workspace.name === name && workspace.dedicated === true)) {
      throw new Error(`workspace "${name}" is reserved for its Bot. Remove the Bot (optionally deleting its workspace) instead.`);
    }
    await this.deps.workspaces.remove(name);
  }

  // The web panel shows upcoming AND recently-fired tasks (with their Done/Failed
  // status), so a triggered task leaves a record instead of vanishing. Text channels
  // (`/later list`) keep using listPending via the command handler.
  listScheduledTasks(chatKey: string): ScheduledTaskRecord[] {
    return this.deps.scheduled.listRecentForChat(chatKey);
  }

  async createScheduledTask(
    input: CreateScheduledTaskInput,
  ): Promise<ScheduledTaskRecord> {
    const task = await this.deps.scheduled.createTask(input);
    this.deps.events.emit({
      type: "scheduled-changed",
      chatKey: input.chatKey,
    });
    return task;
  }

  async cancelScheduledTask(id: string, chatKey: string): Promise<boolean> {
    const cancelled = await this.deps.scheduled.cancelPending(id, chatKey);
    if (cancelled) {
      this.deps.events.emit({ type: "scheduled-changed", chatKey });
    }
    return cancelled;
  }

  listOrchestrationTasks(
    filter?: OrchestrationTaskFilter,
  ): Promise<OrchestrationTaskRecord[]> {
    return this.deps.orchestration.listTasks(filter);
  }

  getOrchestrationTask(
    taskId: string,
  ): Promise<OrchestrationTaskRecord | null> {
    return this.deps.orchestration.getTask(taskId);
  }

  async cancelOrchestrationTask(
    input: CancelTaskInput,
  ): Promise<OrchestrationTaskRecord> {
    const task = await this.deps.orchestration.requestTaskCancellation(input);
    this.deps.events.emit({ type: "orchestration-changed" });
    return task;
  }

  async prompt(input: ControlPromptInput): Promise<ControlPromptResult> {
    return this.#submitHumanPrompt(sanitizePublicPromptInput(input), true);
  }

  #submitHumanPrompt(
    input: ControlPromptInput & {
      executionOrigin?: PermissionInteractionOrigin;
      conversation?: ConversationTurnCorrelation;
      groupExecutionToken?: string;
      directExecutionToken?: string;
      directMentionContext?: import("../conversations/direct-input-metadata").ResolvedDirectMention[];
      trustedPeerEnvelope?: import("./turn-support").TrustedPeerEnvelope;
      permissionChatKey?: string;
      senderName?: string;
    },
    queueable: boolean,
  ): Promise<ControlPromptResult> {
    const channelId = getChannelIdFromChatKey(input.chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, input.sessionAlias);

    const configTail =
      this.sessionConfigSetTails.get(internalAlias) ??
      this.sessionConfigSetTails.get(input.sessionAlias);
    const turnOrigin: PermissionInteractionOrigin = queueable
      ? "human"
      : input.executionOrigin === "human"
        ? "human"
        : "orchestration";
    const submit = () => {
      // After config-tail wait (if any) and immediately before admission: a
      // Conversation cancel that fired while we were waiting must not enter
      // TurnQueue. Once submit() returns, promptRequestId cancel owns the rest.
      if (input.abortSignal?.aborted) {
        return Promise.resolve({ ok: false, cancelled: true, errorMessage: "cancelled" });
      }
      const owned =
        this.deps.sessions.getLogicalSessionRecord?.(internalAlias)
        ?? this.deps.sessions.getLogicalSessionRecord?.(input.sessionAlias);
      const trustedConversationExecution = !queueable && input.conversation !== undefined;
      if (!trustedConversationExecution) {
        assertOrdinarySessionAddressable(owned?.owner);
      }
      return this.turnQueue.submit({
        chatKey: input.chatKey,
        sessionAlias: input.sessionAlias,
        concurrencyKey: internalAlias,
        text: input.text,
        senderId: input.senderId,
        turnOrigin,
        queueable,
        ...(input.isOwner !== undefined ? { isOwner: input.isOwner } : {}),
        ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
        ...(input.media !== undefined ? { media: input.media } : {}),
        ...(input.agentMentions !== undefined
          ? { agentMentions: input.agentMentions }
          : {}),
        ...(input.promptRequestId !== undefined
          ? { promptRequestId: input.promptRequestId }
          : {}),
        ...(input.abortSignal !== undefined ? { abortSignal: input.abortSignal } : {}),
        ...(input.conversation !== undefined ? { conversation: input.conversation } : {}),
        ...(trustedConversationExecution && input.directExecutionToken ? {
          directExecutionToken: input.directExecutionToken, directMentionContext: input.directMentionContext, boundSessionAlias: internalAlias, preserveCoordinatorRoute: true,
        } : {}),
        ...(trustedConversationExecution && input.groupExecutionToken ? {
          groupExecutionToken: input.groupExecutionToken, boundSessionAlias: internalAlias, preserveCoordinatorRoute: true,
        } : {}),
        ...(input.permissionChatKey !== undefined ? { permissionChatKey: input.permissionChatKey } : {}),
        ...(input.trustedPeerEnvelope !== undefined ? { trustedPeerEnvelope: input.trustedPeerEnvelope } : {}),
        ...(input.senderName !== undefined ? { senderName: input.senderName } : {}),
      });
    };
    // Keep this helper non-async so `prompt()` still reaches TurnQueue.submit on
    // its first microtask (same-tick admission / golden event order).
    if (configTail) {
      return configTail.catch(() => {}).then(submit);
    }
    return submit();
  }

  /** Run a fired scheduled task as a real turn through the same machinery as a manual
   *  prompt — so it streams live and persists to history — while tagging turn-started
   *  with the prompt text + schedule origin so the hub records the inbound message and
   *  the web can badge it. Owner-authorized: the task was owner-gated at creation. */
  async runScheduledTurn(
    input: ControlScheduledTurnInput,
  ): Promise<ControlPromptResult> {
    this.assertOrdinaryAddressedAlias(input.chatKey, input.sessionAlias);
    const channelId = getChannelIdFromChatKey(input.chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, input.sessionAlias);
    return this.turnQueue.submit({
      chatKey: input.chatKey,
      sessionAlias: input.sessionAlias,
      concurrencyKey: internalAlias,
      text: input.promptText,
      senderId: "scheduler",
      turnOrigin: "scheduled",
      isOwner: true,
      ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
      ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
      turnStarted: {
        prompt: input.promptText,
        scheduled: { taskId: input.taskId, executeAt: input.executeAt },
      },
    });
  }

  queueLength(chatKey: string, sessionAlias: string): number {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.queueLength(chatKey, sessionAlias, internalAlias);
  }
  isBusy(chatKey: string, sessionAlias: string): boolean {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.isBusy(chatKey, sessionAlias, internalAlias);
  }

  isSessionBusy(internalAlias: string): boolean {
    return this.turnQueue.isBusy("", internalAlias, internalAlias);
  }
  cancelTurn(chatKey: string, sessionAlias: string): boolean {
    this.assertOrdinaryAddressedAlias(chatKey, sessionAlias);
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.cancelTurn(chatKey, sessionAlias, internalAlias);
  }

  #cancelTurnForPromptRequest(chatKey: string, sessionAlias: string, promptRequestId: string): boolean {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.cancelTurnForPromptRequest(chatKey, sessionAlias, promptRequestId, internalAlias);
  }

  #inspectPromptRequest(
    chatKey: string,
    sessionAlias: string,
    promptRequestId: string,
  ): "in-flight" | "settled" | "absent" {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias =
      this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.inspectPromptRequest(chatKey, sessionAlias, promptRequestId, internalAlias);
  }

  async submitPeerTurn(input: {
    chatKey: string;
    sessionAlias: string;
    boundSessionAlias?: string;
    text: string;
    senderId: string;
    messageId: string;
    /** v0.4: "interrupt" routes through TurnQueue.submitPeerInterrupt (reserve →
     *  abort → true-settle → priority drain); every other mode keeps the
     *  non-cancelling peer path. */
    requestedMode?: AgentMessageMode;
    peerOrigin?: PeerTurnOrigin;
    trustedPeerEnvelope?: import("./turn-support").TrustedPeerEnvelope;
  }): Promise<{
    status: "injected" | "queued";
    modeUsed: "prompt" | "queue" | "interrupt";
    targetState?: "idle" | "running";
  }> {
    this.assertOrdinaryAddressedAlias(input.chatKey, input.sessionAlias);
    if (input.boundSessionAlias) {
      this.assertOrdinaryAddressedAlias(input.chatKey, input.boundSessionAlias);
    }
    const channelId = getChannelIdFromChatKey(input.chatKey);
    const internalAlias =
      input.boundSessionAlias ??
      this.lookupInternalAlias(channelId, input.sessionAlias);
    const session = await this.deps.sessions.getSession(internalAlias);
    if (!session || session.archived === true) {
      throw new AgentMessagingError(
        "TARGET_UNAVAILABLE",
        "The target Agent session is not currently available or is archived.",
      );
    }
    const peerParams = {
      chatKey: input.chatKey,
      sessionAlias: input.sessionAlias,
      boundSessionAlias: internalAlias,
      concurrencyKey: internalAlias,
      text: input.text,
      senderId: input.senderId,
      promptRequestId: input.messageId,
      isPeerMessage: true,
      turnOrigin: "peer" as const,
      allowRestoreArchived: false,
      preserveCoordinatorRoute: true,
      peerOrigin: input.peerOrigin,
      ...(input.trustedPeerEnvelope !== undefined ? { trustedPeerEnvelope: input.trustedPeerEnvelope } : {}),
    };
    if (input.requestedMode === "interrupt") {
      const admission = this.turnQueue.submitPeerInterrupt(peerParams);
      if (admission.status === "rejected") {
        this.throwPeerAdmissionError(admission.reason, "interrupt");
      }
      // Receipt mapping (spec §6.4): idle target → injected/prompt/idle with
      // zero cancellations; busy target → queued/interrupt/running (the
      // reservation is held and the predecessor cancel already signalled).
      return admission.status === "injected"
        ? { status: "injected", modeUsed: "prompt", targetState: "idle" }
        : { status: "queued", modeUsed: "interrupt", targetState: "running" };
    }
    const admission = this.turnQueue.submitPeerTurn(peerParams);
    if (admission.status === "rejected") {
      this.throwPeerAdmissionError(admission.reason, "peer");
    }
    return { status: admission.status, modeUsed: "queue" };
  }

  // Map TurnQueue admission rejections onto the existing typed wire errors.
  // In interrupt mode "queue-full" can only mean the one-pending-interrupt
  // slot rule (TurnQueue.submitPeerInterrupt never consults QUEUE_MAX_DEPTH),
  // so the detail names the real cause (spec §16).
  private throwPeerAdmissionError(reason: string, mode: "peer" | "interrupt"): never {
    if (reason === "queue-full") {
      throw new AgentMessagingError(
        "MESSAGE_QUEUE_FULL",
        mode === "interrupt"
          ? "The target Agent already has a pending peer interrupt; only one interrupt may be reserved at a time."
          : "The target Agent's message queue is full.",
      );
    }
    if (reason === "target-unavailable") {
      throw new AgentMessagingError(
        "TARGET_UNAVAILABLE",
        "The target Agent session is currently being removed or archived.",
      );
    }
    throw new AgentMessagingError(
      "DELIVERY_FAILED",
      `Peer turn admission rejected: ${reason}`,
    );
  }

  async submitCompletionTurn(input: {
    sourceAlias: string;
    completion: AgentMessageCompletion;
    requestMessageId: string;
  }): Promise<{ status: "injected" | "queued" } | { status: "rejected"; reason: string }> {
    const session = await this.deps.sessions.getSession(input.sourceAlias);
    if (!session || session.archived === true) {
      return { status: "rejected", reason: "target-unavailable" };
    }
    const internalAlias = session.alias;
    const admission = this.turnQueue.submitPeerTurn({
      chatKey: `relay:agent-message:${input.sourceAlias}`,
      sessionAlias: input.sourceAlias,
      boundSessionAlias: internalAlias,
      concurrencyKey: internalAlias,
      // The trusted completion envelope is NOT carried as prompt text — the
      // runner disarms all user text before composing its prompt, so a
      // pre-rendered trusted XML wrapper would be escaped into inert text.
      // Instead the structured completion rides the queue and the
      // SessionTurnRunner builds the server-owned envelope itself.
      text: "",
      senderId: "agent-messaging",
      promptRequestId: input.requestMessageId,
      isPeerMessage: true,
      turnOrigin: "peer",
      allowRestoreArchived: false,
      preserveCoordinatorRoute: true,
      trustedPeerCompletion: input.completion,
    });
    return admission;
  }

  /** Remove a pending queued prompt (by id) before it drains. No-ops (returns
   *  `{ cancelled: false }`) when the queue or the id is absent/already drained —
   *  e.g. a race where the item drained into a running turn just before the cancel
   *  arrived. Does NOT touch a turn that is already running (use `cancelTurn`).
   *  Ordinary Session API: product-owned hidden sessions fail `hidden_session`. */
  cancelQueuedItem(
    chatKey: string,
    sessionAlias: string,
    itemId: string,
  ): { cancelled: boolean } {
    this.assertOrdinaryAddressedAlias(chatKey, sessionAlias);
    return this.#cancelQueuedAtAlias(chatKey, sessionAlias, itemId);
  }

  #cancelQueuedAtAlias(
    chatKey: string,
    sessionAlias: string,
    itemId: string,
  ): { cancelled: boolean } {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias = this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.cancelQueuedItem(chatKey, sessionAlias, itemId, internalAlias);
  }

  async clearSession(
    chatKey: string,
    sessionAlias: string,
  ): Promise<{ cleared: boolean }> {
    this.assertOrdinaryAddressedAlias(chatKey, sessionAlias);
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias = this.lookupInternalAlias(channelId, sessionAlias);
    return this.turnQueue.clearSession(chatKey, sessionAlias, internalAlias);
  }

  finishClear(chatKey: string, sessionAlias: string): void {
    const channelId = getChannelIdFromChatKey(chatKey);
    const internalAlias = this.lookupInternalAlias(channelId, sessionAlias);
    this.turnQueue.finishClear(chatKey, sessionAlias, internalAlias);
  }

  async executeCommand(input: {
    chatKey: string;
    text: string;
    senderId: string;
    isOwner?: boolean;
    accountId?: string;
  }): Promise<string> {
    const chunks: string[] = [];
    const response = await this.deps.agent.chat({
      accountId: input.accountId ?? "control",
      conversationId: input.chatKey,
      text: input.text,
      metadata: buildControlMetadata(input.senderId, input.isOwner ?? true, undefined, undefined, "human"),
      reply: async (chunk) => {
        chunks.push(chunk);
      },
    });
    if (response.text) {
      // Transports may stream the answer and return it again: keep only the unsent
      // suffix. The comparison base is the RAW chunk concatenation — `chunks.join("\n")`
      // below is a display join whose separators the transport never sent.
      const suffix = dedupeStreamedSuffix(chunks.join(""), response.text);
      if (suffix) chunks.push(suffix);
    }
    return chunks.join("\n");
  }
  async createTerminal(
    chatKey: string,
    sessionAlias: string,
    cols: number,
    rows: number,
  ): Promise<{ terminalId: string }> {
    if (!this.deps.terminalEnabled()) throw new Error("terminal-disabled");
    const session = await this.resolveControlSession(chatKey, sessionAlias);
    if (!session) throw new Error("session-not-found");
    return this.deps.terminal.create({ cwd: session.cwd, cols, rows });
  }

  attachTerminal(
    terminalId: string,
  ): import("./terminal-service").TerminalAttachResult {
    if (!this.deps.terminalEnabled()) throw new Error("terminal-disabled");
    return this.deps.terminal.attach(terminalId);
  }

  async deliverAgentMessage(input: {
    sourceNodeId: string;
    sourceEndpointId: string;
    targetEndpointId: string;
    messageId: string;
    content: string;
    requestedMode: string;
    replyTo?: string;
    replyable: boolean;
  }): Promise<{
    messageId: string;
    status: "injected" | "queued" | "failed";
    modeUsed?: "steer" | "queue" | "interrupt" | "prompt";
    targetState?: "idle" | "running";
    errorCode?: string;
  }> {
    if (!this.deps.agentMessaging) {
      throw new Error("Agent messaging is not configured on this daemon");
    }
    return await this.deps.agentMessaging.deliverInbound(input);
  }

  async deliverPeerCompletion(input: {
    requestMessageId: string;
    source: { nodeId: string; endpointId: string };
    target: { nodeId: string; endpointId: string };
    status: "completed" | "failed" | "cancelled";
    result?: string;
    error?: string;
    completedAt: number;
  }): Promise<{ ok: boolean; deduplicated?: boolean; error?: string }> {
    if (!this.deps.agentMessaging?.deliverInboundCompletion) {
      throw new Error("Agent messaging is not configured on this daemon");
    }
    return await this.deps.agentMessaging.deliverInboundCompletion(input);
  }

  async getPublishedAgentEndpoints(): Promise<
    Array<{
      nodeId: string;
      endpointId: string;
      displayName?: string;
      sessionAlias?: string;
      agent: string;
      workspace?: string;
      state: "idle" | "running";
      activity?: {
        status: "idle" | "working" | "waiting";
        summary?: string;
      };
      capabilities: {
        receive: boolean;
        steer: boolean;
        queue: boolean;
        interrupt: boolean;
        conversation?: boolean;
        completion?: boolean;
      };
      labels?: string[];
      endpointKind?: "logical" | "worker" | "bot";
      botId?: string;
      channelId?: string;
      updatedAt: number;
    }>
  > {
    if (!this.deps.agentMessaging) return [];
    const endpoints = await this.deps.agentMessaging.getPublishedEndpoints();
    // Passthrough: preserve bot presentation (endpointKind "bot" + botId)
    // and session routing (sessionAlias) verbatim; never synthesize them.
    return endpoints.map((e) => ({
      nodeId: e.nodeId,
      endpointId: e.endpointId,
      agent: e.agent,
      state: e.state,
      capabilities: e.capabilities,
      updatedAt: e.updatedAt,
      ...(e.displayName !== undefined ? { displayName: e.displayName } : {}),
      ...(e.sessionAlias !== undefined ? { sessionAlias: e.sessionAlias } : {}),
      ...(e.workspace !== undefined ? { workspace: e.workspace } : {}),
      ...(e.activity !== undefined ? { activity: e.activity } : {}),
      ...(e.labels !== undefined ? { labels: e.labels } : {}),
      ...(e.endpointKind !== undefined ? { endpointKind: e.endpointKind } : {}),
      ...(e.botId !== undefined ? { botId: e.botId } : {}),
      ...(e.channelId !== undefined ? { channelId: e.channelId } : {}),
    }));
  }

  updateRemoteAgentEndpoints(
    nodeId: string,
    endpoints: AgentEndpointView[],
  ): void {
    this.deps.agentMessaging?.updateRemoteEndpoints?.(nodeId, endpoints);
  }
  syncRemoteAgentDirectory(
    endpoints: Array<{
      nodeId: string;
      endpointId: string;
      displayName?: string;
      sessionAlias?: string;
      agent: string;
      workspace?: string;
      state: "idle" | "running";
      activity?: {
        status: "idle" | "working" | "waiting";
        summary?: string;
      };
      capabilities: {
        receive: boolean;
        steer: boolean;
        queue: boolean;
        interrupt: boolean;
        conversation?: boolean;
        completion?: boolean;
      };
      /** Remote-published presentation context, preserved verbatim. */
      endpointKind?: "logical" | "worker" | "bot";
      botId?: string;
      channelId?: string;
    }>,
  ): void {
    this.deps.agentMessaging?.syncRemoteDirectorySnapshot?.(endpoints);
  }
  getAgentMessageTrace(limit?: number): AgentMessageTraceRecord[] {
    return this.deps.agentMessaging?.getTraceRecords?.(limit) ?? [];
  }
  writeTerminal(terminalId: string, data: string): void {
    this.deps.terminal.write(terminalId, data);
  }

  resizeTerminal(terminalId: string, cols: number, rows: number): void {
    this.deps.terminal.resize(terminalId, cols, rows);
  }

  closeTerminal(terminalId: string): void {
    this.deps.terminal.close(terminalId);
  }

  private topicSummary(topic: Parameters<typeof toTopicSummary>[0]) {
    let defaultDirect = false;
    try {
      defaultDirect = this.conversationRuntime?.runs.defaultTopicId(topic.conversationId) === topic.id;
    } catch (error) {
      if (!(error instanceof ConversationError) || error.code !== "conversation_not_found") {
        throw error;
      }
    }
    const latestSwitch = this.conversationRuntime?.store.getLatestTopicAgentSwitch(topic.id);
    let effectiveTarget: SwitchTarget | undefined = latestSwitch
      ? this.forDisplaySwitchTarget(latestSwitch.toTarget)
      : undefined;
    if (!effectiveTarget && this.conversationRuntime) {
      try {
        const conversation = this.conversationRuntime.runs.getConversation(topic.conversationId);
        const bot = conversation.botIds[0] ? this.conversationRuntime.bots.getBot(conversation.botIds[0]) : undefined;
        if (bot) {
          effectiveTarget = {
            instanceId: bot.executionInstanceId ?? this.conversationRuntime.botRuntime.instanceId,
            agent: bot.agent,
            ...(bot.model !== undefined ? { model: bot.model } : {}),
            ...(bot.effort !== undefined ? { effort: bot.effort } : {}),
          };
        }
      } catch (error) {
        if (!(error instanceof ConversationError) || error.code !== "conversation_not_direct") throw error;
      }
    }
    return toTopicSummary(topic, {
      defaultDirect,
      ...(effectiveTarget ? { effectiveTarget } : {}),
      ...(this.conversationRuntime?.store.getPendingTopicSwitch(topic.id)
        ? { pendingSwitch: this.conversationRuntime.store.getPendingTopicSwitch(topic.id) }
        : {}),
      ...(latestSwitch ? { latestSwitch } : {}),
    });
  }

  private requireConversations(): ConversationRuntime {
    if (!this.conversationRuntime) {
      throw new ConversationError(
        "conversations_unavailable",
        "Conversation runtime is not wired in this process",
      );
    }
    this.conversationRuntime.assertOpen();
    return this.conversationRuntime;
  }

  private runConversationMutation<T>(fn: (runtime: ConversationRuntime) => Promise<T>): Promise<T> {
    const runtime = this.requireConversations();
    return runtime.withOperation(() => fn(runtime));
  }

  /** Private peer scopes never project into public Direct history or Relay snapshots. */
  isPrivateConversationTopic(topicId: string): boolean {
    return this.conversationRuntime?.runs.isPeerTopic(topicId) ?? false;
  }

  #publishConversationProduct(event: ConversationProductEvent): void {
    const topicId = "topic" in event ? event.topic.id : "message" in event ? event.message.topicId : "run" in event ? event.run.topicId : undefined;
    if (topicId && this.isPrivateConversationTopic(topicId)) return;
    switch (event.type) {
      case "bots-changed":
        this.deps.events.emit({ type: "bots-changed" });
        return;
      case "conversations-changed":
        this.deps.events.emit({ type: "conversations-changed" });
        return;
      case "conversation-topic-changed":
        this.deps.events.emit({ type: "conversation-topic-changed", topic: this.topicSummary(event.topic) });
        return;
      case "conversation-message":
        this.deps.events.emit({ type: "conversation-message", message: toConversationMessage(event.message) });
        return;
      case "conversation-run-changed":
        this.deps.events.emit({ type: "conversation-run-changed", run: toConversationRun(event.run) });
        return;
      case "member-turn-started":
        this.deps.events.emit({
          type: "member-turn-started",
          run: toConversationRun(event.run),
          memberTurn: toMemberTurnSummary(event.memberTurn),
        });
        return;
      case "member-turn-finished":
        this.deps.events.emit({
          type: "member-turn-finished",
          run: toConversationRun(event.run),
          memberTurn: toMemberTurnSummary(event.memberTurn),
        });
        return;
    }
  }

  private capabilityService?: AgentCapabilityService;

  private capabilities(): AgentCapabilityService {
    if (this.capabilityService) return this.capabilityService;
    const probe = this.deps.transport.probeAgentCapabilities?.bind(this.deps.transport);
    const loadAgentRegistry = this.deps.agents.loadAgentRegistry?.bind(this.deps.agents);
    this.capabilityService = new AgentCapabilityService({
      now: () => new Date().toISOString(),
      resolve: (agent, workspace) => this.deps.agents.resolveCapabilityContext?.(agent, workspace)
        ?? { error: "agent capability context is not configured" },
      getBot: (id) => {
        try {
          const bot = this.requireConversations().bots.getBot(id);
          return { agent: bot.agent, workspace: bot.workspace, model: bot.model, effort: bot.effort };
        } catch {
          return undefined;
        }
      },
      listTargets: (agent, workspace) => this.deps.sessions.listCapabilityTargets?.(agent, workspace) ?? [],
      readAdvertisement: (session) => readCapabilityAdvertisement(this.deps.transport, session),
      ...(probe ? { probe } : {}),
      ...(loadAgentRegistry ? { loadAgentRegistry } : {}),
    }, this.deps.capabilityCache);
    return this.capabilityService;
  }

  /** Discovery shares the Bot materialization gate and never submits a prompt/Run. */
  async getConversationCompletions(
    input: import("@ganglion/xacpx-relay-protocol").ConversationCompletionsRequest,
  ): Promise<ConversationCompletions> {
    const runtime = this.requireConversations();
    const conversation = runtime.runs
      .listConversations()
      .find((c) => c.id === input.conversationId);
    const topic = runtime.runs
      .listTopics(input.conversationId)
      .find((t) => t.id === input.topicId);
    if (
      !conversation ||
      conversation.kind !== "bot" ||
      conversation.lifecycle === "deleting" ||
      !topic ||
      topic.status !== "active"
    )
      throw new ConversationError(
        "topic_not_found",
        "active public Direct Topic required",
      );
    const bot = runtime.bots.getBot(conversation.botIds[0]!);
    runtime.bots.assertAcceptsWork(bot.id);
    const identity = {
      conversationId: input.conversationId,
      topicId: input.topicId,
      botId: bot.id,
    };
    markCommandRevision(
      identity,
      String(bot.profileRevision) + ":" + (topic.contextGeneration ?? 1),
    );
    const adapterContext = this.deps.agents.resolveCapabilityContext?.(
      bot.agent,
      bot.workspace,
    );
    const adapterContextRevision = JSON.stringify(adapterContext);
    const preparationRevision = createHash("sha256")
      .update(
        JSON.stringify([
          bot.profileRevision,
          topic.contextGeneration ?? 1,
          bot.agent,
          bot.workspace,
          bot.model,
          bot.effort,
          adapterContext,
        ]),
      )
      .digest("hex");
    markCommandAdapterRevision(identity, preparationRevision);
    const restricted = runtime.botRuntime.isRestrictedDirectSession(identity);
    const query = (input.query ?? "").toLowerCase();
    const cursor = input.cursor ?? 0;
    const endpoints = bot.enabled
      ? runtime.directMessaging.registry
          .list(bot.id)
          .filter((e) =>
            [e.displayName, e.agent, e.workspace].some((v) =>
              v?.toLowerCase().includes(query),
            ),
          )
      : [];
    const mentions: ConversationCompletions["mentions"] =
      bot.enabled && !restricted
        ? {
            status: "ready",
            items: endpoints
              .slice(cursor, cursor + 64)
              .map((e) => (e.kind === "session" && e.sessionAlias
                ? {
                  handle: e.handle,
                  displayName: e.displayName ?? e.agent,
                  agent: e.agent,
                  ...(e.workspace ? { workspace: e.workspace } : {}),
                  targetKind: "session" as const,
                  sessionAlias: toDisplaySessionAlias(e.sessionAlias),
                }
                : {
                  handle: e.handle,
                  displayName: e.displayName ?? e.agent,
                  botId: e.address.endpointId.slice("product-bot-".length),
                  agent: e.agent,
                  ...(e.workspace ? { workspace: e.workspace } : {}),
                  targetKind: "bot" as const,
                })),
            ...(cursor + 64 < endpoints.length
              ? { nextCursor: cursor + 64 }
              : {}),
          }
        : {
            status: "unavailable",
            items: [],
            reason: restricted ? "restricted-runtime" : "bot-disabled",
          };
    const result = (
      commands: ConversationCompletions["commands"],
    ): ConversationCompletions => ({
      version: 1,
      scope: identity,
      revision: createHash("sha256")
        .update(JSON.stringify([preparationRevision, commands, endpoints]))
        .digest("hex"),
      commands,
      mentions,
    });
    if (!bot.enabled || restricted)
      return result({
        status: "unavailable",
        items: [],
        reason: restricted ? "restricted-runtime" : "bot-disabled",
      });
    const listed = runtime.runs.listTopicRuns(
      input.conversationId,
      input.topicId,
    );
    if (listed.activeRun)
      return result(
        hasAdvertisedCommands(identity)
          ? { status: "ready", items: advertisedCommandsFor(identity) }
          : { status: "loading", items: [] },
      );
    if (!this.deps.transport.prepareSessionCommands)
      return result({
        status: "unavailable",
        items: [],
        reason: "adapter-discovery-unsupported",
      });
    const key = JSON.stringify([identity, preparationRevision]);
    const cached = this.completionResults.get(key);
    if (cached)
      return result(
        hasAdvertisedCommands(identity)
          ? { ...cached, items: advertisedCommandsFor(identity) }
          : cached,
      );
    // Mention lookups (query present) are answered from the in-memory endpoint
    // registry. Never make them wait on slash-command discovery, which may cold
    // start the Bot agent session and take up to the session-init timeout.
    if (input.query !== undefined)
      return result(
        hasAdvertisedCommands(identity)
          ? { status: "ready", items: advertisedCommandsFor(identity) }
          : { status: "loading", items: [] },
      );
    let pending = this.completionPreparations.get(key);
    if (!pending) {
      pending = runtime
        .withOperation(() =>
          runtime.botRuntime.prepareDirectSession(identity, async (binding) => {
            const session =
              this.deps.sessions.getResolvedSessionByInternalAlias(
                binding.sessionAlias,
              );
            if (
              !session ||
              this.deps.sessions.getLogicalSessionRecord?.(binding.sessionAlias)
                ?.execution_policy
            )
              return {
                status: "unavailable" as const,
                items: [],
                reason: "restricted-runtime",
              };
            // An invalid private sender identity advertises only Direct tools; it cannot send.
            const token = "direct-execution:discovery";
            const commands = await this.deps.transport.prepareSessionCommands!({
              ...session,
              mcpCoordinatorSession: token,
              mcpSourceHandle: token,
            });
            runtime.assertOpen();
            const current = runtime.bots.getBot(bot.id);
            const currentTopic = runtime.runs
              .listTopics(input.conversationId)
              .find((t) => t.id === input.topicId);
            if (
              !currentTopic ||
              currentTopic.status !== "active" ||
              (currentTopic.contextGeneration ?? 1) !==
                (topic.contextGeneration ?? 1) ||
              current.profileRevision !== bot.profileRevision ||
              !current.enabled ||
              JSON.stringify(this.deps.agents.resolveCapabilityContext?.(current.agent, current.workspace)) !== adapterContextRevision
            )
              return {
                status: "unavailable" as const,
                items: [],
                reason: "scope-changed",
              };
            if (commands === undefined)
              return {
                status: "unavailable" as const,
                items: [],
                reason: "adapter-not-advertised",
              };
            const safe = commands
              .filter(
                (c) =>
                  c &&
                  typeof c.name === "string" &&
                  /^[^\s/\u0000-\u001f\u007f]{1,128}$/.test(c.name),
              )
              .slice(0, 256)
              .map((c) => ({
                name: c.name,
                ...(typeof c.description === "string"
                  ? { description: c.description.slice(0, 2048) }
                  : {}),
                ...(c.kind === "skill" || c.kind === "command"
                  ? { kind: c.kind }
                  : {}),
              }));
            rememberAdvertisedCommands(identity, safe);
            const ready = { status: "ready" as const, items: safe };
            if (this.completionResults.size >= 256)
              this.completionResults.delete(
                this.completionResults.keys().next().value!,
              );
            this.completionResults.set(key, ready);
            return ready;
          }),
        )
        .catch(() => ({
          status: "error" as const,
          items: [],
          reason: "discovery-failed",
        }));
      this.completionPreparations.set(key, pending);
      void pending.finally(() => {
        if (this.completionPreparations.get(key) === pending)
          this.completionPreparations.delete(key);
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return result(
        await Promise.race([
          pending,
          new Promise<ConversationCompletions["commands"]>((resolve) => {
            timer = setTimeout(
              () =>
                resolve({
                  status: "loading",
                  items: [],
                  reason: "discovery-timeout",
                }),
              10_000,
            );
          }),
        ]),
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Startup router availability. The four statuses are not a boolean. */
  getConversationRouterAvailability(): RouterAvailability {
    return this.requireConversations().routerAvailability;
  }

  /**
   * Flip the automatic-collaboration switch. Persistence, re-resolution, the
   * runtime hot-apply, and the change event all live in the wired dep; the
   * returned state is the same four-status shape `.get` returns — never a
   * boolean — so the caller can render the reason when a flip does not reach
   * `ready` (e.g. enabling before `conversations.router.command` is set).
   */
  async setConversationRouterEnabled(enabled: boolean): Promise<RouterAvailability> {
    if (!this.deps.conversationRouter) {
      throw new ConversationError(
        "router_control_unavailable",
        "the automatic collaboration switch is not available in this embedding",
      );
    }
    return await this.deps.conversationRouter.setEnabled(enabled);
  }

  /**
   * Patch the router configuration section, or read it back with an empty
   * patch. An empty patch is a pure read: it composes the runtime availability
   * with the persisted config and never touches the dep's write path, so
   * opening the dialog cannot write, probe, or emit. A non-empty patch is one
   * locked write plus a re-resolve inside the wired dep, and the answer pairs
   * the same four-status availability `.set` returns with the section that is
   * now persisted.
   */
  async updateConversationRouter(patch: ConversationRouterUpdatePayload): Promise<ConversationRouterState> {
    if (!this.deps.conversationRouter) {
      throw new ConversationError(
        "router_control_unavailable",
        "the automatic collaboration switch is not available in this embedding",
      );
    }
    if (Object.keys(patch).length === 0) {
      return {
        availability: this.requireConversations().routerAvailability,
        config: this.deps.conversationRouter.readConfig(),
      };
    }
    return {
      availability: await this.deps.conversationRouter.update(patch),
      config: this.deps.conversationRouter.readConfig(),
    };
  }

  /**
   * The instance's Jev settings with the API key masked. An empty read: the key
   * never leaves the daemon in plaintext.
   */
  async getJevSettings(): Promise<JevSettingsDto> {
    if (!this.deps.jev) {
      throw new ConversationError(
        "jev_control_unavailable",
        "the Jev routing settings are not available in this embedding",
      );
    }
    return await this.deps.jev.get();
  }

  /**
   * Patch the instance's Jev settings. An empty patch is a pure read (the same
   * convention as `updateConversationRouter`); a non-empty patch persists and
   * re-resolves the router availability through the wired dep.
   */
  async updateJevSettings(patch: JevUpdatePayload): Promise<JevSettingsDto> {
    if (!this.deps.jev) {
      throw new ConversationError(
        "jev_control_unavailable",
        "the Jev routing settings are not available in this embedding",
      );
    }
    return await this.deps.jev.update(patch);
  }

  /**
   * Live connection test against Jev. `apiKey` tests a key the caller just
   * typed but has not saved yet; omitted uses the stored key.
   */
  async testJevConnection(payload: JevTestPayload): Promise<JevTestResult> {
    if (!this.deps.jev) {
      throw new ConversationError(
        "jev_control_unavailable",
        "the Jev routing settings are not available in this embedding",
      );
    }
    return await this.deps.jev.test(payload);
  }

  async getTerminalSettings(): Promise<TerminalSettingsDto> {
    if (!this.deps.relayTerminalSettings) {
      throw new ConversationError(
        "terminal_settings_unavailable",
        "the relay terminal settings are not available in this embedding",
      );
    }
    const settings = await this.deps.relayTerminalSettings.get();
    return { enabled: settings.enabled, restartRequired: true };
  }

  async updateTerminalSettings(enabled: boolean): Promise<TerminalSettingsDto> {
    if (!this.deps.relayTerminalSettings) {
      throw new ConversationError(
        "terminal_settings_unavailable",
        "the relay terminal settings are not available in this embedding",
      );
    }
    const settings = await this.deps.relayTerminalSettings.update(enabled);
    return { enabled: settings.enabled, restartRequired: true };
  }

  async getFilesSettings(): Promise<FilesSettingsDto> {
    if (!this.deps.filesSettings) {
      throw new ConversationError(
        "files_settings_unavailable",
        "the file write settings are not available in this embedding",
      );
    }
    const settings = await this.deps.filesSettings.get();
    return { enabled: settings.enabled, restartRequired: false };
  }

  async updateFilesSettings(enabled: boolean): Promise<FilesSettingsDto> {
    if (!this.deps.filesSettings) {
      throw new ConversationError(
        "files_settings_unavailable",
        "the file write settings are not available in this embedding",
      );
    }
    const settings = await this.deps.filesSettings.update(enabled);
    return { enabled: settings.enabled, restartRequired: false };
  }

  /** Adapter model and effort advertisement for a configured agent and workspace. */
  getAgentCapabilities(input: {
    agent: string;
    workspace: string;
    botId?: string;
    probe?: boolean;
    instanceId?: string;
  }): Promise<AgentCapabilityState> {
    const instanceId = this.normalizeInstanceId(input.instanceId);
    if (!instanceId) return this.capabilities().get(input);
    return (async () => {
      const fetchedAt = new Date().toISOString();
      const draft = { fetchedAt, suggestions: [] as string[], selectedModelId: input.botId ? this.requireConversations().bots.getBot(input.botId).model : undefined };
      try {
        await this.assertRemoteAgentTarget(instanceId, input.agent, input.workspace);
        const probe = this.deps.transport.probeAgentCapabilities;
        if (!probe) return errorCapability({ code: "probe-unavailable", message: "Remote model discovery is unavailable" }, "Remote model discovery is unavailable", draft);
        const cwd = this.deps.workspaces.list().find((entry) => entry.name === input.workspace)?.cwd ?? input.workspace;
        const result = await probe.call(this.deps.transport, { agent: input.agent, cwd, executionInstanceId: instanceId });
        if (!result.ok) return errorCapability({ code: result.failure === "unauthenticated" ? "unauthenticated" : "transport", message: result.message }, result.message, draft);
        if (result.models.length === 0) return emptyCapability({ code: "adapter-cannot-enumerate", message: "The selected instance did not advertise any models." }, "The selected instance did not advertise any models.", draft);
        return readyCapability("probe", result.models, {
          ...draft,
          efforts: knownEfforts(result.efforts, result.currentEffort, result.currentModelId),
        });
      } catch (error) {
        return errorCapability({ code: "transport", message: error instanceof Error ? error.message : String(error) }, error instanceof Error ? error.message : String(error), draft);
      }
    })();
  }

  listBots() {
    const bots = this.requireConversations().bots;
    return bots.listBots().map((bot) => toBotSummary(bot, bots.hasRuntime(bot.id)));
  }

  getBot(id: string) {
    const bots = this.requireConversations().bots;
    return toBotDetail(bots.getBot(id), bots.hasRuntime(id));
  }

  /**
   * Feature probe for connectors: `createBot` accepts an omitted `workspace`
   * and allocates a dedicated Bot workspace. Connectors advertise
   * `RELAY_CAPABILITIES.botsDedicatedWorkspaceV1` only when this exists and
   * returns true, so a web client never omits `workspace` against an older
   * core that still requires it.
   */
  supportsBotDedicatedWorkspace(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `updateBot` accepts `dedicatedWorkspace: true`
   * and allocates a fresh dedicated workspace for an existing Bot. Connectors
   * advertise `RELAY_CAPABILITIES.botsDedicatedWorkspaceUpdateV1` only when
   * this exists and returns true, so the edit dialog never offers the option
   * against an older core that would reject the payload.
   */
  supportsBotDedicatedWorkspaceUpdate(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `removeBot` accepts
   * `deleteDedicatedWorkspace` and deletes the Bot's daemon-allocated
   * workspace directory. Connectors advertise
   * `RELAY_CAPABILITIES.botsDedicatedWorkspaceCleanupV1` only when this
   * exists, so a web client never sends the flag to a core that ignores it.
   */
  supportsBotDedicatedWorkspaceCleanup(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `createGroup` accepts `workspaceMode` and a
   * `per-member` Group's Topics take no `ExecutionTarget`. Connectors advertise
   * `RELAY_CAPABILITIES.groupWorkspaceModeV1` only when this exists, so a web
   * client never offers a mode an older core would silently read as `shared`.
   */
  supportsGroupWorkspaceMode(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `createGroup`/`updateGroup` accept
   * `handoffMemory` (`off` | `summary`) and a `summary` Group projects one
   * truncated handoff task-text summary into public memory. Connectors
   * advertise `RELAY_CAPABILITIES.handoffMemorySummaryV1` only when this
   * exists, so the web never offers an opt-in an older core would ignore.
   */
  supportsHandoffMemorySummary(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `createGroup`/`updateGroup` accept
   * `publicMemoryProjection` and every Group summary carries the resolved
   * value. Connectors advertise
   * `RELAY_CAPABILITIES.groupPublicMemorySwitchV1` only when this exists, so
   * the Web never shows a switch an older core would drop.
   */
  supportsGroupPublicMemorySwitch(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `createGroup`/`updateGroup` accept
   * `defaultRouting` and Group summaries carry the resolved value. Connectors
   * advertise `RELAY_CAPABILITIES.groupDefaultRoutingV1` only when this
   * exists, so the Web never shows a setting an older core would drop.
   */
  supportsGroupDefaultRouting(): true {
    return true;
  }

  /**
   * Feature probe for connectors: the explicit Group target accepts
   * `mode:"roundtable"` and history batches accept `roundtableV1`. Connectors
   * advertise `RELAY_CAPABILITIES.roundtableV1` only when this exists, so the
   * web never offers a discussion an older core would reject.
   */
  supportsRoundtableV1(): true {
    return true;
  }

  /**
   * Feature probe for connectors: `control.conversation.timeline` is projected
   * here and the connector's validator accepts its payload. Advertised as
   * `conversations.timeline.v1`; without it the Web keeps the legacy
   * transcript, and `conversation.history` is unchanged either way.
   */
  supportsConversationTimelineV1(): true {
    return true;
  }
  /**
   * Feature probe for connectors: `control.group.topics.fork` snapshots a
   * source Topic into an independent Topic. Connectors advertise
   * `RELAY_CAPABILITIES.groupTopicForkV1` only when this exists, so the Web
   * hides every fork entry against an older core.
   */
  supportsGroupTopicFork(): true {
    return true;
  }
  /**
   * Feature probe for connectors: `control.group.topics.fork` accepts a
   * `{ type: "message", messageId }` source point. An older core still has the
   * fork RPC (so v1 stays on) but no message branch, so the Web hides only the
   * per-row entry until this probe exists.
   */
  supportsGroupTopicForkMessage(): true {
    return true;
  }
  /**
   * Feature probe for connectors: `control.direct.topics.fork` renders a
   * bounded handoff into a new Direct Topic. Connectors advertise
   * `RELAY_CAPABILITIES.directTopicForkV1` only when this exists, so the Web
   * hides the Direct fork entry against an older core.
   */
  supportsDirectTopicFork(): true {
    return true;
  }
  /**
   * Feature probe for connectors: `control.direct.topics.fork` accepts a
   * `{ type: "message", messageId }` source point. An older core still has the
   * Direct fork RPC (so v1 stays on) but no message branch, so the Web hides
   * only the per-row entry until this probe exists.
   */
  supportsDirectTopicForkMessage(): true {
    return true;
  }

  async createBot(input: BotCreateRequestDto) {
    const executionInstanceId = this.normalizeInstanceId(input.executionInstanceId);
    const normalized = { ...input, ...(executionInstanceId ? { executionInstanceId } : { executionInstanceId: undefined }) };
    if (executionInstanceId) {
      const workspace = input.workspace ?? this.deps.workspaces.list()[0]?.name ?? "";
      await this.assertRemoteAgentTarget(executionInstanceId, input.agent, workspace, input.model, input.effort);
    }
    return this.runConversationMutation(async (runtime) => {
      const bot = normalized.workspace !== undefined
        ? await runtime.bots.createBot({ ...normalized, workspace: normalized.workspace })
        : await this.createBotWithDefaultWorkspace(runtime, normalized);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return toBotDetail(bot, runtime.bots.hasRuntime(bot.id));
    });
  }

  private createBotWithDefaultWorkspace(runtime: ConversationRuntime, input: BotCreateRequestDto) {
    return this.withAllocatedDedicatedWorkspace(input.name, (workspace, marker) =>
      runtime.bots.createBot({ ...input, workspace }, {
        dedicatedWorkspace: marker,
        claimsDedicatedWorkspace: true,
      }));
  }

  private updateBotWithDefaultWorkspace(
    runtime: ConversationRuntime,
    id: string,
    patch: Omit<BotUpdateRequestDto, "dedicatedWorkspace">,
  ) {
    if (patch.workspace !== undefined) {
      throw new BotError(
        "dedicated_workspace_conflict",
        "a new dedicated workspace cannot be combined with an explicit workspace",
        { field: "workspace" },
      );
    }
    // Replacing the owned directory would orphan the previous registration:
    // nothing else may target or delete it, so the ownership check runs again
    // inside the allocation critical section: a second concurrent request must
    // not allocate past this fast check.
    const existing = this.rejectOwnedDedicatedWorkspace(runtime, id);
    // The directory is named after the Bot's new name when the same request
    // renames it, exactly like a create.
    return this.withAllocatedDedicatedWorkspace(
      patch.name ?? existing.name,
      (workspace, marker) =>
        runtime.bots.updateBot(id, { ...patch, workspace }, {
          dedicatedWorkspace: marker,
          claimsDedicatedWorkspace: true,
        }),
      () => { this.rejectOwnedDedicatedWorkspace(runtime, id); },
    );
  }

  /** Reject handing a Bot a second dedicated workspace: the first directory
   *  would keep its registration with nothing left to target or delete it.
   *  Removing the Bot stays the only way to hand that directory back. */
  private rejectOwnedDedicatedWorkspace(runtime: ConversationRuntime, id: string): BotProfile {
    const existing = runtime.bots.getBot(id);
    if (existing.dedicatedWorkspace !== undefined) {
      throw new BotError(
        "dedicated_workspace_exists",
        `bot "${id}" already owns a dedicated workspace`,
        { field: "workspace" },
      );
    }
    return existing;
  }

  /** Allocate a registry-backed directory under the bots home, then let
   *  `commit` point the Bot at it. The whole sequence runs under the
   *  workspace transaction so a concurrent allocator cannot take the name, and
   *  a failed commit rolls the registration and the empty directory back.
   *  `guard` re-runs the caller's ownership check inside that critical section,
   *  where no sibling allocator can interleave. */
  private async withAllocatedDedicatedWorkspace(
    botName: string,
    commit: (workspace: string, marker: DedicatedWorkspaceMarker) => Promise<BotProfile>,
    guard?: () => void,
  ): Promise<BotProfile> {
    // Reject before touching the filesystem or the workspace registry.
    const base = sanitizeWorkspaceName(botName);
    if (base === null) {
      throw new BotError(
        "workspace_name_underivable",
        "Name needs a letter or number, or pick a workspace.",
        { field: "workspace" },
      );
    }
    const allocate = async (workspaces: Pick<ControlServiceDeps["workspaces"], "list" | "create" | "remove">) => {
      guard?.();
      const root = this.botsHome();
      await mkdir(root, { recursive: true, mode: 0o700 });
      const taken: Record<string, true> = Object.create(null);
      for (const name of [".", "..", "__proto__", "constructor", "prototype"]) taken[name] = true;
      for (const workspace of workspaces.list()) taken[workspace.name] = true;
      for (const name of await readdir(root)) taken[name] = true;
      let name: string;
      let dir: string;
      // Exclusive mkdir also reserves the name against external directory creators.
      for (;;) {
        name = allocateWorkspaceName(base, taken);
        dir = join(root, name);
        try {
          await mkdir(dir, { mode: 0o700 });
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          taken[name] = true;
        }
      }
      let registered = false;
      try {
        await workspaces.create(name, dir, `Bot default workspace for ${botName.trim()}`, { dedicated: true });
        registered = true;
        return await commit(name, {
          name,
          cwd: dir,
          createdAt: new Date(this.deps.now?.() ?? Date.now()).toISOString(),
        });
      } catch (error) {
        if (registered) {
          // A same-name entry that is not ours (replaced from under us, or
          // never ours) stays: removing by name would delete someone else's
          // registration. The orphaned directory we created is still removed.
          const current = workspaces.list().find((workspace) => workspace.name === name);
          const ours = current !== undefined && sameWorkspacePath(current.cwd, dir);
          if (ours) {
            try {
              await workspaces.remove(name, dir);
            } catch (cleanupError) {
              if (isWorkspaceRemovalRefused(cleanupError)) {
                // `in_use`: a session or worker binding landed on the new
                // workspace between creation and rollback. `cwd_mismatch`: an
                // out-of-band config edit replaced the entry, so we cannot
                // prove the directory is still ours. Keep both and surface the
                // original Bot failure unwrapped.
                throw error;
              }
              const errors: unknown[] = [error, cleanupError];
              try { await rmdir(dir); } catch (rmdirError) { errors.push(rmdirError); }
              throw new AggregateError(errors, "bot-workspace-rollback-failed", { cause: error });
            }
          }
        }
        // Best-effort cleanup outside the registry transaction: production
        // runs the C-held transaction above, while tests/embeddings may use
        // `botWorkspaceMutex`. rmdir does not recurse, so only the empty
        // directory this attempt created can be removed.
        const errors: unknown[] = [error];
        try { await rmdir(dir); } catch (cleanupError) { errors.push(cleanupError); }
        if (errors.length > 1) throw new AggregateError(errors, "bot-workspace-rollback-failed", { cause: error });
        throw error;
      }
    };
    return this.deps.workspaces.transaction
      ? this.deps.workspaces.transaction(allocate)
      : this.botWorkspaceMutex.run(() => allocate(this.deps.workspaces));
  }

  private botsHome(): string {
    return this.deps.botsHomeRoot ?? resolveBotsHome();
  }

  private dedicatedWorkspaceClaim(
    runtime: ConversationRuntime,
    botId: string,
  ): { marker: DedicatedWorkspaceMarker; workspace: string } | undefined {
    let bot: BotProfile;
    try {
      bot = runtime.bots.getBot(botId);
    } catch {
      return undefined;
    }
    return bot.dedicatedWorkspace === undefined
      ? undefined
      : { marker: bot.dedicatedWorkspace, workspace: bot.workspace };
  }

  private dedicatedWorkspaceReferences(
    runtime: ConversationRuntime,
    botId: string,
    name: string,
  ): DedicatedWorkspaceReferences {
    return runtime.bots.dedicatedWorkspaceReferences(name, botId, runtime.store.worktrees.list());
  }

  private async dedicatedWorkspacePreview(
    runtime: ConversationRuntime,
    botId: string,
  ): Promise<BotRemovalPreviewDto["dedicatedWorkspace"]> {
    const claim = this.dedicatedWorkspaceClaim(runtime, botId);
    if (claim === undefined) {
      return undefined;
    }
    const plan = await evaluateDedicatedWorkspaceCleanup({
      marker: claim.marker,
      workspace: claim.workspace,
      workspaces: this.deps.workspaces.list(),
      botsHomeRoot: this.botsHome(),
      references: this.dedicatedWorkspaceReferences(runtime, botId, claim.marker.name),
    });
    if (plan === null) {
      return undefined;
    }
    return { name: plan.marker.name, path: plan.path, inUse: plan.blocker !== null };
  }

  private async recordDedicatedWorkspaceCleanup(
    runtime: ConversationRuntime,
    botId: string,
    claim: { marker: DedicatedWorkspaceMarker; workspace: string },
    operation: LifecycleOperation,
  ): Promise<LifecycleOperation> {
    const cleanup = await cleanupDedicatedWorkspace({
      marker: claim.marker,
      workspace: claim.workspace,
      deps: {
        workspaces: this.deps.workspaces,
        botsHomeRoot: this.botsHome(),
        references: () => this.dedicatedWorkspaceReferences(runtime, botId, claim.marker.name),
      },
    });
    if (cleanup === null) {
      return operation;
    }
    if (cleanup.outcome !== "deleted") {
      await this.deps.logger?.error(
        "bot.remove.workspace_cleanup_failed",
        "Bot removed, but its dedicated workspace could not be deleted",
        { botId, name: claim.marker.name, path: cleanup.path, error: cleanup.code },
      );
    }
    const recorded = transitionLifecycleOperation(operation, {
      type: "workspaceCleanup",
      cleanup,
      at: new Date(this.deps.now?.() ?? Date.now()).toISOString(),
    });
    runtime.store.saveLifecycleOperation(recorded);
    return recorded;
  }

  async updateBot(id: string, patch: BotUpdateRequestDto) {
    const executionInstanceId = patch.executionInstanceId === null
      ? null
      : this.normalizeInstanceId(patch.executionInstanceId);
    const normalized = { ...patch, ...(patch.executionInstanceId !== undefined ? { executionInstanceId } : {}) };
    return this.runConversationMutation(async (runtime) => {
      const existing = runtime.bots.getBot(id);
      const targetInstanceId = normalized.executionInstanceId === null
        ? undefined
        : normalized.executionInstanceId ?? existing.executionInstanceId;
      if (targetInstanceId) {
        await this.assertRemoteAgentTarget(
          targetInstanceId,
          normalized.agent ?? existing.agent,
          normalized.workspace ?? existing.workspace,
          normalized.model ?? undefined,
          normalized.effort ?? undefined,
        );
      }
      const { dedicatedWorkspace, ...profile } = normalized;
      const bot = dedicatedWorkspace === true
        ? await this.updateBotWithDefaultWorkspace(runtime, id, profile)
        : await runtime.bots.updateBot(id, profile);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return toBotDetail(bot, runtime.bots.hasRuntime(bot.id));
    });
  }

  async deleteBot(id: string): Promise<{ ok: true }> {
    return this.runConversationMutation(async (runtime) => {
      await runtime.bots.deleteBot(id);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return { ok: true };
    });
  }

  async previewBotRemoval(id: string): Promise<BotRemovalPreviewDto> {
    const runtime = this.requireConversations();
    const impact = await runtime.removals.preview(id);
    const dedicatedWorkspace = await this.dedicatedWorkspacePreview(runtime, id);
    return dedicatedWorkspace ? { ...impact, dedicatedWorkspace } : impact;
  }

  async removeBot(input: RemoveBotRequestDto): Promise<{ operation: LifecycleOperationDto }> {
    return this.runConversationMutation(async (runtime) => {
      const removed = await runtime.removals.remove({
        botId: input.botId,
        requestId: input.requestId,
        previewRevision: input.previewRevision,
        clearDirectHistory: input.clearDirectHistory === true,
        releaseDirectBindings: input.releaseDirectBindings === true,
        deleteDedicatedWorkspace: input.deleteDedicatedWorkspace === true,
      });
      // The tombstone is the claim the Bot owned when it retired, so an
      // allocator that committed a marker after the pre-read but before the
      // barrier still gets its cleanup. The flag comes from the OPERATION:
      // remove() freezes it for a retried requestId, so the request arriving
      // now may disagree with the decision this operation already recorded. A
      // cached operation from an earlier attempt already carries its own
      // cleanup record and must not have it overwritten by a re-evaluation of
      // a directory that is long gone.
      const tombstone = runtime.bots.removal(input.botId)?.tombstone;
      const claim = removed.params?.deleteDedicatedWorkspace === true
        && tombstone?.dedicatedWorkspace !== undefined
        && removed.workspaceCleanup === undefined
        ? { marker: tombstone.dedicatedWorkspace, workspace: tombstone.workspace }
        : undefined;
      const operation = claim === undefined
        ? removed
        : await this.recordDedicatedWorkspaceCleanup(runtime, input.botId, claim, removed);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return { operation: toLifecycleOperationDto(operation) };
    });
  }

  getLifecycleOperation(id: string): LifecycleOperationDto {
    return toLifecycleOperationDto(this.requireConversations().removals.getOperation(id));
  }

  private groupSummary(
    runtime: ConversationRuntime,
    group: ConversationRecord,
    defaultTopicId?: string,
  ): GroupSummaryDto {
    return toGroupSummary(group, defaultTopicId, resolveGroupDefaultRouting(group, {
      routerAvailable: runtime.routerAvailability.status === "ready",
      hasAutomaticRuns: runtime.store.conversationHasAutomaticRuns(group.id),
    }));
  }

  async createGroup(input: { title: string; description?: string; botIds: string[]; leadBotId?: string; workspaceMode?: GroupWorkspaceMode; handoffMemory?: GroupHandoffMemory; publicMemoryProjection?: GroupPublicMemoryProjection; defaultRouting?: GroupDefaultRouting }) {
    return this.runConversationMutation(async (runtime) => {
      const group = await runtime.bots.createGroup(input);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return this.groupSummary(runtime, group);
    });
  }

  async updateGroup(
    id: string,
    patch: { title?: string; description?: string | null; botIds?: string[]; leadBotId?: string | null; handoffMemory?: GroupHandoffMemory; publicMemoryProjection?: GroupPublicMemoryProjection; defaultRouting?: GroupDefaultRouting },
  ): Promise<GroupSummaryDto> {
    return this.runConversationMutation(async (runtime) => {
      const group = await runtime.bots.updateGroup(id, patch);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return this.groupSummary(runtime, group);
    });
  }

  async deleteGroup(id: string): Promise<{ ok: true; operationId: string }> {
    return this.runConversationMutation(async (runtime) => {
      await runtime.runs.teardownGroupConversation(id);
      this.deps.events.emit({ type: "bots-changed" });
      this.deps.events.emit({ type: "conversations-changed" });
      return { ok: true, operationId: lifecycleOperationId("group-teardown", id) };
    });
  }

  getGroup(id: string): GroupDetailDto {
    const runtime = this.requireConversations();
    const group = runtime.bots.getGroup(id);
    const topics = runtime.runs.listTopics(id).map((topic) => this.topicSummary(topic));
    return { ...this.groupSummary(runtime, group), topics };
  }

  listGroups(): GroupSummaryDto[] {
    const runtime = this.requireConversations();
    return runtime.runs.listGroups().map((group) => this.groupSummary(runtime, group));
  }
  async createGroupTopic(
    conversationId: string,
    title: string,
    target?: ExecutionTargetDto,
    options?: TopicSchedulingOptions,
  ) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.createGroupTopic(conversationId, title, target, options);
      return this.topicSummary(topic);
    });
  }

  async forkGroupTopic(input: {
    conversationId: string;
    sourceTopicId: string;
    targetTopicId: string;
    requestId: string;
    sourcePoint?: ThreadForkSourcePointDto;
    title?: string;
  }) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.forkGroupTopic(input);
      return this.topicSummary(topic);
    });
  }
  /**
   * Fork a Direct Bot Topic with a bounded one-time prompt handoff. Separate
   * from `forkGroupTopic` because the two have different wire caps and a
   * connector may advertise one without the other.
   */
  async forkDirectTopic(input: {
    conversationId: string;
    sourceTopicId: string;
    targetTopicId: string;
    requestId: string;
    sourcePoint?: ThreadForkSourcePointDto;
    title?: string;
  }) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.forkDirectTopic(input);
      return this.topicSummary(topic);
    });
  }
  async setGroupTopicIsolation(
    conversationId: string,
    topicId: string,
    isolation: ExecutionTargetDto["isolation"],
  ) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.setGroupTopicIsolation(conversationId, topicId, isolation);
      return this.topicSummary(topic);
    });
  }

  async archiveGroupTopic(conversationId: string, topicId: string) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.archiveGroupTopic(conversationId, topicId);
      return this.topicSummary(topic);
    });
  }

  async teardownGroupTopic(conversationId: string, topicId: string): Promise<{ ok: true }> {
    return this.runConversationMutation(async (runtime) => {
      await runtime.runs.teardownTopic(conversationId, topicId, { releaseBindings: true });
      return { ok: true };
    });
  }

  async updateTopic(conversationId: string, topicId: string, title: string) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.updateTopic(conversationId, topicId, title);
      return this.topicSummary(topic);
    });
  }

  async archiveTopic(conversationId: string, topicId: string) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.archiveTopic(conversationId, topicId);
      return this.topicSummary(topic);
    });
  }

  async restoreTopic(conversationId: string, topicId: string) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.restoreTopic(conversationId, topicId);
      return this.topicSummary(topic);
    });
  }

  async teardownTopic(
    conversationId: string,
    topicId: string,
    input: { requestId: string; releaseBindings?: boolean },
  ): Promise<{ ok: true; requestId: string }> {
    return this.runConversationMutation(async (runtime) => {
      await runtime.runs.teardownTopic(conversationId, topicId, input);
      return {
        ok: true as const,
        requestId: input.requestId,
        operationId: lifecycleOperationId("topic-teardown", input.requestId),
      };
    });
  }

  async clearTopic(
    conversationId: string,
    topicId: string,
    input: { requestId: string; confirm: true; releaseBindings?: boolean },
  ) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.clearDefaultTopic(conversationId, topicId, input);
      return {
        ok: true as const,
        requestId: input.requestId,
        operationId: lifecycleOperationId("topic-clear", input.requestId),
        contextGeneration: topic.contextGeneration ?? 1,
        topic: this.topicSummary(topic),
      };
    });
  }

  previewTopic(conversationId: string, topicId: string) {
    const runtime = this.requireConversations();
    const topic = runtime.runs.listTopics(conversationId).find((item) => item.id === topicId);
    if (!topic) {
      throw new ConversationError("topic_not_found", `topic "${topicId}" does not belong to this conversation`);
    }
    const impact = runtime.runs.previewTopic(conversationId, topicId);
    const summary = this.topicSummary(topic);
    const deleting = topic.status === "deleting";
    return {
      topic: summary,
      bindings: impact.bindingChatKeys.map((chatKey) => ({ chatKey })),
      unsettledRunIds: impact.unsettledRunIds,
      indeterminateRunIds: impact.indeterminateRunIds,
      abandonableRunIds: impact.abandonableRunIds,
      worktreeRunIds: impact.worktreeRunIds,
      actions: {
        rename: !deleting,
        archive: topic.status === "active" && impact.unsettledRunIds.length === 0,
        restore: topic.status === "archived" && impact.indeterminateRunIds.length === 0,
        teardown: summary.defaultDirect !== true && !deleting,
        clear: summary.defaultDirect === true && !deleting,
      },
    };
  }

  listConversations(filter?: { botId?: string }) {
    const runtime = this.requireConversations();
    return runtime.runs.listConversations(filter).map((conversation) =>
      toConversationSummary(conversation, runtime.runs.defaultTopicId(conversation.id)),
    );
  }

  getConversation(conversationId: string) {
    const runtime = this.requireConversations();
    const conversation = runtime.runs.getConversation(conversationId);
    const topics = runtime.runs.listTopics(conversationId).map((topic) => this.topicSummary(topic));
    return {
      ...toConversationSummary(conversation, runtime.runs.defaultTopicId(conversation.id)),
      ...(conversation.description ? { description: conversation.description } : {}),
      topics,
    };
  }

  listTopics(conversationId: string) {
    return this.requireConversations().runs.listTopics(conversationId).map((topic) => this.topicSummary(topic));
  }

  async setTopicSwitchIntent(conversationId: string, topicId: string | undefined, target: SwitchTarget, reason?: string) {
    return this.runConversationMutation((runtime) => runtime.runs.setTopicSwitchIntent(conversationId, topicId, target, reason));
  }

  async cancelTopicSwitchIntent(conversationId: string, topicId: string | undefined, expectedRevision?: number) {
    return this.runConversationMutation((runtime) => runtime.runs.cancelTopicSwitchIntent(conversationId, topicId, expectedRevision));
  }

  async createTopic(conversationId: string, title: string, options?: TopicSchedulingOptions) {
    return this.runConversationMutation(async (runtime) => {
      const topic = await runtime.runs.createTopic(conversationId, title, options);
      return this.topicSummary(topic);
    });
  }

  async promptConversation(input: ConversationPromptRequestDto) {
    return this.#promptConversation(sanitizePublicConversationPrompt(input));
  }

  async promptConversationWithPolicy(input: ConversationPolicyPromptRequestDto): Promise<ConversationPromptResponseDto> {
    const { parseMemberPolicies } = await import("../conversations/conversation-effect-request");
    return this.#promptConversation({ ...sanitizePublicConversationPrompt(input), memberPolicies: parseMemberPolicies(input.memberPolicies) });
  }

  listConversationBindings() {
    return this.requireConversations().bindings.list();
  }

  bindConversation(input: import("../conversations/conversation-bindings").ConversationBinding) {
    return this.runConversationMutation((runtime) => runtime.bindings.bind(input));
  }

  unbindConversation(chatKey: string) {
    return this.runConversationMutation((runtime) => runtime.bindings.unbind(chatKey));
  }

  #promptConversation(
    input: ConversationPromptRequestDto | ConversationPolicyPromptRequestDto,
    ingress?: HumanIngressContext,
  ): Promise<ConversationPromptResponseDto> {
    return this.runConversationMutation(async (runtime) => {
      const parsedIngress = parseHumanIngress(ingress);
      const accepted = await runtime.runs.acceptConversationPrompt({
        ...("memberPolicies" in input ? { memberPolicies: input.memberPolicies } : {}),
        conversationId: input.conversationId,
        topicId: input.topicId,
        requestId: input.requestId,
        text: input.text,
        ...(input.media !== undefined ? { media: input.media } : {}),
        ...(input.agentMentions !== undefined ? { agentMentions: input.agentMentions } : {}),
        ...(input.target ? { target: input.target } : {}),
        ...(parsedIngress ? { humanIngress: parsedIngress } : {}),
      });
      // Topic-wide authoritative owner as of accept: executing, else oldest
      // queued (same selector as listTopicRuns). Read after the accept
      // transaction so it reflects this accept plus every durable accept
      // before it; it is ordered after the accept but not locked against a
      // concurrent accept on another path.
      const listed = runtime.runs.listTopicRuns(input.conversationId, input.topicId);
      return {
        reused: accepted.reused,
        conversationId: accepted.run.conversationId,
        topicId: accepted.run.topicId,
        requestId: accepted.run.requestId,
        run: toConversationRun(accepted.run),
        message: toConversationMessage(accepted.message),
        ...(accepted.memberTurn ? { memberTurn: toMemberTurnSummary(accepted.memberTurn) } : {}),
        ...(accepted.run.mode === "automatic" || accepted.memberTurns.length > 1
          ? { memberTurns: accepted.memberTurns.map(toMemberTurnSummary) } : {}),
        ...(listed.activeRunId ? { activeRunId: listed.activeRunId } : {}),
        ...(listed.activeRun ? { activeRun: toConversationRun(listed.activeRun) } : {}),
      };
    });
  }

  conversationHistory(input: ConversationHistoryRequestDto) {
    // direction is initial-page-only (which end the page starts from) and has
    // no defined interaction with seq cursors. Reject the combination here as
    // well as the wire validator so direct facade callers get the same rule.
    if (input.direction !== undefined && (input.afterSeq !== undefined || input.beforeSeq !== undefined)) {
      throw new ConversationError("invalid-history-page", "direction cannot be combined with afterSeq/beforeSeq");
    }
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 50)));
    const page = this.requireConversations().runs.listHistory({
      conversationId: input.conversationId,
      topicId: input.topicId,
      limit,
      ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
      ...(input.beforeSeq !== undefined ? { beforeSeq: input.beforeSeq } : {}),
      ...(input.direction !== undefined ? { direction: input.direction } : {}),
    });
    return {
      conversationId: input.conversationId,
      topicId: input.topicId,
      messages: page.messages.map(toConversationMessage),
      hasMoreBefore: page.hasMoreBefore,
      hasMoreAfter: page.hasMoreAfter,
      ...(page.oldestSeq !== undefined ? { oldestSeq: page.oldestSeq } : {}),
      ...(page.newestSeq !== undefined ? { newestSeq: page.newestSeq } : {}),
    };
  }

  /**
   * The single Conversation read model (design §9.3). `conversation.history`
   * stays untouched for old clients; this endpoint additionally carries the
   * page's Runs and member turns so ownership, activity and round state are
   * decided server-side, and non-terminal Runs survive any page window.
   */
  conversationTimeline(input: ConversationTimelineRequestDto) {
    // Same rule as history: direction is initial-page-only and has no defined
    // interaction with seq cursors.
    if (input.direction !== undefined && (input.afterSeq !== undefined || input.beforeSeq !== undefined)) {
      throw new ConversationError("invalid-history-page", "direction cannot be combined with afterSeq/beforeSeq");
    }
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 50)));
    const timeline = this.requireConversations().runs.listTimeline({
      conversationId: input.conversationId,
      topicId: input.topicId,
      limit,
      ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
      ...(input.beforeSeq !== undefined ? { beforeSeq: input.beforeSeq } : {}),
      ...(input.direction !== undefined ? { direction: input.direction } : {}),
    });
    return toConversationTimelineDto(timeline);
  }

  getRun(runId: string) {
    const runtime = this.requireConversations();
    const result = runtime.runs.getRun(runId);
    if (runtime.runs.isPeerTopic(result.run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
    const worktree = runtime.store.worktrees.get(runId);
    return { ...toRunDetail(result.run, result.memberTurns), ...(worktree ? { worktree: worktreeStatus(worktree) } : {}) };
  }

  getRunDetailsBatch(input: RunsDetailsBatchPayload): RunsDetailsBatchResult {
    const runtime = this.requireConversations();
    this.assertPublicRunHistoryScope(runtime, input.conversationId, input.topicId);
    if (!Array.isArray(input.runIds) || input.runIds.length < 1 || input.runIds.length > 50
      || input.runIds.some(id => typeof id !== "string" || !id.trim())
      || new Set(input.runIds).size !== input.runIds.length) {
      throw new ConversationError("invalid-payload", "runIds must contain 1 to 50 unique Run ids");
    }
    const runs: RunsDetailsBatchResult["runs"] = [];
    const missingRunIds: string[] = [];
    for (const runId of input.runIds) {
      const run = runtime.store.getRun(runId);
      if (!run) {
        missingRunIds.push(runId);
        continue;
      }
      if (run.conversationId !== input.conversationId || run.topicId !== input.topicId
        || runtime.runs.isPeerTopic(run.topicId)) {
        throw new ConversationError("run_not_found", "Run does not belong to this public Topic");
      }
      const { profileSnapshot, ...detail } = this.getRun(runId);
      const projected = {
        ...detail,
        ...(profileSnapshot ? {
          profileSnapshot: {
            revision: profileSnapshot.revision,
            capturedAt: profileSnapshot.capturedAt,
            presentation: profileSnapshot.presentation,
          },
        } : {}),
      };
      // Default is the legacy wire shape: only a caller that opted into
      // `conversations.roundtable.v1` receives the new Run/MemberTurn fields.
      // Old strict history validators therefore keep accepting the response.
      runs.push(input.roundtableV1 === true ? projected : toLegacyRunHistoryDetail(projected));
    }
    const result = missingRunIds.length > 0 ? { runs, missingRunIds } : { runs };
    if (Buffer.byteLength(JSON.stringify(result), "utf8") > 1024 * 1024) {
      throw new ConversationError("invalid-payload", "Run detail response exceeds the 1 MiB bound; request fewer Runs");
    }
    return result;
  }

  private assertPublicRunHistoryScope(runtime: ConversationRuntime, conversationId: string, topicId: string): void {
    // Run history serves every public Conversation (Group and direct Bot); only
    // private peer Topics stay outside. A missing conversation fails inside
    // listTopics with conversation_not_found.
    if (runtime.runs.isPeerTopic(topicId)
      || !runtime.runs.listTopics(conversationId).some(topic => topic.id === topicId)) {
      throw new ConversationError("topic_not_found", "public Topic does not belong to this Conversation");
    }
  }

  getRunTrace(input: RunsTraceGetPayload): RunsTraceGetResult {
    const runtime = this.requireConversations();
    this.assertPublicRunHistoryScope(runtime, input.conversationId, input.topicId);
    if (!Number.isSafeInteger(input.attempt) || input.attempt < 1
      || (input.afterSeq !== undefined && (!Number.isSafeInteger(input.afterSeq) || input.afterSeq < 0))
      || (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 200))) {
      throw new ConversationError("invalid-payload", "invalid trace attempt or page bounds");
    }
    const run = runtime.store.getRun(input.runId);
    if (!run || run.conversationId !== input.conversationId || run.topicId !== input.topicId
      || runtime.runs.isPeerTopic(run.topicId)) {
      throw new ConversationError("run_not_found", "Run does not belong to this public Topic");
    }
    const member = runtime.store.getMemberTurn(input.memberTurnId);
    if (!member || member.runId !== run.id || member.conversationId !== input.conversationId
      || member.topicId !== input.topicId || input.attempt > member.attempt) {
      throw new ConversationError("member_turn_not_found", "member attempt does not belong to this Run");
    }
    const traceQuery = {
      conversationId: input.conversationId,
      topicId: input.topicId,
      runId: run.id,
      memberTurnId: member.id,
      attempt: input.attempt,
    };
    const page = runtime.store.traces.listEvents(traceQuery, {
      ...(input.afterSeq !== undefined ? { afterSeq: input.afterSeq } : {}),
      limit: input.limit ?? 100,
      maxBytes: 512 * 1024,
    });
    const attempts = runtime.store.traces.listAttempts({
      conversationId: input.conversationId,
      topicId: input.topicId,
      runId: run.id,
      memberTurnId: member.id,
    }).map(record => record.identity.attempt).sort((a, b) => a - b).slice(0, 200);
    if (!page) return {
      memberTurnId: member.id,
      attempt: input.attempt,
      recordingState: "unavailable",
      completenessReason: "not-recorded",
      events: [],
      hasMore: false,
      ...(attempts.length > 0 ? { attempts } : {}),
    };
    return {
      memberTurnId: member.id,
      attempt: input.attempt,
      recordingState: page.recordingState,
      ...(page.completenessReason !== undefined ? { completenessReason: page.completenessReason } : {}),
      events: page.events,
      ...(page.events.length > 0 && page.nextSeq >= 1 ? { nextSeq: page.nextSeq } : {}),
      hasMore: page.hasMore,
      ...(page.plan !== undefined ? { plan: page.plan } : {}),
      ...(attempts.length > 0 ? { attempts } : {}),
    };
  }

  async operateConversationWorktree(input: import("../conversations/conversation-worktree-types").WorktreeOperation) {
    return this.mutateWorkspaceGit(() => this.runConversationMutation(async runtime => {
      if (runtime.runs.isPeerTopic(runtime.runs.getRun(input.runId).run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
      return worktreeStatus(await runtime.integrations.operate(input));
    }));
  }

  listTopicRuns(conversationId: string, topicId: string, limit?: number) {
    // Clamp at the service boundary (not only the relay bridge): the public
    // facade is callable by any plugin/channel, and slice(-0) would return the
    // full set instead of an empty page.
    if (this.requireConversations().runs.isPeerTopic(topicId)) throw new ConversationError("topic_not_found", "private peer Topic");
    const clampedLimit = limit === undefined ? undefined : Math.min(200, Math.max(1, Math.floor(limit)));
    const listed = this.requireConversations().runs.listTopicRuns(conversationId, topicId, {
      ...(clampedLimit !== undefined ? { limit: clampedLimit } : {}),
    });
    return {
      runs: listed.runs.map(toConversationRun),
      ...(listed.activeRunId ? { activeRunId: listed.activeRunId } : {}),
      ...(listed.activeRun ? { activeRun: toConversationRun(listed.activeRun) } : {}),
    };
  }

  async cancelRun(runId: string) {
    return this.runConversationMutation(async (runtime) => {
      if (runtime.runs.isPeerTopic(runtime.runs.getRun(runId).run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
      await runtime.runs.cancelRun(runId);
      const result = runtime.runs.getRun(runId);
      return toRunDetail(result.run, result.memberTurns);
    });
  }

  /**
   * Authenticated human abandonment of a sealed `indeterminate` Run: the
   * provider will never prove the outcome, so the operator accepts the loss.
   * The Run stays `indeterminate` (no false `cancelled`); it just stops
   * blocking topic teardown. Idempotent per Run, so a retried request is safe.
   */
  async abandonRun(input: RunAbandonRequestDto) {
    return this.runConversationMutation(async (runtime) => {
      if (runtime.runs.isPeerTopic(runtime.runs.getRun(input.runId).run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
      const run = await runtime.runs.abandonUnknownRun(input.runId);
      const detail = runtime.runs.getRun(run.id);
      return toRunDetail(detail.run, detail.memberTurns);
    });
  }

  /**
   * Authenticated human Pause (design §12.4). Idempotent per `requestId` and
   * CAS'd on the Run's `controlRevision`; a running Run drains before it is
   * reported `paused`. Old cores never reach this method — the connector's
   * capability gate keeps the action off and an older daemon answers the RPC
   * with `unsupported-rpc`.
   */
  async pauseRun(input: RunControlRequestDto) {
    return this.runConversationMutation(async (runtime) => {
      if (runtime.runs.isPeerTopic(runtime.runs.getRun(input.runId).run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
      const result = runtime.runs.pauseRun({
        runId: input.runId,
        requestId: input.requestId,
        controlRevision: input.controlRevision,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      });
      return this.toRunControlResult(runtime, result);
    });
  }

  async resumeRun(input: RunControlRequestDto) {
    return this.runConversationMutation(async (runtime) => {
      if (runtime.runs.isPeerTopic(runtime.runs.getRun(input.runId).run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
      const result = runtime.runs.resumeRun({
        runId: input.runId,
        requestId: input.requestId,
        controlRevision: input.controlRevision,
      });
      return this.toRunControlResult(runtime, result);
    });
  }

  private toRunControlResult(runtime: ConversationRuntime, result: { run: ConversationRun; changed: boolean }) {
    const detail = runtime.runs.getRun(result.run.id);
    return { changed: result.changed, run: toRunDetail(detail.run, detail.memberTurns) };
  }

  async cancelMemberTurn(runId: string, memberTurnId: string) {
    return this.runConversationMutation(async (runtime) => {
      if (runtime.runs.isPeerTopic(runtime.runs.getRun(runId).run.topicId)) throw new ConversationError("run_not_found", "private peer Run");
      await runtime.runs.cancelMemberTurn(runId, memberTurnId);
      const result = runtime.runs.getRun(runId);
      return toRunDetail(result.run, result.memberTurns);
    });
  }
}

async function readCapabilityAdvertisement(
  transport: Pick<SessionTransport, "getSessionModel" | "getSessionEffort">,
  session: ResolvedSession,
): Promise<CapabilityAdvertisement | undefined> {
  if (!transport.getSessionModel) return undefined;
  try {
    const model = await transport.getSessionModel(session);
    let efforts: string[] = [];
    let currentEffort: string | undefined;
    let effortKnown = false;
    if (transport.getSessionEffort) {
      try {
        const effort = await transport.getSessionEffort(session);
        efforts = effort.available;
        currentEffort = effort.current;
        effortKnown = true;
      } catch {
        effortKnown = false;
      }
    }
    return {
      models: model.available.filter((id) => id.trim().length > 0).map((modelId) => ({ modelId: modelId.trim() })),
      ...(model.current?.trim() ? { currentModelId: model.current.trim() } : {}),
      efforts,
      ...(currentEffort ? { currentEffort } : {}),
      effortKnown,
    };
  } catch {
    return undefined;
  }
}
