import { defineRpc } from "./definitions.js";
import { s } from "./schema.js";

/**
 * Prompt-prediction plugin RPCs (PRED-004 PR-1).
 *
 * Plugin namespace — deliberately NOT part of CORE_RPCS (59 unchanged).
 * The three generation RPCs register with the 12th official domain
 * plugin (`plugin-prompt-prediction`), so the official assembly snapshot
 * grows additively 217 -> 220. The fourth RPC, `probe`, follows the
 * AUTO-013 R2 capability gate: it registers only when the host supplies
 * the `promptPredictionProbe` capability, so an isolated boot without
 * the capability exposes exactly the 220 snapshot names.
 *
 * `get` is a version-fenced read/generate: the caller presents the
 * thread's `(threadId, revision, clearEpoch, agent, workspaceId?)`
 * fingerprint; any drift answers `{prediction: null}` without calling
 * a model. `cancel`/`dismiss` raise the stop-ledger watermark for one
 * revision. `probe` answers only the four-state outcome, never any
 * credential material or upstream body text.
 */

export type PromptPredictionProbeOutcome = "ok" | "auth_failed" | "network_error" | "model_unavailable";

const predictionFingerprintSchema = {
  instanceId: s.string().min(1).max(200).optional(),
  threadId: s.string().min(1).max(128),
  revision: s.number().int().min(1),
  clearEpoch: s.number().int().min(0),
  agent: s.string().min(1).max(200),
};

export const promptPredictionGetRpc = defineRpc(
  "plugin.prompt_prediction.get",
  "prompt-prediction",
  s.object({
    ...predictionFingerprintSchema,
    workspaceId: s.string().min(1).max(200).optional(),
    turnGen: s.number().int().min(0).optional(),
    cacheOnly: s.boolean().optional(),
  }),
  s.object({
    prediction: s.string().max(200).nullable(),
    revision: s.number().int().min(1),
    retryable: s.boolean().optional(),
  }),
);

export const promptPredictionCancelRpc = defineRpc(
  "plugin.prompt_prediction.cancel",
  "prompt-prediction",
  s.object({
    instanceId: s.string().min(1).max(200).optional(),
    threadId: s.string().min(1).max(128),
    revision: s.number().int().min(1),
    clearEpoch: s.number().int().min(0),
  }),
  s.object({ ok: s.literal(true) }),
);

export const promptPredictionDismissRpc = defineRpc(
  "plugin.prompt_prediction.dismiss",
  "prompt-prediction",
  s.object({
    instanceId: s.string().min(1).max(200).optional(),
    threadId: s.string().min(1).max(128),
    revision: s.number().int().min(1),
    clearEpoch: s.number().int().min(0),
  }),
  s.object({ ok: s.literal(true) }),
);

export const promptPredictionProbeRpc = defineRpc(
  "plugin.prompt_prediction.probe",
  "prompt-prediction",
  s.object({
    instanceId: s.string().min(1).max(200).optional(),
    transport: s.enum("openai-chat", "anthropic").optional(),
    baseUrl: s.string().max(2000).optional(),
    model: s.string().max(500).optional(),
    apiKey: s.string().max(2000).optional(),
    timeoutMs: s.number().int().min(1000).max(12000).optional(),
    /** Explicit test switch: allow http loopback endpoints (settings validation). */
    allowLoopbackHttp: s.literal(true).optional(),
  }),
  s.object({
    outcome: s.enum("ok", "auth_failed", "network_error", "model_unavailable"),
  }),
);
