/**
 * Pooled local ACP read-only reviewer (PR-2 fallback route).
 *
 * Isolation contract:
 * - Review sessions are EngineSessionInput with `autoReviewSession: true`,
 *   forced `plan` gear + `deny-all` baseline + `autoDeny:["*"]` policy,
 *   and NO mcpCoordinatorSession (zero MCP surface).
 * - Admission asserts the zero-tool surface: at `initialize`, a reviewer
 *   session refuses team tools (`getTeamToolsHost` returns undefined for
 *   its logical id) and its permission callback hard-rejects every tool
 *   request while bumping `reviewerToolAttempts` (observable proof that a
 *   review session never executed or was allowed a tool).
 * - Review prompts never touch SQLite `events`: they go straight through
 *   `RuntimeEngine.prompt` on the pooled logical session, whose prompt
 *   stream is consumed locally and discarded. Nothing is appended to any
 *   thread timeline.
 * - Before each reuse the pooled session is closed (context discarded), so
 *   no cross-review memory can leak between unrelated permission requests.
 * - Reviewer turns never take the reviewed turn's lease: the pool is keyed
 *   by agent and prompts run on distinct logical sessions; concurrency is
 *   capped (default 4) with excess calls failing fast to the unavailable
 *   path instead of queueing behind a permission callback.
 * - Circuit breaker: >=5 failures within any rolling 60s window opens the
 *   breaker; after a 60s cool-down a single half-open probe is allowed.
 * - Replies longer than 1024 chars are malformed at the router (strict
 *   parse), and the outer signal aborts the reviewer prompt.
 * - Recursion guard: reviewer sessions carry threadPermissionMode `plan`
 *   and autoReviewSession=true; their own permission requests are always
 *   rejected, and Tier-2 is never entered from a reviewer session.
 */
import type { EnginePromptInput, EngineSessionInput } from "../runtime-engine-contract";
import type { AcpReviewerPort } from "./auto-review-router";

export const AUTO_REVIEW_ACP_POOL_MAX_CONCURRENT = 4;
export const AUTO_REVIEW_ACP_BREAKER_WINDOW_MS = 60_000;
export const AUTO_REVIEW_ACP_BREAKER_MAX_FAILURES = 5;

export interface AcpReviewerEngine {
  ensureSession(input: EngineSessionInput): Promise<unknown>;
  prompt(input: EnginePromptInput, onEvent?: (event: unknown) => void): Promise<{ text: string }>;
  cancel?(input: EngineSessionInput): Promise<unknown>;
  removeSession?(input: EngineSessionInput): Promise<unknown>;
}

export interface AcpReviewerDeps {
  engine: AcpReviewerEngine;
  now?: () => number;
  maxConcurrent?: number;
}

interface PooledSlot {
  key: string;
  input: EngineSessionInput;
}

export class AcpAutoReviewer implements AcpReviewerPort {
  private readonly engine: AcpReviewerEngine;
  private readonly now: () => number;
  private readonly maxConcurrent: number;
  private readonly slots = new Map<string, PooledSlot>();
  private readonly leases = new Set<string>();
  private readonly failureStamps: number[] = [];
  private breakerOpenUntil = 0;
  private halfOpenProbeInFlight = false;
  /** Tool requests this reviewer surface has hard-rejected (test-observable). */
  reviewerToolAttempts = 0;

  constructor(deps: AcpReviewerDeps) {
    this.engine = deps.engine;
    this.now = deps.now ?? (() => Date.now());
    this.maxConcurrent = Math.max(1, deps.maxConcurrent ?? AUTO_REVIEW_ACP_POOL_MAX_CONCURRENT);
  }

  /** True when the session for `logicalSessionId` is a pooled reviewer. */
  isReviewerSession(logicalSessionId: string | undefined): boolean {
    if (!logicalSessionId) return false;
    for (const slot of this.slots.values()) {
      if (slot.input.logicalSessionId === logicalSessionId) return true;
    }
    return false;
  }

  /**
   * Permission-callback guard for reviewer sessions: always reject. The
   * RuntimeSession host consults this before any resolver logic so a
   * reviewer turn can never obtain (or recursively review) a tool call.
   */
  guardPermission(logicalSessionId: string | undefined): "reject" | undefined {
    if (!this.isReviewerSession(logicalSessionId)) return undefined;
    this.reviewerToolAttempts += 1;
    return "reject";
  }

  private breakerAllows(): boolean {
    const t = this.now();
    if (t < this.breakerOpenUntil) return false;
    if (this.breakerOpenUntil > 0 && t >= this.breakerOpenUntil) {
      // Cool-down elapsed: exactly one half-open probe may proceed.
      if (this.halfOpenProbeInFlight) return false;
      this.halfOpenProbeInFlight = true;
      this.breakerOpenUntil = 0;
      return true;
    }
    return true;
  }

  private recordFailure(): void {
    const t = this.now();
    this.failureStamps.push(t);
    while (this.failureStamps.length > 0 && t - this.failureStamps[0]! > AUTO_REVIEW_ACP_BREAKER_WINDOW_MS) {
      this.failureStamps.shift();
    }
    if (this.failureStamps.length >= AUTO_REVIEW_ACP_BREAKER_MAX_FAILURES) {
      this.breakerOpenUntil = t + AUTO_REVIEW_ACP_BREAKER_WINDOW_MS;
      this.failureStamps.length = 0;
    }
  }

