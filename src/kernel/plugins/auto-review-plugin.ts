/**
 * `plugin.auto_review.probe` registration (PR-2).
 *
 * Capability-shaped like the channel-status family: bootstrap registers
 * this RPC only when the host supplies a probe function. The probe resolves
 * the effective direct config (request values win over stored ones, sparse
 * semantics for the key) and returns only the four-state outcome. Errors
 * are enum outcomes, never upstream bodies or credential material.
 */
import { autoReviewProbeRpc, type AutoReviewProbeOutcome } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../context.js";
import { assertLocalInstance, resolveLocalInstance } from "./shared.js";
import {
  AUTO_REVIEW_DIRECT_SETTINGS_KEY,
  mergeDirectAutoReviewUpdate,
  toDirectAutoReviewConfig,
  type StoredDirectAutoReviewConfig,
} from "./auto-review-settings.js";
import type { SettingsStore } from "./settings-plugin.js";

/**
 * Wire-probe executor signature (AUTO-013 R2): the host capability carried
 * by `BootXacpxKernelOptions.autoReviewProbe`. Bootstrap registers the
 * probe RPC only when the host supplies this capability (or `true`).
 */
export type AutoReviewProbeFn = (config: {
  transport: "openai-chat" | "anthropic";
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs?: number;
}) => Promise<AutoReviewProbeOutcome>;

export interface AutoReviewProbePluginOptions {
  /** Settings store used to resolve stored config when the probe omits fields. */
  store: SettingsStore;
  /** Executes the wire probe; returns only the enum outcome. */
  probe: AutoReviewProbeFn;
  localInstanceId?: string;
  getInstanceId?: () => string;
  /** Explicit test switch forwarded to settings validation. */
  allowLoopbackHttp?: boolean;
}

export async function autoReviewPlugin(ctx: Context, options: AutoReviewProbePluginOptions): Promise<void> {
  ctx.rpc.register(autoReviewProbeRpc, async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const stored = await options.store.get("instance", input.instanceId ?? resolveLocalInstance(options), AUTO_REVIEW_DIRECT_SETTINGS_KEY);
    const merged: StoredDirectAutoReviewConfig | null = mergeDirectAutoReviewUpdate(
      stored,
      {
        ...(input.transport !== undefined ? { transport: input.transport } : {}),
        ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      },
      { allowLoopbackHttp: input.allowLoopbackHttp === true || options.allowLoopbackHttp === true },
    );
    const runnable = merged ? toDirectAutoReviewConfig({ ...merged, enabled: true }) : undefined;
    if (!merged || !runnable) return { outcome: "model_unavailable" as const };
    const outcome = await options.probe({
      transport: runnable.transport,
      baseUrl: runnable.baseUrl,
      model: runnable.model,
      apiKey: runnable.apiKey,
      ...(runnable.timeoutMs !== undefined ? { timeoutMs: runnable.timeoutMs } : {}),
    });
    return { outcome };
  });
}

autoReviewPlugin.inject = ["rpc"] as const;
