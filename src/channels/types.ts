import type { RealtimeEvent, TeamRemoteHost, TeamRemoteTransport } from "@ganglion/xacpx-relay-protocol";
import type {
  ConversationPolicyPromptPayload,
  ConversationPromptPayload,
  ConversationPromptResponseDto,
} from "@ganglion/xacpx-relay-protocol";
import type { Agent as ChatAgent, ChatRequest } from "../channels/chat-agent.js";
import type { AppLogger } from "../logging/app-logger.js";
import type { OutboundQuota } from "./outbound-quota.js";
import type { PerfTracer } from "../perf/perf-tracer.js";
import type { Locale } from "../i18n/index.js";
import type { RemoteAgentHost, RemoteSessionTransport } from "../remote-agent/remote-agent-contract.js";
import type {
  ChannelElicitationDecision,
  ChannelElicitationMode,
  ChannelElicitationRequest,
} from "../interactions/elicitation-types.js";

export interface CommandHint {
  name: string;
  description: string;
}

export type { ChatAgent };

// Temporary type-only compatibility for published channel packages. The
// daemon-owned implementations are intentionally not part of the plugin API.
export type PublicControlHistoryPart =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool"; tool: ToolUseEvent };

export interface PublicControlSessionHistoryMessage {
  role: string;
  text: string;
  parts?: PublicControlHistoryPart[];
}

export type PublicControlEvent =
  | { type: "turn-output"; chatKey: string; sessionAlias: string; chunk: string; conversation?: { topicId: string } }
  | { type: "turn-started"; chatKey: string; sessionAlias: string; prompt?: string; conversation?: { topicId: string } }
  | { type: "queue-updated"; chatKey: string; sessionAlias: string; items: unknown[] }
  | { type: "tool-event"; chatKey: string; sessionAlias: string; event: ToolUseEvent; conversation?: { topicId: string } }
  | { type: "turn-thought"; chatKey: string; sessionAlias: string; chunk: string; conversation?: { topicId: string } }
  | { type: "plan"; chatKey: string; sessionAlias: string; entries: unknown[]; conversation?: { topicId: string } }
  | { type: "turn-usage"; chatKey: string; sessionAlias: string; used: number; size: number }
  | { type: "agent-commands"; chatKey: string; sessionAlias: string; commands: unknown[] }
  | { type: "turn-finished"; chatKey: string; sessionAlias: string; ok: boolean; text?: string; errorMessage?: string }
  | { type: "queue-overflow-tip"; chatKey: string; sessionAlias: string; text: string; confirmed?: boolean }
  | { type: "sessions-changed"; sessionAlias?: string }
  | { type: "workspaces-changed" }
  | { type: "conversation-router-changed" }
  | { type: "scheduled-changed"; chatKey: string }
  | { type: "session-history"; chatKey: string; sessionAlias: string; messages: PublicControlSessionHistoryMessage[]; conversation?: { topicId: string } }
  | { type: "session-agent-switch"; chatKey: string; sessionAlias: string; text: string }
  | { type: "terminal-output"; terminalId: string; seq: number; data: string }
  | { type: "terminal-exit"; terminalId: string; code: number }
  | { type: "orchestration-changed" }
  | { type: "agent-message"; chatKey?: string; sessionAlias: string }
  | { type: "agent-message-completion"; sessionAlias: string; messageId: string; completionStatus: string }
  | { type: "bots-changed" }
  | { type: "conversations-changed" }
  | { type: "conversation-topic-changed" }
  | { type: "conversation-message"; message: unknown }
  | { type: "conversation-run-changed"; run: unknown }
  | { type: "member-turn-started"; run: unknown; memberTurn: unknown }
  | { type: "member-turn-finished"; run: unknown; memberTurn: unknown };

export interface PublicControlService {
  events: {
    subscribe(listener: (event: PublicControlEvent) => void): () => void;
  };
  [key: string]: any;
}
export type SessionService = any;
export type ActiveTurnRegistry = any;
export type OrchestrationTaskRecord = any;

export interface SessionResourceDescriptor {
  logicalSessionId: string;
  channelId: string;
  internalAlias: string;
  displayAlias: string;
  workspace: string;
  cwd: string;
  archived: boolean;
}

