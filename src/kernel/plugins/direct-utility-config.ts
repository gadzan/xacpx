/**
 * Shared lightweight direct-model config resolution.
 *
 * Extracted from `prompt-prediction/prediction-settings.ts` (TOPIC-004) so
 * the prediction domain keeps its exact contract via re-export while other
 * backend engines (bot topic auto-title) can reuse the same pure resolver
 * without importing the prediction plugin domain.
 */
import type { UtilityTextConfig } from "../../bridge/engine/runtime/utility-text.js";
import { toDirectAutoReviewConfig } from "./auto-review-settings.js";

export const DIRECT_UTILITY_TIMEOUT_MS = 12_000;
export const DIRECT_UTILITY_TIMEOUT_MIN_MS = 1_000;
export const DIRECT_UTILITY_TIMEOUT_MAX_MS = 12_000;
/** Settings key holding the own lightweight model triple. */
export const DIRECT_UTILITY_SETTINGS_KEY = "promptPrediction.direct";

export function clampDirectUtilityTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DIRECT_UTILITY_TIMEOUT_MS;
  return Math.min(DIRECT_UTILITY_TIMEOUT_MAX_MS, Math.max(DIRECT_UTILITY_TIMEOUT_MIN_MS, Math.round(value)));
}

/** Resolve the runnable own direct config (enabled + complete) or undefined. */
export function toDirectUtilityRunnable(stored: unknown): UtilityTextConfig | undefined {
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
      ? clampDirectUtilityTimeoutMs(rec.timeoutMs)
      : DIRECT_UTILITY_TIMEOUT_MS,
  };
}

export interface ResolvedDirectUtilityConfig {
  config: UtilityTextConfig;
  source: "own" | "shared";
}

/**
 * Effective direct-config resolution: own key first; otherwise borrow the
 * auto-review quadruple with the caller's model override when present,
 * timeout pinned to `borrowedTimeoutMs`. Pure; the borrowed credential
 * exists only inside the caller's stack.
 */
export function resolveDirectUtilityConfig(
  ownStored: unknown,
  autoReviewStored: unknown,
  borrowedTimeoutMs: number = DIRECT_UTILITY_TIMEOUT_MS,
): ResolvedDirectUtilityConfig | undefined {
  const own = toDirectUtilityRunnable(ownStored);
  if (own) return { config: own, source: "own" };
  const borrowed = toDirectAutoReviewConfig(autoReviewStored);
  if (!borrowed) return undefined;
  const override = ownStored && typeof ownStored === "object" && !Array.isArray(ownStored)
    && typeof (ownStored as Record<string, unknown>).model === "string"
    ? ((ownStored as Record<string, unknown>).model as string).trim()
    : "";
  return {
    source: "shared",
    config: {
      transport: borrowed.transport,
      baseUrl: borrowed.baseUrl,
      apiKey: borrowed.apiKey,
      model: override.length > 0 ? override : borrowed.model,
      timeoutMs: borrowedTimeoutMs,
    },
  };
}
