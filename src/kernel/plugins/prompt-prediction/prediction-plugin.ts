/**
 * `plugin-prompt-prediction` (PRED-004 PR-1): backend prompt prediction.
 *
 * Generation pipeline (PRED-001 §2.4): stop-ledger self-check -> row
 * quintuple gate -> promise cache (same-fingerprint dedupe, `cacheOnly`
 * reads) -> context material with assistant-tail check -> direct
 * utility-text dispatch behind a `beforeDispatch` drift recheck ->
 * single transient retry after 1500ms (401/402/429 never retry) ->
 * optional read-only ACP fallback (default off, quota/config only) ->
 * final recheck + strict 140-char cleaning. Every drift or failure is
 * a silent `{prediction: null}`; only schema violations throw.
 *
 * Concurrency: one generation in flight process-wide. A request whose
 * fingerprint differs from the in-flight generation fast-returns
 * `{prediction: null, retryable: true}` — no queue, no preemption.
 * Identical fingerprints share the in-flight promise.
 *
 * Hot-disable: the component registers cleanup via `ctx.effect`; fiber
 * disposal aborts in-flight controllers, resolves pending retry sleeps
 * as aborted, and drops cache/ledger/breaker with zero residue.
 */
import {
  promptPredictionCancelRpc,
  promptPredictionDismissRpc,
  promptPredictionGetRpc,
  promptPredictionProbeRpc,
  type PromptPredictionProbeOutcome,
} from "@ganglion/xacpx-relay-protocol";

import type { AcpReviewerPort } from "../../../bridge/engine/runtime/auto-review-router.js";
import {
  requestUtilityText,
  type UtilityTextConfig,
  type UtilityTextDeps,
  type UtilityTextOutcome,
} from "../../../bridge/engine/runtime/utility-text.js";
import type { DbService } from "../../../threads/db.js";
import { toThread, type EventRow, type ThreadRow } from "../../../threads/rows.js";
import type { KernelPlugin } from "../shared.js";
import { assertLocalInstance, resolveLocalInstance } from "../shared.js";
import {
  AUTO_REVIEW_DIRECT_SETTINGS_KEY,
  toDirectAutoReviewConfig,
} from "../auto-review-settings.js";
import type { SettingsStore } from "../settings-plugin.js";
import {
  buildPredictionContext,
  predictionEventMarksCancelledTurn,
  type PredictionMessageInput,
} from "./prediction-context.js";
import {
  coreFingerprintEquals,
  fingerprintEquals,
  materialDrifted,
  normalizeWorkspacePath,
  PredictionStopLedger,
  predictionThreadKey,
  type PredictionFingerprint,
} from "./prediction-gate.js";
import { buildPredictionPrompt, cleanPredictionOutput } from "./prediction-prompt.js";
import {
  PREDICTION_DIRECT_SETTINGS_KEY,
  PREDICTION_GENERAL_SETTINGS_KEY,
  PREDICTION_TIMEOUT_MS,
  mergePredictionDirectUpdate,
  resolvePredictionDirectConfig,
  toPredictionDirectRunnable,
  toPredictionGeneralView,
  type PredictionGeneralView,
} from "./prediction-settings.js";

export type { PredictionFingerprint } from "./prediction-gate.js";
export type { PredictionMessageInput } from "./prediction-context.js";

/** Read-only thread snapshot the generation pipeline fences against. */
export interface PredictionThreadSnapshot {
  threadId: string;
  kind: string;
  archived: boolean;
  usage?: string;
  executionInstanceId?: string;
  workspaceId: string;
  workspacePath?: string;
  revision: number;
  clearEpoch: number;
  agent?: string;
  hasPendingTurn: boolean;
  materialSeq: number;
  messages: readonly PredictionMessageInput[];
  /** Latest turn was explicitly cancelled (turns.cancel / manual Stop); fences prediction until a fresh turn advances material (B-1). */
  stoppedByCancel?: boolean;
}

export type PredictionThreadReader = (threadId: string) => PredictionThreadSnapshot | undefined;