export type SessionResourceLifecycleEvent =
  | { type: "archived"; session: SessionResourceDescriptor }
  | { type: "restored"; session: SessionResourceDescriptor }
  | { type: "removed"; session: SessionResourceDescriptor };

export interface SessionResourceCatalog {
  resolve(chatKey: string, alias: string): Promise<SessionResourceDescriptor | null>;
  list(channelId: string): Promise<SessionResourceDescriptor[]>;
  subscribe(listener: (event: SessionResourceLifecycleEvent) => void): () => void;
}

export interface HumanIngressContext {
  chatKey: string;
  senderId: string;
  accountId?: string;
  senderName?: string;
  isOwner?: boolean;
  chatType?: "direct" | "group";
}

export type { OutboundQuota, PendingFinalChunk } from "./outbound-quota.js";
export { QuotaDeferredError, isQuotaDeferredError } from "./outbound-quota.js";
export type {
  ChannelElicitationDecision,
  ChannelElicitationMode,
  ChannelElicitationRequest,
} from "../interactions/elicitation-types.js";
export type {
  ChannelElicitationField,
  ChannelElicitationOption,
  ChannelElicitationValue,
} from "../interactions/elicitation-types.js";
export type PermissionOutcome =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always"
  | "cancel";

export interface ChannelPermissionRequest {
  requestId: string;
  chatKey: string;
  accountId?: string;
  replyContextToken?: string;
  requester: {
    senderId: string;
    senderName?: string;
    isOwner?: boolean;
  };
  toolCallId: string;
  title?: string;
  kind?: string;
  summary?: string;
  /** AUTO-017 §6 (PR-2 fields, forwarded by the broker): Tier-2 ask reason
   *  (<=240 chars, redacted) for the transferred-to-human line. */
  autoReviewReason?: string;
  /** AUTO-017 §6: Tier-2 unavailable escalation marker. */
  autoReviewUnavailable?: boolean;
  /** AUTO-017 §6: unavailable sub-code for per-channel fallback copy. */
  autoReviewUnavailableReason?: "no_available_model" | "quota_exhausted" | "timeout" | "configuration_unavailable";
  availableOutcomes: PermissionOutcome[];
  expiresAt: number;
  signal: AbortSignal;
}

export interface ChannelPermissionDecision {
  outcome: PermissionOutcome;
  /**
   * Platform user id that activated the approval control. REQUIRED: every
   * `requestPermission()` implementation must return an authenticated
   * responder; the broker re-verifies it against the bound initiator (I3).
   * A platform that cannot prove responder identity must not implement
   * `requestPermission()` at all.
   */
  responderId: string;
}

export interface CoordinatorMessageInput {
  coordinatorSession: string;
  chatKey: string;
  accountId?: string;
  replyContextToken?: string;
  text: string;
}

export interface ScheduledSessionDescriptor {
  alias: string;
  agent: string;
  workspace: string;
  transportSession: string;
}

export interface ScheduledChannelMessageInput {
  chatKey: string;
  // Core scheduler task id for channels that need stable scheduled-message correlation.
  taskId?: string;
  sessionAlias: string;
  /**
   * When present, the scheduled prompt runs in a transient session described
   * here (temp mode) instead of the persisted logical session named by
   * `sessionAlias`. `sessionAlias` still records the origin session for display.
   */
  sessionDescriptor?: ScheduledSessionDescriptor;
  accountId?: string;
  replyContextToken?: string;
  // The task's scheduled execution time (ISO). Carried so structured channels
  // (relay) can tag the fired turn with its schedule origin for the web badge.
  executeAt?: string;
  noticeText: string;
  promptText: string;
  // Bounds the non-interactive agent turn so a wedged scheduled prompt cannot
  // hold the scheduler's tick lock forever; the scheduler aborts on timeout.
  abortSignal?: AbortSignal;
}

export interface ConversationIngressPreparation {
  /** Fresh durable Stop only; replay must not abort later channel tasks. */
  stopPendingAcceptance: boolean;
}

