import type { ClaudeSettingsPolicy } from "../../adapters/claude-settings-policy";
import type { ClaudeLocalPluginRef } from "../../acp/native-acp-runtime";
import type { NonInteractivePermissions, PermissionMode } from "../../config/types";
import type { AgentCommand, AgentSessionListResult, PromptMediaInput, SessionEffortState, SessionModelState, ToolEventMode, UsageBreakdown, UsageCost } from "../../transport/types";
import type { PlanEntry, ToolUseEvent } from "../../channels/types.js";

/** Per-thread UI permission gear (five gears). `auto` routes through Tier-1 static auto-review with fail-closed human fallback (PR-1); `acceptEdits` remains the synchronous policy gear. */
export type ThreadPermissionModeId = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions";
export const THREAD_PERMISSION_MODE_IDS: readonly ThreadPermissionModeId[] = ["default", "acceptEdits", "plan", "auto", "bypassPermissions"];

/**
 * The single engine seam between BridgeServer and whatever executes sessions
 * (plan §7). Method shapes mirror the BridgeRuntime surface BridgeServer
 * already invokes, so CliEngine is pure delegation and RuntimeEngine can slot
 * in without touching the daemon-facing bridge contract.
 */
export interface RuntimeEngineContract {
  readonly kind: "cli" | "runtime";
  hasSession(input: EngineSessionInput): Promise<{ exists: boolean }>;
  tailSessionHistory(input: EngineSessionInput & { lines: number }): Promise<{ text: string }>;
  listAgentSessions(input: EngineListInput): Promise<AgentSessionListResult | undefined>;
  ensureSession(input: EngineSessionInput, onProgress?: (progress: EnsureEngineSessionProgress) => void): Promise<Record<string, never>>;
  resumeAgentSession(input: EngineSessionInput & { agentSessionId: string }): Promise<Record<string, never>>;
  /**
   * Returns the settled whole-turn agent text, not an unstreamed tail.
   * Streamed segments may also include text rendering or boundary normalization,
   * while CLI result extraction sanitizes the final text. Consumers must verify
   * an exact stream prefix before appending a missing suffix.
   */
  prompt(
    input: EnginePromptInput,
    onEvent?: (event: EnginePromptStreamEvent) => void,
  ): Promise<{ text: string }>;
  injectMessage(input: EngineInjectInput): Promise<SessionMessageReceiptLike>;
  compact?(input: EngineSessionInput, options?: EngineCompactOptions): Promise<EngineCompactResult>;
  /** Side-effect-free lookup over the engine's existing warm-session catalog. */
  resolveWarmSession?(query: EngineWarmSessionQuery): Promise<{ matches: EngineSessionInput[] }>;
  /** Side-effect-free current-session capability check for compaction. */
  inspectCompact?(input: EngineSessionInput): Promise<EngineCompactInspection>;
  setMode(input: EngineSessionInput & { modeId: string }): Promise<Record<string, never>>;
  setModel(input: EngineSessionInput & { modelId: string }): Promise<Record<string, never>>;
  prepareSessionCommands?(input: EngineSessionInput): Promise<AgentCommand[] | undefined>;
  getSessionModel(input: EngineSessionInput): Promise<SessionModelState>;
  /** Agent-level cold probe. Not bound to a logical session. */
  probeAgentCapabilities(input: import("../../transport/types").AgentCapabilityProbeRequest): Promise<import("../../transport/types").AgentCapabilityProbeResult>;
  setSessionEffort(input: EngineSessionInput & { effort: string }): Promise<Record<string, never>>;
  getSessionEffort(input: EngineSessionInput): Promise<SessionEffortState>;
  cancel(input: EngineSessionInput): Promise<{ cancelled: boolean; message: string }>;
  removeSession(input: EngineSessionInput): Promise<Record<string, never>>;
  deleteSession(input: EngineSessionInput): Promise<Record<string, never>>;
  /**
   * Release one logical alias's engine-side state without touching the shared
   * physical session (see SessionTransport.releaseLogicalSession). Optional:
   * engines without per-logical runtime state omit it and the router treats
   * a missing implementation as a no-op.
   */
  releaseLogicalSession?(input: EngineSessionInput): Promise<Record<string, never>>;
  freeWarmProcess(input: EngineSessionInput): Promise<Record<string, never>>;
  isSessionWarm(input: EngineSessionInput): Promise<{ warm: boolean }>;
  getAgentSessionId(input: EngineSessionInput): Promise<{ agentSessionId: string | undefined }>;
  updatePermissionPolicy(policy: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions;
    permissionPolicy?: string;
  }): Promise<Record<string, never>>;
  /** Transactional prepare: preflight idle workers + hold the admission lock (plan §32). */
  preparePolicyTransition?(): Promise<void>;
  /**
   * Transactional stage: validate, snapshot, mutate globals, fan out — but
   * HOLD the admission lock. The caller settles the downstream commit, then
   * finalizes (success) or rolls back (failure). Never releases the lock.
   */
  stagePolicyTransition?(policy: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions;
    permissionPolicy?: string;
  }): Promise<void>;
  /** Transactional finalize: clear the staged snapshot and release the admission lock. */
  finalizePolicyTransition?(): void;
  /** Transactional commit: snapshot new policy after all engines prepared (plan §32). */
  commitPolicyTransition?(policy: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions;
    permissionPolicy?: string;
  }): Promise<void>;
  /** Transactional rollback: abort the staged snapshot to all-old (or fail-closed latch) and release the lock. */
  rollbackPolicyTransition?(): Promise<void>;
  shutdown(): Promise<Record<string, never>>;
}