/** Wire-probe executor (host capability `promptPredictionProbe`). */
export type PromptPredictionProbeFn = (config: UtilityTextConfig) => Promise<PromptPredictionProbeOutcome>;

export interface PromptPredictionPluginOptions {
  store: SettingsStore;
  readThread: PredictionThreadReader;
  acpReviewer?: AcpReviewerPort;
  /** Registers `plugin.prompt_prediction.probe` only when supplied. */
  probe?: PromptPredictionProbeFn;
  localInstanceId?: string;
  getInstanceId?: () => string;
  allowLoopbackHttp?: boolean;
  deps?: UtilityTextDeps;
  /** Transient-retry delay; pinned 1500ms in production. */
  retryDelayMs?: number;
  /** Consecutive quota/config failures that open the breaker. */
  breakerThreshold?: number;
  breakerWindowMs?: number;
}

export const PREDICTION_RETRY_DELAY_MS = 1500;
export const PREDICTION_BREAKER_THRESHOLD = 3;
export const PREDICTION_BREAKER_WINDOW_MS = 60_000;
export const PREDICTION_ACP_TIMEOUT_MS = 30_000;

export const PREDICTION_MATERIAL_DRIFT: unique symbol = Symbol("prediction-material-drift");
export type PredictionGenerationResult = string | null | typeof PREDICTION_MATERIAL_DRIFT;

interface CacheEntry {
  fingerprint: PredictionFingerprint;
  materialSeq: number;
  promise: Promise<PredictionGenerationResult>;
}

/** Cache key carries the material epoch (R3): later turns reuse the thread slot only by replacing the entry. */
function predictionCacheKey(threadKey: string, materialSeq: number): string {
  return `${threadKey}\u0000${materialSeq}`;
}