export interface ConversationChannelAgent extends ChatAgent {
  /** Commit durable ingress before typing/card setup; chat later awaits the same result. */
  prepareConversation?(request: ChatRequest): Promise<ConversationIngressPreparation | void>;
}

export type RpcGatewayResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: string; code: string };

export interface PluginWebAsset {
  body: Uint8Array;
  contentType: string;
}

export interface RpcSchemaManifest {
  name: string;
  domain: string;
  input: unknown;
  output: unknown;
}

export interface RpcSchemaResponse {
  version: 1;
  rpcs: RpcSchemaManifest[];
  realtimeEvents: Record<string, unknown>;
}

export interface WebShellStatus {
  mode: "builtin" | "custom";
  activeDir: string | null;
  previewDir: string | null;
  webHome: string;
  updatedAt: string | null;
}

export interface RpcGatewayPort {
  dispatch(name: string, input: unknown): Promise<unknown>;
  handle(request: unknown): Promise<RpcGatewayResponse>;
  publish(event: unknown): RealtimeEvent | undefined;
  /** Realtime events are delivered as-is; the transport owns their wire shape. */
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
  resolvePluginWebAsset(pluginId: string, relPath: string): Promise<PluginWebAsset>;
  listRpcSchema(): RpcSchemaResponse;
  resolveWebShellAsset(target: "active" | "preview", relPath: string): Promise<PluginWebAsset>;
  getWebShellStatus(): Promise<WebShellStatus>;
}

export interface ChannelStartInput {
  agent: ChatAgent;
  abortSignal: AbortSignal;
  /** Optional channel-owned outbound budget; core never constructs one. */
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  /** xacpx 内置命令目录，供支持输入框命令提示的频道使用。 */
  commandHints?: CommandHint[];
  /** xacpx 核心版本字符串，供需要它的频道（如命令同步元数据）使用。 */
  coreVersion?: string;
  /**
   * Resolved runtime locale (`en` | `zh`). Channel plugins can use this to select
   * the language of their own per-package string catalogs. Plugins may also read
   * the active locale via `getLocale()` from `xacpx/plugin-api`.
   */
  locale?: Locale;
  /**
   * Public structured control facade retained for published channel packages.
   * Optional: text-only channels ignore it.
   */
  control?: PublicControlService;
  /**
   * Hub-authenticated Direct Conversation accept. Ingress must already be
   * overwritten by the authenticating channel. Public `control.promptConversation`
   * never takes this context; plugins must not mint it.
   */
  trustedConversationPrompt?: (
    input: ConversationPromptPayload,
    ingress: HumanIngressContext,
  ) => Promise<ConversationPromptResponseDto>;
  trustedConversationPolicyPrompt?: (
    input: ConversationPolicyPromptPayload,
    ingress: HumanIngressContext,
  ) => Promise<ConversationPromptResponseDto>;
  /**
   * Generic catalog of logical-session resources retained for structured
   * channel packages. Optional: text-only channels ignore it.
   */
  sessionResources?: SessionResourceCatalog;
  /** B-side remote execution host constructed by the daemon. Optional for old plugins. */
  remoteAgentHost?: RemoteAgentHost;
  /** B-side remote team host (team.remote.v1). Optional for old plugins. */
  teamRemoteHost?: TeamRemoteHost;
  /** Explicit opt-in for the narrow same-account remote team link. Defaults to false. */
  teamRemoteEnabled?: boolean;
  /**
   * Unified kernel RPC surface. Structured channels (local web, relay) expose
   * `POST /api/rpc` and `/ws/rpc` over it; text-only channels ignore it.
   */
  rpcGateway?: RpcGatewayPort;
  /** Current local kernel instance id, so structured channels can align aliases. */
  getInstanceId?: () => string;
  /** Whether the kernel's PTY terminal port is enabled for this instance. */
  terminalEnabled?: boolean;
  /** A-side Relay transport + authenticated instance identity, when connected. */
  /**
   * Awaited by the channel before it answers kernel-bound requests:
   * resolve only once the kernel identity matches the hub-assigned
   * instance id, reject to keep the channel not-ready (the next
   * authenticated socket retry re-runs this handshake).
   */
  remoteAgentTransportReady?: (input: {
    transport: RemoteSessionTransport;
    instanceId?: string;
  }) => void | Promise<void>;
  /** A-side / B-side relay team transport announced once the socket is wired. */
  teamRemoteTransportReady?: (input: {
    transport: TeamRemoteTransport;
    instanceId?: string;
  }) => void | Promise<void>;
}

