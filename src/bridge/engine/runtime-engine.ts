import { access, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { coreHomeDir } from "../../runtime/core-home";
import { raceWithTimeout } from "../../util/async.js";
import { normalizePathForComparison, physicalFenceKeyForSession } from "./runtime/physical-session-identity";

import { AcpSessionStore, defaultAcpStateDir, type AcpSessionRecord } from "../../acp/acp-session-store";
import type { AcpClientFactory } from "../../acp/native-acp-runtime";
import { isModelNotAdvertisedError } from "../../transport/model-not-advertised";
import { isEffortNotAdvertisedError } from "../../transport/model-not-advertised";
import { resolveHostPolicyEnv } from "../../transport/host-policy";
import type {
  AgentCommand,
  AgentSessionListResult,
  SessionEffortState,
  SessionModelState,
} from "../../transport/types";
import type { NonInteractivePermissions, PermissionMode } from "../../config/types";
import type { RuntimeEngineContract, EngineInjectInput, EngineListInput, EnginePromptInput, EnginePromptStreamEvent, EngineSessionInput, EngineCompactOptions, EngineCompactResult, EngineCompactUsage, EngineWarmSessionQuery, EngineCompactInspection } from "./runtime-engine-contract";
import type { PlanEntry, ToolUseEvent, ToolUseKind, ToolUseStatus } from "../../channels/types.js";
import { formatToolUseEventForText } from "../../transport/tool-use-text-format.js";
import { summarizeToolInput, summarizeToolOutput } from "../../transport/tool-summary.js";
import { readImageFileBounded } from "../../transport/prompt-media.js";
import { parseSessionEffortRecord } from "../../transport/session-effort.js";
import type { PromptMediaInput } from "../../transport/types.js";
import { mapRuntimeError, type XacpxRuntimeEvent, type XacpxTurnResult, type RuntimeErrorCode } from "./runtime/runtime-contract";
import { RuntimeSession } from "./runtime/runtime-session";
import { RuntimeSessionPool } from "./runtime/runtime-session-pool";
import type { TeamToolsHost } from "./runtime/team-tools";
import { RuntimeSessionCrashError, RuntimeSessionRpcError, RuntimeSessionBootstrapError, RuntimeSessionTeardownPendingError } from "./runtime/runtime-session-errors";
import { RuntimeQueueStore } from "./runtime/runtime-queue";
import type { RuntimeQueueRecord } from "./runtime/runtime-queue";
import { isEligibleForRuntime, parseXacpxPermissionPolicy } from "./runtime/runtime-permission-policy";
import { RuntimePermissionResolver, type RuntimePermissionRequest } from "./runtime/runtime-permission-resolver";
import { narrowToAgentProcessEnvOverlay, resolveClaudeAgentProcessEnv, type ClaudeExecutionSettings } from "../../adapters/claude-settings-policy";
import { agentEnvListIdentityKey, agentProcessEnvIdentityKey, claudePluginsIdentityKey } from "./runtime/runtime-session-types";
import type { ClaudeLocalPluginRef } from "../../acp/native-acp-runtime";
import type {
  RuntimeSessionElicitationRequestPayload,
  RuntimeElicitationDecision,
} from "./runtime/runtime-session-types";
import { ELICITATION_RPC_TIMEOUT_MS } from "../../interactions/elicitation-interaction-broker.js";

/**
 * CP-005 hard isolation (engine layer): Claude plugins never reach a session
 * whose effective execution is read-only/restricted or whose driver is not
 * Claude. The ACP-layer `guardReadOnlyClientMessage` rewrite is the second
 * layer; this engine-side strip keeps the construction identity and the
 * ensure params honest (a stripped session must not rotate on plugin drift).
 */
function effectiveClaudePlugins(input: EngineSessionInput, enginePermissionMode: PermissionMode): readonly ClaudeLocalPluginRef[] | undefined {
  const driver = input.driver ?? input.agent;
  if (driver !== "claude") return undefined;
  // P2-4 pre-gate: a resolved execution policy (read-only enforced or any
  // other) strips plugins before permission-mode evaluation.
  if (input.executionPolicy) return undefined;
  const permissionMode = input.permissionMode ?? enginePermissionMode;
  if (permissionMode === "approve-reads" || permissionMode === "deny-all") return undefined;
  if (input.autoReviewSession) return undefined;
  const plugins = input.claudePlugins;
  if (!plugins || plugins.length === 0) return undefined;
  return plugins;
}

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}
function isEnoent(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "ENOENT";
}

/** Model/effort metadata is cheap to re-read but expensive to wait for: a runtime
 *  session `status` can queue behind a cold supervisor handshake (~60s) or a stale
 *  fence discharge. Reads therefore serve this cache and refresh off-path. */
const SESSION_METADATA_TTL_MS = 60_000;
/** After a failed refresh, do not restart a `status` read on every watcher tick. */
const SESSION_METADATA_RETRY_BACKOFF_MS = 5_000;

interface SessionMetadataSnapshot {
  /** Session whose lifecycle the snapshot belongs to; any rotation invalidates it. */
  client: RuntimeSession;
  model?: string;
  availableModels?: string[];
  effort?: string;
  availableEfforts?: string[];
  /** Epoch ms; 0 marks a snapshot that must be re-read before it is trusted as fresh. */
  refreshedAt: number;
}

export type RecordLookupResult =
  | { kind: "found"; recordId: string }
  | { kind: "absent" }
  | { kind: "failed"; error: Error };

/**
 * Scans the sessions directory for an acpx record matching the session name (plan §39).
 * Fails closed if the directory or any candidate file is unreadable (G4).
 */
export type IdentityMatch = "match" | "no-match" | "indeterminate";

export interface SessionRecordMatchCriteria {
  name: string;
  cwd?: string;
  agentCommand?: string;
  acpxAgent?: string;
  rawCommand?: string;
}

export interface DeleteTombstoneRecord {
  logicalSessionId?: string;
  name: string;
  cwd?: string;
  agentCommand?: string;
  recordId: string;
}

/**
 * Identity proof for a stored ACP session record. The store is keyed by
 * sessionKey, so a name can only ever resolve to one record; what still needs
 * proving is that the record belongs to this cwd and launch, so a reused alias
 * never inherits a prevision's conversation.
 */
export function matchSessionRecord(
  record: AcpSessionRecord,
  criteria: SessionRecordMatchCriteria,
): IdentityMatch {
  if (record.sessionKey !== criteria.name) return "no-match";
  if (criteria.cwd && normalizePathForComparison(record.cwd) !== normalizePathForComparison(criteria.cwd)) {
    return "no-match";
  }
  const acceptedAgents = new Set(
    [criteria.agentCommand, criteria.rawCommand, criteria.acpxAgent].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    ),
  );
  if (acceptedAgents.size > 0) {
    const recordAgents = new Set(
      [Array.isArray(record.agentCommand) ? record.agentCommand.join(" ") : record.agentCommand, record.agent]
        .filter((value): value is string => typeof value === "string" && value.length > 0),
    );
    if (![...recordAgents].some((value) => acceptedAgents.has(value))) return "no-match";
  }
  return "match";
}

/**
 * Resolves the stored record for one logical session without spawning a session
 * (plan §39). Only an unreadable store is a failure — identity mismatches are
 * absence, never a guess.
 */
export async function findAcpSessionRecordId(
  criteria: string | SessionRecordMatchCriteria,
  stateDir = defaultAcpStateDir(),
): Promise<RecordLookupResult> {
  const matchCriteria: SessionRecordMatchCriteria =
    typeof criteria === "string" ? { name: criteria } : criteria;
  let records: AcpSessionRecord[];
  try {
    records = await new AcpSessionStore(stateDir).list();
  } catch (error) {
    return {
      kind: "failed",
      error: new Error(
        `failed to scan the ACP session store "${stateDir}": ${error instanceof Error ? error.message : String(error)}`,
      ),
    };
  }
  const record = records.find((entry) => matchSessionRecord(entry, matchCriteria) === "match");
  return record ? { kind: "found", recordId: record.sessionKey } : { kind: "absent" };
}

function tombstonePath(sessionsDir: string, safeId: string): string {
  return join(sessionsDir, `.xacpx-delete-tombstone-${safeId}.json`);
}