interface InFlight {
  fingerprint: PredictionFingerprint;
  threadKey: string;
  controller: AbortController;
  promise: Promise<PredictionGenerationResult>;
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function switchAgentOf(thread: { switchTarget?: unknown }): string | undefined {
  const target = recordValue(thread.switchTarget);
  return typeof target.agent === "string" && target.agent.length > 0 ? target.agent : undefined;
}

/**
 * Production thread reader: one deferred transaction per read. Assistant
 * text is the concatenation of a turn's `prompt.segment` stream events;
 * a `message.revised` event overrides its turn's user text. Current
 * agent = switch target, falling back to the lead member's profile.
 */
export function readPredictionThreadFromDb(
  db: DbService,
  threadId: string,
): PredictionThreadSnapshot | undefined {
  return db.transaction((session) => {
    const row = session.get<ThreadRow>("SELECT * FROM threads WHERE id = ?", [threadId]);
    if (!row) return undefined;
    const thread = toThread(row);
    const workspace = session.get<{ path: string }>(
      "SELECT path FROM workspaces WHERE id = ?",
      [thread.workspaceId],
    );
    const pending = session.get<{ count: number }>(
      "SELECT COUNT(*) AS count FROM work_items WHERE thread_id = ? AND status IN ('queued', 'blocked', 'running')",
      [threadId],
    );
    const agentRow = session.get<{ agent: string }>(
      `SELECT p.agent AS agent FROM members m JOIN profiles p ON p.id = m.profile_id
       WHERE m.thread_id = ? AND m.enabled = 1
       ORDER BY CASE m.role WHEN 'lead' THEN 0 ELSE 1 END, m.id LIMIT 1`,
      [threadId],
    );
    const eventRows = session.all<EventRow>(
      "SELECT * FROM events WHERE thread_id = ? ORDER BY seq DESC LIMIT 80",
      [threadId],
    );
    // B-1: an explicit manual Stop is durable evidence in the latest
    // turn rows/events. A cancelled latest turn fences prediction for
    // its generation; a newer materialSeq (next real turn) clears it.
    const latestTurn = session.get<{ status: string }>(
      "SELECT status FROM turns WHERE thread_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
      [threadId],
    );
    let stoppedByCancel = latestTurn?.status === "cancelled";
    if (!stoppedByCancel) {
      for (const eventRow of eventRows) {
        let payload: Record<string, unknown> = {};
        try { payload = recordValue(JSON.parse(eventRow.payload_json) as unknown); } catch { continue; }
        if (predictionEventMarksCancelledTurn({ kind: eventRow.kind, payload })) {
          stoppedByCancel = true;
          break;
        }
        // The newest 80 events are scanned newest-first; the first
        // prompt.segment belongs to the current/latest turn, so stop
        // the hunt at the first non-cancelled signal past it.
        const stream = recordValue(payload.stream);
        if (eventRow.kind === "trace" && stream.type === "prompt.segment") break;
        if (eventRow.kind === "message" || eventRow.kind === "message.revised") break;
      }
    }
    const slots: Array<{ key: string; role: string; text: string }> = [];
    const slotByKey = new Map<string, { role: string; text: string }>();
    const putSlot = (key: string, role: string, text: string): void => {
      const existing = slotByKey.get(key);
      if (existing) {
        existing.text = text;
        return;
      }
      const slot = { key, role, text };
      slotByKey.set(key, slot);
      slots.push(slot);
    };
    for (const eventRow of [...eventRows].reverse()) {
      const payload = recordValue(JSON.parse(eventRow.payload_json) as unknown);
      const turnKey = eventRow.turn_id ?? `seq:${eventRow.seq}`;
      if (eventRow.kind === "message") {
        if (typeof payload.text === "string") {
          putSlot(`user:${turnKey}`, eventRow.actor === "assistant" ? "assistant" : "user", payload.text);
        }
      } else if (eventRow.kind === "message.revised") {
        if (typeof payload.text === "string") putSlot(`user:${turnKey}`, "user", payload.text);
      } else if (eventRow.kind === "trace") {
        const stream = recordValue(payload.stream);
        if (stream.type === "prompt.segment" && typeof stream.text === "string") {
          const key = `assistant:${turnKey}`;
          const existing = slotByKey.get(key);
          if (existing) existing.text += stream.text;
          else putSlot(key, "assistant", stream.text);
        }
      }
    }
    return {
      threadId: thread.id,
      kind: thread.kind,
      archived: thread.archived,
      ...(thread.usage ? { usage: thread.usage } : {}),
      ...(thread.executionInstanceId ? { executionInstanceId: thread.executionInstanceId } : {}),
      workspaceId: thread.workspaceId,
      ...(workspace?.path ? { workspacePath: workspace.path } : {}),
      revision: thread.revision,
      clearEpoch: thread.clearEpoch,
      agent: switchAgentOf(thread) ?? agentRow?.agent,
      hasPendingTurn: Number(pending?.count ?? 0) > 0,
      materialSeq: eventRows[0]?.seq ?? 0,
      ...(stoppedByCancel ? { stoppedByCancel: true } : {}),
      messages: slots.map(({ role, text }) => ({ role, text })),
    };
  }, "deferred");
}

/** Abortable sleep: resolves `false` when aborted (timer cleared). */
function abortableSleep(
  ms: number,
  signal: AbortSignal,
  sleep: ((ms: number) => Promise<void>) | undefined,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (completed: boolean): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
      resolve(completed);
    };
    const onAbort = (): void => finish(false);
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (sleep) {
      void sleep(ms).then(() => finish(true), () => finish(false));
    } else {
      timer = setTimeout(() => finish(true), ms);
      timer.unref?.();
    }
  });
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal: AbortSignal,
  sleep: ((ms: number) => Promise<void>) | undefined,
): Promise<T | null> {
  const timeout = abortableSleep(ms, signal, sleep).then((completed) => (completed ? null : null));
  return Promise.race([promise, timeout]);
}

