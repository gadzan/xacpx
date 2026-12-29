/**
 * `promptPrediction.direct` / `promptPrediction.general` settings-key
 * contracts (PRED-004 PR-1).
 *
 * Mirrors the `autoReview.direct` discipline (AUTO-013 PR-2): the direct
 * stored shape carries a write-only credential; read views physically
 * exclude `apiKey` (only `hasApiKey`); sparse updates keep the previous
 * key when `apiKey` is empty/omitted; explicit clear
 * (`apiKey: null` / `clearApiKey: true`) or restore-defaults removes it;
 * unknown keys are rejected; `baseUrl` must be https (http only for
 * loopback when the explicit test switch is on). Prediction timeouts
 * clamp to [1000, 12000] — prediction never accepts a longer budget.
 *
 * Effective-config resolution order:
 * 1. `promptPrediction.direct` enabled + complete -> its own quadruple.
 * 2. Otherwise `autoReview.direct` enabled + complete -> borrowed
 *    quadruple, with a non-empty `promptPrediction.direct.model`
 *    override when present; timeout pinned to 12000.
 */
import { RpcError } from "@ganglion/xacpx-relay-protocol";

import type { UtilityTextConfig } from "../../../bridge/engine/runtime/utility-text.js";
import {
  AUTO_REVIEW_DIRECT_SETTINGS_KEY,
  toDirectAutoReviewConfig,
  type StoredDirectAutoReviewConfig,
} from "../auto-review-settings.js";

export const PREDICTION_DIRECT_SETTINGS_KEY = "promptPrediction.direct";
export const PREDICTION_GENERAL_SETTINGS_KEY = "promptPrediction.general";

export { AUTO_REVIEW_DIRECT_SETTINGS_KEY };

export const PREDICTION_TIMEOUT_MS = 12_000;
export const PREDICTION_TIMEOUT_MIN_MS = 1_000;

export interface PredictionDirectConfigView {
  enabled: boolean;
  transport: "openai-chat" | "anthropic";
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  hasApiKey: boolean;
}

export type StoredPredictionDirectConfig = {
  enabled: boolean;
  transport: "openai-chat" | "anthropic";
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
};

export interface PredictionGeneralView {
  enabled: boolean;
  fallbackToAcp: boolean;
  allowLoopbackHttp: boolean;
}

export type StoredPredictionGeneralConfig = Partial<PredictionGeneralView>;

export const PREDICTION_GENERAL_DEFAULTS: PredictionGeneralView = {
  enabled: true,
  fallbackToAcp: false,
  allowLoopbackHttp: false,
};

const DIRECT_KNOWN_KEYS = new Set(["enabled", "transport", "baseUrl", "model", "apiKey", "timeoutMs", "clearApiKey"]);
const GENERAL_KNOWN_KEYS = new Set(["enabled", "fallbackToAcp", "allowLoopbackHttp"]);

export function clampPredictionTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return PREDICTION_TIMEOUT_MS;
  return Math.min(PREDICTION_TIMEOUT_MS, Math.max(PREDICTION_TIMEOUT_MIN_MS, Math.round(value)));
}

function isLoopbackHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}

/**
 * Validate/normalize a candidate `baseUrl`. Empty means "provider default"
 * and is normalized to undefined. https is required; http is accepted only
 * for loopback hosts when `allowLoopbackHttp` (explicit test switch) is on.
 */
export function normalizePredictionBaseUrl(
  value: unknown,
  options: { allowLoopbackHttp?: boolean } = {},
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new RpcError("invalid-settings", "promptPrediction.direct.baseUrl must be a string");
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new RpcError("invalid-settings", "promptPrediction.direct.baseUrl must be a full URL");
  }
  if (url.protocol === "https:") return trimmed.replace(/\/+$/, "");
  if (url.protocol === "http:" && options.allowLoopbackHttp === true && isLoopbackHost(url)) {
    return trimmed.replace(/\/+$/, "");
  }
  throw new RpcError("invalid-settings", "promptPrediction.direct.baseUrl must use https://");
}

/** Project a stored direct config to its public view. apiKey never appears. */
export function toPredictionDirectConfigView(stored: unknown): PredictionDirectConfigView {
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
      ? { timeoutMs: clampPredictionTimeoutMs(rec.timeoutMs) }
      : {}),
    hasApiKey: apiKey.length > 0,
  };
}

/**
 * Merge a sparse update over the previously stored direct config and
 * validate the result. `null` overall means restore-defaults (clear).
 */
