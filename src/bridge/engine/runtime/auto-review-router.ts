/**
 * Dual-route Tier-2 auto-review router (PR-2).
 *
 * Order: direct HTTP (preferred) -> pooled local ACP read-only reviewer ->
 * unavailable (fail-closed to human). Budget discipline mirrors Cindy:
 * per-attempt timeout (default 12s, clamped [1000, 30000]), at most 3
 * attempts per route with 100/200ms backoff, a second attempt only starts
 * when the remaining budget can still cover a full attempt, and a hard
 * total guard so a transport ignoring AbortSignal can never hang the
 * permission callback. 402/429 normalize to `quota_exhausted` and 401/403
 * to `configuration_unavailable` — neither is retried; both degrade to the
 * next route immediately. A caller abort stops the chain at once and
 * starts no new attempt. Late results after abort/guard are discarded.
 *
 * Logging contract: callers may record only the enum outcome + duration;
 * this module never logs prompts, actions, or response bodies.
 */
import {
  reviewViaDirect,
  type DirectAutoReviewConfig,
  type DirectReviewDeps,
} from "./auto-review-direct";
import {
  parseAutoPermissionReviewDecision,
  type AutoReviewDecision,
  type AutoReviewUnavailableReason,
} from "./auto-review-reviewer";

export const AUTO_REVIEW_DEFAULT_TIMEOUT_MS = 12_000;
export const AUTO_REVIEW_MAX_TIMEOUT_MS = 30_000;
export const AUTO_REVIEW_MIN_TIMEOUT_MS = 1_000;
export const AUTO_REVIEW_MAX_ATTEMPTS = 3;
export const AUTO_REVIEW_BACKOFF_MS: readonly number[] = [100, 200];
/** Scheduling slack added to the hard guard (ignored-abort transports). */
export const AUTO_REVIEW_GUARD_SLACK_MS = 1_000;
/** ACP reviewer route hard cap (independent budget, incl. scheduling slack). */
export const AUTO_REVIEW_ACP_BUDGET_MS = 60_000;
/** Per-attempt ACP deadline (a cold local model turn outlasts HTTP). */
export const AUTO_REVIEW_ACP_ATTEMPT_MS = 30_000;

export function clampAutoReviewTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return AUTO_REVIEW_DEFAULT_TIMEOUT_MS;
  return Math.min(AUTO_REVIEW_MAX_TIMEOUT_MS, Math.max(AUTO_REVIEW_MIN_TIMEOUT_MS, Math.round(value)));
}

/** Total retry budget for one route: timeout*attempts + backoff sum. */
export function autoReviewRetryBudgetMs(timeoutMs: number, attempts: number = AUTO_REVIEW_MAX_ATTEMPTS): number {
  const backoffTotal = AUTO_REVIEW_BACKOFF_MS.slice(0, Math.max(0, attempts - 1)).reduce((sum, ms) => sum + ms, 0);
  return timeoutMs * attempts + backoffTotal;
}

export interface AcpReviewerPort {
  review(prompt: string, signal: AbortSignal): Promise<string>;
}

export interface AutoReviewRouteDeps extends DirectReviewDeps {
  directConfig?: DirectAutoReviewConfig;
  acpReviewer?: AcpReviewerPort;
  /** Test clock seam: monotonic now in ms. */
  now?: () => number;
}

export type AutoReviewRouteOutcome =
  | { kind: "decision"; decision: AutoReviewDecision; route: "direct" | "acp"; attempts: number }
  | {
      kind: "unavailable";
      unavailableReason: AutoReviewUnavailableReason;
      decision: AutoReviewDecision;
      attempts: number;
    };

