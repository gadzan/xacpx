/**
 * Shared direct-HTTP utility-text transport (PRED-004 PR-1).
 *
 * Extracted from `auto-review-direct.ts`: this module owns the wire
 * shapes, the bounded fetch, and status normalization. Decision parsing
 * (auto-review) and prediction gating stay with their callers.
 *
 * Two wire shapes, both user-configured:
 * - OpenAI-compatible: `POST {baseUrl}/v1/chat/completions`
 * - Anthropic: `POST {baseUrl}/v1/messages`
 *
 * Status normalization:
 * - 402/429 -> `quota_exhausted`
 * - 401/403 + deterministic 400/404/405/422 -> `configuration_unavailable` (never transient)
 * - 408/5xx/timeout/empty/malformed -> transient (`retryable`)
 *
 * The API key travels ONLY in the Authorization / x-api-key header to the
 * configured endpoint. It is never placed in the prompt, the result, an
 * error string, or a log line. Every request races the caller's
 * AbortSignal with a hard total guard, so a fetch that ignores abort can
 * never hang the caller. This module never throws.
 */

export type UtilityTextTransport = "openai-chat" | "anthropic";

export interface UtilityTextConfig {
  transport: UtilityTextTransport;
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs?: number;
}

export type UtilityTextFailure = "timeout" | "http_error" | "malformed" | "empty_response" | "network";

export type UtilityTextOutcome =
  | { kind: "text"; text: string }
  | { kind: "quota_exhausted" }
  | { kind: "configuration_unavailable" }
  | { kind: "transient"; failure: UtilityTextFailure }
  /** `beforeDispatch` refused the send; no request was issued. */
  | { kind: "aborted" };

export interface UtilityTextDeps {
  fetchFn?: typeof fetch;
  /** Test clock seam: resolves after `ms`; default is a real timer. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface UtilityTextRequestOptions {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** OpenAI wire only: maps to `reasoning_effort: "minimal"`. Anthropic wire never carries it. */
  disableReasoning?: boolean;
  /** Overrides `config.timeoutMs` when provided. */
  timeoutMs?: number;
  signal: AbortSignal;
  /**
   * Final drift recheck, invoked synchronously right before dispatch.
   * Return false to abort the send without issuing any request
   * (outcome `{kind: "aborted"}`).
   */
  beforeDispatch?: () => boolean | Promise<boolean>;
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export function normalizeUtilityBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

export function buildUtilityRequest(
  config: UtilityTextConfig,
  options: { system: string; user: string; maxTokens?: number; temperature?: number; disableReasoning?: boolean },
): { url: string; init: RequestInit } {
  const base = normalizeUtilityBaseUrl(config.baseUrl);
  const maxTokens = options.maxTokens ?? 256;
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
          max_tokens: maxTokens,
          system: options.system,
          messages: [{ role: "user", content: options.user }],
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
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        max_tokens: maxTokens,
        ...(options.disableReasoning === true ? { reasoning_effort: "minimal" } : {}),
        messages: [
          { role: "system", content: options.system },
          { role: "user", content: options.user },
        ],
      }),
    },
  };
}

export function extractUtilityText(transport: UtilityTextTransport, payload: unknown): string | undefined {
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

export async function boundedUtilityFetch(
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

/** One utility-text attempt. Never throws. */
export async function requestUtilityText(
  config: UtilityTextConfig,
  options: UtilityTextRequestOptions,
  deps: UtilityTextDeps = {},
): Promise<UtilityTextOutcome> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const timeoutMs = options.timeoutMs ?? config.timeoutMs ?? 12_000;
  if (options.beforeDispatch) {
    const allowed = await options.beforeDispatch();
    if (!allowed) return { kind: "aborted" };
  }
  if (options.signal.aborted) return { kind: "transient", failure: "timeout" };
  const { url, init } = buildUtilityRequest(config, options);
  const raced = await boundedUtilityFetch(fetchFn, url, init, options.signal, timeoutMs, sleep);
  if (raced.kind === "aborted") return { kind: "transient", failure: "timeout" };
  if (raced.kind === "timeout") return { kind: "transient", failure: "timeout" };
  if (raced.kind === "network") return { kind: "transient", failure: "network" };
  if (raced.kind !== "response") return { kind: "transient", failure: "timeout" };
  const { response } = raced;
  const status = response.status;
  if (status === 402 || status === 429) return { kind: "quota_exhausted" };
  if (status === 401 || status === 403) return { kind: "configuration_unavailable" };
  if (status === 408 || (status >= 500 && status <= 599)) return { kind: "transient", failure: "http_error" };
  // M-4 (PRED-004 R2): deterministic 4xx client/config errors are not
  // transient — they never retry (zero 1500ms sleeps upstream). 403 is
  // already configuration_unavailable above; the rest join it so both
  // transports share one non-retryable bucket.
  if (status === 400 || status === 404 || status === 405 || status === 422) {
    return { kind: "configuration_unavailable" };
  }
  if (status < 200 || status >= 300) return { kind: "transient", failure: "http_error" };
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { kind: "transient", failure: "malformed" };
  }
  const text = extractUtilityText(config.transport, payload);
  if (text === undefined || text.trim().length === 0) return { kind: "transient", failure: "empty_response" };
  return { kind: "text", text };
}

/**
 * Connectivity probe for settings "Test connection" (four-state contract).
 * Uses the same wire shapes with a fixed tiny prompt; never echoes keys.
 */
export type UtilityProbeOutcome = "ok" | "auth_failed" | "network_error" | "model_unavailable";

export async function probeUtilityText(
  config: UtilityTextConfig,
  deps: UtilityTextDeps & { signal?: AbortSignal } = {},
): Promise<UtilityProbeOutcome> {
  const signal = deps.signal ?? new AbortController().signal;
  const fetchFn = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? realSleep;
  const timeoutMs = config.timeoutMs ?? 12_000;
  const { url, init } = buildUtilityRequest(config, {
    system: "Reply with exactly one concise plain-text response and nothing else.",
    user: "Reply with OK.",
  });
  const raced = await boundedUtilityFetch(fetchFn, url, init, signal, timeoutMs, sleep);
  if (raced.kind !== "response") return "network_error";
  const { response } = raced;
  if (response.status === 401 || response.status === 403) return "auth_failed";
  if (response.status === 404) return "model_unavailable";
  if (response.status < 200 || response.status >= 300) {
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