export function mergePredictionDirectUpdate(
  previous: unknown,
  update: unknown,
  options: { allowLoopbackHttp?: boolean } = {},
): StoredPredictionDirectConfig | null {
  if (update === null) return null;
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    throw new RpcError("invalid-settings", "promptPrediction.direct must be an object");
  }
  const rec = update as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!DIRECT_KNOWN_KEYS.has(key)) {
      throw new RpcError("invalid-settings", `promptPrediction.direct: unknown key "${key}"`);
    }
  }
  const prev: StoredPredictionDirectConfig = previous && typeof previous === "object" && !Array.isArray(previous)
    ? (previous as StoredDirectAutoReviewConfig)
    : { enabled: false, transport: "openai-chat" };
  const next: StoredPredictionDirectConfig = { ...prev };
  if (rec.enabled !== undefined) {
    if (typeof rec.enabled !== "boolean") throw new RpcError("invalid-settings", "promptPrediction.direct.enabled must be a boolean");
    next.enabled = rec.enabled;
  }
  if (rec.transport !== undefined) {
    if (rec.transport !== "openai-chat" && rec.transport !== "anthropic") {
      throw new RpcError("invalid-settings", "promptPrediction.direct.transport must be openai-chat or anthropic");
    }
    next.transport = rec.transport;
  }
  if ("baseUrl" in rec) {
    const normalized = normalizePredictionBaseUrl(rec.baseUrl, options);
    if (normalized === undefined) delete next.baseUrl;
    else next.baseUrl = normalized;
  }
  if (rec.model !== undefined) {
    if (typeof rec.model !== "string") throw new RpcError("invalid-settings", "promptPrediction.direct.model must be a string");
    const model = rec.model.trim();
    if (model.length === 0) delete next.model;
    else next.model = model;
  }
  if (rec.timeoutMs !== undefined) {
    if (typeof rec.timeoutMs !== "number" || !Number.isFinite(rec.timeoutMs)) {
      throw new RpcError("invalid-settings", "promptPrediction.direct.timeoutMs must be a number");
    }
    next.timeoutMs = clampPredictionTimeoutMs(rec.timeoutMs);
  }
  // Sparse key handling: empty string / omitted keeps the old key;
  // explicit null or clearApiKey:true clears it.
  if (rec.clearApiKey === true || rec.apiKey === null) {
    delete next.apiKey;
  } else if (typeof rec.apiKey === "string" && rec.apiKey.length > 0) {
    next.apiKey = rec.apiKey;
  } else if (rec.apiKey !== undefined && typeof rec.apiKey !== "string") {
    throw new RpcError("invalid-settings", "promptPrediction.direct.apiKey must be a string");
  }
  return next;
}

/** Resolve the runnable own direct config (enabled + complete) or undefined. */
export function toPredictionDirectRunnable(stored: unknown): UtilityTextConfig | undefined {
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
    transport,
    baseUrl,
    model,
    apiKey,
    timeoutMs: typeof rec.timeoutMs === "number" && Number.isFinite(rec.timeoutMs)
      ? clampPredictionTimeoutMs(rec.timeoutMs)
      : PREDICTION_TIMEOUT_MS,
  };
}

/** Project a stored general config onto the defaults-filled public view. */
export function toPredictionGeneralView(stored: unknown): PredictionGeneralView {
  const rec = stored && typeof stored === "object" && !Array.isArray(stored)
    ? stored as Record<string, unknown>
    : {};
  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : PREDICTION_GENERAL_DEFAULTS.enabled,
    fallbackToAcp: typeof rec.fallbackToAcp === "boolean" ? rec.fallbackToAcp : PREDICTION_GENERAL_DEFAULTS.fallbackToAcp,
    allowLoopbackHttp: typeof rec.allowLoopbackHttp === "boolean" ? rec.allowLoopbackHttp : PREDICTION_GENERAL_DEFAULTS.allowLoopbackHttp,
  };
}

/**
 * Merge a sparse general-settings update over the previous stored value.
 * `null` overall means restore-defaults.
 */
export function mergePredictionGeneralUpdate(
  previous: unknown,
  update: unknown,
): StoredPredictionGeneralConfig | null {
  if (update === null) return null;
  if (!update || typeof update !== "object" || Array.isArray(update)) {
    throw new RpcError("invalid-settings", "promptPrediction.general must be an object");
  }
  const rec = update as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!GENERAL_KNOWN_KEYS.has(key)) {
      throw new RpcError("invalid-settings", `promptPrediction.general: unknown key "${key}"`);
    }
  }
  const prev: StoredPredictionGeneralConfig = previous && typeof previous === "object" && !Array.isArray(previous)
    ? (previous as StoredPredictionGeneralConfig)
    : {};
  const next: StoredPredictionGeneralConfig = { ...prev };
  for (const key of GENERAL_KNOWN_KEYS) {
    if (rec[key] !== undefined) {
      if (typeof rec[key] !== "boolean") {
        throw new RpcError("invalid-settings", `promptPrediction.general.${key} must be a boolean`);
      }
      (next as Record<string, unknown>)[key] = rec[key];
    }
  }
  return next;
}

export interface ResolvedPredictionDirectConfig {
  config: UtilityTextConfig;
  source: "own" | "shared";
}

/**
 * Effective direct-config resolution (PRED-001 §3.3): own key first;
 * otherwise borrow the auto-review quadruple with the prediction model
 * override when present, timeout pinned to 12000. Pure; the borrowed
 * credential exists only inside the caller's stack.
 */
export function resolvePredictionDirectConfig(
  predictionStored: unknown,
  autoReviewStored: unknown,
): ResolvedPredictionDirectConfig | undefined {
  const own = toPredictionDirectRunnable(predictionStored);
  if (own) return { config: own, source: "own" };
  const borrowed = toDirectAutoReviewConfig(autoReviewStored);
  if (!borrowed) return undefined;
  const override = predictionStored && typeof predictionStored === "object" && !Array.isArray(predictionStored)
    && typeof (predictionStored as Record<string, unknown>).model === "string"
    ? ((predictionStored as Record<string, unknown>).model as string).trim()
    : "";
  return {
    source: "shared",
    config: {
      transport: borrowed.transport,
      baseUrl: borrowed.baseUrl,
      apiKey: borrowed.apiKey,
      model: override.length > 0 ? override : borrowed.model,
      timeoutMs: PREDICTION_TIMEOUT_MS,
    },
  };
}