export interface OrchestrationDeliveryCallbacks {
  markTaskNoticeDelivered: (taskId: string, accountId: string) => Promise<void>;
  markTaskNoticeFailed: (taskId: string, errorMessage: string) => Promise<void>;
}

export interface ConsumerLockMetadata {
  pid: number;
  mode: "foreground" | "daemon";
  startedAt: string;
  configPath: string;
  statePath: string;
  hostname?: string;
  schemaVersion?: 2;
  lockId?: string;
  processCreationDate?: string | null;
  processStartedAtMs?: number;
}

/**
 * Shared conflict shape for runtime and channel compatibility locks. Keeping
 * it in the generic channel contract lets the console report an active owner
 * without importing a channel-specific implementation.
 */
export class ActiveConsumerLockError extends Error {
  constructor(
    message: string,
    readonly lockFilePath: string,
    readonly existing: ConsumerLockMetadata,
  ) {
    super(message);
    this.name = "ActiveConsumerLockError";
  }
}

export interface ConsumerLock {
  acquire(meta: ConsumerLockMetadata): Promise<void>;
  release(): Promise<void>;
}

export interface ConsumerLockOptions {
  lockFilePath?: string;
  onDiagnostic?: (
    event: string,
    context: Record<string, string | number | boolean | undefined>,
  ) => void | Promise<void>;
}

export type ChannelStopReason = "shutdown" | "disabled" | "removed" | "logout";

/**
 * Optional runtime-reported status facts (IM-008 B1 entry point). Channels
 * report only what they have actually observed; absence means "unknown" and
 * must never be inferred from configuration or registration. Implementations
 * must be cheap, synchronous reads of already-tracked state — never a probe,
 * never a network call.
 *
 * Facts are PER-ACCOUNT: `getStatusFact(accountId)` is sampled once per call
 * for the account being asked about (null = the single/default account).
 * A fact observed for account A must never be reported for account B.
 * Implementations that cannot attribute a fact to a specific account
 * return undefined for every account (rows stay unknown) rather than
 * guessing an attribution.
 */
export interface ChannelRuntimeStatusFact {
  connection?: {
    state: "connected" | "reconnecting" | "disconnected" | "conflict";
    errorCode?: string;
    retryAt?: number;
  };
  lastVerification?:
    | { result: "verified"; at: number }
    | { result: "failed"; at: number; errorCode: string };
}

/**
 * Outcome of ONE explicit auth probe against the account's STORED
 * credentials (IM-018 / B2). Implementations authenticate with the
 * credentials already on this instance — a credential value from the
 * caller is never accepted. `cancelled` must record nothing: the stored
 * previous verdict (if any) stays exactly as it was. `failed` carries a
 * desensitized code only; raw provider messages/tokens never cross here.
 */
export type ChannelVerifyOutcome =
  | { status: "verified" }
  | { status: "failed"; errorCode: string }
  | { status: "cancelled" };

export interface MessageChannelRuntime {
  id: string;
  /** Channel-owned outbound budget for chat keys served by this runtime. */
  outboundQuota?(chatKey: string): OutboundQuota | undefined;
  /** Channel-local slash commands that must bypass Conversation routing. */
  isLocalSlashCommand?(text: string): boolean;