async function writeTombstoneStrict(sessionsDir: string, safeId: string, record: DeleteTombstoneRecord): Promise<void> {
  const target = tombstonePath(sessionsDir, safeId);
  const tmp = join(sessionsDir, `.xacpx-delete-tombstone-${safeId}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    await writeFile(tmp, JSON.stringify(record, null, 2), "utf8");
    await rename(tmp, target);
    // Strict verify: ensure the tombstone is actually readable on disk
    const content = await readFile(target, "utf8");
    const parsed = JSON.parse(content) as DeleteTombstoneRecord;
    if (parsed.recordId !== record.recordId) {
      throw new Error("tombstone content mismatch after atomic write");
    }
  } catch (error) {
    try { await unlink(tmp); } catch {}
    throw new RuntimeError(
      "RUNTIME_INIT_FAILED",
      `failed to persist delete tombstone for record "${record.recordId}" in "${sessionsDir}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function removeTombstoneStrict(sessionsDir: string, safeId: string): Promise<void> {
  const target = tombstonePath(sessionsDir, safeId);
  try {
    await unlink(target);
  } catch (error) {
    if (isEnoent(error)) return; // genuinely gone
    throw new RuntimeError(
      "RUNTIME_INIT_FAILED",
      `failed to remove delete tombstone "${target}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    await access(target);
    // Still accessible -> unlink did not take
    throw new RuntimeError("RUNTIME_INIT_FAILED", `delete tombstone "${target}" still exists after unlink`);
  } catch (error) {
    if (isEnoent(error)) return; // verified gone
    throw error;
  }
}

export function matchTombstoneRecord(
  parsed: DeleteTombstoneRecord,
  criteria: {
    logicalSessionId?: string;
    name: string;
    cwd?: string;
    agentCommand?: string;
    rawCommand?: string;
    acpxAgent?: string;
  },
): IdentityMatch {
  // G4: Any candidate tombstone MUST prove a non-empty physical recordId
  if (typeof parsed.recordId !== "string" || !parsed.recordId) {
    return "indeterminate";
  }

  // 1. Immutable logicalSessionId exact match (highest priority, plan §48)
  if (criteria.logicalSessionId && parsed.logicalSessionId) {
    return parsed.logicalSessionId === criteria.logicalSessionId ? "match" : "no-match";
  }

  // 2. Name must match
  if (parsed.name !== criteria.name) return "no-match";
  // 3. Normalized cwd match: if criteria specifies cwd, candidate MUST have valid matching cwd
  if (criteria.cwd) {
    if (typeof parsed.cwd !== "string" || !parsed.cwd) {
      return "indeterminate";
    }
    const criteriaCwd = normalizePathForComparison(criteria.cwd);
    const parsedCwd = normalizePathForComparison(parsed.cwd);
    if (criteriaCwd !== parsedCwd) {
      return "no-match";
    }
  }

  // 4. Agent match: build accepted identities set
  const acceptedAgents = new Set(
    [criteria.agentCommand, criteria.rawCommand, criteria.acpxAgent].filter(
      (v): v is string => typeof v === "string" && v.length > 0,
    ),
  );
  if (acceptedAgents.size > 0) {
    if (typeof parsed.agentCommand !== "string" || !parsed.agentCommand) {
      return "indeterminate";
    }
    if (!acceptedAgents.has(parsed.agentCommand)) {
      return "no-match";
    }
  }

  return "match";
}

async function findTombstoneRecordId(
  criteria: {
    logicalSessionId?: string;
    name: string;
    cwd?: string;
    agentCommand?: string;
    rawCommand?: string;
    acpxAgent?: string;
  },
  sessionsDir: string,
): Promise<string | undefined> {
  let entries: string[];
  try {
    entries = await readdir(sessionsDir);
  } catch (error) {
    if (isEnoent(error)) return undefined;
    throw new RuntimeError(
      "RUNTIME_INIT_FAILED",
      `failed to scan sessions directory for tombstones in "${sessionsDir}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const matchingTombstones: Array<{ recordId: string; file: string }> = [];
  const indeterminateTombstones: string[] = [];

  for (const file of entries) {
    if (!file.startsWith(".xacpx-delete-tombstone-") || !file.endsWith(".json")) continue;
    try {
      const content = await readFile(join(sessionsDir, file), "utf8");
      const parsed = JSON.parse(content) as DeleteTombstoneRecord;
      const matchResult = matchTombstoneRecord(parsed, criteria);
      if (matchResult === "match") {
        matchingTombstones.push({ recordId: parsed.recordId, file });
      } else if (matchResult === "indeterminate") {
        indeterminateTombstones.push(file);
      }
    } catch (error) {
      if (!isEnoent(error)) {
        throw new RuntimeError(
          "RUNTIME_INIT_FAILED",
          `cannot read candidate delete tombstone "${file}" in "${sessionsDir}": ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  if (indeterminateTombstones.length > 0) {
    throw new RuntimeError(
      "RUNTIME_INIT_FAILED",
      `cannot prove delete tombstone identity for candidate(s) in "${sessionsDir}" (${indeterminateTombstones.join(", ")}): missing required identity fields; fail closed`,
    );
  }

  if (matchingTombstones.length === 0) return undefined;
  if (matchingTombstones.length === 1 && matchingTombstones[0]) return matchingTombstones[0].recordId;

  // Ambiguous tombstones: fail closed!
  throw new RuntimeError(
    "RUNTIME_INIT_FAILED",
    `ambiguous delete tombstone resolution for session "${criteria.name}": found ${matchingTombstones.length} matching tombstones on disk`,
  );
}
export interface RuntimeEngineOptions {
  /**
   * Override for the acpx sessions directory (tests / isolated daemons).
   * CONTRACT: this is the SESSIONS directory — the directory whose basename
   * MUST be "sessions" (upstream acpx hard-codes `stateRoot + "/sessions"`
   * inside createRuntimeStore, and xacpx disk helpers scan the same path).
   * The Runtime store root is derived as dirname(this) and validated in
   * runtimeStateRoot(); a non-"sessions" basename fails closed.
   */
  stateDir?: string;
  permissionMode: PermissionMode;
  nonInteractivePermissions?: NonInteractivePermissions;
  permissionPolicy?: string;
  /**
   * Test seam for filtered per-agent process environments (plan B1), mirroring
   * the CLI transport's resolveSpawnEnvironment. A seam-provided env carries
   * no provenance and falls back to value-diff narrowing; without a seam the
   * engine resolves overlay + provenance together. Either way the result
   * becomes the Runtime child's agentProcessEnv and part of the
   * construction identity.
   */
  resolveSpawnEnvironment?: (input: ClaudeExecutionSettings) => NodeJS.ProcessEnv | undefined;
  /**
   * ACP agent-child env allowlist/blocklist (acpx 0.21 agentProcessEnvAllow/
   * Block). Runtime-construction policy: snapshotted by upstream at
   * createNativeAcpRuntime, forwarded to every session's ensure params and part of
   * the construction identity, so a config change recycles warm sessions.
   * Absent (both) keeps upstream's inherit-everything default; an empty
   * allowlist is meaningful and must survive as set.
   */
  agentEnvAllow?: readonly string[];
  agentEnvBlock?: readonly string[];
  /**
   * Advanced acpx host ceilings (plan B5). `null`/absent follows upstream
   * defaults. Merged into the Runtime session HOST process env at spawn;
   * warm sessions keep their startup values until recycled.
   */
  acpxMaxIncomingMessageBytes?: number | null;
  acpxTerminalMaxOutputBytes?: number | null;

  /** Test/Cordis seam: replace the ACP client factory (no child process in tests). */
  clientFactory?: AcpClientFactory;
  /** Host-owned Lead team tool binding; absent keeps ordinary sessions untouched. */
  teamToolsHost?: TeamToolsHost;
  /** Observe every agent advertisement, including the first ensure/newSession. */
  onAgentCommands?: (input: EngineSessionInput, commands: AgentCommand[]) => void;
  /** Idle TTL in seconds for warm sessions (plan §16). Set to 0 to disable. */
  queueOwnerTtlSeconds?: number;
  /** Maximum time for one cold/warm ACP session ensure. Defaults to 120_000 ms. */
  sessionInitTimeoutMs?: number;
  /** Maximum silence between prompt events. Defaults to 600 seconds; 0 disables it. */
  turnIdleTimeoutSeconds?: number;
  idleTtlMs?: number;
  /** Delay before a failed metadata refresh may be retried (tests override). */
  metadataRefreshFailureBackoffMs?: number;
  /** Override for the durable runtime queue directory (tests). Defaults to `<durable root>/runtime-queue`. */
  queueDir?: string;
  /** Override for the xacpx-owned durable root that hosts the runtime queue (tests / isolated daemons). */
  durableRootDir?: string;
  /** Quiescence timeout in ms for deleteSession / session shutdown (tests). Defaults to 8,000. */
  sessionQuiescenceTimeoutMs?: number;
  /**
   * Host-side permission UI timeout in ms. Defaults to 125_000 (broker owns
   * the 120s business deadline; this watchdog sits just above it). Tests
   * override with a small value for fast fail-closed timeout coverage.
   */
  permissionRequestTimeoutMs?: number;
  /**
   * PR9-A: Host-side UI handler for interactive permission requests.
   * If not provided, the engine falls back to local resolver (autoDeny/autoApprove) + fail-closed.
   */
  onPermissionRequest?: (payload: { logicalSessionId: string; sessionKey: string; requestId: string; toolCallId: string; title?: string; kind?: string; rawInput?: unknown; policyGeneration: number; workerGeneration: string; interactionId?: string; availableOutcomes?: Array<"allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel"> }) => Promise<{ outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel" }>;
  /**
   * True only if a real channel/human UI interaction channel exists to prompt
   * the user. Having an RPC callback (onPermissionRequest) merely means the
   * transport bridge exists; without a real human UI, interactiveAvailable
   * is false and policies requiring escalation must be judged Runtime-ineligible
   * and routed to CLI. Defaults to false.
   */
  permissionInteractionCapable?: boolean;
  /**
   * PR9-C/M1: Host-side handler for ACP elicitation requests forwarded from
   * the session (exact turn identity + raw ACP request). Must return one of
   * the three ACP actions; every failure path here is `cancel`.
   */
  onElicitationRequest?: (
    payload: RuntimeSessionElicitationRequestPayload,
    signal?: AbortSignal,
  ) => Promise<RuntimeElicitationDecision>;
  /**
   * True only if a real channel/human UI can render an ACP form elicitation.
   * This is the ONLY input to the runtime's capability advertisement: when
   * false the adapter advertises no elicitation modes at all, so the agent
   * never sends an elicitation the daemon would just cancel.
   */
  elicitationInteractionCapable?: boolean;
  /** Host-side elicitation watchdog in ms. Defaults to 305_000. */
  elicitationRequestTimeoutMs?: number;
  /**
   * PR-2 Tier-2 auto-review delegate host. Supplied by bootstrap when a
   * direct config exists or the pooled ACP reviewer can be borrowed;
   * absent keeps PR-1 behavior (gray zone fails closed to a human).
   * `getDirectConfig` is read per review so settings edits apply live.
   */
  autoReview?: {
    getDirectConfig: () => Promise<import("./runtime/auto-review-direct").DirectAutoReviewConfig | undefined>;
    acpReviewer?: import("./runtime/auto-review-acp-reviewer").AcpAutoReviewer;
    /** Test seams forwarded to the router (fetch/sleep/now). */
    deps?: Partial<import("./runtime/auto-review-router").AutoReviewRouteDeps>;
  };
  /** PR-2: SQLite thread store for intent projection (daemon-wired). */
  autoReviewDb?: import("../../threads/db").DbService;
}

/**
 * Deterministic physical session fence key (G2). Hash of the normalized
 * physical acpx identity — sessionKey (transport name), cwd, and the
 * launch agent identity. Same before/after record creation and same for
 * two logical aliases that share the same physical session, so the durable
 * fence file is stable across crash+restart and shared-physical aliases
 * correctly contend for the single physical fence. Exported so tests seed
 * residual fences in the real physical namespace.
 *
 * Canonical implementation lives in ./runtime/physical-session-identity so
 * the command layer (remove lifecycle) and SessionService (physical alias
 * counting) can share it without importing the whole engine.
 */
export { physicalFenceKeyForSession } from "./runtime/physical-session-identity";

export class RuntimeEngine implements RuntimeEngineContract {
  readonly kind = "runtime" as const;
  private readonly manager: RuntimeSessionPool;
  private teamToolsHost?: TeamToolsHost;
  private readonly activeTurns = new Map<string, number>();
  private readonly inFlightBusinessOps = new Map<string, number>();
  private hasActiveTurn(key: string): boolean { return (this.activeTurns.get(key) ?? 0) > 0; }
  private hasAnyActiveTurn(): boolean { for (const v of this.activeTurns.values()) if (v > 0) return true; return false; }
  private hasAnyBusinessOp(): boolean { for (const v of this.inFlightBusinessOps.values()) if (v > 0) return true; return false; }
  /**
   * Public read-only activity snapshot for daemon-level observers (Wave 29
   * idle auto-update). Busy when any turn is executing, any business
   * operation is in flight, a queue drain is running, or the durable queue
   * still holds pending items. Suspended queues still count as pending —
   * work is owed, not finished. Never exposes the private counters.
   */
  activitySnapshot(): { busy: boolean } {
    if (this.hasAnyActiveTurn() || this.hasAnyBusinessOp()) return { busy: true };
    if (this.draining.size > 0) return { busy: true };
    try {
      const store = this.queueStore;
      if (!store) return { busy: false };
      const dir = this.queueDir();
      if (!existsSync(dir)) return { busy: false };
      const files = readdirSync(dir);
      for (const file of files) {
        if (!file.endsWith(".json") || file.startsWith(".")) continue;
        // A journal file exists only while items are pending (empty records
        // are unlinked on dequeue/clear), so any listed journal means owed work.
        return { busy: true };
      }
      return { busy: false };
    } catch {
      return { busy: true };
    }
  }
  private incActiveTurn(key: string): void { this.activeTurns.set(key, (this.activeTurns.get(key) ?? 0) + 1); }
  private decActiveTurn(key: string): void { const n = (this.activeTurns.get(key) ?? 0) - 1; if (n <= 0) { this.activeTurns.delete(key); this.markSessionMetadataStale(key); } else this.activeTurns.set(key, n); }
  private incBusinessOp(key: string): void { this.inFlightBusinessOps.set(key, (this.inFlightBusinessOps.get(key) ?? 0) + 1); }
  private decBusinessOp(key: string): void { const n = (this.inFlightBusinessOps.get(key) ?? 0) - 1; if (n <= 0) this.inFlightBusinessOps.delete(key); else this.inFlightBusinessOps.set(key, n); }
  private clearActiveTurn(key: string): void { this.activeTurns.delete(key); }
  private async waitForNoActiveTurn(key: string, timeoutMs = 8_000): Promise<void> {
    const start = Date.now();
    while (this.hasActiveTurn(key) && Date.now() - start < timeoutMs) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 20);
      await promise;
    }
    if (this.hasActiveTurn(key)) {
      throw new RuntimeError(
        "RUNTIME_WORKER_TEARDOWN_PENDING",
        `cannot hard delete session "${key}" while turn active`,
      );
    }
  }
  private assertLifecycleEpoch(key: string, expectedEpoch: number): void {
    if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== expectedEpoch) {
      throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
    }
  }
  private async waitForAcquiringQuiescence(key: string, timeoutMs = 8_000): Promise<void> {
    const start = Date.now();
    while (this.acquiring.has(key)) {
      const remaining = timeoutMs - (Date.now() - start);
      if (remaining <= 0) {
        throw new RuntimeError(
          "RUNTIME_WORKER_TEARDOWN_PENDING",
          `cannot hard delete session "${key}" while session acquisition in flight`,
        );
      }
      const pending = this.acquiring.get(key)!;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<"timeout">((resolve) => {
        timeoutHandle = setTimeout(() => resolve("timeout"), remaining);
        timeoutHandle.unref?.();
      });
      // Wrap pending to never leave unhandled rejection when timeout wins
      const pendingHandled = pending.then(
        () => ({ status: "done" as const }),
        (error) => ({ status: "rejected" as const, error }),
      );
      const timeoutHandled = timeoutPromise.then(() => ({ status: "timeout" as const }));
      const result = await Promise.race([pendingHandled, timeoutHandled]);
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (result.status === "timeout") {
        // Attach handler to pending to avoid unhandled rejection if it later rejects
        pending.catch(() => {});
        throw new RuntimeError(
          "RUNTIME_WORKER_TEARDOWN_PENDING",
          `cannot hard delete session "${key}" while session acquisition in flight`,
        );
      }
      if (result.status === "rejected") {
        const err = (result as { status: "rejected"; error: unknown }).error;
        if (err instanceof RuntimeSessionTeardownPendingError) {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `cannot hard delete session "${key}" while session acquisition failed: ${err.message}`,
          );
        }
        if (err instanceof RuntimeError && err.code === "RUNTIME_WORKER_TEARDOWN_PENDING") throw err;
        throw new RuntimeError(
          "RUNTIME_WORKER_TEARDOWN_PENDING",
          `cannot hard delete session "${key}" while session acquisition in flight: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      // done — loop again to check for new acquiring
    }
  }
  private async waitForSessionQuiescence(
    logicalKey: string,
    physicalKey: string,
    timeoutMs = this.options.sessionQuiescenceTimeoutMs ?? 8_000,
    options: { allowDeletingFence?: boolean; selfDischargeWaitMs?: number } = {},
  ): Promise<void> {
    // G4: ensure no session, no acquiring, no retained fence — all part of same ownership transaction
    const start = Date.now();
    while (true) {
      const hasAcquiring = this.acquiring.has(logicalKey);
      let ownershipError: unknown | undefined;
      if (this.manager) {
        try {
          await this.manager.assertOwnershipQuiescent(logicalKey, physicalKey, {
            ...(options.allowDeletingFence ? { allowDeleting: true } : {}),
            ...(options.selfDischargeWaitMs !== undefined ? { selfDischargeWaitMs: options.selfDischargeWaitMs } : {}),
          });
        } catch (err) {
          ownershipError = err;
        }
      }

      if (!hasAcquiring && !ownershipError) return;

      const remaining = timeoutMs - (Date.now() - start);
      if (remaining <= 0) {
        if (ownershipError instanceof RuntimeSessionTeardownPendingError) {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `cannot hard delete session "${logicalKey}" while session ownership not quiesced: ${ownershipError.message}`,
          );
        }
        if (ownershipError instanceof RuntimeError) throw ownershipError;
        if (ownershipError) {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `cannot hard delete session "${logicalKey}" while session ownership not quiesced: ${ownershipError instanceof Error ? ownershipError.message : String(ownershipError)}`,
          );
        }
        if (hasAcquiring) {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `cannot hard delete session "${logicalKey}" while session acquisition in flight`,
          );
        }
      }

      // If acquiring exists, race it; otherwise poll
      if (hasAcquiring) {
        const pending = this.acquiring.get(logicalKey)!;
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<{ status: "timeout" }>((resolve) => {
          timeoutHandle = setTimeout(() => resolve({ status: "timeout" }), Math.min(remaining, 200));
          timeoutHandle.unref?.();
        });
        const pendingHandled: Promise<{ status: "done" } | { status: "rejected"; error: unknown }> = pending.then(
          () => ({ status: "done" as const }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );
        pendingHandled.catch(() => {});
        const result = await Promise.race([pendingHandled, timeoutPromise]);
        clearTimeout(timeoutHandle);
        if (result.status === "timeout") {
          pendingHandled.catch(() => {});
          continue;
        }
        if (result.status === "rejected") {
          const err = result.error;
          if (err instanceof RuntimeSessionTeardownPendingError || (err instanceof RuntimeError && err.code === "RUNTIME_WORKER_TEARDOWN_PENDING")) {
            throw new RuntimeError(
              "RUNTIME_WORKER_TEARDOWN_PENDING",
              `cannot hard delete session "${logicalKey}" while session acquisition failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          throw err;
        }
        // done -> loop again to re-evaluate
        continue;
      } else {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, Math.min(20, Math.max(1, remaining)));
        await promise;
      }
    }
  }
  private readonly coolPending = new Set<string>();
  /** Resolved native identity per logical key (omp model restore recovery input). */
  private readonly recordNativeIds = new Map<string, { recordId: string; agentSessionId: string }>();
  /** In-flight session acquisitions (fence discharge + spawn), keyed by session. */
  private readonly acquiring = new Map<string, Promise<RuntimeSession>>();
  private readonly recordIds = new Map<string, string>();
  private readonly physicalBusinessOps = new Map<string, number>();
  /** Per-session model/effort snapshots served without touching the session. */
  private readonly sessionMetadataCache = new Map<string, SessionMetadataSnapshot>();
  private readonly sessionMetadataRefreshing = new Set<string>();
  /** Epoch ms of the last failed refresh, so watcher polls do not restart a
   *  fast-failing `status` read once per tick. */
  private readonly sessionMetadataRefreshFailedAt = new Map<string, number>();

  private readonly idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly idleTtlMs: number;
  private policyTransitionLock?: Promise<void>;
  private policyLockRelease?: () => void;
  private permissionGeneration = 0;
  /** Per-RuntimeSession permission state so thread-level mode overrides update warm sessions cleanly. */
  private readonly sessionPermissionState = new WeakMap<
    RuntimeSession,
    { signature: string; generation: number; permissionMode: PermissionMode; permissionPolicy?: unknown; threadPermissionMode?: EngineSessionInput["threadPermissionMode"] | null }
  >();
  /**
   * Explicit fail-closed latch for the permission plane. Set when a policy
   * fan-out observed a session on the new generation but that session's
   * teardown could not be verified: some live process may still enforce the
   * unpublished policy, so no new turn or transition is admitted until a
   * daemon restart re-establishes a single known policy. This is the
   * "explicit global fail-closed" terminal state — never a silent mixed
   * plane where config says old and a session enforces new.
   */
  private permissionPoisoned?: string;
  /**
   * Fail-closed gate for everything that would execute under, or change,
   * the live permission policy. Delete/remove/freeWarm/shutdown stay
   * available (recovery paths must never be fenced).
   */
  private assertPermissionPlaneHealthy(): void {
    if (this.permissionPoisoned !== undefined) {
      throw new RuntimeError(
        "RUNTIME_WORKER_TEARDOWN_PENDING",
        `runtime permission plane is failed closed (${this.permissionPoisoned}); restart the daemon to re-establish a single known policy`,
      );
    }
  }
  private poisonPermissionPlane(reason: string): void {
    this.permissionPoisoned ??= reason;
  }
  private queueStore?: RuntimeQueueStore;
  private lastStagedPrevSnapshot?: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions | undefined;
    permissionPolicy?: string;
    generation: number;
  };
  private readonly draining = new Map<string, Promise<void>>();
  private readonly deleting = new Set<string>();
  private readonly deleteGenerations = new Map<string, number>();
  private shuttingDown = false;
  private lifecycle: "new" | "started" | "disposed" = "new";
  private shutdownPromise?: Promise<Record<string, never>>;
  /** Authoritative session catalog for bridge restart recovery (logicalSessionId -> input). */
  private sessionCatalog = new Map<string, EngineSessionInput>();
  private readonly lastMcpIdentity = new Map<string, { mcpCoordinatorSession?: string; mcpSourceHandle?: string }>();
  /**
   * Last session-accepted Runtime construction identity per logical key —
   * isomorphic to the session's ensureIdentityKey (sessionKey, runtime agent
   * name, cwd, stateDir, agentOverrides, MCP pair). Set only after a session
   * ensure succeeds; cleared whenever the session mapping is dropped. The
   * physical fence key is NOT this: it hashes a different agent projection
   * (agentCommand-first) and cannot see driver/acpxAgent drift.
   */
  private readonly lastConstructionIdentity = new Map<string, string>();
  /**
   * Construction identity of the currently-executing first ensure RPC per
   * logical key. Set synchronously when ensureSessionHandle issues the RPC
   * (before the first await) and cleared when it settles: it bridges the
   * window where the session is already warm/busy but the accepted identity
   * is not registered yet. Without it, a drifted concurrent op in that
   * window would see "no identity" and warm-reuse into a guaranteed session
   * mismatch instead of failing fast like the settled path.
   */
  private readonly ensureInFlightIdentity = new Map<string, string>();
  private readonly turnLeases = new Map<string, Promise<void>>();
  private readonly queueSuspended = new Set<string>();
  /** WHY a queue was suspended (engine-visible cause). The drain loop is
   *  fire-and-forget (kickDrain swallows rejections), so without a retained
   *  reason the stall would be silent: users see a stuck queue with no
   *  actionable "pick another model" hint. Cleared when a direct prompt
   *  resumes the queue. */
  private readonly queueSuspendReasons = new Map<string, string>();
  private readonly staleAfterTurn = new Set<string>();
  /** Last command advertisement reported per logical session, so a live
   *  notification and the setup-response read never double-report the same
   *  list (and an older setup list never overwrites a newer live one). */
  private readonly reportedAgentCommands = new Map<string, string>();
  /** Sessions whose setup-response commands were already read once. */
  private readonly setupCommandsRead = new WeakSet<RuntimeSession>();

  constructor(private readonly options: RuntimeEngineOptions) {
    const engineClosure = this;
    this.idleTtlMs = options.idleTtlMs ?? (options.queueOwnerTtlSeconds !== undefined ? options.queueOwnerTtlSeconds * 1000 : 60_000);
    this.teamToolsHost = options.teamToolsHost;
    this.manager = new RuntimeSessionPool({
      resolvePermissionRequest: (payload) => this.handlePermissionRequest(payload),
      resolveElicitationRequest: (payload, signal) => this.handleElicitationRequest(payload, signal),
      getTeamToolsHost: () => this.teamToolsHost,
      // PR-2: reviewer sessions never receive team tools; the session host
      // can also hard-reject their permission requests (zero-tool surface).
      guardAutoReviewerPermission: (logicalSessionId) =>
        this.options.autoReview?.acpReviewer?.guardPermission(logicalSessionId),
      getAutoReviewHost: () => this.options.autoReview,
      // The store may be attached after construction (bootstrap
      // `setAutoReviewHost`): resolve it through the engine closure at
      // session-creation time, never a stale copy. `instanceof` keeps the
      // fake engines in unit tests (which never mount the real pool)
      // untouched, and a missing store simply disables intent projection.
      get db() { return engineClosure.options.autoReviewDb; },
      onSessionUpdate: (logicalSessionId, event) => {
        if (event.type !== "status" || !("availableCommands" in event) || !event.availableCommands) return;
        const input = this.sessionCatalog.get(logicalSessionId);
        if (input) this.reportAgentCommands(input, event.availableCommands);
      },
    }, this.options.clientFactory, { shutdownWaitMs: this.options.sessionQuiescenceTimeoutMs ?? 8_000 });
    if (options.queueDir) {
      this.queueStore = new RuntimeQueueStore(options.queueDir);
    } else {
      try {
        this.queueStore = new RuntimeQueueStore(join(this.durableRoot(), "runtime-queue"));
      } catch {}
    }
  }

  /** Current engine-level default permission mode (thread overrides still apply per turn). */
  currentPermissionMode(): PermissionMode {
    return this.options.permissionMode;
  }

  /** Host wiring seam for a preconstructed engine owned outside RuntimeService. */
  setTeamToolsHost(host: TeamToolsHost | undefined): void {
    this.teamToolsHost = host;
  }

  /** Attach the host's command sink after construction. A daemon may build the
   *  engine before the kernel exists (`src/main.ts` passes `createEngine`), so
   *  the kernel's default `onAgentCommands` only reaches it through here. A
   *  callback supplied at construction always wins. */
  setOnAgentCommands(handler: RuntimeEngineOptions["onAgentCommands"]): void {
    if (!handler || this.options.onAgentCommands) return;
    this.options.onAgentCommands = handler;
  }

  /** PR-2: attach the Tier-2 delegate after construction (bootstrap wiring
   *  seam for engines built before the kernel exists). A construction-time
   *  delegate always wins; this setter only fills an absent slot. The
   *  SQLite store arrives separately and may be refreshed freely. */
  setAutoReviewHost(host: NonNullable<RuntimeEngineOptions["autoReview"]> & { db?: import("../../threads/db").DbService }): void {
    if (!this.options.autoReview) {
      const { db: _db, ...delegate } = host;
      this.options.autoReview = delegate;
    }
    if (host.db) this.options.autoReviewDb = host.db;
  }

  /** Explicit service lifecycle: construction is inert until start(). */
  start(): this {
    if (this.lifecycle === "disposed") {
      throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine has been disposed");
    }
    Object.assign(process.env, resolveHostPolicyEnv(this.options));
    this.lifecycle = "started";
    return this;
  }

  async dispose(): Promise<void> {
    await this.shutdown();
  }

  private durableRoot(): string {
    return this.options.durableRootDir ?? join(coreHomeDir(homedir()), "runtime");
  }

  private sessionKey(input: EngineSessionInput): string {
    return input.logicalSessionId ?? input.name;
  }

  /**
   * xacpx-owned ACP session store directory: one JSON record per logical
   * session, keyed by sessionKey. Shared verbatim with the session and with the
   * native-history reader, so a record written by one is readable by the other.
   */
  private sessionsDir(): string {
    return this.options.stateDir ?? defaultAcpStateDir();
  }

  private queueDir(): string {
    if (this.options.queueDir) return this.options.queueDir;
    return join(this.durableRoot(), "runtime-queue");
  }

  private getQueueStore(): RuntimeQueueStore {
    if (this.queueStore) return this.queueStore;
    const dir = this.queueDir();
    this.queueStore = new RuntimeQueueStore(dir);
    return this.queueStore;
  }

  private scheduleIdleTtl(key: string, client: RuntimeSession): void {
    const existing = this.idleTimers.get(key);
    if (existing) clearTimeout(existing);
    if (this.idleTtlMs <= 0) return;
    const timer = setTimeout(async () => {
      this.idleTimers.delete(key);
      if (this.hasActiveTurn(key)) return;
      // PR6: durable queue gates idle cool — if pending queue non-empty, drain instead of shutting down
      try {
        if (this.queueStore && await this.queueStore.hasPending(key)) {
          const catalogInput = this.sessionCatalog.get(key);
          if (catalogInput) {
            this.kickDrain(catalogInput).catch(() => {});
          }
          return;
        }
      } catch {
        // fail closed: if queue unreadable, do not cool — keep session and surface on next operation
        return;
      }
      if (client.alive && (client.lifecycle === "idle" || client.lifecycle === "ready") && !this.hasActiveTurn(key)) {
        try {
          await client.shutdown();
        } catch {
          // ignore background idle shutdown failures
        }
      }
    }, this.idleTtlMs);
    timer.unref?.();
    this.idleTimers.set(key, timer);
  }

  /** PR6: shared turn executor for direct prompt and queue drain — single turn lifecycle. */
  private async executeRuntimeTurn(
    input: EngineSessionInput,
    text: string,
    options: { onEvent?: (event: EnginePromptStreamEvent) => void; media?: PromptMediaInput; toolEventMode?: string; toolEvents?: boolean; interactionId?: string },
  ): Promise<{ text: string }> {
    this.assertPermissionPlaneHealthy();
    return await this.withEnsuredSession(input, async (client) => await this.runRuntimeTurn(client, input, text, options));
  }

  private async runRuntimeTurn(
    client: RuntimeSession,
    input: EngineSessionInput,
    text: string,
    options: { onEvent?: (event: EnginePromptStreamEvent) => void; media?: PromptMediaInput; toolEventMode?: string; toolEvents?: boolean; interactionId?: string; signal?: AbortSignal },
  ): Promise<{ text: string }> {
    const key = this.sessionKey(input);
    if (options.signal?.aborted) {
      throw new RuntimeError("RUNTIME_TURN_CANCELLED", "operation was cancelled before dispatch");
    }
    const toolEventMode = options.toolEventMode ?? (options.toolEvents ? "structured" : "text");
    const renderText = toolEventMode === "text" || toolEventMode === "both";
    const renderStructured = toolEventMode === "structured" || toolEventMode === "both" || options.toolEvents === true;
    const textRenderState = { emittedToolCallIds: new Set<string>() };
    client.lifecycle = "busy";
    try {
      const attachments = await buildRuntimeAttachments(options.media);
      // The user-facing Agent alias (input.agent), NOT the transport
      // selector (input.acpxAgent ?? input.agent) that buildEnsureParams
      // uses for session construction. ACP requires the client to identify
      // the requesting Agent in terms the user recognises.
      const requestingAgentName = input.agent;
      const idleTimeoutMs = (this.options.turnIdleTimeoutSeconds ?? 600) * 1000;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let idleTimedOut = false;
      let armIdleTimeout = (): void => {};
      const idleError = (): RuntimeError => new RuntimeError(
        "RUNTIME_TURN_IDLE_TIMEOUT",
        `turn idle timeout after ${this.options.turnIdleTimeoutSeconds ?? 600}s`,
      );
      let request: Promise<{ result: XacpxTurnResult; finalText: string }>;
      const idleTimeout = idleTimeoutMs > 0
        ? new Promise<never>((_, reject) => {
          armIdleTimeout = () => {
            if (idleTimedOut) return;
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(async () => {
              if (idleTimedOut) return;
              idleTimedOut = true;
              let settled = false;
              void request.then(() => { settled = true; }, () => { settled = true; });
              const deadline = Date.now() + (this.options.sessionQuiescenceTimeoutMs ?? 8_000);
              const wait = async (work: Promise<unknown>): Promise<void> => {
                let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
                await Promise.race([
                  work.catch(() => {}),
                  new Promise<void>((resolve) => {
                    cleanupTimer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
                    cleanupTimer.unref?.();
                  }),
                ]);
                if (cleanupTimer) clearTimeout(cleanupTimer);
              };
              await wait(client.request("cancel").catch(() => {}));
              await wait(request.catch(() => {}));
              if (!settled) await wait(client.shutdown().catch(() => {}));
              reject(idleError());
            }, idleTimeoutMs);
            idleTimer.unref?.();
          };
          armIdleTimeout();
        })
        : undefined;
      if (options.signal?.aborted) {
        throw new RuntimeError("RUNTIME_TURN_CANCELLED", "operation was cancelled before dispatch");
      }
      request = client.request<{ result: XacpxTurnResult; finalText: string }>(
        "prompt",
        {
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(options.interactionId ? { interactionId: options.interactionId } : {}),
          ...(requestingAgentName ? { requestingAgentName } : {}),
          ...((input as import("./runtime-engine-contract").EnginePromptInput).threadId ? { threadId: (input as import("./runtime-engine-contract").EnginePromptInput).threadId } : {}),
          ...((input as import("./runtime-engine-contract").EnginePromptInput).turnId ? { turnId: (input as import("./runtime-engine-contract").EnginePromptInput).turnId } : {}),
          ...((input as import("./runtime-engine-contract").EnginePromptInput).requesterAuthority ? { requesterAuthority: (input as import("./runtime-engine-contract").EnginePromptInput).requesterAuthority } : {}),
          ...((input as import("./runtime-engine-contract").EnginePromptInput).requesterSource ? { requesterSource: (input as import("./runtime-engine-contract").EnginePromptInput).requesterSource } : {}),
          ...(input.autoReviewSession ? { autoReviewSession: true } : {}),
        },
        {
          onEvent: (payload) => {
            armIdleTimeout();
            const event = payload as XacpxRuntimeEvent;
            const sink = options.onEvent;
            if (!sink) return;
            if (event.type === "text_delta") {
              sink(event.stream === "thought" ? { type: "prompt.thought", text: event.text } : { type: "prompt.segment", text: event.text });
            } else if (event.type === "tool_call") {
              const toolEvent = mapRuntimeToolEvent(event);
              if (renderStructured) sink({ type: "prompt.tool_event", event: toolEvent });
              if (renderText) {
                const formatted = formatToolUseEventForText(toolEvent, textRenderState);
                if (formatted) sink({ type: "prompt.segment", text: formatted + "\n" });
              }
            } else if (event.type === "status") {
              if ((event as { tag?: string }).tag === "plan") {
                // Structured entries (newer acpx) go to the plan panel with
                // replace semantics. Text-only plan (older acpx) is dropped:
                // fabricating entries would mislead, and a "plan: ..." chat
                // line misrenders as a broken tool call (CLI parity: plan
                // never appears as chat text).
                const entries = toPromptPlanEntries(event.entries);
                if (entries) sink({ type: "prompt.plan", entries });
                return;
              }
              if (typeof event.used === "number" && typeof event.size === "number") {
                sink({ type: "prompt.usage", used: event.used, size: event.size, ...(event.cost ? { cost: event.cost as never } : {}), ...(event.breakdown ? { breakdown: event.breakdown as never } : {}) });
              }
              if (event.availableCommands !== undefined) {
                sink({ type: "prompt.commands", commands: event.availableCommands.map((c) => ({ name: c.name, ...(c.description ? { description: c.description } : {}), ...(c.hasInput !== undefined ? { hasInput: c.hasInput } : {}), ...(c.kind === 'skill' || c.kind === 'command' ? { kind: c.kind } : {}) })) as never });
              }
            }
          },
        },
      );
      let outcome: { result: XacpxTurnResult; finalText: string };
      try {
        outcome = idleTimeout ? await Promise.race([request, idleTimeout]) : await request;
      } catch (error) {
        if (idleTimedOut) throw idleError();
        throw error;
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
      }
      if (idleTimedOut) throw idleError();
      if (outcome.result.status === "cancelled") {
        throw new RuntimeError("RUNTIME_TURN_CANCELLED", outcome.result.stopReason || "turn was cancelled");
      }
      if (outcome.result.status === "failed") {
        const err = new Error(outcome.result.error.message);
        if (outcome.result.error.code) (err as { code?: string }).code = outcome.result.error.code;
        const mapped = mapRuntimeError(err);
        throw new RuntimeError(mapped.code, mapped.message);
      }
      return { text: outcome.finalText };
    } finally {
      if (client.alive && !client.shuttingDown) client.lifecycle = "idle";
    }
  }
  private kickDrain(input: EngineSessionInput): Promise<void> {
    if (this.shuttingDown) return Promise.resolve();
    const key = this.sessionKey(input);
    if (this.queueSuspended.has(key)) return Promise.resolve();
    const existing = this.draining.get(key);
    if (existing) return existing;
    const p = this.drainLoop(input).finally(() => {
      if (this.draining.get(key) === p) this.draining.delete(key);
    });
    this.draining.set(key, p);
    return p;
  }

  private async consumeSuspendCool(key: string): Promise<void> {
    if (!this.coolPending.has(key)) return;
    if (this.hasActiveTurn(key)) return;
    this.coolPending.delete(key);
    const c = this.manager?.get(key);
    if (!c) return;
    await c.terminate().catch((error) => { throw toTeardownError(key, error); });
    c.lifecycle = "stopped";
    await this.manager?.release(key, c).catch((error) => { throw toTeardownError(key, error); });
  }

  private async drainLoop(input: EngineSessionInput): Promise<void> {
    const key = this.sessionKey(input);
    if (this.queueSuspended.has(key)) {
      await this.consumeSuspendCool(key);
      return;
    }
    const store = this.getQueueStore();
    while (true) {
      const _epochAtLoopTop = this.deleteGenerations.get(key) ?? 0;
      if (this.shuttingDown) return;
      if (this.deleting.has(key)) return;
      if (this.queueSuspended.has(key)) {
        await this.consumeSuspendCool(key);
        return;
      }
      let rec: RuntimeQueueRecord | undefined;
      try {
        rec = await store.load(key);
      } catch (err) {
        // Corrupt journal -> fail closed, do not loop, surface on next enqueue/prompt
        throw toStableRuntimeError(err);
      }
      if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _epochAtLoopTop) return;
      const head = rec?.items[0];
      if (!head) {
        // Queue empty — schedule TTL for normal idle cool
        const client = this.manager?.get(key);
        if (client && client.alive && (client.lifecycle === "idle" || client.lifecycle === "ready")) {
          this.scheduleIdleTtl(key, client);
        }
        return;
      }
      // Per-head MCP identity: each queued message carries its own launch identity.
      // Legacy items lack per-head discriminator (mcpIdentityKnown) — missing means
      // "unknown" and MUST fail closed rather than silently executing as "none"
      // or guessing the catalog's current MCP. v2 items with mcpIdentityKnown=true
      // carry explicit per-head fields (absence = intentional none), so they are safe.
      const baseCatalog = this.sessionCatalog.get(key) ?? input;
      if (head.mcpIdentityKnown !== true) {
        // Keep head for operator clear; no automatic migration — clearing will also drop subsequent known heads (FIFO cannot skip).
        throw new RuntimeError("RUNTIME_INIT_FAILED", `queue journal for "${key}" contains identity-unknown head "${head.messageId}" (legacy v1 or pre-discriminator); operator clear required — no automatic migration`);
      }
      const headMcp = { mcpCoordinatorSession: head.mcpCoordinatorSession, mcpSourceHandle: head.mcpSourceHandle };
      const catalogInput: EngineSessionInput = {
        ...baseCatalog,
        mcpCoordinatorSession: head.mcpCoordinatorSession,
        mcpSourceHandle: head.mcpSourceHandle,
      };
      // If this head's identity differs from last, rotate before marking active
      const lastMcp = this.lastMcpIdentity.get(key);
      const isHeadStale = this.isMcpStale(lastMcp, headMcp);
      if (isHeadStale) {
        const cl = this.manager?.get(key);
        if (cl) {
          if (this.isStaleActiveForDrain(cl)) {
            this.staleAfterTurn.add(key);
            // Active turn will handle teardown; schedule a bounded retry in case the active
            // is a non-prompt business op (e.g. setMode) whose finally must re-kick.
            if (!this.shuttingDown) {
              const timer = setTimeout(() => {
                if (this.shuttingDown) return;
                if (this.deleting.has(key)) return;
                const latest = this.sessionCatalog.get(key) ?? input;
                this.kickDrain(latest).catch(() => {});
              }, 200);
              timer.unref?.();
            }
            return;
          }
          await cl.shutdown().catch((e) => { throw toTeardownError(key, e); });
          if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _epochAtLoopTop) {
            if (cl.lifecycle === "stopped") {
              await this.manager?.release(key, cl).catch((e) => { throw toTeardownError(key, e); });
            } else {
              throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale MCP session for "${key}" did not reach stopped after shutdown`);
            }
            return;
          }
          if (cl.lifecycle === "stopped") await this.manager?.release(key, cl).catch((e) => { throw toTeardownError(key, e); });
          else throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale MCP session for "${key}" did not reach stopped after shutdown`);
          this.lastMcpIdentity.delete(key);
          this.lastConstructionIdentity.delete(key);
          this.staleAfterTurn.delete(key);
        }
      }
      if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _epochAtLoopTop) return;
      this.incActiveTurn(key);
      const _deleteGenAtStart = _epochAtLoopTop;
      let releaseTurn: (() => void) | undefined;
      try {
        releaseTurn = await this.acquireTurnLease(key);
      } catch (e) {
        this.decActiveTurn(key);
        throw e;
      }
      if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _deleteGenAtStart) {
        this.decActiveTurn(key);
        releaseTurn?.();
        return;
      }
      // Archive suspend admission: check after lease (cancel may have kicked drain before suspend persisted)
      if (this.queueSuspended.has(key)) {
        this.decActiveTurn(key);
        releaseTurn?.();
        await this.consumeSuspendCool(key);
        return;
      }
      let turnError: unknown;
      let isTerminal = false;
      try {
        await this.executeRuntimeTurn(catalogInput, head.text, {});
        isTerminal = true;
      } catch (err) {
        // Only terminal turn results should dequeue (no acked loss). Crash/ambiguous (no terminal result) must keep head for replay.
        if (err instanceof RuntimeError) {
          const code = err.code;
          if (code === "RUNTIME_TURN_CANCELLED" || code === "RUNTIME_TURN_FAILED" || code === "RUNTIME_PERMISSION_DENIED") {
            isTerminal = true;
          } else {
            isTerminal = false;
          }
        } else {
          // Unknown error type -> treat as non-terminal (conservative, keep for replay)
          isTerminal = false;
        }
      } finally {
        try {
          this.decActiveTurn(key);
        } finally {
          releaseTurn?.();
        }
      }
      if (!isTerminal) {
        if (this.shuttingDown) return;
        if (this.queueSuspended.has(key)) {
          await this.consumeSuspendCool(key);
          return;
        }
        setTimeout(() => {
          if (this.shuttingDown) return;
          const latest = this.sessionCatalog.get(key) ?? input;
          this.kickDrain(latest).catch(() => {});
        }, 200);
        return;
      }
      // Terminal head must be dequeued even when suspended — suspend only blocks next head admission (at-least-once replay only for crash/ambiguity, not for deterministic terminal)
      // Atomically remove head from journal ONLY after terminal settlement (at-least-once, possible replay on crash before remove)
      let _dequeuedHead: import("./runtime/runtime-queue").RuntimePendingMessage | undefined;
      try {
        _dequeuedHead = await store.dequeueHead(key);
        // If dequeue returned undefined but we expected head, journal may have been concurrently cleared (e.g. delete) — stop
        if (!_dequeuedHead) return;
        // Verify head id matches (detect concurrent mutation)
        // If mismatch, we still continue — at-least-once ensures no loss, possible replay is acceptable per spec
      } catch (err) {
        // Dequeue persist failure -> head remains on disk for retry on next drain, do not lose acked message
        throw toStableRuntimeError(err);
      }
      if (this.queueSuspended.has(key)) {
        await this.consumeSuspendCool(key);
        return;
      }
    }
  }
  private isRuntimeEligible(): boolean {
    try {
      const policy = this.options.permissionPolicy !== undefined ? parseXacpxPermissionPolicy(this.options.permissionPolicy) : undefined;
      const interactiveAvailable = this.options.permissionInteractionCapable === true;
      return isEligibleForRuntime(policy, this.options.nonInteractivePermissions, interactiveAvailable);
    } catch {
      return false;
    }
  }
  private async handlePermissionRequest(payload: { logicalSessionId: string; sessionKey: string; requestId: string; toolCallId: string; title?: string; kind?: string; rawInput?: unknown; policyGeneration: number; workerGeneration: string; interactionId?: string; availableOutcomes?: Array<"allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel"> }): Promise<{ outcome: "allow_once" | "allow_always" | "reject_once" | "reject_always" | "cancel" }> {
    const key = payload.logicalSessionId;
    if (this.deleting.has(key) || this.shuttingDown) return { outcome: "reject_once" };
    const session = this.manager?.get(key);
    if (!session || !session.alive) return { outcome: "reject_once" };
    if (payload.workerGeneration !== session.ref.generation) return { outcome: "reject_once" };
    const sessionPerm = this.sessionPermissionState.get(session);
    const expectedGeneration = sessionPerm?.generation ?? this.permissionGeneration;
    if (payload.policyGeneration !== expectedGeneration) return { outcome: "reject_once" };
    if (this.options.onPermissionRequest) {
      try {
        const timeoutMs = this.options.permissionRequestTimeoutMs ?? 125_000;
        const res = await raceWithTimeout(this.options.onPermissionRequest(payload), timeoutMs, () => new Error("permission UI timeout"));
        // Re-check fencing after await (G → G+1 race)
        if (this.deleting.has(key) || this.shuttingDown) return { outcome: "reject_once" };
        const currentSession = this.manager?.get(key);
        if (!currentSession || currentSession.ref.generation !== payload.workerGeneration) return { outcome: "reject_once" };
        const currentExpectedGeneration = this.sessionPermissionState.get(currentSession)?.generation ?? this.permissionGeneration;
        if (payload.policyGeneration !== currentExpectedGeneration) return { outcome: "reject_once" };
        const outcome = res?.outcome;
        if (outcome !== "allow_once" && outcome !== "allow_always" && outcome !== "reject_once" && outcome !== "reject_always" && outcome !== "cancel") {
          return { outcome: "reject_once" };
        }
        return { outcome };
      } catch {
        return { outcome: "reject_once" };
      }
    }
    try {
      const effectiveMode = sessionPerm?.permissionMode ?? this.options.permissionMode;
      const effectivePolicyRaw = sessionPerm ? sessionPerm.permissionPolicy : this.options.permissionPolicy;
      const policy = effectivePolicyRaw !== undefined ? parseXacpxPermissionPolicy(effectivePolicyRaw) : undefined;
      const resolver = new RuntimePermissionResolver();
      const cfg = {
        generation: expectedGeneration,
        permissionMode: effectiveMode as "approve-all" | "approve-reads" | "deny-all",
        nonInteractivePermissions: (this.options.nonInteractivePermissions ?? "deny") as "deny" | "fail",
        ...(policy ? { permissionPolicy: policy } : {}),
      };
      const req = { sessionId: key, raw: { toolCall: { title: payload.title, kind: payload.kind, name: payload.title?.split(":")[0], input: payload.rawInput } }, inferredKind: payload.kind } as unknown as RuntimePermissionRequest;
      return resolver.safeResolve(cfg, req);
    } catch {
      return { outcome: "reject_once" };
    }
  }

  private async handleElicitationRequest(payload: RuntimeSessionElicitationRequestPayload, signal?: AbortSignal): Promise<RuntimeElicitationDecision> {
    const key = payload.logicalSessionId;
    if (this.deleting.has(key) || this.shuttingDown) return { action: "cancel" };
    const session = this.manager?.get(key);
    if (!session || !session.alive) return { action: "cancel" };
    // Session-generation fencing: a decision for a recycled session must never
    // reach the live prompt.
    if (payload.workerGeneration !== session.ref.generation) return { action: "cancel" };
    if (this.options.onElicitationRequest) {
      // The outbound call is cancellable by request id: when the agent
      // withdraws this single elicitation/create the bridge aborts the
      // daemon RPC and the broker unwinds instead of waiting out the
      // broker deadline with a live renderer.
      const cancelled = new AbortController();
      const onAbort = (): void => {
        if (!cancelled.signal.aborted) cancelled.abort(signal?.reason ?? new Error("elicitation cancelled by agent request"));
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
      try {
        const timeoutMs = this.options.elicitationRequestTimeoutMs ?? ELICITATION_RPC_TIMEOUT_MS;
        const decision = await raceWithTimeout(
          this.options.onElicitationRequest(payload, cancelled.signal),
          timeoutMs,
          () => new Error("elicitation UI timeout"),
        );
        // Re-check fencing after the await (session/generation/shutdown race).
        if (this.deleting.has(key) || this.shuttingDown) return { action: "cancel" };
        const currentSession = this.manager?.get(key);
        if (!currentSession || currentSession.ref.generation !== payload.workerGeneration) return { action: "cancel" };
        if (
          !decision
          || (decision.action !== "accept" && decision.action !== "decline" && decision.action !== "cancel")
        ) {
          return { action: "cancel" };
        }
        return decision;
      } catch {
        return { action: "cancel" };
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    }
    return { action: "cancel" };
  }

  private isMcpStale(last: { mcpCoordinatorSession?: string; mcpSourceHandle?: string } | undefined, requested: { mcpCoordinatorSession?: string; mcpSourceHandle?: string }): boolean {
    if (!last) return false;
    return (last.mcpCoordinatorSession ?? null) !== (requested.mcpCoordinatorSession ?? null) || (last.mcpSourceHandle ?? null) !== (requested.mcpSourceHandle ?? null);
  }

  private isStaleActiveForDrain(client: RuntimeSession | undefined): boolean {
    if (!client) return false;
    return client.lifecycle === "busy" || !!client.hasInFlight;
  }

  private isStaleActiveForInjectOrCheck(key: string, client: RuntimeSession | undefined, excludeCurrentTurn = false): boolean {
    const activeCount = this.activeTurns.get(key) ?? 0;
    const hasActive = excludeCurrentTurn ? activeCount > 1 : activeCount > 0;
    if (hasActive || this.draining.has(key)) return true;
    if (!client) return false;
    return client.lifecycle === "busy" || !!client.hasInFlight;
  }

  private async checkMcpStaleAndRotate(input: EngineSessionInput, forPromptActiveCheck: boolean): Promise<boolean> {
    const key = this.sessionKey(input);
    const requestedMcp = { mcpCoordinatorSession: input.mcpCoordinatorSession, mcpSourceHandle: input.mcpSourceHandle };
    const lastMcp = this.lastMcpIdentity.get(key);
    const isMcpStale = this.isMcpStale(lastMcp, requestedMcp);
    if (!isMcpStale) return false;
    const existingClient = this.manager?.get(key);
    if (!existingClient) {
      this.lastMcpIdentity.delete(key);
      return true;
    }
    const isActive = this.isStaleActiveForInjectOrCheck(key, existingClient, forPromptActiveCheck);
    if (isActive) {
      this.staleAfterTurn.add(key);
      throw new RuntimeError("RUNTIME_MCP_STALE", `MCP identity changed for session "${key}" while turn active; will rotate after settle`);
    }
    await existingClient.shutdown().catch((e) => { throw toTeardownError(key, e); });
    if (existingClient.lifecycle === "stopped") await this.manager?.release(key, existingClient).catch((e) => { throw toTeardownError(key, e); });
    else throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale MCP session for "${key}" did not reach stopped after shutdown`);
    this.lastMcpIdentity.delete(key);
    // The replacement session re-registers its (new-MCP) construction
    // identity on its first accepted ensure; drop the stale entry so the
    // construction check cannot double-rotate behind the MCP rotation.
    this.lastConstructionIdentity.delete(key);
    this.staleAfterTurn.delete(key);
    return true;
  }

  /**
   * Per-agent child environment for the Runtime (plan B1). Same resolver as
   * the CLI lane's spawn environment, but narrowed to the intentional
   * overlay: only keys the resolver added/changed (plus explicit clears
   * for xacpx-owned control keys it removed) cross into agentProcessEnv.
   * The inherited parent remainder stays out, so persisted session env
   * keeps its upstream precedence. `undefined` for drivers with no overlay
   * — the common case, and the only one with zero session-recycle churn on
   * host env drift. Upstream snapshots this at Runtime construction; it is
   * part of the immutable construction identity on both sides of the session
   * boundary.
   */
  private resolveAgentProcessEnv(input: EngineSessionInput): Record<string, string> | undefined {
    // One resolver invocation per call (see withSession's single snapshot).
    // The default path resolves overlay + provenance together, so even a
    // same-value intentional write (e.g. an explicit session model matching
    // an inherited ANTHROPIC_MODEL) rides above persisted session env. An
    // injected seam returns a bare env without provenance and falls back to
    // value-diff narrowing (tests only).
    const executionSettings: ClaudeExecutionSettings = {
      driver: input.driver ?? input.agent,
      settingsPolicy: input.settingsPolicy,
      model: input.model,
      ...(input.claudePluginStateRoot ? { pluginStateRoot: input.claudePluginStateRoot } : {}),
    };
    const resolved = this.options.resolveSpawnEnvironment
      ? narrowToAgentProcessEnvOverlay(this.options.resolveSpawnEnvironment(executionSettings))
      : resolveClaudeAgentProcessEnv(executionSettings);
    if (!input.agentEnv || Object.keys(input.agentEnv).length === 0) return resolved;
    return { ...(resolved ?? {}), ...input.agentEnv };
  }

  /**
   * Host-side mirror of the session's ensureIdentityKey (plan §3-R1): the
   * exact Runtime-construction fields the session treats as immutable launch
   * identity. Derived with the same rules as buildEnsureParams (runtime
   * agent name = acpxAgent ?? agent; overrides from agentArgv ?? rawCommand;
   * stateDir = runtimeStateRoot), so a key the session would accept always
   * matches the stored key. B1: the resolved agentProcessEnv overlay joins
   * the identity on both sides (via agentProcessEnvIdentityKey). The caller
   * MUST pass the same snapshot that buildEnsureParams receives for this
   * op — resolving twice would let a mid-flight settings mutation split
   * the recorded identity from the sent params. Mutable per-invocation
   * parameters (effort, resumeSessionId, permission snapshot) are excluded
   * on both sides; model feeds env resolution, so a model change that
   * alters the overlay recycles the session.
   */
  private constructionIdentityForInput(input: EngineSessionInput, agentProcessEnv: Record<string, string> | undefined): string {
    const runtimeAgentName = input.acpxAgent ?? input.agent;
    const overrideValue =
      input.agentArgv && input.agentArgv.length > 0
        ? [...input.agentArgv]
        : input.rawCommand
          ? input.rawCommand
          : undefined;
    return JSON.stringify([
      input.name,
      runtimeAgentName,
      input.cwd ?? null,
      this.sessionsDir(),
      overrideValue !== undefined ? { [runtimeAgentName]: overrideValue } : null,
      input.mcpCoordinatorSession ?? null,
      input.mcpSourceHandle ?? null,
      agentProcessEnvIdentityKey(agentProcessEnv),
      // acpx 0.21: the agent-child env policy is Runtime-construction state
      // on the engine side; a config change must recycle warm sessions.
      agentEnvListIdentityKey(this.options.agentEnvAllow),
      agentEnvListIdentityKey(this.options.agentEnvBlock),
      // CP-005: the Claude plugin set is construction state — enabling,
      // disabling or upgrading a plugin rotates the identity and the next
      // ensure recycles the warm session (history continuity preserved by
      // the existing resume path). Stripped sessions carry no key.
      claudePluginsIdentityKey(effectiveClaudePlugins(input, this.options.permissionMode), input.claudePluginsFingerprint),
      // P1-3: state root is construction state on both sides of the mirror.
      input.claudePluginStateRoot ?? null,
    ]);
  }

  private async checkConstructionStaleAndRotate(input: EngineSessionInput, agentProcessEnv: Record<string, string> | undefined): Promise<boolean> {
    const key = this.sessionKey(input);
    const requested = this.constructionIdentityForInput(input, agentProcessEnv);
    // Accepted identity wins; while the first ensure RPC is still
    // outstanding, fall back to its synchronously-published in-flight
    // identity so a drifted concurrent op fails fast exactly like the
    // settled path (the session itself would reject it), while an
    // identical op joins. Without the fallback the window between "session
    // alive/busy" and "ensure accepted" would look identity-free and let
    // drifted reuse slip through to a guaranteed session mismatch.
    const registered = this.lastConstructionIdentity.get(key) ?? this.ensureInFlightIdentity.get(key);
    if (!registered || registered === requested) return false;
    const existingClient = this.manager?.get(key);
    // Registered identity without a live session heals on the next ensure
    // (ensureSessionHandle re-registers after the session accepts).
    if (!existingClient) return false;
    const isActive = this.isStaleActiveForInjectOrCheck(key, existingClient, false);
    if (isActive) {
      this.staleAfterTurn.add(key);
      throw new RuntimeError("RUNTIME_IDENTITY_STALE", `construction identity changed for session "${key}" while turn active; will rotate after settle`);
    }
    await existingClient.shutdown().catch((e) => { throw toTeardownError(key, e); });
    if (existingClient.lifecycle === "stopped") await this.manager?.release(key, existingClient).catch((e) => { throw toTeardownError(key, e); });
    else throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale construction session for "${key}" did not reach stopped after shutdown`);
    this.lastConstructionIdentity.delete(key);
    this.staleAfterTurn.delete(key);
    return true;
  }

  /**
   * Local sibling-alias handoff for one shared physical acpx session. Two
   * logical aliases with the same sessionKey/cwd/agent identity share one
   * physical fence by design ("shared-physical aliases contend for one
   * fence"), but the session registry is logical-keyed and cannot tell "my
   * own sibling's live admitted fence" from cross-host stale ownership —
   * without this check the newcomer burns the cross-host self-discharge
   * wait (up to 90s) and refuses, even though the owner is provably our
   * own session. The fence itself is never relaxed and no second owner is
   * ever spawned: idle sibling → verified shutdown + release under the
   * sibling's mapping (retires the shared fence generation-guarded) before
   * this key acquires; busy sibling → fail fast so the caller retries after
   * the sibling settles, at which point the idle path hands off.
   */
  private async checkSiblingPhysicalOwnerAndHandoff(input: EngineSessionInput): Promise<boolean> {
    const key = this.sessionKey(input);
    const requested = this.physicalFenceKeyForInput(input);
    const sibling = this.manager?.findSiblingPhysicalOwner(requested, key);
    if (!sibling) return false;
    const siblingActive =
      this.isStaleActiveForInjectOrCheck(sibling.logicalKey, sibling.client, false) ||
      sibling.client.lifecycle === "cooling";
    if (siblingActive) {
      throw new RuntimeError("RUNTIME_PHYSICAL_OWNER_BUSY", `physical session for "${key}" is owned by warm sibling session "${sibling.logicalKey}" with an active turn; retry after it settles`);
    }
    await sibling.client.shutdown().catch((e) => { throw toTeardownError(key, e); });
    if (sibling.client.lifecycle === "stopped") await this.manager?.release(sibling.logicalKey, sibling.client).catch((e) => { throw toTeardownError(key, e); });
    else throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `sibling session for "${key}" did not reach stopped after shutdown`);
    this.lastConstructionIdentity.delete(sibling.logicalKey);
    return true;
  }

  private async ensureRuntimeSession(input: EngineSessionInput): Promise<RuntimeSession> {
    if (this.lifecycle !== "started") {
      throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is not started");
    }
    if (!this.isRuntimeEligible()) {
      throw new RuntimeError("RUNTIME_ENGINE_UNSUPPORTED", "runtime ineligible: nonInteractivePermissions=fail or escalate policy requires CLI");
    }
    if (!this.manager) {
      throw new RuntimeSessionUnavailableError("RuntimeEngine has no session manager (session entry not built)");
    }
    // G2 physical single-owner (plan §43 / review G2): STABLE physical fence key.
    // The durable ownership fence MUST be stable across:
    //   - before vs after acpx record creation (R does not exist yet → R exists)
    //   - two logical aliases sharing the same physical acpx session
    // Using `recordId` when found and `logicalKey` when absent caused a
    // namespace drift: Host A claims L.json, creates R, crashes; Host B
    // looks up R → claims R.json and spawns a second owner while A's
    // adapter tree is still unverified. Fix: hash the normalized physical
    // identity (sessionKey + cwd + agentCommand) — computable before the
    // record exists and identical after.
    const logicalKey = this.sessionKey(input);
    const existing = this.acquiring.get(logicalKey);
    if (existing) return existing;

    // Same-key single-flight MUST be published before the first await. The
    // disk lookup below is async: if two cold same-key requests raced past
    // the `existing` check before the map was filled, both would reach
    // manager.acquire(); one would win the O_EXCL fence claim while the
    // other — which should have joined the same initialization — fails.
    // Also note the identity-guarded delete below: without it an earlier
    // settle could erase a newer caller's entry and widen the race.
    const manager = this.manager;
    const acquire = (async (): Promise<RuntimeSession> => {
      // Fail-closed validation: an unreadable store blocks spawn (G4). This
      // runs before the fence claim so we never spawn over unverifiable
      // ownership evidence.
      const recordLookup = await findAcpSessionRecordId(input, this.sessionsDir());
      if (recordLookup.kind === "failed") {
        throw new RuntimeError(
          "RUNTIME_INIT_FAILED",
          `cannot verify physical session identity on disk: ${recordLookup.error.message}`,
        );
      }
      const physicalFenceKey = this.physicalFenceKeyForInput(input);
      const client = await manager.acquire(logicalKey, physicalFenceKey);
      if (recordLookup.kind === "found") {
        this.recordIds.set(logicalKey, recordLookup.recordId);
      }
      return client;
    })();
    this.acquiring.set(logicalKey, acquire);
    try {
      return await acquire;
    } finally {
      if (this.acquiring.get(logicalKey) === acquire) {
        this.acquiring.delete(logicalKey);
      }
    }
  }
  /**
   * Deterministic physical session fence key (G2); delegates to the exported
   * physicalFenceKeyForSession so tests use the identical namespace.
   */
  private physicalFenceKeyForInput(input: EngineSessionInput): string {
    return physicalFenceKeyForSession(input);
  }
  private assertLocalExecutionTarget(input: EngineSessionInput): void {
    if (!input.executionInstanceId) return;
    throw new RuntimeError(
      "RUNTIME_ENGINE_UNSUPPORTED",
      `remote-execution-unsupported: execution instance "${input.executionInstanceId}" requires a remote runtime transport`,
    );
  }
  private async withSession<T>(input: EngineSessionInput, run: (client: RuntimeSession, agentProcessEnv: Record<string, string> | undefined) => Promise<T>, options?: { existingSessionOnly?: boolean }): Promise<T> {
    this.assertLocalExecutionTarget(input);
    const key = this.sessionKey(input);
    const _lifecycleEpochAtEntry = this.deleteGenerations.get(key) ?? 0;
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    this.assertLifecycleEpoch(key, _lifecycleEpochAtEntry);
    const physicalKey = this.physicalFenceKeyForInput(input);
    this.physicalBusinessOps.set(physicalKey, (this.physicalBusinessOps.get(physicalKey) ?? 0) + 1);
    this.incBusinessOp(key);
    let client: RuntimeSession | undefined;
    try {
      let agentProcessEnv: Record<string, string> | undefined;
      if (options?.existingSessionOnly) {
        const existing = this.manager?.get(key);
        if (!existing || !existing.alive || !existing.isBootstrapVerified) {
          throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `runtime session for "${key}" is not warm`);
        }
        if (existing.lifecycle === "busy" || existing.lifecycle === "cooling" || existing.lifecycle === "failed" || existing.lifecycle === "stopped" || existing.hasInFlight > 0) {
          throw new RuntimeError("RUNTIME_COMPACT_BUSY", `runtime session for "${key}" is busy`);
        }
        if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
          throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
        }
        client = existing;
      } else {
      agentProcessEnv = this.resolveAgentProcessEnv(input);
      try {
        await this.checkMcpStaleAndRotate(input, false);
        // Construction-identity drift (hot-updated agent command / workspace
        // cwd) rotates the warm session BEFORE acquire: the session would
        // otherwise fail closed on every subsequent ensure until TTL.
        await this.checkConstructionStaleAndRotate(input, agentProcessEnv);
        // owned by another local logical key must be handed off BEFORE
        // acquire, or the newcomer mistakes our own live fence for
        // cross-host stale ownership and burns the discharge wait.
        await this.checkSiblingPhysicalOwnerAndHandoff(input);
        this.assertLifecycleEpoch(key, _lifecycleEpochAtEntry);
        const existingTimer = this.idleTimers.get(key);
        if (existingTimer) {
          clearTimeout(existingTimer);
          this.idleTimers.delete(key);
        }
        this.assertLifecycleEpoch(key, _lifecycleEpochAtEntry);
        client = await this.ensureRuntimeSession(input);
        if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
          try {
            await client.terminate().catch((e) => { throw toTeardownError(key, e); });
            if (client.lifecycle === "stopped") {
              await this.manager?.release(key, client).catch((e) => { throw toTeardownError(key, e); });
            } else {
              throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `ghost session for "${key}" did not reach stopped after terminate`);
            }
          } catch (termErr) {
            if (termErr instanceof RuntimeError && termErr.code === "RUNTIME_WORKER_TEARDOWN_PENDING") throw termErr;
            throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `ghost session teardown failed for "${key}": ${termErr instanceof Error ? termErr.message : String(termErr)}`);
          }
          throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
        }
        this.lastMcpIdentity.set(key, { mcpCoordinatorSession: input.mcpCoordinatorSession, mcpSourceHandle: input.mcpSourceHandle });
      } catch (error) {
        if (error instanceof RuntimeError) throw error;
        if (error instanceof RuntimeSessionTeardownPendingError) {
          this.assertLifecycleEpoch(key, _lifecycleEpochAtEntry);
          // A cooling session needs room to finish stopping before the retry
          // proceeds or fails closed. freeWarmProcess returns while its session
          // still cools, and Windows Job teardown costs an order of magnitude
          // more than a POSIX process-group signal. The flat 300ms budget
          // expired mid-teardown and failed the prompt that follows an archive.
          // Windows waits on the bound waitForSessionQuiescence already uses;
          // POSIX keeps 300ms.
          const graceMs =
            process.platform === "win32" ? (this.options.sessionQuiescenceTimeoutMs ?? 8_000) : 300;
          const start = Date.now();
          while (Date.now() - start < graceMs) {
            const existing = this.manager?.get(key);
            if (!existing || (existing.lifecycle !== "cooling" && existing.lifecycle !== "failed")) break;
            const { promise, resolve } = Promise.withResolvers<void>();
            setTimeout(resolve, 20);
            await promise;
          }
          const still = this.manager?.get(key);
          if (still && (still.lifecycle === "cooling" || still.lifecycle === "failed")) {
            throw new RuntimeError(error.code, error.message);
          }
          this.assertLifecycleEpoch(key, _lifecycleEpochAtEntry);
          try {
            client = await this.ensureRuntimeSession(input);
            if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
              try {
                await client.terminate().catch((e) => { throw toTeardownError(key, e); });
                if (client.lifecycle === "stopped") {
                  await this.manager?.release(key, client).catch((e) => { throw toTeardownError(key, e); });
                } else {
                  throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `ghost session for "${key}" did not reach stopped after terminate`);
                }
              } catch (termErr) {
                if (termErr instanceof RuntimeError && termErr.code === "RUNTIME_WORKER_TEARDOWN_PENDING") throw termErr;
                throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `ghost session teardown failed for "${key}": ${termErr instanceof Error ? termErr.message : String(termErr)}`);
              }
              throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
            }
            this.lastMcpIdentity.set(key, { mcpCoordinatorSession: input.mcpCoordinatorSession, mcpSourceHandle: input.mcpSourceHandle });
          } catch (retryError) {
            if (retryError instanceof RuntimeError) throw retryError;
            if (retryError instanceof RuntimeSessionTeardownPendingError) {
              throw new RuntimeError(retryError.code, retryError.message);
            }
            throw new RuntimeSessionUnavailableError(retryError instanceof Error ? retryError.message : String(retryError));
          }
        } else {
          throw new RuntimeSessionUnavailableError(error instanceof Error ? error.message : String(error));
        }
      }
      }
      try {
        client.lifecycle = "busy";
        const result = await run(client, agentProcessEnv);
        return result;
      } catch (error) {
        if (error instanceof RuntimeSessionCrashError) {
          if (client) client.lifecycle = "failed";
        } else if (error instanceof RuntimeSessionRpcError && error.code === "RUNTIME_WORKER_POISONED_INIT") {
          // Poisoned-init (session refuses every future ensure after its first
          // initialization failed): warm reuse would break the session until
          // TTL/daemon restart. Recycle the session — terminate + release under
          // the existing fence lifecycle — so the next request spawns a fresh
          // session. The original poisoned error still propagates to the caller.
          await this.recyclePoisonedSession(key, client);
        }
        throw toStableRuntimeError(error);
      } finally {
        if (client && client.lifecycle === "busy") {
          client.lifecycle = client.isBootstrapVerified ? "ready" : "starting";
        }
      }
    } finally {
      this.decBusinessOp(key);
      let staleError: unknown;
      if (!this.hasActiveTurn(key) && this.staleAfterTurn.has(key)) {
        this.lastConstructionIdentity.delete(key);
        this.staleAfterTurn.delete(key);
        const staleClient = this.manager?.get(key);
        if (staleClient) {
          try {
            await staleClient.shutdown();
          } catch (e) {
            staleError = toTeardownError(key, e);
          }
          if (!staleError) {
            if (staleClient.lifecycle === "stopped") {
              try {
                await this.manager?.release(key, staleClient);
              } catch (e) {
                staleError = toTeardownError(key, e);
              }
            } else {
              staleError = new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale MCP session for "${key}" did not reach stopped after shutdown`);
            }
          }
          if (!staleError) this.lastMcpIdentity.delete(key);
        }
      }
      try {
        if (this.queueStore && await this.queueStore.hasPending(key)) {
          const latest = this.sessionCatalog.get(key) ?? input;
          if (latest) this.kickDrain(latest).catch(() => {});
        } else if (client && client.alive && (client.lifecycle === "idle" || client.lifecycle === "ready") && !this.hasActiveTurn(key)) {
          this.scheduleIdleTtl(key, client);
        }
      } catch {}
      const remainingPhysicalOps = (this.physicalBusinessOps.get(physicalKey) ?? 1) - 1;
      if (remainingPhysicalOps > 0) this.physicalBusinessOps.set(physicalKey, remainingPhysicalOps);
      else this.physicalBusinessOps.delete(physicalKey);
      if (staleError) throw staleError;
    }
  }

  /**
   * Recycle a session whose runtime initialization poisoned it: the session
   * sets initFailed and refuses every subsequent ensure, so the only healthy
   * path is terminate + release (under the existing fence lifecycle) and a
   * fresh session on the next request. Best-effort by design — a concurrent
   * caller may already have terminated/released the same client, and a
   * cooling session self-heals through the RuntimeSessionTeardownPending retry path
   * in withSession. The caller's original error is unaffected either way.
   */
  private async recyclePoisonedSession(key: string, client: RuntimeSession | undefined): Promise<void> {
    if (!client || !client.alive) return;
    try {
      await client.terminate();
      if (client.lifecycle === "stopped") {
        await this.manager?.release(key, client);
        this.lastConstructionIdentity.delete(key);
      }
    } catch {
      // Swallowed deliberately: recycle must not mask the poisoned-init error
      // that is about to propagate to the caller.
    }
  }
  private buildEnsureParams(input: EngineSessionInput, agentProcessEnv: Record<string, string> | undefined, options?: { resumeSessionId?: string }) {
    // Exact structured argv / raw command (plan §35 / G8): when xacpx resolved an explicit
    // argv or raw command string, runtimeAgentName (acpxAgent ?? agent) is the registry alias.
    const runtimeAgentName = input.acpxAgent ?? input.agent;
    const overrideValue =
      input.agentArgv && input.agentArgv.length > 0
        ? [...input.agentArgv]
        : input.rawCommand
          ? input.rawCommand
          : undefined;
    const effectivePermissionMode = input.permissionMode ?? this.options.permissionMode;
    const rawPermissionPolicy = input.permissionMode !== undefined ? input.permissionPolicy : this.options.permissionPolicy;
    const effectivePermissionPolicy = rawPermissionPolicy === null ? undefined : rawPermissionPolicy;
    // agentProcessEnv arrives as the op's single construction snapshot (see
    // withSession): never re-resolve here, or params could split from the
    // recorded identity under a mid-flight settings mutation.
    return {
      logicalSessionId: this.sessionKey(input),
      sessionKey: input.name,
      agent: runtimeAgentName,
      cwd: input.cwd,
      stateDir: this.sessionsDir(),
      permissionMode: effectivePermissionMode,
      ...(effectivePermissionPolicy !== undefined ? { permissionPolicy: effectivePermissionPolicy } : {}),
      ...(input.threadPermissionMode ? { threadPermissionMode: input.threadPermissionMode } : {}),
      ...(input.autoReviewSession ? { autoReviewSession: true } : {}),
      ...(overrideValue !== undefined ? { agentOverrides: { [runtimeAgentName]: overrideValue } } : {}),
      ...(this.options.nonInteractivePermissions ? { nonInteractivePermissions: this.options.nonInteractivePermissions } : {}),
      ...(options?.resumeSessionId ? { resumeSessionId: options.resumeSessionId } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(this.permissionGeneration > 0 ? { permissionGeneration: this.permissionGeneration } : {}),
      ...(input.mcpCoordinatorSession ? { mcpCoordinatorSession: input.mcpCoordinatorSession } : {}),
      ...(input.mcpSourceHandle ? { mcpSourceHandle: input.mcpSourceHandle } : {}),
      // G9 truthful capability: the session advertises ACP form elicitation
      // ONLY when the daemon has a real form-capable channel. Otherwise the
      // session advertises nothing and the agent is never told it can ask.
      ...(this.options.elicitationInteractionCapable === true ? { elicitationModes: ["form"] as const } : { elicitationModes: [] as const }),
      // B1: child-only overlay, resolved once above so params and the
      // identity mirror observe the same snapshot.
      ...(agentProcessEnv ? { agentProcessEnv } : {}),
      // acpx 0.21 agent-child env policy: engine-level and constant for the
      // engine's lifetime, forwarded to every session so the Runtime
      // construction and the identity mirror agree.
      ...(this.options.agentEnvAllow !== undefined ? { agentProcessEnvAllow: this.options.agentEnvAllow } : {}),
      ...(this.options.agentEnvBlock !== undefined ? { agentProcessEnvBlock: this.options.agentEnvBlock } : {}),
      // CP-005: forward the (already stripped) Claude plugin set. The
      // session worker re-checks nothing here — identity above guarantees
      // the params and the recorded identity describe the same set.
      ...(effectiveClaudePlugins(input, this.options.permissionMode)
        ? {
            claudePlugins: effectiveClaudePlugins(input, this.options.permissionMode),
            ...(input.claudePluginsFingerprint ? { claudePluginsFingerprint: input.claudePluginsFingerprint } : {}),
          }
        : {}),
      ...(input.claudePluginStateRoot ? { claudePluginStateRoot: input.claudePluginStateRoot } : {}),
      // P1-1: the driver discriminant must survive managed aliases
      // (`xacpx-managed-claude-<hash>`) so the native layer can tell a
      // Claude session from its runtime alias.
      ...(input.driver ? { driver: input.driver } : {}),
    };
  }

  private async ensureSessionHandle(
    input: EngineSessionInput,
    client: RuntimeSession,
    agentProcessEnv: Record<string, string> | undefined,
    options?: { resumeSessionId?: string },
  ): Promise<{ acpxRecordId?: string }> {
    const key = this.sessionKey(input);
    // Same snapshot as the params below: the recorded identity always
    // describes what this RPC actually sends the session.
    const identity = this.constructionIdentityForInput(input, agentProcessEnv);
    // Visible synchronously to concurrent rotation checks: the accepted
    // entry below only lands after the ensure RPC round-trips, but the
    // session is already alive/busy by then.
    this.ensureInFlightIdentity.set(key, identity);
    try {
      const request = client.request<{ sessionKey: string; acpxRecordId?: string; agentSessionId?: string }>(
        "ensure",
        {
          ...this.buildEnsureParams(input, agentProcessEnv, options),
          workerGeneration: client.ref.generation,
        },
      );
      const timeoutMs = this.options.sessionInitTimeoutMs ?? 120_000;
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(async () => {
          timedOut = true;
          const deadline = Date.now() + (this.options.sessionQuiescenceTimeoutMs ?? 8_000);
          let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            client.shutdown().catch(() => {}),
            new Promise<void>((resolve) => {
              cleanupTimer = setTimeout(resolve, Math.max(0, deadline - Date.now()));
              cleanupTimer.unref?.();
            }),
          ]);
          if (cleanupTimer) clearTimeout(cleanupTimer);
          reject(new RuntimeError("RUNTIME_SESSION_INIT_TIMEOUT", `session initialization timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      });
      let handle: { sessionKey: string; acpxRecordId?: string; agentSessionId?: string };
      try {
        handle = await Promise.race([request, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (timedOut) throw new RuntimeError("RUNTIME_SESSION_INIT_TIMEOUT", `session initialization timed out after ${timeoutMs}ms`);
      if (handle.acpxRecordId) {
        this.recordIds.set(key, handle.acpxRecordId);
      }
      // The session accepted these params: record the construction identity it
      // now owns, so later warm reuse can detect drift without asking the
      // session (which would fail closed on every call until TTL).
      this.lastConstructionIdentity.set(key, identity);
      const effectiveMode = input.permissionMode ?? this.options.permissionMode;
      const rawEffectivePolicy = input.permissionMode !== undefined ? input.permissionPolicy : this.options.permissionPolicy;
      const effectivePolicy = rawEffectivePolicy === null ? undefined : rawEffectivePolicy;
      const permissionSignature = JSON.stringify([effectiveMode, effectivePolicy ?? null, input.threadPermissionMode ?? null]);
      const recordedPermission = this.sessionPermissionState.get(client);
      if (!recordedPermission) {
        this.sessionPermissionState.set(client, {
          signature: permissionSignature,
          generation: this.permissionGeneration,
          permissionMode: effectiveMode,
          ...(effectivePolicy !== undefined ? { permissionPolicy: effectivePolicy } : {}),
          threadPermissionMode: input.threadPermissionMode ?? null,
        });
      } else if (recordedPermission.signature !== permissionSignature) {
        const nextGen = Math.max(this.permissionGeneration, recordedPermission.generation) + 1;
        await client.request<{ generation: number; accepted: boolean }>("permission.update", {
          generation: nextGen,
          permissionMode: effectiveMode,
          threadPermissionMode: input.threadPermissionMode ?? null,
          nonInteractivePermissions: this.options.nonInteractivePermissions,
          ...(effectivePolicy !== undefined
            ? { permissionPolicy: effectivePolicy }
            : { permissionPolicy: null, clearPermissionPolicy: true }),
        });
        this.sessionPermissionState.set(client, {
          signature: permissionSignature,
          generation: nextGen,
          permissionMode: effectiveMode,
          ...(effectivePolicy !== undefined ? { permissionPolicy: effectivePolicy } : {}),
          threadPermissionMode: input.threadPermissionMode ?? null,
        });
      }
      // Setup-response commands exist only in this session's status; report
      // them right after the session accepts so every business op (a turn, a
      // mode change, a catalog read) sees them even when the Agent never emits
      // `available_commands_update`.
      await this.reportSetupCommands(input, client);
      return handle;
    } finally {
      // Guarded: a concurrent newer ensure may have published its own
      // in-flight identity while this RPC was outstanding.
      if (this.ensureInFlightIdentity.get(key) === identity) this.ensureInFlightIdentity.delete(key);
    }
  }

  /** Publish the Agent's command advertisement that came back in the ACP
   *  session setup response. Live `available_commands_update` frames arrive as
   *  session updates; a setup-response list is only visible through `status`,
   *  so it is read once per warm session and reported through the same host
   *  seam (never overwriting a newer live list). */
  private async reportSetupCommands(input: EngineSessionInput, client: RuntimeSession): Promise<void> {
    if (this.setupCommandsRead.has(client)) return;
    try {
      const status = await client.request<{ availableCommands?: AgentCommand[] }>("status");
      // Only a completed read counts: a transient failure must not latch the
      // session as already-read and hide its commands forever.
      this.setupCommandsRead.add(client);
      if (Array.isArray(status?.availableCommands)) this.reportAgentCommands(input, status.availableCommands);
    } catch {
      // A best-effort read: without it the cache simply stays as it was.
    }
  }

  /** One report per distinct advertisement, so a live frame and the setup
   *  read cannot deliver the same list twice or in the wrong order. */
  private reportAgentCommands(input: EngineSessionInput, commands: readonly AgentCommand[]): void {
    const key = this.sessionKey(input);
    const signature = JSON.stringify(commands.map((command) =>
      [command.name, command.description, command.hasInput, command.kind]));
    if (this.reportedAgentCommands.get(key) === signature) return;
    this.reportedAgentCommands.set(key, signature);
    this.options.onAgentCommands?.(input, [...commands]);
  }

  async hasSession(input: EngineSessionInput): Promise<{ exists: boolean }> {
    this.assertLocalExecutionTarget(input);
    // Record lookup must NOT heat a cold session (plan §39).
    const key = this.sessionKey(input);
    if (this.manager?.isWarm(key)) {
      return { exists: true };
    }
    if (this.recordIds.has(key)) {
      return { exists: true };
    }
    const lookup = await findAcpSessionRecordId(input, this.sessionsDir());
    if (lookup.kind === "found") {
      this.recordIds.set(key, lookup.recordId);
      return { exists: true };
    }
    if (lookup.kind === "failed") {
      // I/O uncertainty is NOT absence — /session attach must not be told
      // "session not found" when the filesystem is unreadable.
      throw new RuntimeError(
        "RUNTIME_INIT_FAILED",
        `cannot determine session existence for "${input.name}": ${lookup.error.message}`,
      );
    }
    return { exists: false };
  }

  async tailSessionHistory(input: EngineSessionInput & { lines: number }): Promise<{ text: string }> {
    this.assertLocalExecutionTarget(input);
    const recordId = await this.resolveRecordId(input);
    if (!recordId) return { text: "" };
    let record: AcpSessionRecord | undefined;
    try {
      record = await new AcpSessionStore(this.sessionsDir()).load(recordId);
    } catch (error) {
      // Corrupt or unreadable record: surface the failure instead of pretending
      // there is no history.
      throw new RuntimeError(
        "RUNTIME_INIT_FAILED",
        `cannot read session history for record "${recordId}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!record) return { text: "" };
    const history = extractConversationEntries(record as unknown as Record<string, unknown>);
    const visible = input.lines === 0 ? history : history.slice(Math.max(0, history.length - input.lines));
    return { text: visible.map((entry) => entry.textPreview).join("\n") };
  }

  /**
   * Agent-level discovery: the live session's own ACP `session/list` when a
   * session is warm, otherwise the sessions this daemon already knows for the
   * requested workspace. Returning undefined means "nothing native to list",
   * so the caller keeps serving the query from the legacy CLI lane.
   */
  async listAgentSessions(input: EngineListInput): Promise<AgentSessionListResult | undefined> {
    const filterCwd = input.filterCwd ?? input.cwd;
    // `session/list` is answered by ONE agent, so only a session launched for the
    // requested agent may answer it; anything else is a different catalog.
    const acceptedAgents = new Set(
      [input.agent, input.acpxAgent, input.agentCommand, input.rawCommand]
        .filter((value): value is string => typeof value === "string" && value.length > 0),
    );
    const knowsAgent = (candidate: { agent?: string; command?: string }): boolean =>
      [candidate.agent, candidate.command]
        .some((value) => typeof value === "string" && acceptedAgents.has(value));
    const sameCwd = (cwd: string | undefined): boolean =>
      !filterCwd || !cwd || normalizePathForComparison(cwd) === normalizePathForComparison(filterCwd);
    // One launch can be described as the bare driver, the registry agent, or the
    // resolved argv; the record and the catalog each keep a different one.
    const commandOf = (command: string | string[] | undefined): string | undefined =>
      Array.isArray(command) ? (command.length > 0 ? command.join(" ") : undefined) : command;

    const warmKey = [...this.sessionCatalog.entries()].find(
      ([key, session]) =>
        this.manager?.get(key)?.alive === true
        && knowsAgent({ agent: session.agent, command: commandOf(session.agentCommand ?? session.agentArgv) })
        && sameCwd(session.cwd),
    )?.[0];
    if (warmKey) {
      try {
        const listing = await this.manager!.get(warmKey)!.request<{
          sessions?: AgentSessionListResult["sessions"];
          nextCursor?: string | null;
        }>("listSessions", { ...(input.cursor ? { cursor: input.cursor } : {}) });
        return {
          source: "agent",
          sessions: listing?.sessions ?? [],
          ...(input.cursor ? { cursor: input.cursor } : {}),
          ...(listing?.nextCursor ? { nextCursor: listing.nextCursor } : {}),
        };
      } catch {
        // The agent may not implement `session/list`; fall through to what this
        // daemon already knows and let the caller fall back to the CLI lane.
      }
    }
    const records = (await new AcpSessionStore(this.sessionsDir()).list()).filter(
      (record) =>
        knowsAgent({ agent: record.agent, command: commandOf(record.agentCommand) })
        && sameCwd(record.cwd),
    );
    if (records.length === 0) return undefined;
    return {
      source: "agent",
      sessions: records.map((record) => ({
        sessionId: record.acpSessionId,
        cwd: record.cwd,
        updatedAt: record.updatedAt,
      })),
      ...(filterCwd ? { cwd: filterCwd } : {}),
    };
  }

  /**
   * Run one session operation that first ensures the session, dropping a saved model or
   * reasoning effort the agent does not advertise.
   *
   * Both are per-session overrides the Runtime replays on a cold session. A Bot (or a
   * session) can outlive the agent's support for them — the model through a swapped
   * adapter, the effort through an agent that stopped advertising that level — and
   * either one otherwise makes the session permanently uncreatable. Retrying without
   * the rejected override lets the agent use its own default instead.
   *
   * The model retry must go back through `withSession`: a failed model application
   * poisons that session (`RUNTIME_WORKER_POISONED_INIT`) because the adapter may retain a
   * native ACP owner it cannot prove dead, and `withSession` recycles it so the retry
   * lands on a fresh one.
   */
  private async withEnsuredSession<T>(
    input: EngineSessionInput,
    run: (client: RuntimeSession, agentProcessEnv: Record<string, string> | undefined) => Promise<T>,
    options?: { resumeSessionId?: string },
  ): Promise<T> {
    const attempt = (overrides: { model?: string; effort?: string }) => {
      // Spread `overrides` LAST and always carry both keys: `{...input, model}` would keep
      // `input.effort` (the very value being rejected) and the retry would fail again.
      const attemptInput: EngineSessionInput = { ...input, model: overrides.model, effort: overrides.effort };
      return this.withSession(attemptInput, async (client, agentProcessEnv) => {
        await this.ensureSessionHandle(attemptInput, client, agentProcessEnv, options);
        return await run(client, agentProcessEnv);
      });
    };
    const current = { model: input.model, effort: input.effort };
    try {
      return await attempt(current);
    } catch (error) {
      const message = error instanceof Error ? error.message : null;
      const modelRejected = !!current.model?.trim() && isModelNotAdvertisedError(message);
      const effortRejected = !!current.effort?.trim() && isEffortNotAdvertisedError(message);
      if (!modelRejected && !effortRejected) throw error;
      // Drop whichever override the agent refused and retry once. Dropping the model also
      // re-initializes the session, so a rejected effort can surface on that retry and
      // needs a second drop; a rejected effort on its own needs only one.
      try {
        return await attempt({ model: modelRejected ? undefined : current.model });
      } catch (retryError) {
        const retryMessage = retryError instanceof Error ? retryError.message : null;
        if (!modelRejected || !current.effort?.trim() || !isEffortNotAdvertisedError(retryMessage)) {
          throw retryError;
        }
        return await attempt({});
      }
    }
  }

  async ensureSession(input: EngineSessionInput): Promise<Record<string, never>> {
    this.assertLocalExecutionTarget(input);
    this.sessionCatalog.set(this.sessionKey(input), input);
    await this.withEnsuredSession(input, async () => ({}));
    // PR6: after ensure, if durable queue has pending items (bridge restart recovery), kick drain
    try {
      if (this.queueStore && await this.queueStore.hasPending(this.sessionKey(input))) {
        this.kickDrain(input).catch(() => {});
      }
    } catch {}
    return {};
  }

  async resumeAgentSession(input: EngineSessionInput & { agentSessionId: string }): Promise<Record<string, never>> {
    this.assertLocalExecutionTarget(input);
    this.sessionCatalog.set(this.sessionKey(input), input);
    await this.withEnsuredSession(input, async () => ({}), { resumeSessionId: input.agentSessionId });
    return {};
  }
  async prompt(
    input: EnginePromptInput,
    onEvent?: (event: EnginePromptStreamEvent) => void,
  ): Promise<{ text: string }> {
    if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    this.assertLocalExecutionTarget(input);
    const key = this.sessionKey(input);
    const _lifecycleEpochAtEntry = this.deleteGenerations.get(key) ?? 0;
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
      throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
    }
    // Mark the turn active IMMEDIATELY so preflight on concurrent policy
    // updates detects the in-flight turn and fails closed (plan §32).
    // Must be before any await so the busy flag is synchronously visible to concurrent updatePermissionPolicy.
    this.incActiveTurn(key);
    this.sessionCatalog.set(key, input);    // Archive suspend: a direct prompt resumes a suspended durable queue (first post-archive use).
    // G6: persist first, then memory. Fail-closed on persist error.
    try {
      await this.getQueueStore().setSuspended(key, false);
      if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
        throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
      }
      this.queueSuspended.delete(key);
      this.queueSuspendReasons.delete(key);
      await this.checkMcpStaleAndRotate(input, true);
      if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
        throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
      }
    } catch (err) {
      this.decActiveTurn(key);
      throw err;
    }
    const _deleteGenAtStart = _lifecycleEpochAtEntry;
    let releaseTurn: (() => void) | undefined;
    try {
      releaseTurn = await this.acquireTurnLease(key);
    } catch (e) {
      this.decActiveTurn(key);
      throw e;
    }
    if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _deleteGenAtStart) {
      this.decActiveTurn(key);
      releaseTurn?.();
      throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
    }
    try {
      const result = await this.executeRuntimeTurn(input, input.text, { onEvent, media: input.media, toolEventMode: input.toolEventMode, toolEvents: input.toolEvents, ...(input.interactionId ? { interactionId: input.interactionId } : {}) });
      return result;
    } finally {
      try {
        this.decActiveTurn(key);
      // PR8: retire stale MCP session after the active turn has truly settled (activeTurns cleared) — fail-closed on teardown uncertainty
      if (this.staleAfterTurn.has(key)) {
        this.lastConstructionIdentity.delete(key);
        this.staleAfterTurn.delete(key);
        const staleClient = this.manager?.get(key);
        if (staleClient) {
          await staleClient.shutdown().catch((e) => { throw toTeardownError(key, e); });
          if (staleClient.lifecycle === "stopped") await this.manager?.release(key, staleClient).catch((e) => { throw toTeardownError(key, e); });
          else throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale MCP session for "${key}" did not reach stopped after shutdown`);
          this.lastMcpIdentity.delete(key);
        }
      }
      // Check queue before coolPending — even if no client, need to drain B
      let hasPending = false;
      try {
        hasPending = !!(this.queueStore && await this.queueStore.hasPending(key));
      } catch {}
      if (hasPending) {
        const latest = this.sessionCatalog.get(key) ?? input;
        this.kickDrain(latest).catch(() => {});
      } else {
        const client = this.manager?.get(key);
        if (client) {
          if (this.coolPending.has(key)) {
          this.coolPending.delete(key);
          await client.terminate().catch((error) => {
            throw toTeardownError(key, error);
          });
          client.lifecycle = "stopped";
          await this.manager?.release(key, client);
        } else if (client.alive && (client.lifecycle === "idle" || client.lifecycle === "ready")) {
          this.scheduleIdleTtl(key, client);
        }
      }
    }
      } finally {
        releaseTurn?.();
      }
    }
  }
  async injectMessage(input: EngineInjectInput): Promise<{ status: "queued"; modeUsed: "queue"; queueItemId: string }> {
    this.assertLocalExecutionTarget(input);
    this.assertPermissionPlaneHealthy();
    if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    const key = this.sessionKey(input);
    const _lifecycleEpochAtEntry = this.deleteGenerations.get(key) ?? 0;
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
      throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
    }
    // Steer/interrupt remain unsupported until same-turn behavior is proven
    if (input.mode === "steer" || input.mode === "interrupt") {
      throw new RuntimeError(
        "RUNTIME_ENGINE_UNSUPPORTED",
        `injectMessage mode "${input.mode}" is not supported by the runtime engine yet`,
      );
    }
    const mode: "queue" | "auto" = input.mode === "auto" ? "auto" : "queue";
    // Always refresh catalog with latest MCP identity (not just when absent) — otherwise A then B uses A drain
    this.sessionCatalog.set(key, {
      ...(this.sessionCatalog.get(key) ?? {}),
      name: input.name ?? (input as unknown as EngineSessionInput).name ?? key,
      logicalSessionId: input.logicalSessionId ?? key,
      cwd: input.cwd ?? (input as unknown as EngineSessionInput).cwd,
      agent: (input as unknown as EngineSessionInput).agent ?? "codex",
      mcpCoordinatorSession: (input as unknown as EngineSessionInput).mcpCoordinatorSession,
      mcpSourceHandle: (input as unknown as EngineSessionInput).mcpSourceHandle,
    } as EngineSessionInput);
    // PR8: stale MCP check for inject — never execute B on A session (converged via isMcpStale)
    {
      const lastMcp = this.lastMcpIdentity.get(key);
      const reqMcp = { mcpCoordinatorSession: (input as unknown as EngineSessionInput).mcpCoordinatorSession, mcpSourceHandle: (input as unknown as EngineSessionInput).mcpSourceHandle };
      const isStale = this.isMcpStale(lastMcp, reqMcp);
      if (isStale) {
        const cl = this.manager?.get(key);
        const isActive = this.isStaleActiveForInjectOrCheck(key, cl);
        if (isActive) {
          this.staleAfterTurn.add(key);
        } else if (cl) {
          await cl.shutdown().catch((e) => { throw toTeardownError(key, e); });
          if (cl.lifecycle === "stopped") await this.manager?.release(key, cl).catch((e) => { throw toTeardownError(key, e); });
          else throw new RuntimeError("RUNTIME_WORKER_TEARDOWN_PENDING", `stale MCP session for "${key}" did not reach stopped after shutdown`);
          this.lastMcpIdentity.delete(key);
          this.lastConstructionIdentity.delete(key);
          this.staleAfterTurn.delete(key);
        }
      }
    }
    const catalogInput = this.sessionCatalog.get(key)!;
    if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
      throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
    }
    const store = this.getQueueStore();
    const receipt = await store.enqueue(key, { messageId: input.messageId, text: input.text, mode, mcpCoordinatorSession: (input as unknown as EngineSessionInput).mcpCoordinatorSession, mcpSourceHandle: (input as unknown as EngineSessionInput).mcpSourceHandle }, {
      isDeleting: (k) => this.deleting.has(k),
      isCoolPending: (k) => this.coolPending.has(k),
    });
    this.kickDrain(catalogInput).catch(() => {});
    return receipt;
  }

  async resolveWarmSession(query: EngineWarmSessionQuery): Promise<{ matches: EngineSessionInput[] }> {
    const matches: EngineSessionInput[] = [];
    const prefix = query.sessionPrefix;
    for (const [key, input] of this.sessionCatalog) {
      if (key !== prefix && !key.startsWith(`${prefix}:`)) continue;
      if (!this.manager?.isWarm(key)) continue;
      if (input.agent !== query.agent) continue;
      if (typeof input.cwd !== "string" || normalizePathForComparison(input.cwd) !== normalizePathForComparison(query.cwd)) continue;
      if ((input.driver ?? undefined) !== (query.driver ?? undefined)) continue;
      if ((input.model ?? undefined) !== (query.model ?? undefined)) continue;
      if ((input.effort ?? undefined) !== (query.effort ?? undefined)) continue;
      matches.push(input);
    }
    return { matches };
  }

  private hasCompactCommand(commands: readonly AgentCommand[] | undefined): boolean {
    return Array.isArray(commands)
      && commands.some((command) => command?.name === "compact" && (command as { kind?: unknown }).kind !== "skill");
  }

  private matchesCompactCatalog(catalog: EngineSessionInput, input: EngineSessionInput): boolean {
    return catalog.agent === input.agent
      && normalizePathForComparison(catalog.cwd) === normalizePathForComparison(input.cwd)
      && (catalog.driver ?? undefined) === (input.driver ?? undefined)
      && (catalog.model ?? undefined) === (input.model ?? undefined)
      && (catalog.effort ?? undefined) === (input.effort ?? undefined);
  }

  async inspectCompact(input: EngineSessionInput): Promise<EngineCompactInspection> {
    if (input.executionInstanceId) return { available: false, reason: "remote-unavailable" };
    if (this.shuttingDown || this.lifecycle !== "started") return { available: false, reason: "compact-unsupported" };
    const key = this.sessionKey(input);
    if (this.policyTransitionLock || this.hasActiveTurn(key) || this.draining.has(key) || this.acquiring.has(key)) {
      return { available: false, reason: "runtime-busy" };
    }
    const existing = this.manager?.get(key);
    if (!existing || !existing.alive || !existing.isBootstrapVerified) {
      return { available: false, reason: "no-warm-session" };
    }
    if (existing.lifecycle === "busy" || existing.hasInFlight > 0) {
      return { available: false, reason: "runtime-busy" };
    }
    if (existing.lifecycle !== "ready" && existing.lifecycle !== "idle") {
      return { available: false, reason: "compact-unsupported" };
    }
    const catalog = this.sessionCatalog.get(key);
    if (!catalog || !this.matchesCompactCatalog(catalog, input)) {
      return { available: false, reason: "compact-unsupported" };
    }
    try {
      const status = await existing.request<{ availableCommands?: AgentCommand[] }>("status");
      return this.hasCompactCommand(status?.availableCommands)
        ? { available: true }
        : { available: false, reason: "compact-unsupported" };
    } catch {
      return { available: false, reason: "compact-unsupported" };
    }
  }

  async compact(input: EngineSessionInput, options?: EngineCompactOptions): Promise<EngineCompactResult> {
    this.assertPermissionPlaneHealthy();
    this.assertLocalExecutionTarget(input);
    if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    if (this.lifecycle !== "started") throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is not started");
    const key = this.sessionKey(input);
    const _lifecycleEpochAtEntry = this.deleteGenerations.get(key) ?? 0;
    if (options?.signal?.aborted) {
      throw new RuntimeError("RUNTIME_TURN_CANCELLED", `compaction for "${key}" was cancelled before dispatch`);
    }
    if (this.policyTransitionLock) {
      throw new RuntimeError("RUNTIME_COMPACT_BUSY", `cannot compact session "${key}" while permission policy transition is in flight`);
    }
    if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
      throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
    }
    if (this.hasActiveTurn(key) || this.draining.has(key) || this.acquiring.has(key)) {
      throw new RuntimeError("RUNTIME_COMPACT_BUSY", `cannot compact session "${key}" while a turn or session acquisition is active`);
    }
    const existing = this.manager?.get(key);
    if (!existing || !existing.alive || !existing.isBootstrapVerified) {
      throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `compact requires an existing warm session for "${key}"`);
    }
    if (existing.lifecycle === "busy" || existing.hasInFlight > 0) {
      throw new RuntimeError("RUNTIME_COMPACT_BUSY", `cannot compact session "${key}" while another operation is in flight`);
    }
    if (existing.lifecycle !== "ready" && existing.lifecycle !== "idle") {
      throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `compact requires a ready warm session for "${key}"`);
    }
    const catalog = this.sessionCatalog.get(key);
    if (!catalog) {
      throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `compact has no current session identity for "${key}"`);
    }
    if (!this.matchesCompactCatalog(catalog, input)) {
      throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `compact target does not match the current warm session for "${key}"`);
    }
    this.incActiveTurn(key);
    let releaseTurn: (() => void) | undefined;
    try {
      releaseTurn = await this.acquireTurnLease(key);
    } catch (error) {
      this.decActiveTurn(key);
      throw error;
    }
    let attempted = false;
    try {
      if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
      if (this.policyTransitionLock) {
        throw new RuntimeError("RUNTIME_COMPACT_BUSY", `cannot compact session "${key}" while permission policy transition is in flight`);
      }
      if (options?.signal?.aborted) {
        throw new RuntimeError("RUNTIME_TURN_CANCELLED", `compaction for "${key}" was cancelled before dispatch`);
      }
      if (this.deleting.has(key) || (this.deleteGenerations.get(key) ?? 0) !== _lifecycleEpochAtEntry) {
        throw new RuntimeError("RUNTIME_INIT_FAILED", `session "${key}" is being deleted`);
      }
      if (await this.getQueueStore().hasPending(key)) {
        throw new RuntimeError("RUNTIME_COMPACT_BUSY", `cannot compact session "${key}" while queued work is pending`);
      }
      attempted = true;
      return await this.withSession(input, async (client) => {
        if (client !== existing) {
          throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `compact requires the existing warm session for "${key}"`);
        }
        if (options?.signal?.aborted) {
          throw new RuntimeError("RUNTIME_TURN_CANCELLED", `compaction for "${key}" was cancelled before dispatch`);
        }
        const status = await client.request<{ availableCommands?: AgentCommand[] }>("status");
        if (!this.hasCompactCommand(status?.availableCommands)) {
          throw new RuntimeError("RUNTIME_COMPACT_UNSUPPORTED", `current session "${key}" does not advertise /compact`);
        }
        if (options?.signal?.aborted) {
          throw new RuntimeError("RUNTIME_TURN_CANCELLED", `compaction for "${key}" was cancelled before dispatch`);
        }
        let usage: EngineCompactUsage | undefined;
        const result = await this.runRuntimeTurn(client, input, "/compact", {
          ...(options?.signal ? { signal: options.signal } : {}),
          onEvent: (event) => {
            if (event.type === "prompt.usage" && event.size > 0) {
              usage = {
                used: event.used,
                size: event.size,
                ...(event.cost ? { cost: event.cost } : {}),
                ...(event.breakdown ? { breakdown: event.breakdown } : {}),
              };
            }
          },
        });
        return { text: result.text, ...(usage ? { usage } : {}) };
      }, { existingSessionOnly: true });
    } finally {
      try {
        this.decActiveTurn(key);
      } finally {
        releaseTurn?.();
      }
      if (attempted) {
        try {
          if (this.queueStore && await this.queueStore.hasPending(key)) {
            const latest = this.sessionCatalog.get(key) ?? input;
            if (latest) this.kickDrain(latest).catch(() => {});
          } else if (existing.alive && (existing.lifecycle === "idle" || existing.lifecycle === "ready") && !this.hasActiveTurn(key)) {
            this.scheduleIdleTtl(key, existing);
          }
        } catch {}
      }
    }
  }

  async setMode(input: EngineSessionInput & { modeId: string }) {
    await this.withSession(input, async (client, agentProcessEnv) => {
      await this.ensureSessionHandle(input, client, agentProcessEnv);
      await client.request("setMode", { mode: input.modeId });
      return {};
    });
    return {};
  }

  async setModel(input: EngineSessionInput & { modelId: string }) {
    const sessionKey = this.sessionKey(input);
    await this.withSession(input, async (client, agentProcessEnv) => {
      try {
        await this.ensureSessionHandle(input, client, agentProcessEnv);
        await client.request("setModel", { model: input.modelId });
      } catch (error) {
        // Failed (often timed-out) mutation: authoritative value is unknown.
        this.markSessionMetadataStale(sessionKey);
        throw error;
      }
      this.patchSessionMetadata(sessionKey, { model: input.modelId });
      return {};
    });
    return {};
  }

  async probeAgentCapabilities(): Promise<import("../../transport/types").AgentCapabilityProbeResult> {
    return {
      ok: false,
      failure: "unsupported",
      message: "the runtime engine has no cold capability probe",
    };
  }

  async prepareSessionCommands(input: EngineSessionInput): Promise<import('../../transport/types').AgentCommand[] | undefined> {
    return this.withSession(input, async (client, env) => {
      await this.ensureSessionHandle(input, client, env);
      const status = await client.request<{availableCommands?: import('../../transport/types').AgentCommand[]}>('status');
      return status?.availableCommands?.map(c => ({name:c.name, ...(c.description ? {description:c.description} : {}), ...(c.hasInput !== undefined ? {hasInput:c.hasInput} : {}), ...(c.kind === 'skill' || c.kind === 'command' ? {kind:c.kind} : {})}));
    });
  }

  async getSessionModel(input: EngineSessionInput): Promise<SessionModelState> {
    this.assertLocalExecutionTarget(input);
    if (input.refresh) {
      const snapshot = await this.readSessionMetadata(input);
      return { current: snapshot.model, available: snapshot.availableModels ?? [] };
    }
    const cached = this.liveSessionMetadata(this.sessionKey(input));
    if (cached) {
      if (Date.now() - cached.refreshedAt >= SESSION_METADATA_TTL_MS) {
        // Last known values keep the picker responsive; `pending` says they are
        // not authoritative (turn end marks the snapshot stale this way).
        this.refreshSessionMetadataInBackground(input);
        return { current: cached.model, available: cached.availableModels ?? [], pending: true };
      }
      return { current: cached.model, available: cached.availableModels ?? [] };
    }
    // Never block a cold read on the session handshake: refresh off-path and report
    // "unknown" rather than "this agent has no models".
    this.refreshSessionMetadataInBackground(input);
    return { available: [], pending: true };
  }

  async setSessionEffort(input: EngineSessionInput & { effort: string }): Promise<Record<string, never>> {
    return await this.applyConfigOption(input, "effort", input.effort);
  }

  private async applyConfigOption(input: EngineSessionInput, key: string, value: string): Promise<Record<string, never>> {
    const sessionKey = this.sessionKey(input);
    await this.withSession(input, async (client, agentProcessEnv) => {
      try {
        await this.ensureSessionHandle(input, client, agentProcessEnv);
        await client.request("setConfigOption", { key, value });
      } catch (error) {
        // A failed mutation leaves the authoritative value unknown.
        this.markSessionMetadataStale(sessionKey);
        throw error;
      }
      if (key === "effort") this.patchSessionMetadata(sessionKey, { effort: value });
      return {};
    });
    return {};
  }

  async getSessionEffort(input: EngineSessionInput): Promise<SessionEffortState> {
    this.assertLocalExecutionTarget(input);
    if (input.refresh) {
      const snapshot = await this.readSessionMetadata(input);
      return { current: snapshot.effort, available: snapshot.availableEfforts ?? [] };
    }
    const cached = this.liveSessionMetadata(this.sessionKey(input));
    if (cached) {
      if (Date.now() - cached.refreshedAt >= SESSION_METADATA_TTL_MS) {
        this.refreshSessionMetadataInBackground(input);
        return { current: cached.effort, available: cached.availableEfforts ?? [], pending: true };
      }
      return { current: cached.effort, available: cached.availableEfforts ?? [] };
    }
    this.refreshSessionMetadataInBackground(input);
    return { available: [], pending: true };
  }

  /** Direct session read: ensure + status, then replace the cached snapshot.
   *  Public acpx Runtime exposes config options via status.details.configOptions
   *  (same shape as the CLI record's acpx.config_options) — reuse the shared
   *  CLI effort resolver instead of a fabricated top-level field. */
  private async readSessionMetadata(input: EngineSessionInput): Promise<SessionMetadataSnapshot> {
    const sessionKey = this.sessionKey(input);
    return await this.withSession(input, async (client, agentProcessEnv) => {
      await this.ensureSessionHandle(input, client, agentProcessEnv);
      const status = (await client.request<{
        details?: { configOptions?: unknown };
        models?: { currentModelId?: string; availableModelIds?: string[] };
      }>("status")) ?? {};
      const parsed = parseSessionEffortRecord(
        JSON.stringify({ acpx: { config_options: status.details?.configOptions ?? [] } }),
      );
      const snapshot: SessionMetadataSnapshot = {
        client,
        ...(status.models?.currentModelId !== undefined ? { model: status.models.currentModelId } : {}),
        availableModels: status.models?.availableModelIds ?? [],
        ...(parsed?.current !== undefined ? { effort: parsed.current } : {}),
        availableEfforts: parsed?.available ?? [],
        refreshedAt: Date.now(),
      };
      this.sessionMetadataCache.set(sessionKey, snapshot);
      return snapshot;
    });
  }

  /** Fire-and-forget refresh used by cache hits (TTL expiry) and cache misses. */
  private refreshSessionMetadataInBackground(input: EngineSessionInput): void {
    const sessionKey = this.sessionKey(input);
    if (this.sessionMetadataRefreshing.has(sessionKey)) return;
    const failedAt = this.sessionMetadataRefreshFailedAt.get(sessionKey);
    const backoff = this.options.metadataRefreshFailureBackoffMs ?? SESSION_METADATA_RETRY_BACKOFF_MS;
    if (failedAt !== undefined && Date.now() - failedAt < backoff) return;
    this.sessionMetadataRefreshing.add(sessionKey);
    const task = (async () => {
      try {
        const snapshot = await this.readSessionMetadata(input);
        this.sessionMetadataRefreshFailedAt.delete(sessionKey);
        if (!this.isLiveSession(sessionKey, snapshot.client)) {
          this.dropSessionMetadata(sessionKey);
        }
      } catch {
        // Metadata refresh is best-effort; back off retries so a fast failure is
        // not restarted by every pending read.
        this.sessionMetadataRefreshFailedAt.set(sessionKey, Date.now());
      } finally {
        this.sessionMetadataRefreshing.delete(sessionKey);
      }
    })();
    void task;
  }

  /** Cached snapshot that still belongs to the session's current live session. */
  private liveSessionMetadata(sessionKey: string): SessionMetadataSnapshot | undefined {
    const entry = this.sessionMetadataCache.get(sessionKey);
    if (!entry) return undefined;
    if (!this.isLiveSession(sessionKey, entry.client)) {
      this.dropSessionMetadata(sessionKey);
      return undefined;
    }
    return entry;
  }

  /** Drop a snapshot together with its failed-refresh backoff: a rotated or
   *  removed session must be able to refresh its new session immediately. */
  private dropSessionMetadata(sessionKey: string): void {
    this.sessionMetadataCache.delete(sessionKey);
    this.sessionMetadataRefreshFailedAt.delete(sessionKey);
  }

  private isLiveSession(sessionKey: string, client: RuntimeSession): boolean {
    return (
      this.manager?.get(sessionKey) === client &&
      client.alive &&
      client.lifecycle !== "failed" &&
      client.lifecycle !== "stopped" &&
      client.lifecycle !== "cooling"
    );
  }

  /** Merge known fields into the snapshot; keeps the previous catalog when omitted. */
  private patchSessionMetadata(
    sessionKey: string,
    patch: { model?: string; effort?: string },
  ): void {
    const client = this.manager?.get(sessionKey);
    if (!client || !this.isLiveSession(sessionKey, client)) {
      // The session rotated; a stale snapshot would describe the wrong process.
      this.dropSessionMetadata(sessionKey);
      return;
    }
    const previous =
      this.sessionMetadataCache.get(sessionKey)?.client === client
        ? this.sessionMetadataCache.get(sessionKey)
        : undefined;
    this.sessionMetadataCache.set(sessionKey, {
      client,
      ...(patch.model !== undefined ? { model: patch.model } : previous?.model !== undefined ? { model: previous.model } : {}),
      ...(previous?.availableModels !== undefined ? { availableModels: previous.availableModels } : {}),
      ...(patch.effort !== undefined ? { effort: patch.effort } : previous?.effort !== undefined ? { effort: previous.effort } : {}),
      ...(previous?.availableEfforts !== undefined ? { availableEfforts: previous.availableEfforts } : {}),
      refreshedAt: previous?.refreshedAt ?? 0,
    });
  }

  /** Keep the last known values for immediate reads but require a re-read. */
  private markSessionMetadataStale(sessionKey: string): void {
    const entry = this.liveSessionMetadata(sessionKey);
    if (!entry) return;
    this.sessionMetadataCache.set(sessionKey, { ...entry, refreshedAt: 0 });
  }
  async cancel(input: EngineSessionInput): Promise<{ cancelled: boolean; message: string }> {
    this.assertLocalExecutionTarget(input);
    // Admission gate: wait for any in-flight policy transition (plan §32)
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    const key = this.sessionKey(input);
    // Cancel carries partial identity; never overwrite the launch/ensure identity that
    // warm-session resolution and compact matching rely on (model/effort/driver/cwd).
    if (!this.sessionCatalog.has(key)) this.sessionCatalog.set(key, input);
    const client = this.manager?.get(key);
    let cancelledActive = false;
    if (client && client.alive) {
      try {
        const result = await client.request<{ cancelled: boolean }>("cancel");
        cancelledActive = result.cancelled === true;
      } catch {}
    }
    // PR6: cancel is active-turn only — pending queue remains. Do NOT kick drain here;
    // drainLoop and direct prompt's finally will re-kick when appropriate. Kicking from cancel
    // would wake a queue that archive just suspended (suspend must win).
    if (cancelledActive) return { cancelled: true, message: "cancel delivered to runtime session" };
    if (!client || !client.alive) return { cancelled: false, message: "no active runtime session for session" };
    return { cancelled: false, message: "cancel delivered to runtime session" };
  }
  async removeSession(input: EngineSessionInput): Promise<Record<string, never>> {
    this.assertLocalExecutionTarget(input);
    // Soft close (CLI `sessions close` parity, proven in runtime-close-parity.test.ts):
    // terminate the warm session, mark the persistent record closed (history
    // preserved, journal preserved), and verify physical ownership quiesced.
    // Unlike deleteSession this never unlinks record files or the tombstone
    // namespace, and never bumps the delete generation.
    if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    const key = this.sessionKey(input);
    this.dropSessionMetadata(key);
    const physicalFenceKey = this.physicalFenceKeyForInput(input);
    try {
      await this.waitForAcquiringQuiescence(key);
      const client = this.manager?.get(key);
      const recordId = await this.resolveRecordId(input, client);
      if (client) {
        if (!client.alive && client.lifecycle !== "stopped") {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `runtime session for session "${key}" crashed and ownership cleanup was never verified; refusing soft close`,
          );
        }
        if (client.alive) {
          if (this.hasActiveTurn(key)) {
            await this.waitForNoActiveTurn(key);
          }
          if (this.hasActiveTurn(key)) {
            throw new RuntimeError(
              "RUNTIME_WORKER_TEARDOWN_PENDING",
              `cannot soft close session "${key}" while turn active`,
            );
          }
          await client.request("close").catch(() => {});
          await client.terminate().catch((error) => {
            throw toTeardownError(key, error);
          });
          if (client.lifecycle === "stopped") {
            await this.manager?.release(key, client);
          }
        } else {
          this.manager?.deleteSession(key, client);
        }
      }
      if (recordId) {
        const sessionFile = join(this.sessionsDir(), `${encodeURIComponent(recordId)}.json`);
        try {
          const content = await readFile(sessionFile, "utf8");
          const record = JSON.parse(content) as Record<string, unknown>;
          record.closed = true;
          record.closed_at = new Date().toISOString();
          delete record.pid;
          const tmp = join(this.sessionsDir(), `.${encodeURIComponent(recordId)}.tmp-${Date.now()}`);
          await writeFile(tmp, JSON.stringify(record, null, 2), "utf8");
          await rename(tmp, sessionFile);
        } catch (err) {
          if (!isEnoent(err)) {
            throw new RuntimeError("RUNTIME_INIT_FAILED", `failed to soft-close record "${recordId}": ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      await this.waitForSessionQuiescence(key, physicalFenceKey, undefined, { selfDischargeWaitMs: 0 });
      this.clearActiveTurn(key);
      this.coolPending.delete(key);
      this.recordIds.delete(key);
      this.recordNativeIds.delete(key);
      this.lastConstructionIdentity.delete(key);
      this.sessionCatalog.delete(key);
      this.reportedAgentCommands.delete(key);
      return {};
    } catch (error) {
      throw toStableRuntimeError(error);
    }
  }

  async deleteSession(input: EngineSessionInput): Promise<Record<string, never>> {
    this.assertLocalExecutionTarget(input);
    if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    // Admission gate: wait for any in-flight policy transition
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    const key = this.sessionKey(input);
    this.dropSessionMetadata(key);
    const physicalFenceKey = this.physicalFenceKeyForInput(input);
    try {
      // PR6: mark deleting so new enqueue is rejected (lifecycle boundary) — inside try so finally always clears
      this.deleting.add(key);
      this.deleteGenerations.set(key, (this.deleteGenerations.get(key) ?? 0) + 1);
      // G4: establishment barrier — prevent old-epoch waiters from starting new acquisitions after bump,
      // and wait for any in-flight acquisitions (fence discharge + spawn) to settle before destructive ops.
      await this.waitForAcquiringQuiescence(key);
      let client: ReturnType<NonNullable<typeof this.manager>["get"]> = this.manager?.get(key);

      // 1. Resolve REAL record id (plan §19 order). Never fallback to logicalSessionId.
      const recordId = await this.resolveRecordId(input, client);

      // 2. If no record exists on disk or memory, idempotent success (G4) — but still terminate warm session.
      // G4: must not return success while turn still active and journal still there. Wait for active turn to settle.
      if (!recordId) {
        if (this.hasActiveTurn(key)) {
          await this.waitForNoActiveTurn(key);
          // Refresh client after wait (prompt finally may have terminated it)
          const refreshed = this.manager?.get(key);
          // Re-assert no new turn slipped in between wait and terminate (deleting still true, new prompt inc->lease->rejected, but inc window exists)
          if (this.hasActiveTurn(key)) {
            throw new RuntimeError(
              "RUNTIME_WORKER_TEARDOWN_PENDING",
              `cannot hard delete session "${key}" while turn active`,
            );
          }
          if (refreshed) {
            // Wait briefly for ghost session to reach stopped if it's in transitional not-alive state
            if (!refreshed.alive && (refreshed.lifecycle as string) !== "stopped") {
              const start = Date.now();
              while (!refreshed.alive && (refreshed.lifecycle as string) !== "stopped" && Date.now() - start < 500) {
                const { promise, resolve } = Promise.withResolvers<void>();
                setTimeout(resolve, 20);
                await promise;
              }
              if (!refreshed.alive && (refreshed.lifecycle as string) !== "stopped") {
                throw new RuntimeError(
                  "RUNTIME_WORKER_TEARDOWN_PENDING",
                  `runtime session for session "${key}" crashed and ownership cleanup was never verified; refusing hard delete`,
                );
              }
            }
            if (refreshed.alive) {
              if (this.hasActiveTurn(key)) {
                throw new RuntimeError(
                  "RUNTIME_WORKER_TEARDOWN_PENDING",
                  `cannot hard delete session "${key}" while turn active`,
                );
              }
              await refreshed.request("close").catch(() => {});
              await refreshed.terminate().catch((error) => {
                throw toTeardownError(key, error);
              });
              if (refreshed.lifecycle === "stopped") {
                await this.manager?.release(key, refreshed);
              }
            } else {
              this.manager?.deleteSession(key, refreshed);
            }
          }
        } else if (client) {
          if (!client.alive && (client.lifecycle as string) !== "stopped") {
            const start2 = Date.now();
            while (!client.alive && (client.lifecycle as string) !== "stopped" && Date.now() - start2 < 500) {
              const { promise, resolve } = Promise.withResolvers<void>();
              setTimeout(resolve, 20);
              await promise;
            }
            if (!client.alive && (client.lifecycle as string) !== "stopped") {
              throw new RuntimeError(
                "RUNTIME_WORKER_TEARDOWN_PENDING",
                `runtime session for session "${key}" crashed and ownership cleanup was never verified; refusing hard delete`,
              );
            }
          }
          if (client.alive) {
            if (this.hasActiveTurn(key)) {
              throw new RuntimeError(
                "RUNTIME_WORKER_TEARDOWN_PENDING",
                `cannot hard delete session "${key}" while turn active`,
              );
            }
            await client.request("close").catch(() => {});
            await client.terminate().catch((error) => {
              throw toTeardownError(key, error);
            });
            if (client.lifecycle === "stopped") {
              await this.manager?.release(key, client);
            }
          } else {
            this.manager?.deleteSession(key, client);
          }
        }
        await this.waitForSessionQuiescence(key, physicalFenceKey, undefined, { allowDeletingFence: true, selfDischargeWaitMs: 0 });
        this.clearActiveTurn(key);
        this.coolPending.delete(key);
        this.recordIds.delete(key);
        this.recordNativeIds.delete(key);
        this.lastConstructionIdentity.delete(key);
        await this.getQueueStore().removeJournal(key);
        this.sessionCatalog.delete(key);
      this.reportedAgentCommands.delete(key);
        // Crashed-deleter tail: record + tombstone already gone but the
        // deletion barrier stands (crash between tombstone removal and
        // barrier retire). Take it over ONLY with no live delete intent on
        // disk: the exclusive claim refuses while its owner lives and takes
        // over with a new generation once proven dead; a matching tombstone
        // means a live deleter just started — back off before claiming and
        // let it own the barrier. A failed retire releases our in-process
        // durable fence.
        if (this.manager) {
          const tailBarrier = await this.manager.readDeletionBarrier(physicalFenceKey);
          if (tailBarrier) {
            const liveIntent = await findTombstoneRecordId(
              {
                logicalSessionId: input.logicalSessionId,
                name: input.name,
                cwd: input.cwd,
                agentCommand: input.agentCommand,
                rawCommand: input.rawCommand,
                acpxAgent: input.acpxAgent,
              },
              this.sessionsDir(),
            );
            if (liveIntent) {
              throw new RuntimeError(
                "RUNTIME_WORKER_TEARDOWN_PENDING",
                `cannot hard delete session "${key}" while another delete holds the physical-deletion barrier; retry after it completes`,
              );
            }
            const tailClaim = await this.manager.claimPhysicalDeletion(physicalFenceKey);
            if (tailClaim) {
              try {
                await this.manager.retirePhysicalDeletion(physicalFenceKey, tailClaim.generation);
              } catch (error) {
                this.manager.releaseDeletionClaim(physicalFenceKey);
                throw error;
              }
            }
          }
        }
        // Keep deleteGenerations monotonic — do not delete epoch, old waiters must still see generation change
        return {};
      }

    const safeId = encodeURIComponent(recordId);
    const sessionsDir = this.sessionsDir();

    // 3. STRICT TRANSACTION BOUNDARY (G4): persist delete intent BEFORE any destructive operations!
    // If tombstone write fails, deleteSession aborts immediately without touching session or files.
    await writeTombstoneStrict(sessionsDir, safeId, {
      logicalSessionId: input.logicalSessionId,
      name: input.name,
      cwd: input.cwd,
      agentCommand: input.agentCommand ?? input.rawCommand ?? input.acpxAgent,
      recordId,
    });

    // 4. Terminate live session (close with discard) — if active turn, wait for settle (fail-closed).
    // G4: do not delete record/journal while turn still active.
    // Note: tombstone already persisted before this wait; on timeout we leave tombstone for retry (G4).
    if (this.hasActiveTurn(key)) {
      await this.waitForNoActiveTurn(key);
      // Refresh client after wait (prompt finally may have terminated it)
      const refreshed = this.manager?.get(key);
      if (refreshed !== undefined) client = refreshed;
      if (this.hasActiveTurn(key)) {
        throw new RuntimeError(
          "RUNTIME_WORKER_TEARDOWN_PENDING",
          `cannot hard delete session "${key}" while turn active`,
        );
      }
    }
    if (client) {
      if (!client.alive && (client.lifecycle as string) !== "stopped") {
        const start = Date.now();
        while (!client.alive && (client.lifecycle as string) !== "stopped" && Date.now() - start < 500) {
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, 20);
          await promise;
        }
        if (!client.alive && (client.lifecycle as string) !== "stopped") {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `runtime session for session "${key}" crashed and ownership cleanup was never verified; refusing hard delete`,
          );
        }
      }
      if (client.alive) {
        if (this.hasActiveTurn(key)) {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `cannot hard delete session "${key}" while turn active`,
          );
        }
        await client.request("close").catch(() => {});
        await client.terminate().catch((error) => {
          throw toTeardownError(key, error);
        });
        if (client.lifecycle === "stopped") {
          await this.manager?.release(key, client);
        }
      } else {
        this.manager?.deleteSession(key, client);
      }
    }
    // Final G4 ownership quiescence: hard delete success must imply no session, no acquiring, no fence.
    // allowDeletingFence: a pre-existing "deleting" fence is another
    // deleter's barrier — quiescence must not brick on it; the claim below
    // decides (refuse if its owner lives, take over if proven dead).
    await this.waitForSessionQuiescence(key, physicalFenceKey, undefined, { allowDeletingFence: true, selfDischargeWaitMs: 0 });
    this.clearActiveTurn(key);
    this.coolPending.delete(key);

    // Physical-deletion barrier (hard-delete/admission TOCTOU): claim the
    // durable fence-namespace lock BEFORE unlinking and hold it until
    // record + streams + tombstone + journal removal all verify. A
    // successor racing here either lost (our claim won → its acquire
    // refuses over "deleting") or won (claim throws → abort, never unlink
    // a live successor's records). A crash leaves fence + tombstone; the
    // retry re-enters only after proving the previous deleter dead (new
    // generation takeover) or as the same process's own ended attempt.
    // The outer finally below clears the in-memory epoch; the durable
    // fence is retired ONLY on the success path — failures keep successors
    // refused until a retry takes over and completes, while the catch
    // releases our in-process mark so this process does not refuse itself.
    const deletion = this.manager ? await this.manager.claimPhysicalDeletion(physicalFenceKey) : null;
    try {
      if (deletion && this.manager) {
        await this.manager.revalidatePhysicalDeletion(physicalFenceKey, deletion.generation);
      }
      await this.deleteRecordFilesStrict(recordId);
      await removeTombstoneStrict(sessionsDir, safeId);
      this.recordIds.delete(key);
      this.recordNativeIds.delete(key);
      this.lastConstructionIdentity.delete(key);
      // 6. PR6: only after record deletion verified successful, delete runtime queue journal fail-closed
      await this.getQueueStore().removeJournal(key);
      this.sessionCatalog.delete(key);
      this.reportedAgentCommands.delete(key);
      // Keep deleteGenerations monotonic for lifecycle epoch
      if (deletion && this.manager) {
        await this.manager.retirePhysicalDeletion(physicalFenceKey, deletion.generation);
      }
    } catch (error) {
      if (deletion) this.manager?.releaseDeletionClaim(physicalFenceKey);
      throw error;
    }

    return {};
    } finally {
      this.deleting.delete(key);
      this.queueSuspended.delete(key);
      this.queueSuspendReasons.delete(key);
    }
  }

  async freeWarmProcess(input: EngineSessionInput): Promise<Record<string, never>> {
    this.assertLocalExecutionTarget(input);
    const key = this.sessionKey(input);
    this.dropSessionMetadata(key);
    this.sessionCatalog.set(key, input);
    const timer = this.idleTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.idleTimers.delete(key);
    }
    // PR6: archive suspend — if durable queue has pending, suspend draining and allow cool (queue remains durable until next direct prompt)
    // G6/G11: durable suspend must be fail-closed — persist first, then memory.
    try {
      if (this.queueStore && await this.queueStore.hasPending(key)) {
        await this.getQueueStore().setSuspended(key, true);
        this.queueSuspended.add(key);
      }
    } catch (err) {
      // Persist failed or unreadable queue -> fail closed, do not cool and do not leave memory suspend without durable flag
      if (err instanceof RuntimeError) throw err;
      throw new RuntimeError("RUNTIME_INIT_FAILED", `failed to persist archive suspend for "${key}": ${err instanceof Error ? err.message : String(err)}`);
    }
    // A concurrently in-flight acquire must settle first: coolPending has to
    // attach to the registered client, not race its registration.
    const inflight = this.acquiring.get(key);
    if (inflight) await inflight.catch(() => {});
    const client = this.manager?.get(key);
    if (!client) return {};
    if (!client.alive && client.lifecycle !== "stopped") {
      // Dead but unverified owner: ownership cleanup was never proven — the
      // Engine MUST NOT report success for a cleanup that did not happen.
      // Archive may catch this best-effort, but the bridge RPC must reject.
      throw new RuntimeError(
        "RUNTIME_WORKER_TEARDOWN_PENDING",
        `runtime session for session "${key}" crashed and ownership cleanup was never verified; refusing freeWarmProcess`,
      );
    }
    if (this.hasActiveTurn(key)) {
      // Active turn in flight: mark for cool-after-settle, never kill mid-turn (plan §14).
      this.coolPending.add(key);
      return {};
    }
    await client.shutdown().catch((error) => {
      throw toTeardownError(key, error);
    });
    if (client.lifecycle === "stopped") {
      await this.manager?.release(key, client);
      this.lastConstructionIdentity.delete(key);
    }
    return {};
  }

  /**
   * Release one logical alias's engine-side state WITHOUT touching the
   * shared physical session: used when removing a non-last shared alias.
   * Terminates/releases its session (cooperative shutdown — the persistent
   * record and history belong to the surviving sibling), retires its fence
   * ownership, drops its queue journal, and clears its timers/catalog/
   * recordIds/MCP/stale state. Fails closed while the alias has an active
   * turn (the caller keeps the logical row so the remove can be retried).
   * Never unlinks record files or tombstones.
   */
  async releaseLogicalSession(input: EngineSessionInput): Promise<Record<string, never>> {
    this.assertLocalExecutionTarget(input);
    if (this.shuttingDown) throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    if (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    const key = this.sessionKey(input);
    try {
      // Lifecycle boundary like deleteSession: reject new alias enqueue and
      // abort in-flight alias ops instead of resurrecting state mid-teardown.
      this.deleting.add(key);
      this.deleteGenerations.set(key, (this.deleteGenerations.get(key) ?? 0) + 1);
      await this.waitForAcquiringQuiescence(key);
      const client = this.manager?.get(key);
      if (client) {
        if (!client.alive && client.lifecycle !== "stopped") {
          throw new RuntimeError(
            "RUNTIME_WORKER_TEARDOWN_PENDING",
            `runtime session for session "${key}" crashed and ownership cleanup was never verified; refusing logical release`,
          );
        }
        if (client.alive) {
          if (this.hasActiveTurn(key)) {
            throw new RuntimeError(
              "RUNTIME_WORKER_TEARDOWN_PENDING",
              `cannot release logical session "${key}" while turn active; stop it before removing`,
            );
          }
          // Cooperative shutdown (NOT close/discard): the shared physical
          // record and history belong to the surviving sibling alias.
          await client.shutdown().catch((error) => {
            throw toTeardownError(key, error);
          });
          if (client.lifecycle === "stopped") {
            await this.manager?.release(key, client);
          } else {
            throw new RuntimeError(
              "RUNTIME_WORKER_TEARDOWN_PENDING",
              `logical session for session "${key}" did not reach stopped after shutdown`,
            );
          }
        } else {
          this.manager?.deleteSession(key, client);
        }
      }
      // Validate BEFORE touching the durable journal: a reported-failed
      // release must not have irreversibly deleted queued work. Logical
      // quiescence requires only THIS alias to hold no session, no
      // in-flight acquisition, and no fence mapping — a surviving sibling
      // may legitimately keep owning the shared physical fence, so the
      // physical-namespace check used by destructive hard delete does NOT
      // apply here.
      if (this.acquiring.has(key)) {
        throw new RuntimeError(
          "RUNTIME_WORKER_TEARDOWN_PENDING",
          `cannot release logical session "${key}" while session acquisition in flight`,
        );
      }
      try {
        this.manager?.assertLogicalOwnershipReleased(key);
      } catch (error) {
        throw toStableRuntimeError(error);
      }
      // The queue journal belongs to the dead logical alias: drop it only
      // after the release above is verified. The physical record/history
      // are deliberately untouched (fail-closed on journal errors like
      // deleteSession).
      await this.getQueueStore().removeJournal(key);
      this.clearActiveTurn(key);
      this.coolPending.delete(key);
      this.recordIds.delete(key);
      this.recordNativeIds.delete(key);
      this.lastConstructionIdentity.delete(key);
      this.sessionCatalog.delete(key);
      this.reportedAgentCommands.delete(key);
      this.lastMcpIdentity.delete(key);
      this.lastConstructionIdentity.delete(key);
      this.staleAfterTurn.delete(key);
      const timer = this.idleTimers.get(key);
      if (timer) {
        clearTimeout(timer);
        this.idleTimers.delete(key);
      }
      return {};
    } catch (error) {
      throw toStableRuntimeError(error);
    } finally {
      this.deleting.delete(key);
      this.queueSuspended.delete(key);
      this.queueSuspendReasons.delete(key);
    }
  }

  async isSessionWarm(input: EngineSessionInput): Promise<{ warm: boolean }> {
    this.assertLocalExecutionTarget(input);
    const key = this.sessionKey(input);
    return { warm: this.manager?.isWarm(key) === true };
  }

  /** PR6: Bridge restart recovery — enumerate queue journals and kick drain for authoritative runtime-bound sessions. Fail-closed on corrupt/unreadable. */
  async primeQueuesFromCatalog(sessions: EngineSessionInput[]): Promise<void> {
    for (const s of sessions) this.sessionCatalog.set(this.sessionKey(s), s);
    if (!this.queueStore) return;
    const ids = await this.queueStore.listLogicalSessionIds();
    for (const id of ids) {
      const input = this.sessionCatalog.get(id);
      if (!input) continue;
      try {
        if (await this.queueStore.isSuspended(id)) {
          this.queueSuspended.add(id);
        }
      } catch {}
      if (await this.queueStore.hasPending(id)) {
        if (this.queueSuspended.has(id)) continue;
        this.kickDrain(input).catch(() => {});
      }
    }
  }

  /** Obtains the real acpx record id without creating phantom records on cold delete. */
  private async resolveRecordId(input: EngineSessionInput, client?: RuntimeSession): Promise<string | undefined> {
    const key = this.sessionKey(input);
    const cached = this.recordIds.get(key);
    if (cached) return cached;
    // Live session: ask status directly.
    if (client && client.alive) {
      try {
        const status = (await client.request<{ acpxRecordId?: string }>("status")) ?? {};
        if (status.acpxRecordId) {
          this.recordIds.set(key, status.acpxRecordId);
          return status.acpxRecordId;
        }
      } catch {
        // ignore, fall through to disk lookup
      }
    }

    // Check for active tombstones from previous partial delete attempts
    const tombstoneId = await findTombstoneRecordId(
      {
        logicalSessionId: input.logicalSessionId,
        name: input.name,
        cwd: input.cwd,
        agentCommand: input.agentCommand,
        rawCommand: input.rawCommand,
        acpxAgent: input.acpxAgent,
      },
      this.sessionsDir(),
    );
    if (tombstoneId) {
      this.recordIds.set(key, tombstoneId);
      return tombstoneId;
    }

    // Cold session / post-restart: resolve the record without spawning a session.
    const lookup = await findAcpSessionRecordId(
      {
        name: input.name,
        cwd: input.cwd,
        agentCommand: input.agentCommand,
        acpxAgent: input.acpxAgent,
        rawCommand: input.rawCommand,
      },
      this.sessionsDir(),
    );
    if (lookup.kind === "found") {
      this.recordIds.set(key, lookup.recordId);
      return lookup.recordId;
    }
    if (lookup.kind === "failed") {
      throw new RuntimeError(
        "RUNTIME_INIT_FAILED",
        `failed to resolve the session record for delete (store verification failed): ${lookup.error.message}`,
      );
    }
    return undefined;
  }

  /**
   * Native full session id for one logical session WITHOUT loading the (possibly
   * broken) native session: no session ensure, no status RPC, no resume. Serves the
   * explicit omp model restore recovery, which must relaunch the native CLI without
   * first creating a second native owner or replaying any prompt.
   */
  private async resolveNativeAgentSessionId(input: EngineSessionInput): Promise<{ recordId: string; agentSessionId: string } | undefined> {
    const key = this.sessionKey(input);
    const recordId = this.recordIds.get(key);
    if (!recordId) {
      const lookup = await findAcpSessionRecordId(
        {
          name: input.name,
          cwd: input.cwd,
          agentCommand: input.agentCommand,
          acpxAgent: input.acpxAgent,
          rawCommand: input.rawCommand,
        },
        this.sessionsDir(),
      );
      if (lookup.kind === "found") this.recordIds.set(key, lookup.recordId);
    }
    const resolvedRecordId = this.recordIds.get(key);
    if (!resolvedRecordId) return undefined;
    // A stale recordNativeIds entry (deleted/recreated session reusing the
    // alias) must never survive a record-id change: validate against the
    // current record id before trusting the cache.
    const cached = this.recordNativeIds.get(key);
    if (cached && cached.recordId === resolvedRecordId) return cached;
    let agentSessionId: string | undefined;
    try {
      const record = await new AcpSessionStore(this.sessionsDir()).load(resolvedRecordId);
      if (typeof record?.acpSessionId === "string" && record.acpSessionId.length > 0) {
        agentSessionId = record.acpSessionId;
      }
    } catch (error) {
      if (isEnoent(error)) return undefined;
      // I/O uncertainty is NOT absence: the record exists but cannot be read.
      throw new RuntimeError(
        "RUNTIME_INIT_FAILED",
        `cannot read the acpx session record for "${key}": ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!agentSessionId) return undefined;
    const resolved = { recordId: resolvedRecordId, agentSessionId };
    this.recordNativeIds.set(key, resolved);
    return resolved;
  }
  private async acquireTurnLease(key: string): Promise<() => void> {
    const prior = this.turnLeases.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const tail = prior.then(() => next, () => next);
    this.turnLeases.set(key, tail);
    await prior;
    if (this.shuttingDown) {
      release();
      if (this.turnLeases.get(key) === tail) this.turnLeases.delete(key);
      throw new RuntimeError("RUNTIME_INIT_FAILED", "runtime engine is shutting down");
    }
    return () => {
      release();
      if (this.turnLeases.get(key) === tail) this.turnLeases.delete(key);
    };
  }

  /**
   * Strict delete (G4): remove the session's record and verify it is gone. The
   * store keeps one hashed file per session, so "deleted" is proven by loading
   * it back as absent rather than by globbing a directory of acpx artifacts.
   */
  private async deleteRecordFilesStrict(recordId: string): Promise<void> {
    const store = new AcpSessionStore(this.sessionsDir());
    const deadline = Date.now() + 5_000;
    for (;;) {
      await store.remove(recordId).catch((error) => {
        if (!isEnoent(error)) throw error;
      });
      let remaining: AcpSessionRecord | undefined;
      try {
        remaining = await store.load(recordId);
      } catch (error) {
        if (Date.now() >= deadline) {
          throw new RuntimeError(
            "RUNTIME_INIT_FAILED",
            `cannot verify deletion of session record "${recordId}": ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        await sleep(100);
        continue;
      }
      if (!remaining) return;
      if (Date.now() >= deadline) {
        throw new RuntimeError(
          "RUNTIME_INIT_FAILED",
          `session record "${recordId}" still exists after the delete deadline`,
        );
      }
      await sleep(100);
    }
  }

  async getAgentSessionId(input: EngineSessionInput): Promise<{ agentSessionId: string | undefined }> {
    return await this.withSession(input, async (client, agentProcessEnv) => {
      await this.ensureSessionHandle(input, client, agentProcessEnv);
      const status = (await client.request<{ acpxRecordId?: string; agentSessionId?: string }>("status")) ?? {};
      return { agentSessionId: status.agentSessionId };
    });
  }

  private async acquirePolicyLock(): Promise<void> {
    while (this.policyTransitionLock) {
      await this.policyTransitionLock;
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.policyTransitionLock = promise;
    this.policyLockRelease = resolve;
  }

  private releasePolicyLock(): void {
    this.policyLockRelease?.();
    this.policyTransitionLock = undefined;
    this.policyLockRelease = undefined;
  }
  /**
   * Transactional prepare (plan §32):
   * 1. Acquire transition lock to serialize updates and block new prompts.
   * 2. Preflight: if ANY session is active/busy, fail closed immediately.
   * 3. Rotation: terminate all idle warm sessions so no session running the old
  *    policy survives. (Sessions exit cleanly without closing the session record).
   */
  async preparePolicyTransition(): Promise<void> {
    this.assertPermissionPlaneHealthy();
    await this.acquirePolicyLock();
    try {
      // Global fail-closed preflight (plan §32): an active turn or an
      // in-flight session acquisition on ANY session races the policy
      // rotation — the transition must not cross that boundary.
      if (this.hasAnyActiveTurn() || this.hasAnyBusinessOp()) {
        throw new RuntimeError(
          "RUNTIME_PERMISSION_BUSY",
          `cannot update permission policy while operations are in flight (fail closed)`,
        );
      }
      if (this.acquiring.size > 0) {
        throw new RuntimeError(
          "RUNTIME_PERMISSION_BUSY",
          `cannot update permission policy while session acquisition(s) for session(s) "${[...this.acquiring.keys()].join(", ")}" are in flight (fail closed)`,
        );
      }
      const live = this.manager?.list() ?? [];
      for (const session of live) {
        if (
          (session.lifecycle !== "idle" && session.lifecycle !== "ready") ||
          session.hasInFlight ||
          !session.isBootstrapVerified
        ) {
          throw new RuntimeError(
            "RUNTIME_PERMISSION_BUSY",
            `cannot update permission policy while session "${session.ref.logicalSessionId}" has in-flight operations (fail closed)`,
          );
        }
      }
      // Do NOT terminate healthy idle sessions — next commit will live-update them
    } catch (error) {
      this.releasePolicyLock();
      throw error;
    }
  }
  /**
   * Fence every session that may have observed the unpublished new policy:
   * verified-terminate ALL currently live sessions, then restore the previous
   * global snapshot. Returns the sessions whose teardown could NOT be
   * verified — the caller must poison the permission plane for those.
   * The transition lock is NOT released here (caller owns it).
   */
  private async fenceSessionsOnNewPolicy(
    prev: { permissionMode: PermissionMode; nonInteractivePermissions: NonInteractivePermissions | undefined; permissionPolicy?: string; generation: number },
  ): Promise<RuntimeSession[]> {
    const targets = this.manager?.list() ?? [];
    const termResults = await Promise.allSettled(targets.map((w) => w.terminate()));
    const unverified: RuntimeSession[] = [];
    for (let i = 0; i < targets.length; i++) {
      const w = targets[i]!;
      const tr = termResults[i]!;
      if (tr.status === "fulfilled" && !w.alive && w.lifecycle === "stopped") {
        await this.manager?.release(w.ref.logicalSessionId, w).catch(() => {});
      } else {
        unverified.push(w);
      }
    }
    // Restore the previous global snapshot so nothing subsequently spawned
    // or resolved can observe the unpublished policy. Generation is restored
    // too: every witness is dead (verified above) or fenced by the poison
    // latch below, so no live generation-N+1 observer remains.
    this.options.permissionMode = prev.permissionMode;
    this.options.nonInteractivePermissions = prev.nonInteractivePermissions;
    this.options.permissionPolicy = prev.permissionPolicy;
    this.permissionGeneration = prev.generation;
    return unverified;
  }
  /**
   * Stage a policy transition: validate, snapshot, mutate globals, fan out
   * to sessions (all-ACKed / benign-partial-compensated / poison forks as
   * documented on commitPolicyTransition). HOLDS the transition lock on
   * every path — the caller must settle the downstream commit (CLI engine)
   * and then call finalizePolicyTransition, or rollbackPolicyTransition on
   * any failure. Never releases the lock itself.
   */
  async stagePolicyTransition(policy: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions;
    permissionPolicy?: string;
  }): Promise<void> {
    this.assertPermissionPlaneHealthy();
    try {
      if (policy.permissionPolicy !== undefined) {
        const { parseXacpxPermissionPolicy } = await import("./runtime/runtime-permission-policy");
        parseXacpxPermissionPolicy(policy.permissionPolicy);
      }
    } catch (err) {
      throw new RuntimeError("RUNTIME_INIT_FAILED", `invalid permission policy: ${err instanceof Error ? err.message : String(err)}`);
    }
    const prev = {
      permissionMode: this.options.permissionMode,
      nonInteractivePermissions: this.options.nonInteractivePermissions,
      ...(this.options.permissionPolicy !== undefined ? { permissionPolicy: this.options.permissionPolicy } : {}),
      generation: this.permissionGeneration,
    };
    const live = this.manager?.list() ?? [];
    const maxSessionGeneration = live.reduce(
      (max, session) => Math.max(max, this.sessionPermissionState.get(session)?.generation ?? 0),
      this.permissionGeneration,
    );
    const nextGeneration = maxSessionGeneration + 1;
    this.options.permissionMode = policy.permissionMode;
    this.options.nonInteractivePermissions = policy.nonInteractivePermissions;
    this.options.permissionPolicy = policy.permissionPolicy;
    this.permissionGeneration = nextGeneration;
    // Remember the staged snapshot so a later abort (CLI commit failed
    // downstream) can restore exact all-old even after success here.
    this.lastStagedPrevSnapshot = prev;
    if (live.length === 0) {
      return;
    }
    const results = await Promise.allSettled(
      live.map((w) =>
        w.request<{ generation: number; accepted: boolean }>("permission.update", {
          generation: nextGeneration,
          permissionMode: policy.permissionMode,
          threadPermissionMode: null,
          nonInteractivePermissions: policy.nonInteractivePermissions,
          ...(policy.permissionPolicy !== undefined ? { permissionPolicy: policy.permissionPolicy } : { permissionPolicy: null, clearPermissionPolicy: true }),
        }),
      ),
    );
    const globalSignature = JSON.stringify([policy.permissionMode, policy.permissionPolicy ?? null, null]);
    const failed = live.filter((w, i) => {
      const r = results[i];
      const ok = Boolean(r && r.status === "fulfilled" && (r.value as { accepted?: boolean }).accepted === true);
      if (ok) {
        this.sessionPermissionState.set(w, {
          signature: globalSignature,
          generation: nextGeneration,
          permissionMode: policy.permissionMode,
          ...(policy.permissionPolicy !== undefined ? { permissionPolicy: policy.permissionPolicy } : {}),
          threadPermissionMode: null,
        });
      }
      return !ok;
    });
    if (failed.length === 0) {
      return;
    }
    // Partial fan-out. An ACKed session runs the new policy, which stays
    // consistent: the outer layer publishes the new config on success, so
    // the end state is all-new (never mixed). Only sessions that REJECTED
    // the update are fenced here. If any of those cannot be
    // verified-terminated, an unverified process may enforce the new policy
    // while everything else must stay old — that forks to the explicit
    // failed-closed latch below (all-old globals + no new turns).
    const termResults = await Promise.allSettled(failed.map((w) => w.terminate()));
    const failedUnverified = failed.filter((w, i) => {
      const tr = termResults[i];
      return !(tr && tr.status === "fulfilled" && !w.alive && w.lifecycle === "stopped");
    });
    for (const w of failed) {
      if (!failedUnverified.includes(w)) {
        await this.manager?.release(w.ref.logicalSessionId, w).catch(() => {});
      }
    }
    if (failedUnverified.length === 0) {
      return;
    }
    const stillUnverified = await this.fenceSessionsOnNewPolicy(prev);
    this.lastStagedPrevSnapshot = undefined;
    this.poisonPermissionPlane(
      `policy fan-out failed for ${failed.map((w) => `"${w.ref.logicalSessionId}"`).join(", ")} and teardown is unverified for ${stillUnverified.map((w) => `"${w.ref.logicalSessionId}"`).join(", ")}`,
    );
    throw new RuntimeError(
      "RUNTIME_WORKER_TEARDOWN_PENDING",
      `permission update failed for session(s) ${failed.map((w) => `"${w.ref.logicalSessionId}"`).join(", ")} and session teardown is unverified; runtime permission plane is failed closed`,
    );
  }
  /**
   * Finalize a staged transition: clear the staged snapshot and release the
   * admission lock, admitting queued turns under the new policy. Called only
   * after every downstream commit (CLI engine) has succeeded.
   */
  finalizePolicyTransition(): void {
    this.lastStagedPrevSnapshot = undefined;
    this.releasePolicyLock();
  }
  /**
   * Transactional commit: stage + finalize (PR7 direct path). Equivalent to
   * the Router's prepare → stage → CLI → finalize with an infallible CLI.
   */
  async commitPolicyTransition(policy: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions;
    permissionPolicy?: string;
  }): Promise<void> {
    try {
      await this.stagePolicyTransition(policy);
    } catch (error) {
      this.releasePolicyLock();
      throw error;
    }
    this.finalizePolicyTransition();
  }
  /**
   * Post-stage abort: the Runtime stage succeeded but a downstream commit
   * (CLI engine) failed, so the new policy must never go live anywhere.
   * Runs WITH the transition lock held (no new turn could have executed
   * under the staged policy): restores the staged snapshot and fences every
   * live session (a session spawned after the stage also inherited the
   * unpublished policy). Unverified teardown poisons the plane.
   */
  private async abortStagedPolicyTransition(): Promise<void> {
    const prev = this.lastStagedPrevSnapshot;
    this.lastStagedPrevSnapshot = undefined;
    if (!prev) return;
    const unverified = await this.fenceSessionsOnNewPolicy(prev);
    if (unverified.length > 0) {
      this.poisonPermissionPlane(
        `post-commit abort left unverified teardown for ${unverified.map((w) => `"${w.ref.logicalSessionId}"`).join(", ")}`,
      );
      throw new RuntimeError(
        "RUNTIME_WORKER_TEARDOWN_PENDING",
        `post-commit abort left unverified session teardown; runtime permission plane is failed closed`,
      );
    }
  }
  /**
   * Transactional rollback: abort a staged (or committed-then-CLI-failed)
   * snapshot back to exact all-old and release the admission lock. Runs
   * with the lock held, so no turn could have executed under the staged
   * policy. End state is exact all-old — or, only when a session teardown
   * cannot be verified, the explicit failed-closed latch.
   */
  async rollbackPolicyTransition(): Promise<void> {
    try {
      await this.abortStagedPolicyTransition();
    } finally {
      this.releasePolicyLock();
    }
  }

  async updatePermissionPolicy(policy: {
    permissionMode: PermissionMode;
    nonInteractivePermissions: NonInteractivePermissions;
    permissionPolicy?: string;
  }): Promise<Record<string, never>> {
    await this.preparePolicyTransition();
    await this.commitPolicyTransition(policy);
    return {};
  }
  shutdown(): Promise<Record<string, never>> {
    this.shutdownPromise ??= this.performShutdown();
    return this.shutdownPromise;
  }

  private async performShutdown(): Promise<Record<string, never>> {
    this.shuttingDown = true;
    for (const timer of this.idleTimers.values()) {
      clearTimeout(timer);
    }
    this.idleTimers.clear();
    this.coolPending.clear();
    if (this.draining.size > 0) {
      let _shutdownTimer: ReturnType<typeof setTimeout> | undefined;
      const _shutdownTimeout = new Promise<void>((resolve) => {
        _shutdownTimer = setTimeout(resolve, 8_000);
        _shutdownTimer.unref?.();
      });
      try {
        await Promise.race([Promise.allSettled([...this.draining.values()]), _shutdownTimeout]);
      } finally {
        if (_shutdownTimer) clearTimeout(_shutdownTimer);
      }
    }
    try {
      await this.manager?.shutdownAll();
    } finally {
      this.lifecycle = "disposed";
    }
    return {};
  }
}
export class RuntimeError extends Error {
  constructor(readonly code: RuntimeErrorCode | string, message: string) {
    super(message);
  }
}