export const promptPredictionPlugin: KernelPlugin<PromptPredictionPluginOptions> = (ctx, options) => {
  const ledger = new PredictionStopLedger();
  const cache = new Map<string, CacheEntry>();
  const controllers = new Set<AbortController>();
  let inFlight: InFlight | undefined;
  let disposed = false;
  const now = options.deps?.now ?? (() => Date.now());
  const retryDelayMs = options.retryDelayMs ?? PREDICTION_RETRY_DELAY_MS;
  const breakerThreshold = options.breakerThreshold ?? PREDICTION_BREAKER_THRESHOLD;
  const breakerWindowMs = options.breakerWindowMs ?? PREDICTION_BREAKER_WINDOW_MS;
  const breaker = { stamps: [] as number[], openUntil: 0 };

  const localInstance = (): string => resolveLocalInstance(options) ?? "";

  ctx.effect(() => () => {
    disposed = true;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    cache.clear();
    ledger.clearAll();
    inFlight = undefined;
    breaker.stamps = [];
    breaker.openUntil = 0;
  });

  const breakerOpen = (): boolean => {
    const t = now();
    if (breaker.openUntil !== 0 && t >= breaker.openUntil) {
      // Cool-down elapsed: this generation is the single half-open trial
      // (single-concurrency makes "exactly one" structural).
      breaker.openUntil = 0;
      breaker.stamps = [];
    }
    return breaker.openUntil !== 0 && t < breaker.openUntil;
  };
  const recordBreakerFailure = (): void => {
    const t = now();
    breaker.stamps = breaker.stamps.filter((stamp) => t - stamp < breakerWindowMs);
    breaker.stamps.push(t);
    if (breaker.stamps.length >= breakerThreshold) {
      breaker.openUntil = t + breakerWindowMs;
      breaker.stamps = [];
    }
  };
  const recordBreakerSuccess = (): void => {
    breaker.stamps = [];
    breaker.openUntil = 0;
  };

  const rowMatches = (snap: PredictionThreadSnapshot | undefined, fp: PredictionFingerprint): boolean =>
    snap !== undefined
    && snap.threadId === fp.threadId
    && !snap.archived
    && (snap.kind === "session" || snap.kind === "direct")
    && snap.usage !== "team-internal"
    && (snap.executionInstanceId === undefined || snap.executionInstanceId === fp.instanceId)
    && snap.revision === fp.revision
    && snap.clearEpoch === fp.clearEpoch
    && snap.agent !== undefined
    && snap.agent === fp.agent
    && snap.workspaceId === fp.workspaceId
    && normalizeWorkspacePath(snap.workspacePath) === normalizeWorkspacePath(fp.workspacePath)
    && !snap.hasPendingTurn
    && !snap.stoppedByCancel
    && !ledger.isExplicitStopActive(fp.instanceId, fp.threadId, fp.revision, snap.materialSeq);

  const readGeneral = async (instanceId: string): Promise<PredictionGeneralView> =>
    toPredictionGeneralView(
      await options.store.get("instance", instanceId, PREDICTION_GENERAL_SETTINGS_KEY),
    );

  const resolveDirect = async (instanceId: string) => {
    const [predictionStored, autoStored] = await Promise.all([
      options.store.get("instance", instanceId, PREDICTION_DIRECT_SETTINGS_KEY),
      options.store.get("instance", instanceId, AUTO_REVIEW_DIRECT_SETTINGS_KEY),
    ]);
    return resolvePredictionDirectConfig(predictionStored, autoStored);
  };

  const cancelled = (fp: PredictionFingerprint): boolean =>
    ledger.isCancelled(fp.instanceId, fp.threadId, fp.revision);

  // B-1/M-3 bookkeeping: explicit-stop admission + material-drift signal.
  // A read registers a cancelled latest turn into the ledger (so every
  // later recheck fences even if the row later loses the marker), then
  // clears it once material has advanced past the stop point.
  const admitSnapshot = (snap: PredictionThreadSnapshot | undefined): void => {
    if (!snap) return;
    if (snap.stoppedByCancel) {
      ledger.raiseExplicitStop(localInstance(), snap.threadId, snap.revision, snap.materialSeq);
    } else {
      ledger.clearExplicitStopIfAdvanced(localInstance(), snap.threadId, snap.revision, snap.materialSeq);
    }
  };
  const MATERIAL_DRIFT: typeof PREDICTION_MATERIAL_DRIFT = PREDICTION_MATERIAL_DRIFT;

  const runAcpFallback = async (
    promptForAcp: string,
    signal: AbortSignal,
  ): Promise<string | null> => {
    if (!options.acpReviewer || signal.aborted || disposed) return null;
    let text: string | null;
    try {
      text = await raceWithTimeout(
        options.acpReviewer.review(promptForAcp, signal),
        PREDICTION_ACP_TIMEOUT_MS,
        signal,
        options.deps?.sleep,
      );
    } catch {
      text = null;
    }
    if (signal.aborted) return null;
    const cleaned = text === null ? null : cleanPredictionOutput(text);
    if (cleaned === null) {
      recordBreakerFailure();
      return null;
    }
    recordBreakerSuccess();
    return cleaned;
  };

  const runGeneration = async (fp: PredictionFingerprint, signal: AbortSignal): Promise<PredictionGenerationResult> => {
    const fail = (): null => null;
    if (disposed || signal.aborted || cancelled(fp)) return fail();
    const general = await readGeneral(fp.instanceId);
    if (!general.enabled || disposed || signal.aborted || cancelled(fp)) return fail();
    const snap = options.readThread(fp.threadId);
    admitSnapshot(snap);
    if (!rowMatches(snap, fp)) return fail();
    const built = buildPredictionContext(snap?.messages ?? []);
    if (built.tailRole !== "assistant" || built.context.length === 0) return fail();
    const materialSeq = snap?.materialSeq ?? 0;
    const prompt = buildPredictionPrompt({
      context: built.context,
      ...(snap?.workspacePath ? { workspacePath: snap.workspacePath } : {}),
    });
    let materialDrifted = false;
    const beforeDispatch = (): boolean => {
      if (disposed || signal.aborted || cancelled(fp)) return false;
      const again = options.readThread(fp.threadId);
      admitSnapshot(again);
      if (!rowMatches(again, fp)) return false;
      if (again?.materialSeq !== materialSeq) {
        materialDrifted = true;
        return false;
      }
      return true;
    };
    const resolved = await resolveDirect(fp.instanceId);
    if (disposed || signal.aborted || cancelled(fp)) return fail();
    let candidate: string | null = null;
    let haveCandidate = false;
    if (resolved && !breakerOpen()) {
      const attempt = async (): Promise<UtilityTextOutcome> => requestUtilityText(
        resolved.config,
        {
          system: prompt.system,
          user: prompt.user,
          maxTokens: 96,
          temperature: 0,
          disableReasoning: true,
          timeoutMs: PREDICTION_TIMEOUT_MS,
          signal,
          beforeDispatch,
        },
        options.deps ?? {},
      );
      let outcome = await attempt();
      if (outcome.kind === "aborted" && materialDrifted) return MATERIAL_DRIFT;
      if (outcome.kind === "transient") {
        const slept = await abortableSleep(retryDelayMs, signal, options.deps?.sleep);
        if (!slept || disposed || cancelled(fp)) return fail();
        const again = options.readThread(fp.threadId);
        admitSnapshot(again);
        if (!rowMatches(again, fp)) return fail();
        if (again?.materialSeq !== materialSeq) return MATERIAL_DRIFT;
        outcome = await attempt();
        if (outcome.kind === "aborted" && materialDrifted) return MATERIAL_DRIFT;
      }
      if (outcome.kind === "text") {
        recordBreakerSuccess();
        candidate = cleanPredictionOutput(outcome.text);
        haveCandidate = true;
      } else if (outcome.kind === "quota_exhausted" || outcome.kind === "configuration_unavailable") {
        recordBreakerFailure();
        if (general.fallbackToAcp && options.acpReviewer && !breakerOpen()) {
          candidate = await runAcpFallback(prompt.promptForAcp, signal);
          haveCandidate = candidate !== null;
        }
      } else if (outcome.kind === "aborted") {
        return fail();
      }
      // Remaining transient (after the single retry) -> silent null.
    } else if (!resolved && general.fallbackToAcp && options.acpReviewer && !breakerOpen()) {
      candidate = await runAcpFallback(prompt.promptForAcp, signal);
      haveCandidate = candidate !== null;
    }
    if (!haveCandidate || candidate === null) return fail();
    // Final recheck: row, ledger, workspace path, and assistant tail
    // must all still hold. Material-only drift surfaces as retryable.
    if (disposed || signal.aborted || cancelled(fp)) return fail();
    const finalSnap = options.readThread(fp.threadId);
    admitSnapshot(finalSnap);
    if (!rowMatches(finalSnap, fp)) return fail();
    if (finalSnap?.materialSeq !== materialSeq) return MATERIAL_DRIFT;
    if (buildPredictionContext(finalSnap?.messages ?? []).tailRole !== "assistant") return fail();
    return candidate;
  };

  ctx.rpc.register(promptPredictionGetRpc, async (input) => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const instanceId = input.instanceId ?? localInstance();
    const nullResult = { prediction: null, revision: input.revision };
    if (disposed) return nullResult;
    if (ledger.isCancelled(instanceId, input.threadId, input.revision)) return nullResult;
    const snap = options.readThread(input.threadId);
    if (!snap) return nullResult;
    admitSnapshot(snap);
    const fp: PredictionFingerprint = {
      instanceId,
      threadId: input.threadId,
      revision: input.revision,
      clearEpoch: input.clearEpoch,
      workspaceId: input.workspaceId ?? snap.workspaceId,
      workspacePath: normalizeWorkspacePath(snap.workspacePath),
      agent: input.agent,
      materialSeq: snap.materialSeq,
    };
    const cacheKey = predictionCacheKey(predictionThreadKey(instanceId, input.threadId), snap.materialSeq);
    if (input.workspaceId !== undefined && input.workspaceId !== snap.workspaceId) return nullResult;
    if (!rowMatches(snap, fp)) {
      const pendingOnly = snap.revision === fp.revision
        && snap.clearEpoch === fp.clearEpoch
        && snap.agent === fp.agent
        && snap.workspaceId === fp.workspaceId
        && snap.hasPendingTurn;
      return pendingOnly ? { ...nullResult, retryable: true } : nullResult;
    }
    // No awaits between the row gate above and slot reservation below:
    // the single-concurrency slot must be claimed in the same tick or a
    // concurrent caller could slip its own generation in. The general
    // switch is re-read inside the generation (and on cache serves).
    const threadKey = predictionThreadKey(instanceId, input.threadId);
    // R3: cache is keyed by (thread, materialSeq). A stale-material
    // entry never hits; the thread slot is replaced by the new entry
    // below. Retryable material-drift results are never retained.
    const cached = cache.get(cacheKey);
    if (cached && fingerprintEquals(cached.fingerprint, fp)) {
      const general = await readGeneral(instanceId);
      if (!general.enabled || disposed) return nullResult;
      const value = await cached.promise.catch(() => null);
      if (disposed || ledger.isCancelled(instanceId, input.threadId, input.revision)) return nullResult;
      const again = options.readThread(input.threadId);
      admitSnapshot(again);
      if (!rowMatches(again, fp)) return nullResult;
      if (value === MATERIAL_DRIFT) {
        // Never retain a retryable result: evict so the next get regenerates.
        if (cache.get(cacheKey) === cached) cache.delete(cacheKey);
        return { ...nullResult, retryable: true };
      }
      // R4: compare the FINAL snapshot's material against the cached
      // generation's fingerprint (the entry fp was built from the same
      // snapshot, so comparing against it can never detect TOCTOU drift).
      if (again === undefined || again.materialSeq !== cached.fingerprint.materialSeq) {
        if (cache.get(cacheKey) === cached) cache.delete(cacheKey);
        return { ...nullResult, retryable: true };
      }
      return { prediction: value as string | null, revision: input.revision };
    }
    if (input.cacheOnly === true) return nullResult;
    if (inFlight) {
      if (fingerprintEquals(inFlight.fingerprint, fp)) {
        const joined = inFlight;
        const value = await joined.promise.catch(() => null);
        // R4: seal the join TOCTOU window exactly like the cache-hit path.
        if (disposed || ledger.isCancelled(instanceId, input.threadId, input.revision)) return nullResult;
        const again = options.readThread(input.threadId);
        admitSnapshot(again);
        if (!rowMatches(again, fp)) return nullResult;
        if (value === MATERIAL_DRIFT) return { ...nullResult, retryable: true };
        if (again === undefined || again.materialSeq !== joined.fingerprint.materialSeq) {
          return { ...nullResult, retryable: true };
        }
        return { prediction: value as string | null, revision: input.revision };
      }
      return { ...nullResult, retryable: true };
    }
    const controller = new AbortController();
    controllers.add(controller);
    const promise = runGeneration(fp, controller.signal);
    for (const [key, existing] of cache) {
      if (key.startsWith(`${threadKey}\u0000`) && existing.materialSeq !== snap.materialSeq) cache.delete(key);
    }
    const entry: CacheEntry = { fingerprint: fp, materialSeq: snap.materialSeq, promise };
    cache.set(cacheKey, entry);
    inFlight = { fingerprint: fp, threadKey, controller, promise };
    const settle = (value?: PredictionGenerationResult): void => {
      controllers.delete(controller);
      if (inFlight?.promise === promise) inFlight = undefined;
      // R3 deadlock fix: a retryable (material-drift) result must never
      // remain cached — evict synchronously at settle so the next get
      // (and cacheOnly after recovery) regenerates instead of replaying.
      if (value === MATERIAL_DRIFT && cache.get(cacheKey) === entry) cache.delete(cacheKey);
    };
    try {
      const value = await promise;
      settle(value);
      if (value === MATERIAL_DRIFT) return { ...nullResult, retryable: true };
      return { prediction: value as string | null, revision: input.revision };
    } catch {
      // Unexpected generation error: drop the cache entry so a later
      // controlled retry is possible; prediction failures stay silent.
      if (cache.get(cacheKey) === entry) cache.delete(cacheKey);
      settle();
      return nullResult;
    }
  });

  const raiseWatermark = (input: { instanceId?: string; threadId: string; revision: number }): void => {
    assertLocalInstance(input.instanceId, resolveLocalInstance(options));
    const instanceId = input.instanceId ?? localInstance();
    ledger.raise(instanceId, input.threadId, input.revision);
    if (
      inFlight
      && inFlight.threadKey === predictionThreadKey(instanceId, input.threadId)
      && inFlight.fingerprint.revision === input.revision
    ) {
      inFlight.controller.abort();
    }
  };

  ctx.rpc.register(promptPredictionCancelRpc, async (input) => {
    raiseWatermark(input);
    return { ok: true as const };
  });

  ctx.rpc.register(promptPredictionDismissRpc, async (input) => {
    raiseWatermark(input);
    return { ok: true as const };
  });

  if (options.probe) {
    const probe = options.probe;
    ctx.rpc.register(promptPredictionProbeRpc, async (input) => {
      assertLocalInstance(input.instanceId, resolveLocalInstance(options));
      const instanceId = input.instanceId ?? localInstance();
      const stored = await options.store.get("instance", instanceId, PREDICTION_DIRECT_SETTINGS_KEY);
      let merged: ReturnType<typeof mergePredictionDirectUpdate>;
      try {
        merged = mergePredictionDirectUpdate(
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
      } catch {
        return { outcome: "model_unavailable" as const };
      }
      const own = merged ? toPredictionDirectRunnable({ ...merged, enabled: true }) : undefined;
      if (own) {
        try {
          return { outcome: await probe(own) };
        } catch {
          return { outcome: "network_error" as const };
        }
      }
      const autoStored = await options.store.get("instance", instanceId, AUTO_REVIEW_DIRECT_SETTINGS_KEY);
      const borrowed = toDirectAutoReviewConfig(autoStored);
      if (!borrowed) return { outcome: "model_unavailable" as const };
      const modelOverride = typeof input.model === "string" ? input.model.trim() : "";
      try {
        return {
          outcome: await probe({
            transport: borrowed.transport,
            baseUrl: borrowed.baseUrl,
            apiKey: borrowed.apiKey,
            model: modelOverride.length > 0 ? modelOverride : borrowed.model,
            timeoutMs: PREDICTION_TIMEOUT_MS,
          }),
        };
      } catch {
        return { outcome: "network_error" as const };
      }
    });
  }
};
promptPredictionPlugin.inject = ["rpc"] as const;
