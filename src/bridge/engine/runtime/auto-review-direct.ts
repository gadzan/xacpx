/**
 * Direct HTTP transport for Tier-2 auto review (PR-2).
 *
 * Two wire shapes, both user-configured (`settings.*` key `autoReview.direct`):
 * - OpenAI-compatible: `POST {baseUrl}/v1/chat/completions`
 * - Anthropic: `POST {baseUrl}/v1/messages`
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

export type DirectTransport = "openai-chat" | "anthropic";

export interface DirectAutoReviewConfig {
  enabled: true;
  transport: DirectTransport;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs?: number;
}

export type DirectReviewOutcome =
  | { kind: "decision"; decision: AutoReviewDecision }
  | { kind: "quota_exhausted" }
  | { kind: "configuration_unavailable" }
  | { kind: "transient"; failure: "timeout" | "http_error" | "malformed" | "empty_response" | "network" };

export interface DirectReviewDeps {
  fetchFn?: typeof fetch;
  /** Test clock seam: resolves after `ms`; default is a real timer. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function buildRequest(config: DirectAutoReviewConfig, prompt: string): { url: string; init: RequestInit } {
  const base = normalizeBaseUrl(config.baseUrl);
  if (config.transport === "anthropic") {
    return {
      url: `${base}/v1/messages`,
      init: {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": config.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: config.model,
          max_tokens: 256,
          system: "You are a strict permission reviewer. Reply with exactly one JSON object and nothing else.",
          messages: [{ role: "user", content: prompt }],
        }),
      },
    };
  }
  return {
    url: `${base}/v1/chat/completions`,
    init: {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0,
        max_tokens: 256,
        messages: [
          { role: "system", content: "You are a strict permission reviewer. Reply with exactly one JSON object and nothing else." },
          { role: "user", content: prompt },
        ],
      }),
    },
  };
}

function extractText(transport: DirectTransport, payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  if (transport === "anthropic") {
    const content = record.content;
    if (!Array.isArray(content)) return undefined;
    const texts: string[] = [];
    for (const block of content) {
      if (block && typeof block === "object" && !Array.isArray(block)) {
        const rec = block as Record<string, unknown>;
        if (rec.type === "text" && typeof rec.text === "string") texts.push(rec.text);
      }
    }
    return texts.length > 0 ? texts.join("") : undefined;
  }
  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) return undefined;
  const first = choices[0];
  if (!first || typeof first !== "object" || Array.isArray(first)) return undefined;
  const message = (first as Record<string, unknown>).message;
  if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
  const content = (message as Record<string, unknown>).content;
  return typeof content === "string" ? content : undefined;
}

async function boundedFetch(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<{ kind: "response"; response: Response } | { kind: "timeout" | "aborted" | "network" }> {
  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", onOuterAbort, { once: true });
  try {
    const fetchPromise = Promise.resolve().then(() => fetchFn(url, { ...init, signal: controller.signal }));
    // A fetch that ignores its signal must still lose the race: the guard
    // timer resolves the await even though the underlying request lingers.
    const guard = sleep(timeoutMs).then(() => ({ kind: "timeout" as const }));
    const raced = await Promise.race([
      fetchPromise.then(
        (response) => ({ kind: "response" as const, response }),
        () => ({ kind: signal.aborted ? "aborted" as const : "network" as const }),
      ),
      guard,
    ]);
    if (raced.kind === "timeout") controller.abort();
    return raced;
  } finally {
    signal.removeEventListener("abort", onOuterAbort);
  }
}

/** One direct review attempt. Never throws. */
export async function reviewViaDirect(
  config: DirectAutoReviewConfig,
  prompt: string,
  signal: AbortSignal,
  deps: DirectReviewDeps = {},
): Promise<DirectReviewOutcome> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const timeoutMs = config.timeoutMs ?? 12_000;
  const { url, init } = buildRequest(config, prompt);
  const raced = await boundedFetch(fetchFn, url, init, signal, timeoutMs, sleep);
  if (raced.kind === "aborted") return { kind: "transient", failure: "timeout" };
  if (raced.kind === "timeout") return { kind: "transient", failure: "timeout" };
  if (raced.kind === "network") return { kind: "transient", failure: "network" };
  if (raced.kind !== "response") return { kind: "transient", failure: "timeout" };
  const { response } = raced;
  const status = response.status;
  if (status === 402 || status === 429) return { kind: "quota_exhausted" };
  if (status === 401 || status === 403) return { kind: "configuration_unavailable" };
  if (status === 408 || (status >= 500 && status <= 599)) return { kind: "transient", failure: "http_error" };
  if (status < 200 || status >= 300) return { kind: "transient", failure: "http_error" };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { kind: "transient", failure: "malformed" };
  }
  const text = extractText(config.transport, payload);
  if (text === undefined || text.trim().length === 0) return { kind: "transient", failure: "empty_response" };
  const decision = parseAutoPermissionReviewDecision(text);
  if (!decision) return { kind: "transient", failure: "malformed" };
  return { kind: "decision", decision };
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
  const { url, init } = buildRequest(config, "Reply with exactly one JSON object: {\"verdict\":\"ask\"}.");
  const raced = await boundedFetch(fetchFn, url, init, signal, timeoutMs, sleep);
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