function unavailableDecision(reason: AutoReviewUnavailableReason): AutoReviewDecision {
  return { verdict: "ask", unavailable: true, unavailableReason: reason, policyReason: true };
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Race one route attempt against (a) the attempt deadline and (b) the
 * caller's signal. Resolves null when the attempt loses either race; a
 * late-settling transport result is dropped by the race itself.
 */
async function raceAttempt<T>(
  work: Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<T | null> {
  if (signal.aborted) return null;
  const onAbort = new Promise<null>((resolve) => {
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  const onTimeout = sleep(timeoutMs).then(() => null);
  const winner = await Promise.race([
    work.then((value) => value, () => null),
    onAbort,
    onTimeout,
  ]);
  return winner;
}

/**
 * Route one review prompt through direct -> ACP -> unavailable.
 * `prompt` is the fully-built review prompt (see auto-review-reviewer.ts).
 * Never throws; never returns a silent allow.
 */
export async function routeAutoReview(
  prompt: string,
  signal: AbortSignal,
  deps: AutoReviewRouteDeps = {},
): Promise<AutoReviewRouteOutcome> {
  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? (() => Date.now());
  let attempts = 0;
  let exhaustedQuota = false;
  let sawConfigFailure = false;
  let sawTimeout = false;

  // --- Route 1: direct HTTP -------------------------------------------------
  const direct = deps.directConfig;
  if (direct && direct.enabled) {
    const timeoutMs = clampAutoReviewTimeoutMs(direct.timeoutMs);
    const budgetMs = autoReviewRetryBudgetMs(timeoutMs);
    const startedAt = now();
    const guardDeadline = startedAt + budgetMs + AUTO_REVIEW_GUARD_SLACK_MS;
    for (let attempt = 1; attempt <= AUTO_REVIEW_MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) break;
      if (attempt > 1) {
        if (now() + timeoutMs > guardDeadline) break;
        const backoff = AUTO_REVIEW_BACKOFF_MS[attempt - 2] ?? 0;
        if (backoff > 0) await sleep(backoff);
        if (signal.aborted) break;
        if (now() + timeoutMs > guardDeadline) break;
      }
      attempts++;
      const outcome = await raceAttempt(
        reviewViaDirect(direct, prompt, signal, deps),
        signal,
        Math.min(timeoutMs, Math.max(0, guardDeadline - now())),
        sleep,
      );
      if (signal.aborted) break;
      if (outcome === null) { sawTimeout = true; continue; }
      if (outcome.kind === "decision") {
        return { kind: "decision", decision: outcome.decision, route: "direct", attempts };
      }
      if (outcome.kind === "quota_exhausted") { exhaustedQuota = true; break; }
      if (outcome.kind === "configuration_unavailable") { sawConfigFailure = true; break; }
      if (outcome.failure === "timeout") sawTimeout = true;
    }
  }

  // --- Route 2: pooled local ACP read-only reviewer -------------------------
  if (!signal.aborted && deps.acpReviewer) {
    const startedAt = now();
    const deadline = startedAt + AUTO_REVIEW_ACP_BUDGET_MS;
    for (let attempt = 1; attempt <= AUTO_REVIEW_MAX_ATTEMPTS; attempt++) {
      if (signal.aborted) break;
      if (attempt > 1) {
        if (now() + AUTO_REVIEW_ACP_ATTEMPT_MS > deadline) break;
        const backoff = AUTO_REVIEW_BACKOFF_MS[attempt - 2] ?? 0;
        if (backoff > 0) await sleep(backoff);
        if (signal.aborted) break;
      }
      attempts++;
      const text = await raceAttempt(
        deps.acpReviewer.review(prompt, signal),
        signal,
        Math.min(AUTO_REVIEW_ACP_ATTEMPT_MS, Math.max(0, deadline - now())),
        sleep,
      );
      if (signal.aborted) break;
      if (text === null) { sawTimeout = true; continue; }
      const decision = parseAutoPermissionReviewDecision(text);
      if (decision) return { kind: "decision", decision, route: "acp", attempts };
      // Malformed / oversized ACP reply: transient within this route.
    }
  }

  // --- Both routes unavailable: fail closed to a human -----------------------
  const reason: AutoReviewUnavailableReason = exhaustedQuota
    ? "quota_exhausted"
    : sawConfigFailure
      ? "configuration_unavailable"
      : sawTimeout
        ? "timeout"
        : "no_available_model";
  return {
    kind: "unavailable",
    unavailableReason: reason,
    decision: unavailableDecision(reason),
    attempts,
  };
}