/** Session-scoped input shared by every engine method. */
export interface EngineSessionInput {
  agent: string;
  driver?: string;
  settingsPolicy?: ClaudeSettingsPolicy;
  agentCommand?: string;
  acpxAgent?: string;
  rawCommand?: string;
  agentArgv?: string[];
  /** Per-agent environment overlay configured on the agent entry. */
  agentEnv?: Record<string, string>;
  cwd: string;
  name: string;
  sessionKey?: string;
  model?: string;
  effort?: string;
  mcpCoordinatorSession?: string;
  mcpSourceHandle?: string;
  /** Immutable logical-session id from the daemon; preferred affinity key. */
  logicalSessionId?: string;
  /** Optional per-session permission mode override (e.g. thread composer selector). */
  permissionMode?: PermissionMode;
  /** Optional per-session permission policy paired with `permissionMode`. */
  permissionPolicy?: unknown;
  /** Per-thread permission gear; when `"auto"`, `permissionMode` is only the baseline tuple and Tier-1 classification arbitrates. */
  threadPermissionMode?: ThreadPermissionModeId;
  /**
   * PR-2: marks a pooled local ACP auto-review session. Such sessions are
   * read-only reviewers only: forced `plan` gear, deny-all tool surface,
   * no MCP, and never a Tier-2 recursion source.
   */
  autoReviewSession?: boolean;
  /** Daemon-declared persisted engine for this session (plan §48). */
  transportEngine?: "cli" | "runtime";
  /** Non-local execution target; local RuntimeEngine refuses it instead of spawning locally. */
  executionInstanceId?: string;
  /** Bypass engine-side metadata caches and read the transport directly. */
  refresh?: boolean;
  /**
   * Claude local plugins for this session (CP-005 PR-2). Optional and
   * additive: absent/empty keeps the pre-existing request shape. The
   * engine strips this list entirely for read-only/enforced sessions and
   * non-Claude drivers (hard isolation, CP-003 PR-2 组).
   */
  claudePlugins?: readonly ClaudeLocalPluginRef[];
  /** Precomputed plugin-set fingerprint; takes precedence over the path list in the construction identity. */
  claudePluginsFingerprint?: string;
  /** Persistent root for Claude plugin state (`plugins/data`+`plugins/store` soft links). */
  claudePluginStateRoot?: string;
  /**
   * Resolved execution policy (mirrors `ResolvedSession.executionPolicy`).
   * Any non-empty value is a pre-gate: Claude plugins are stripped before
   * the session is even considered (CP-005 R2, P2-4).
   */
  executionPolicy?: string;
}

export interface EngineListInput {
  agent: string;
  driver?: string;
  settingsPolicy?: ClaudeSettingsPolicy;
  agentCommand?: string;
  acpxAgent?: string;
  rawCommand?: string;
  agentArgv?: string[];
  cwd: string;
  cursor?: string;
  filterCwd?: string;
}


export interface EnginePromptInput extends EngineSessionInput {
  text: string;
  replyMode?: "stream" | "final" | "verbose";
  toolEvents?: boolean;
  toolEventMode?: ToolEventMode;
  media?: PromptMediaInput;
  interactionId?: string;
  /** PR-2: daemon thread/turn identity for SQLite intent projection. */
  threadId?: string;
  turnId?: string;
  /** PR-2 requester authority for Tier-2 (owner/guest/unknown). */
  requesterAuthority?: "owner" | "guest" | "unknown";
  requesterSource?: "direct" | "group";
}

export interface EngineCompactUsage {
  used: number;
  size: number;
  cost?: UsageCost;
  breakdown?: UsageBreakdown;
}

export interface EngineCompactResult {
  text: string;
  usage?: EngineCompactUsage;
}

/** Per-operation cancellation for the compact dispatch boundary; no new RPC protocol. */
export interface EngineCompactOptions {
  signal?: AbortSignal;
}

export interface EngineWarmSessionQuery {
  /** Thread/member/epoch session identity prefix shared by existing hook identities. */
  sessionPrefix: string;
  agent: string;
  driver?: string;
  cwd: string;
  model?: string;
  effort?: string;
}

export type EngineCompactUnavailableReason =
  | "remote-unavailable"
  | "runtime-busy"
  | "no-warm-session"
  | "compact-unsupported";

export interface EngineCompactInspection {
  available: boolean;
  reason?: EngineCompactUnavailableReason;
}

export interface EngineInjectInput extends EngineSessionInput {
  text: string;
  mode: "auto" | "steer" | "queue" | "interrupt";
  messageId: string;
}

export type EnsureEngineSessionProgress =
  | "spawn"
  | "initializing"
  | "ready"
  | { kind: "note"; text: string };

export type EnginePromptStreamEvent =
  | { type: "prompt.segment"; text: string }
  | { type: "prompt.tool_event"; event: ToolUseEvent }
  | { type: "prompt.thought"; text: string }
  | { type: "prompt.plan"; entries: PlanEntry[] }
  | { type: "prompt.usage"; used: number; size: number; cost?: UsageCost; breakdown?: UsageBreakdown }
  | { type: "prompt.commands"; commands: AgentCommand[] };

export interface SessionMessageReceiptLike {
  status: "queued";
  modeUsed: "queue";
}
