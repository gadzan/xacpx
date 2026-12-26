/**
 * `autoReview.direct` settings-key contract (PR-2).
 *
 * Stored shape (instance scope, write-only key):
 * `{enabled, transport, baseUrl, model, apiKey, timeoutMs?}`.
 * Read view (what `settings.get` may ever return):
 * `{enabled, transport, baseUrl, model, timeoutMs?, hasApiKey}` — the
 * `apiKey` field is physically ABSENT, never masked. Sparse updates keep
 * the previous key when `apiKey` is empty/omitted; an explicit clear
 * (`apiKey: null` / `clearApiKey: true`) or restore-defaults removes it.
 * Unknown keys are rejected; `baseUrl` must be https (http only for
 * loopback when the explicit test switch is on); `timeoutMs` is clamped
 * to [1000, 30000]. The stored apiKey is never placed into any view, log,
 * or error string produced here.
 */
import { RpcError } from "@ganglion/xacpx-relay-protocol";

import {
  type DirectAutoReviewConfig,
} from "../../bridge/engine/runtime/auto-review-direct";
import { clampAutoReviewTimeoutMs } from "../../bridge/engine/runtime/auto-review-router";

export const AUTO_REVIEW_DIRECT_SETTINGS_KEY = "autoReview.direct";

export interface DirectAutoReviewConfigView {
  enabled: boolean;
  transport: "openai-chat" | "anthropic";
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  hasApiKey: boolean;
}

export type StoredDirectAutoReviewConfig = {
  enabled: boolean;
  transport: "openai-chat" | "anthropic";
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
};

const KNOWN_KEYS = new Set(["enabled", "transport", "baseUrl", "model", "apiKey", "timeoutMs", "clearApiKey"]);

function isLoopbackHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}

/**
 * Validate/normalize a candidate `baseUrl`. Empty means "provider default"
 * and is normalized to undefined. https is required; http is accepted only
 * for loopback hosts when `allowLoopbackHttp` (explicit test switch) is on.
 */
export function normalizeDirectBaseUrl(
  value: unknown,
  options: { allowLoopbackHttp?: boolean } = {},
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RpcError("invalid-settings", "autoReview.direct.baseUrl must be a string");
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new RpcError("invalid-settings", "autoReview.direct.baseUrl must be a full URL");
  }
  if (url.protocol === "https:") return trimmed.replace(/\/+$/, "");
  if (url.protocol === "http:" && options.allowLoopbackHttp === true && isLoopbackHost(url)) {
    return trimmed.replace(/\/+$/, "");
  }
  throw new RpcError("invalid-settings", "autoReview.direct.baseUrl must use https://");
}

/** Project a stored config to its public view. apiKey never appears. */
export function toDirectAutoReviewConfigView(stored: unknown): DirectAutoReviewConfigView {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    return { enabled: false, transport: "openai-chat", hasApiKey: false };
  }
  const rec = stored as Record<string, unknown>;
  const transport = rec.transport === "anthropic" ? "anthropic" : "openai-chat";
  const apiKey = typeof rec.apiKey === "string" ? rec.apiKey : "";
  return {
    enabled: rec.enabled === true,
    transport,
    ...(typeof rec.baseUrl === "string" && rec.baseUrl.length > 0 ? { baseUrl: rec.baseUrl } : {}),
    ...(typeof rec.model === "string" && rec.model.length > 0 ? { model: rec.model } : {}),
    ...(typeof rec.timeoutMs === "number" && Number.isFinite(rec.timeoutMs)
      ? { timeoutMs: clampAutoReviewTimeoutMs(rec.timeoutMs) }
      : {}),
    hasApiKey: apiKey.length > 0,
  };
}

/**
 * Merge a sparse update over the previously stored value and validate the
 * result. Throws RpcError on unknown keys / invalid fields. Returns the
 * next stored shape. `null` overall means restore-defaults (clear).
 */
export function mergeDirectAutoReviewUpdate(
  previous: unknown,
  update: unknown,
  options: { allowLoopbackHttp?: boolean } = {},
): StoredDirectAutoReviewConfig | null {
  if (update === null) return null;
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    throw new RpcError("invalid-settings", "autoReview.direct must be an object");
  }
  const rec = update as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!KNOWN_KEYS.has(key)) {
      throw new RpcError("invalid-settings", `autoReview.direct: unknown key "${key}"`);
    }
  }
  const prev: StoredDirectAutoReviewConfig = previous && typeof previous === "object" && !Array.isArray(previous)
    ? (previous as StoredDirectAutoReviewConfig)
    : { enabled: false, transport: "openai-chat" };
  const next: StoredDirectAutoReviewConfig = { ...prev };
  if (rec.enabled !== undefined) {
    if (typeof rec.enabled !== "boolean") throw new RpcError("invalid-settings", "autoReview.direct.enabled must be a boolean");
    next.enabled = rec.enabled;
  }
  if (rec.transport !== undefined) {
    if (rec.transport !== "openai-chat" && rec.transport !== "anthropic") {
      throw new RpcError("invalid-settings", "autoReview.direct.transport must be openai-chat or anthropic");
    }
    next.transport = rec.transport;
  }
  if ("baseUrl" in rec) {
    const normalized = normalizeDirectBaseUrl(rec.baseUrl, options);
    if (normalized === undefined) delete next.baseUrl;
    else next.baseUrl = normalized;
  }
  if (rec.model !== undefined) {
    if (typeof rec.model !== "string") throw new RpcError("invalid-settings", "autoReview.direct.model must be a string");
    const model = rec.model.trim();
    if (model.length === 0) delete next.model;
    else next.model = model;
  }
  if (rec.timeoutMs !== undefined) {
    if (typeof rec.timeoutMs !== "number" || !Number.isFinite(rec.timeoutMs)) {
      throw new RpcError("invalid-settings", "autoReview.direct.timeoutMs must be a number");
    }
    next.timeoutMs = clampAutoReviewTimeoutMs(rec.timeoutMs);
  }
  // Sparse key handling: empty string / omitted keeps the old key;
  // explicit null or clearApiKey:true clears it.
  if (rec.clearApiKey === true || rec.apiKey === null) {
    delete next.apiKey;
  } else if (typeof rec.apiKey === "string" && rec.apiKey.length > 0) {
    next.apiKey = rec.apiKey;
  } else if (rec.apiKey !== undefined && typeof rec.apiKey !== "string") {
    throw new RpcError("invalid-settings", "autoReview.direct.apiKey must be a string");
  }
  return next;
}

/** Resolve the runnable direct config (enabled + complete) or undefined. */
export function toDirectAutoReviewConfig(stored: unknown): DirectAutoReviewConfig | undefined {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return undefined;
  const rec = stored as Record<string, unknown>;
  if (rec.enabled !== true) return undefined;
  const transport = rec.transport === "anthropic" ? "anthropic" : rec.transport === "openai-chat" ? "openai-chat" : undefined;
  if (!transport) return undefined;
  const baseUrl = typeof rec.baseUrl === "string" && rec.baseUrl.length > 0
    ? rec.baseUrl
    : transport === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com";
  const model = typeof rec.model === "string" ? rec.model.trim() : "";
  const apiKey = typeof rec.apiKey === "string" ? rec.apiKey : "";
  if (!model || !apiKey) return undefined;
  return {
    enabled: true,
    transport,
    baseUrl,
    model,
    apiKey,
    ...(typeof rec.timeoutMs === "number" && Number.isFinite(rec.timeoutMs)
      ? { timeoutMs: clampAutoReviewTimeoutMs(rec.timeoutMs) }
      : {}),
  };
}