export class RuntimeSessionUnavailableError extends RuntimeError {
  constructor(message: string) {
    super("RUNTIME_ENGINE_UNSUPPORTED", message);
  }
}

/**
 * Single stable error boundary (plan §42/§43): EVERY error escaping the
 * RuntimeEngine carries a stable RuntimeErrorCode, so the BridgeServer
 * error boundary never flattens a typed session failure into
 * BRIDGE_INTERNAL_ERROR.
 */
export function toStableRuntimeError(error: unknown): Error {
  if (error instanceof RuntimeError) return error;
  if (error instanceof RuntimeSessionRpcError) {
    // Session RPC errors are already mapped to contract codes session-side
    // (mapRuntimeError in the engine boundary) — carry the code 1:1.
    return new RuntimeError(error.code, error.message);
  }
  if (error instanceof RuntimeSessionCrashError) {
    return new RuntimeError("RUNTIME_WORKER_CRASHED", error.message);
  }
  if (error instanceof RuntimeSessionBootstrapError) {
    return new RuntimeError("RUNTIME_INIT_FAILED", error.message);
  }
  if (error instanceof RuntimeSessionTeardownPendingError) {
    return new RuntimeError(error.code, error.message);
  }
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Wraps a teardown/terminate failure: the session tree was NOT verifiably
 * discharged, so the RPC must reject with the stable teardown-pending code —
 * never leak a raw process-tree error into BRIDGE_INTERNAL_ERROR.
 */
function toTeardownError(key: string, error: unknown): RuntimeError {
  const stable = toStableRuntimeError(error);
  if (stable instanceof RuntimeError && stable.code === "RUNTIME_WORKER_TEARDOWN_PENDING") return stable;
  return new RuntimeError(
    "RUNTIME_WORKER_TEARDOWN_PENDING",
    `runtime session for session "${key}" teardown did not verify: ${stable.message}`,
  );
}

// Re-exported so callers can instanceof without importing two modules.
export { RuntimeSessionCrashError };
const MAX_RUNTIME_IMAGE_BYTES = 100 * 1024 * 1024;

/** PR4: convert xacpx prompt media into ACP binary attachments (image/audio)
 *  plus a text attachment for non-binary files, matching CLI behavior. */
async function buildRuntimeAttachments(
  media?: PromptMediaInput,
): Promise<Array<{ mediaType: string; data: string }>> {
  if (!media) return [];
  const mediaList = Array.isArray(media) ? media : [media];
  const attachments: Array<{ mediaType: string; data: string }> = [];
  for (const item of mediaList) {
    if (item.type === "image") {
      const imageData = await readImageFileBounded(item.filePath, MAX_RUNTIME_IMAGE_BYTES);
      attachments.push({
        mediaType: item.mimeType || "image/png",
        data: imageData.toString("base64"),
      });
      continue;
    }
    if (item.type === "audio") {
      const audioData = await readImageFileBounded(item.filePath, MAX_RUNTIME_IMAGE_BYTES);
      attachments.push({ mediaType: item.mimeType || "audio/mpeg", data: audioData.toString("base64") });
      continue;
    }
    // video/file: pinned acpx 0.16.0 public Runtime maps ONLY image/* and
    // audio/* attachments to ACP content blocks. Silently dropping them would
    // make the agent unaware an attachment exists — fail closed instead
    // (CLI lane remains available for these types).
    throw new RuntimeError(
      "RUNTIME_ENGINE_UNSUPPORTED",
      `Runtime engine does not support ${item.type} attachments (pinned acpx Runtime only forwards image/audio); use the CLI engine for this session`,
    );
  }
  return attachments;
}

// Plan parity gate: acpx versions without structured plan entries flatten
// plan events to a single status text ("plan: <first entry content>"). The
// engine forwards structured entries as prompt.plan when present (replace
// semantics, including explicit empty replacements) and drops text-only plan:
// fabricating a PlanEntry would feed the upper layers wrong data, and a
// "plan: ..." chat line misrenders as a broken tool call.

const PROMPT_PLAN_STATUSES: ReadonlySet<string> = new Set(["pending", "in_progress", "completed"]);
const PROMPT_PLAN_PRIORITIES: ReadonlySet<string> = new Set(["high", "medium", "low"]);

/**
 * Validate session-supplied plan entries at the process boundary (session
 * speaks JSON over stdio — shape is not trusted). Returns undefined unless
 * the payload is a list; an empty list is a valid explicit replacement,
 * while a non-empty list with zero usable entries is absence (mapping it
 * to a clear would wipe a previously displayed valid plan).
 */
function toPromptPlanEntries(value: unknown): PlanEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (value.length === 0) return [];
  const entries: PlanEntry[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const content = typeof record.content === "string" ? record.content.trim() : "";
    const status = typeof record.status === "string" ? record.status.trim() : "";
    if (!content || !PROMPT_PLAN_STATUSES.has(status)) continue;
    const priority = typeof record.priority === "string" ? record.priority.trim() : "";
    entries.push({
      content,
      status: status as PlanEntry["status"],
      ...(PROMPT_PLAN_PRIORITIES.has(priority)
        ? { priority: priority as NonNullable<PlanEntry["priority"]> }
        : {}),
    });
  }
  return entries.length > 0 ? entries : undefined;
}