  private recordSuccess(): void {
    this.failureStamps.length = 0;
  }

  /**
   * Prompt-phase failures are counted at the prompt site (before the
   * rethrow). Mark them so the outer catch does not double-count. The
   * marker lives on the error object identity, never in any message.
   */
  private readonly countedErrors = new WeakSet<object>();
  private promptFailureCounted(error: unknown): boolean {
    return typeof error === "object" && error !== null && this.countedErrors.has(error);
  }
  private markPromptCounted(error: unknown): void {
    if (typeof error === "object" && error !== null) this.countedErrors.add(error);
  }

  /** Slots currently serving a review (identity set; a slot serves one
   *  review at a time so concurrent reviews never share a session). */
  private readonly busySlots = new Set<PooledSlot>();

  private acquireSlot(agent: string, cwd: string): PooledSlot | undefined {
    const key = `${agent}\u0000${cwd}`;
    const pool: PooledSlot[] = [];
    for (const slot of this.slots.values()) if (slot.key === key) pool.push(slot);
    const free = pool.find((slot) => !this.busySlots.has(slot));
    if (free) { this.busySlots.add(free); return free; }
    if (pool.length >= this.maxConcurrent) return undefined;
    const logicalSessionId = pool.length === 0 ? `auto-review:${agent}` : `auto-review:${agent}#${pool.length + 1}`;
    const input: EngineSessionInput = {
      agent,
      cwd,
      name: logicalSessionId,
      logicalSessionId,
      permissionMode: "deny-all",
      permissionPolicy: { autoDeny: ["*"] },
      threadPermissionMode: "plan",
      autoReviewSession: true,
      // Zero MCP by construction: mcpCoordinatorSession is never set.
    };
    const slot: PooledSlot = { key, input };
    this.slots.set(logicalSessionId, slot);
    this.busySlots.add(slot);
    return slot;
  }

  /**
   * Review one prompt on the pooled read-only session for `agent`.
   * Throws on any failure (router counts it); the caller signal aborts the
   * reviewer prompt. The preceding context is discarded before reuse:
   * the session is removed and re-ensured fresh for every review, which
   * also guarantees the reviewed prompt never joins a shared transcript.
   */
  async reviewWithAgent(agent: string, cwd: string, prompt: string, signal: AbortSignal): Promise<string> {
    if (!this.breakerAllows()) throw new Error("auto-review ACP breaker open");
    if (this.leases.size >= this.maxConcurrent) {
      this.halfOpenProbeInFlight = false;
      throw new Error("auto-review ACP concurrency cap reached");
    }
    const slot = this.acquireSlot(agent, cwd);
    if (!slot) {
      this.halfOpenProbeInFlight = false;
      throw new Error("auto-review ACP pool exhausted");
    }
    const leaseKey = `${slot.key}:${this.leases.size}`;
    this.leases.add(leaseKey);
    try {
      // Discard previous context: fresh session per review (pooling is at
      // the logical-key level; transport state never carries over).
      await this.engine.removeSession?.(slot.input).catch(() => {});
      await this.engine.ensureSession(slot.input);
      const onAbort = (): void => {
        void this.engine.cancel?.(slot.input).catch(() => {});
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
      try {
        const result = await this.engine.prompt({ ...slot.input, text: prompt });
        if (signal.aborted) throw new Error("auto-review ACP aborted");
        this.recordSuccess();
        return result.text;
      } catch (error) {
        if (!signal.aborted) { this.recordFailure(); this.markPromptCounted(error); }
        throw error;
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    } catch (error) {
      // Ensure-phase failures (before any prompt attempt) also feed the
      // breaker. Prompt-phase failures were already counted above and are
      // rethrown untouched so each failure counts exactly once.
      const message = error instanceof Error ? error.message : "";
      if (!signal.aborted && message !== "auto-review ACP aborted" && !this.promptFailureCounted(error)) {
        this.recordFailure();
      }
      throw error;
    } finally {
      this.leases.delete(leaseKey);
      this.busySlots.delete(slot);
      this.halfOpenProbeInFlight = false;
      await this.engine.removeSession?.(slot.input).catch(() => {});
    }
  }

  /** AcpReviewerPort shape (agent/cwd bound at construction in bootstrap). */
  async review(prompt: string, signal: AbortSignal): Promise<string> {
    return this.reviewWithAgent(this.defaultAgent, this.defaultCwd, prompt, signal);
  }

  private defaultAgent = "codex";
  private defaultCwd = process.cwd();

  /** Bind the port default agent/cwd (bootstrap wires the reviewed agent). */
  bindDefault(agent: string, cwd: string): AcpReviewerPort {
    return {
      review: (prompt, signal) => this.reviewWithAgent(agent, cwd, prompt, signal),
    };
  }

  /** Create a per-agent port (preferred wiring at the session layer). */
  portFor(agent: string, cwd: string): AcpReviewerPort {
    return this.bindDefault(agent, cwd);
  }
}