  isLoggedIn(): boolean;
  /** Optional observed-status entry point; see {@link ChannelRuntimeStatusFact}. */
  getStatusFact?(accountId: string | null): ChannelRuntimeStatusFact | undefined;
  /**
   * Optional explicit auth probe for ONE configured account (IM-018 / B2).
   * Uses only the account's stored credentials; sends no messages, opens no
   * extra Gateway session, and changes no start/stop state. A probe the
   * provider cannot perform non-destructively is simply not implemented
   * here (the core service reports `unsupported`). `accountId` is null for
   * the single/default account. Honour `signal` abort (cancel: record
   * nothing) and `timeoutMs` (timeout: record failed/timeout).
   */
  verifyAccount?(
    accountId: string | null,
    opts: { signal: AbortSignal; timeoutMs: number },
  ): Promise<ChannelVerifyOutcome>;
  login(): Promise<string>;
  /**
   * Destructive credential removal. Reached only via the explicit
   * `xacpx channel logout <type>` CLI path — never as part of a normal shutdown.
   */
  logout(): void | Promise<void>;

  start(input: ChannelStartInput): Promise<void>;

  /**
   * Non-destructive shutdown: release runtime resources without touching
   * stored credentials. Optional for compatibility with already-published
   * plugin channels; when absent, the registry falls back to `logout()`
   * (which for those plugins is a benign client stop).
   *
   * @param reason - The reason for stopping:
   *   - "shutdown": normal signal/startup-error cleanup
   *   - "disabled": channel disabled via CLI
   *   - "removed": channel removed via CLI
   *   - "logout": explicit logout command
   */
  stop?(reason?: ChannelStopReason): void | Promise<void>;

  createConsumerLock?(options?: ConsumerLockOptions): ConsumerLock;

  configureOrchestration?(callbacks: OrchestrationDeliveryCallbacks): void;

  notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void>;
  notifyTaskProgress(
    task: OrchestrationTaskRecord,
    text: string,
  ): Promise<void>;
  sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void>;
  sendScheduledMessage?(input: ScheduledChannelMessageInput): Promise<void>;
  /**
   * Interactive permission UI (plan channel-permission-interaction).
   * Optional so already-published plugins stay compatible; absent means
   * interactive permission is unavailable and the broker fails closed.
   * Implementations MUST verify the responder equals request.requester.senderId
   * and MUST settle exactly once (first terminal decision wins).
   */
  requestPermission?(request: ChannelPermissionRequest): Promise<ChannelPermissionDecision>;

  /**
   * Interactive ACP form Elicitation UI (roadmap G1/G4/G7).
   * Optional so already-published plugins stay compatible; absent means
   * Elicitation is unavailable for this channel and the broker fails closed.
   *
   * The AUTHORITATIVE contract is `MessageChannelElicitationRuntime` in
   * `src/interactions/elicitation-types.ts`. Do NOT restate the rules here —
   * a second copy of a security contract is a second copy that can drift (it
   * already did once, in review round 15). These are the essentials only:
   *
   *   - render only for `request.requester.senderId`, and return the
   *     platform-authenticated responder id (never a self-reported id);
   *   - display `request.agent.name`; MUST NOT substitute agent-controlled
   *     `message`/`title`/`description` text for identity;
   *   - present `request.message` (ACP SHOULD);
   *   - expose clear, SEPARATE Decline and Cancel controls (ACP MUST);
   *   - let the user review and modify responses before Accept (ACP MUST);
   *   - keep pending form state in server-side memory only, never encode
   *     answer values into control ids/URLs, and never persist answers;
   *   - settle exactly once: the first terminal decision wins. EVERY member of
   *     `ChannelElicitationDecision` is a USER action and REQUIRES an
   *     authenticated `responderId` — there is no responder-free variant.
   *
   *   External cancellation (timeout, turn disposal, agent
   *   `$/cancel_request`, shutdown) is NOT a user decision, so it is not part
   *   of the decision union at all: withdraw/disable your UI IMMEDIATELY and
   *   stop collecting input, then reject/throw the promise (or never settle
   *   it). Core owns that terminal cancellation and settles it as `cancel`
   *   itself. Do not fabricate a `responderId` for it.
   */
  requestElicitation?(
    request: ChannelElicitationRequest,
  ): Promise<ChannelElicitationDecision>;

  /**
   * Elicitation modes this channel can actually render. Only listed modes
   * backed by a real `requestElicitation` implementation are advertised by
   * the core capability probe; absence never implies form support.
   */
  readonly elicitationModes?: readonly ChannelElicitationMode[];

