import type { RealtimeEvent } from "@ganglion/xacpx-relay-protocol";
import type { Agent as ChatAgent, ChatRequest } from "../channels/chat-agent.js";
import type { OrchestrationTaskRecord } from "../orchestration/orchestration-types.js";
import type { AppLogger } from "../logging/app-logger.js";
import type { OutboundQuota } from "./outbound-quota.js";
import type { PerfTracer } from "../perf/perf-tracer.js";
import type { SessionService } from "../sessions/session-service.js";
import type { SessionResourceCatalog } from "../sessions/session-resource-catalog.js";
import type { ActiveTurnRegistry } from "../sessions/active-turn-registry.js";
import type { Locale } from "../i18n/index.js";
import type { PublicControlService } from "../control/public-control.js";
import type {
  ConversationPromptRequestDto,
  ConversationPromptResponseDto,
} from "../control/conversation-control-dtos.js";
import type { HumanIngressContext } from "../conversations/conversation-types.js";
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

export interface RpcGatewayPort {
  dispatch(name: string, input: unknown): Promise<unknown>;
  handle(request: unknown): Promise<RpcGatewayResponse>;
  publish(event: unknown): RealtimeEvent | undefined;
  /** Realtime events are delivered as-is; the transport owns their wire shape. */
  subscribe(listener: (event: RealtimeEvent) => void): () => void;
}

export interface ChannelStartInput {
  agent: ChatAgent;
  /**
   * Call after platform admission, before Session alias lookup/active tracking
   * or Session lane selection. A returned Agent owns this inbound turn through
   * an independent Conversation lane; omit Session background/foreground hooks.
   * Undefined preserves normal Session dispatch. Scheduled turns bypass this.
   * Selection includes durable receipt replays, even after unbind.
   * Call prepareConversation with the full admitted request before typing/card
   * setup; do not queue acceptance behind an older Conversation's settlement.
   */
  routeConversation?: (request: ChatRequest) => ConversationChannelAgent | undefined;
  abortSignal: AbortSignal;
  /** Optional channel-owned outbound budget; core never constructs one. */
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  /**
   * Logical session service. Session-aware channels read it for dispatch-time
   * session binding (current alias) and to persist background turn results.
   */
  sessions?: SessionService;
  /** Shared in-flight turn registry for dispatch-time foreground tracking. */
  activeTurns?: ActiveTurnRegistry;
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
   * Public structured control facade (sessions / prompt / scheduler /
   * orchestration / Bot / Conversation). Trusted Conversation execution
   * (`promptImmediate`, hidden-session cancel) is core-private and is not
   * present on this object. Optional: text-only channels ignore it.
   */
  control?: PublicControlService;
  /**
   * Hub-authenticated Direct Conversation accept. Ingress must already be
   * overwritten by the authenticating channel. Public `control.promptConversation`
   * never takes this context; plugins must not mint it.
   */
  trustedConversationPrompt?: (
    input: ConversationPromptRequestDto,
    ingress: HumanIngressContext,
  ) => Promise<ConversationPromptResponseDto>;
  trustedConversationPolicyPrompt?: (
    input: import("../control/conversation-control-dtos").ConversationPolicyPromptRequestDto,
    ingress: HumanIngressContext,
  ) => Promise<ConversationPromptResponseDto>;
  /**
   * Generic catalog of logical-session resources: immutable logical session
   * IDs, internal/display aliases, authoritative workspace cwd, archived flag,
   * and a lifecycle-event subscription. Optional: text-only channels ignore it.
   */
  sessionResources?: SessionResourceCatalog;
  /** B-side remote execution host constructed by the daemon. Optional for old plugins. */
  remoteAgentHost?: RemoteAgentHost;
  /**
   * Unified kernel RPC surface. Structured channels (local web, relay) expose
   * `POST /api/rpc` and `/ws/rpc` over it; text-only channels ignore it.
   */
  rpcGateway?: RpcGatewayPort;
  /** A-side Relay transport + authenticated instance identity, when connected. */
  remoteAgentTransportReady?: (input: {
    transport: RemoteSessionTransport;
    instanceId?: string;
  }) => void;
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

export interface MessageChannelRuntime {
  id: string;
  /** Channel-owned outbound budget for chat keys served by this runtime. */
  outboundQuota?(chatKey: string): OutboundQuota | undefined;
  /** Channel-local slash commands that must bypass Conversation routing. */
  isLocalSlashCommand?(text: string): boolean;

  isLoggedIn(): boolean;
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
