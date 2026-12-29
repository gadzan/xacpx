/**
 * Direct HTTP transport for Tier-2 auto review (PR-2).
 *
 * PRED-004 PR-1 extracted the wire transport into the shared
 * `utility-text` module. This file is now the thin auto-review wrapper:
 * it pins the reviewer system prompt / token budget and maps the raw
 * text outcome through `parseAutoPermissionReviewDecision`. Signatures
 * and outcomes are unchanged from the pre-extraction transport.
 *
 * Status normalization (never retried by the router):
 * - 402/429 -> `quota_exhausted`
 * - 401/403 -> `configuration_unavailable`
 * - 408/5xx/timeout/empty/malformed -> transient (`retryable`)
 *
 * The API key travels ONLY in the Authorization / x-api-key header to the
 * configured endpoint. It is never placed in the prompt, the result, an
 * error string, or a log line (callers log only the enum outcome + ms).
 * Every request races the caller's AbortSignal with a hard total guard, so
 * a fetch that ignores abort can never hang the permission callback.
 */
import {
  parseAutoPermissionReviewDecision,
  type AutoReviewDecision,
} from "./auto-review-reviewer";
import {
  boundedUtilityFetch,
  buildUtilityRequest,
  requestUtilityText,
  type UtilityTextConfig,
  type UtilityTextDeps,
  type UtilityTextTransport,
} from "./utility-text";

export type DirectTransport = UtilityTextTransport;

export interface DirectAutoReviewConfig extends UtilityTextConfig {
  enabled: true;
}

export type DirectReviewOutcome =
  | { kind: "decision"; decision: AutoReviewDecision }
  | { kind: "quota_exhausted" }
  | { kind: "configuration_unavailable" }
  | { kind: "transient"; failure: "timeout" | "http_error" | "malformed" | "empty_response" | "network" };

export interface DirectReviewDeps extends UtilityTextDeps {}

const REVIEW_SYSTEM = "You are a strict permission reviewer. Reply with exactly one JSON object and nothing else.";
const realSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One direct review attempt. Never throws. */
export async function reviewViaDirect(
  config: DirectAutoReviewConfig,
  prompt: string,
  signal: AbortSignal,
  deps: DirectReviewDeps = {},
): Promise<DirectReviewOutcome> {
  const outcome = await requestUtilityText(
    config,
    { system: REVIEW_SYSTEM, user: prompt, maxTokens: 256, temperature: 0, signal },
    deps,
  );
  if (outcome.kind === "text") {
    const decision = parseAutoPermissionReviewDecision(outcome.text);
    if (!decision) return { kind: "transient", failure: "malformed" };
    return { kind: "decision", decision };
  }
  if (outcome.kind === "aborted") return { kind: "transient", failure: "timeout" };
  return outcome;
}

/**
 * Connectivity probe for settings "Test connection" (four-state contract).
 * Uses the same wire shapes with a fixed tiny prompt; never echoes keys.
 */
export type DirectProbeOutcome = "ok" | "auth_failed" | "network_error" | "model_unavailable";

export async function probeDirect(
  config: DirectAutoReviewConfig,
  deps: DirectReviewDeps & { signal?: AbortSignal } = {},
): Promise<DirectProbeOutcome> {
  const signal = deps.signal ?? new AbortController().signal;
  const fetchFn = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const timeoutMs = config.timeoutMs ?? 12_000;
  const { url, init } = buildUtilityRequest(config, {
    system: REVIEW_SYSTEM,
    user: "Reply with exactly one JSON object: {\"verdict\":\"ask\"}.",
    maxTokens: 256,
    temperature: 0,
  });
  const raced = await boundedUtilityFetch(fetchFn, url, init, signal, timeoutMs, sleep);
  if (raced.kind !== "response") return "network_error";
  const { response } = raced;
  if (response.status === 401 || response.status === 403) return "auth_failed";
  if (response.status === 404) return "model_unavailable";
  if (response.status < 200 || response.status >= 300) {
    // A model-shaped 400 (unknown model) surfaces as model_unavailable only
    // when the body names the model; never surface body text itself.
    if (response.status === 400) {
      try {
        const body = await response.clone().json() as Record<string, unknown>;
        const text = JSON.stringify(body).toLowerCase();
        if (text.includes("model") && (text.includes("not_found") || text.includes("not found") || text.includes("does not exist") || text.includes("unknown"))) {
          return "model_unavailable";
        }
      } catch { /* fall through */ }
    }
    return "network_error";
  }
  return "ok";
}