  /**
   * Preferred render format for `/ssn` native session lists. weixin renders
   * markdown tables poorly and declares "cards"; channels that omit this are
   * treated as "table".
   */
  nativeSessionListFormat?: "cards" | "table";

  /** Relay-capable channels: route an Agent Message to a remote messaging node.
   *  Optional — absent channels make the router report ROUTE_UNAVAILABLE. */
  sendAgentMessageRoute?(payload: {
    sourceNodeId: string;
    sourceEndpointId: string;
    targetNodeId: string;
    targetEndpointId: string;
    messageId: string;
    content: string;
    requestedMode: string;
    replyTo?: string;
  }): Promise<{
    messageId: string;
    status: "injected" | "queued" | "failed";
    modeUsed?: "steer" | "queue" | "interrupt" | "prompt";
    targetState?: "idle" | "running";
    errorCode?: string;
    deduplicated?: boolean;
  }>;

  /** Relay-capable channels: route an Agent Message completion back to the source node. */
  sendAgentMessageCompletion?(payload: {
    requestMessageId: string;
    source: { nodeId: string; endpointId: string };
    target: { nodeId: string; endpointId: string };
    status: "completed" | "failed" | "cancelled";
    result?: string;
    error?: string;
    completedAt: number;
  }): Promise<{
    ok: boolean;
    deduplicated?: boolean;
    error?: string;
  }>;

  /** Relay-capable channels: publish this instance's agent endpoint directory to
   *  the hub. The FULL snapshot replaces the previous one (no delta protocol). */
  syncAgentEndpoints?(endpoints: unknown[]): void;
}

// Structured tool-use event. The transport emits one of these per acpx
// `tool_call` / `tool_call_update` session update when the consuming side
// has registered an `onToolEvent` handler. Channels collapse multiple
// events sharing the same toolCallId into a single render step.

export type ToolUseStatus = "running" | "success" | "error";
// Matches the kinds emitted by acpx via streaming-prompt.ts KIND_EMOJI.
// Any kind the transport doesn't recognize maps to "other".
export type ToolUseKind =
  | "read"
  | "search"
  | "execute"
  | "edit"
  | "delete"
  | "move"
  | "fetch"
  | "think"
  | "other";

export interface ToolUseEvent {
  toolCallId: string;
  /** Parent ACP tool call when this tool runs inside a delegated subagent. */
  parentToolCallId?: string;
  /** This tool call represents a delegated subagent task rather than an ordinary tool. */
  isSubagent?: boolean;
  /** Free-form tool name from the agent (e.g. "Read File", "Bash"). This is the
   *  ACP DISPLAY title — a human phrase, not a stable protocol identity, and may
   *  differ from the underlying machine tool name on every driver. Presentation
   *  only; NEVER use for protocol/tool-identity decisions (see machineToolName). */
  toolName: string;
  /** Stable machine tool name extracted from provider metadata (Claude
   *  `_meta.claudeCode.toolName`, Qoder `_meta.qoder.toolName`, Cursor
   *  `rawInput._toolName`). Absent when the driver exposes none (e.g. Codex).
   *  This is the ONLY field protocol-level tool identification (agent_send
   *  correlation) may match on when present. */
  machineToolName?: string;
  /** Coarse classifier produced by the transport from the agent's tool kind; channels use it to pick an icon. */
  kind: ToolUseKind;
  /** Best-effort one-line summary derived from `rawInput`. */
  summary?: string;
  rawInput?: unknown;
  content?: unknown;
  rawOutput?: unknown;
  locations?: unknown;
  status: ToolUseStatus;
  /** Set when status transitions out of "running". */
  durationMs?: number;
  /** First-frame epoch ms for this toolCallId (connector clock), set while the
   *  call is still running so a UI can render a live elapsed timer. */
  startedAt?: number;
}

export type PlanEntryStatus = "pending" | "in_progress" | "completed";

/** One entry of the agent's ACP `plan` (its live todo list). The agent re-sends the
 *  WHOLE list on each update, so consumers REPLACE rather than append. */
export interface PlanEntry {
  content: string;
  status: PlanEntryStatus;
  priority?: "high" | "medium" | "low";
}