export function mapRuntimeToolEvent(event: {
  toolCallId?: string;
  title?: string;
  status?: string;
  kind?: string;
  locations?: unknown;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown;
  summary?: string;
  /** First-frame epoch ms for this toolCallId, stamped by the merge layer. */
  firstSeen?: number;
}): ToolUseEvent {
  const toolCallId = event.toolCallId || `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const title = (event.title ?? "").trim();
  const toolName = title || "Tool";
  const summaryRaw = event.summary || summarizeToolInput(event.rawInput, title) || summarizeToolOutput(event.rawOutput);
  const summary = summaryRaw && summaryRaw !== title ? summaryRaw : undefined;
  // Note: pinned acpx 0.16.0 Runtime tool_call exposes no _meta, so a status-less
  // terminal carrying only _meta.claudeCode.toolResponse is indistinguishable from
  // a keep-alive and stays running; CLI closes it via hasClaudeToolResponse; fixing
  // needs an upstream contract signal — do NOT change mapping logic.
  const statusRaw = (event.status ?? "").toLowerCase();
  const status: ToolUseStatus =
    statusRaw === "completed" || statusRaw === "success"
      ? "success"
      : statusRaw === "failed" || statusRaw === "error"
        ? "error"
        : "running";
  const validKinds = new Set(["read", "search", "execute", "edit", "delete", "move", "fetch", "think", "other"]);
  const kind: ToolUseKind =
    typeof event.kind === "string" && validKinds.has(event.kind.toLowerCase())
      ? (event.kind.toLowerCase() as ToolUseKind)
      : "other";
  // Same contract as the CLI builder: duration exists only once the call leaves
  // "running". A terminal frame with no first-seen stamp reports 0 rather than
  // undefined, so both engines agree and a consumer can distinguish "unknown
  // duration" (running) from "instant" (terminal, unstamped).
  const durationMs = status === "running"
    ? undefined
    : event.firstSeen === undefined
      ? 0
      : Math.max(0, Date.now() - event.firstSeen);
  const startedAt = status === "running" ? event.firstSeen : undefined;

  return {
    toolCallId,
    toolName,
    kind,
    status,
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(summary ? { summary } : {}),
    ...(event.rawInput !== undefined ? { rawInput: event.rawInput } : {}),
    ...(event.rawOutput !== undefined ? { rawOutput: event.rawOutput } : {}),
    ...(event.content !== undefined ? { content: event.content } : {}),
    ...(event.locations !== undefined ? { locations: event.locations } : {}),
  };
}
function userContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (typeof content !== "object" || content === null) return "";
  const c = content as Record<string, unknown>;
  if ("Text" in c && typeof c.Text === "string") return c.Text;
  if ("text" in c && typeof c.text === "string") return c.text;
  if ("Mention" in c && typeof (c.Mention as { content?: string })?.content === "string") return (c.Mention as { content: string }).content;
  if ("Image" in c) return (c.Image as { source?: string })?.source || "[image]";
  if ("Audio" in c) return `[audio] ${(c.Audio as { mime_type?: string })?.mime_type || "audio"}`;
  return "";
}

function agentContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (typeof content !== "object" || content === null) return "";
  const c = content as Record<string, unknown>;
  if ("Text" in c && typeof c.Text === "string") return c.Text;
  if ("text" in c && typeof c.text === "string") return c.text;
  if ("Thinking" in c && typeof (c.Thinking as { text?: string })?.text === "string") return (c.Thinking as { text: string }).text;
  if ("RedactedThinking" in c) return "[redacted_thinking]";
  if ("ToolUse" in c && typeof (c.ToolUse as { name?: string })?.name === "string") return `[tool:${(c.ToolUse as { name: string }).name}]`;
  return "";
}

/** One stored transcript part, as the ACP session store persists it. */
function messagePartToText(part: Record<string, unknown>): string {
  const text = typeof part.text === "string" ? part.text : "";
  if (part.type === "reasoning") return text;
  if (part.type === "tool") {
    const tool = part.tool as Record<string, unknown> | undefined;
    const name = typeof tool?.toolName === "string" && tool.toolName ? tool.toolName : "tool";
    return `[tool:${name}]`;
  }
  return text;
}

export function extractConversationEntries(record: Record<string, unknown>): Array<{ role: string; textPreview: string }> {
  const entries: Array<{ role: string; textPreview: string }> = [];
  if (Array.isArray(record.messages)) {
    for (const message of record.messages) {
      if (message === "Resume") continue;
      if (typeof message !== "object" || message === null) continue;
      if ("User" in message && message.User) {
        const userContent = Array.isArray(message.User.content) ? message.User.content : [message.User.content];
        const text = userContent.map(userContentToText).join(" ").trim();
        if (text) entries.push({ role: "user", textPreview: text });
      } else if ("Agent" in message && message.Agent) {
        const agentContent = Array.isArray(message.Agent.content) ? message.Agent.content : [message.Agent.content];
        const text = agentContent.map(agentContentToText).join(" ").trim();
        if (text) entries.push({ role: "assistant", textPreview: text });
      } else if ("role" in message && typeof message.role === "string") {
        const text = typeof message.content === "string"
          ? message.content
          : Array.isArray(message.content)
            ? message.content.map((b: unknown) => typeof b === "string" ? b : typeof (b as { text?: string })?.text === "string" ? (b as { text: string }).text : "").join(" ").trim()
            : Array.isArray(message.parts)
              ? (message.parts as Array<Record<string, unknown>>).map(messagePartToText).join(" ").trim()
              : typeof (message as { text?: string }).text === "string" ? (message as { text: string }).text : "";
        if (text) entries.push({ role: message.role, textPreview: text });
      }
    }
  }
  return entries;
}

export function extractTextFromAcpMessage(parsed: Record<string, unknown>): string[] {
  const results: string[] = [];
  const update = (parsed.params as { update?: Record<string, unknown> } | undefined)?.update;
  if (update) {
    if (typeof update.text === "string" && update.text) {
      results.push(update.text);
    }
    if (typeof update.content === "string" && update.content) {
      results.push(update.content);
    } else if (Array.isArray(update.content)) {
      for (const item of update.content) {
        if (typeof item === "string" && item) results.push(item);
        else if (item && typeof (item as { text?: string }).text === "string" && (item as { text: string }).text) {
          results.push((item as { text: string }).text);
        }
      }
    } else if (update.content && typeof (update.content as { text?: string }).text === "string") {
      results.push((update.content as { text: string }).text);
    }
    if (update.delta && typeof (update.delta as { text?: string }).text === "string") {
      results.push((update.delta as { text: string }).text);
    }
  }
  if (results.length === 0) {
    if (typeof parsed.text === "string" && parsed.text) {
      results.push(parsed.text);
    } else if (typeof parsed.content === "string" && parsed.content) {
      results.push(parsed.content);
    }
  }
  return results;
}
