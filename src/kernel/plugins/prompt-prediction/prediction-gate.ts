/**
 * Prediction version fencing and stop ledger (pure + Map state).
 *
 * The fingerprint is the quintuple `(threadId, revision, clearEpoch,
 * workspace, agent)` scoped by instance: any drift between the caller's
 * snapshot and the thread row means the cached/in-flight result belongs
 * to a stale generation and must be discarded.
 *
 * The stop ledger is dual: a per-thread watermark (thread dimension)
 * compared against the requested revision (revision dimension).
 * `cancel`/`dismiss` raise the watermark monotonically — a revision at
 * or below the watermark is stopped forever; a strictly newer revision
 * (the next real turn) is unaffected. Raising twice is idempotent and
 * a lower revision never lowers the watermark.
 */

export interface PredictionFingerprint {
  instanceId: string;
  threadId: string;
  revision: number;
  clearEpoch: number;
  workspaceId: string;
  /** Normalized workspace path (M-2): path drift invalidates cache even when the id survives. */
  workspacePath?: string;
  agent: string;
  /**
   * Latest material sequence (event seq) the generation was built from
   * (R3). Real threads keep `revision` flat across later turns, so the
   * material sequence is the only fencing dimension that advances.
   */
  materialSeq?: number;
}

/** Normalize a workspace path for fingerprint comparison (separator + trailing slash insensitive). */
export function normalizeWorkspacePath(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized.length === 0 ? "/" : normalized;
}

export function predictionThreadKey(instanceId: string, threadId: string): string {
  return `${instanceId}\u0000${threadId}`;
}

/** Core (non-material) fingerprint equality: everything except `materialSeq`. */
export function coreFingerprintEquals(a: PredictionFingerprint, b: PredictionFingerprint): boolean {
  return a.instanceId === b.instanceId
    && a.threadId === b.threadId
    && a.revision === b.revision
    && a.clearEpoch === b.clearEpoch
    && a.workspaceId === b.workspaceId
    && normalizeWorkspacePath(a.workspacePath) === normalizeWorkspacePath(b.workspacePath)
    && a.agent === b.agent;
}

/**
 * Full fingerprint equality including material. When either side omits
 * `materialSeq` the material dimension is treated as unspecified (legacy
 * callers); once both sides carry it, drift is a miss.
 */
export function fingerprintEquals(a: PredictionFingerprint, b: PredictionFingerprint): boolean {
  if (!coreFingerprintEquals(a, b)) return false;
  if (a.materialSeq === undefined || b.materialSeq === undefined) return true;
  return a.materialSeq === b.materialSeq;
}

/** True when the core fingerprint matches but the material advanced (R3 drift, not a hard fence). */
export function materialDrifted(a: PredictionFingerprint, b: PredictionFingerprint): boolean {
  return coreFingerprintEquals(a, b)
    && a.materialSeq !== undefined
    && b.materialSeq !== undefined
    && a.materialSeq !== b.materialSeq;
}

export class PredictionStopLedger {
  private readonly cancelledRevisions = new Map<string, number>();
  /** Explicit manual-Stop watermarks (B-1): raised from cancelled-turn evidence, keyed by thread. */
  private readonly explicitStops = new Map<string, { revision: number; materialSeq: number }>();

  /** Raise the stop watermark for one thread; monotonic, idempotent. */
  raise(instanceId: string, threadId: string, revision: number): void {
    const key = predictionThreadKey(instanceId, threadId);
    const current = this.cancelledRevisions.get(key);
    if (current === undefined || revision > current) {
      this.cancelledRevisions.set(key, revision);
    }
  }

  /** True when `revision` is at or below the thread's stop watermark. */
  isCancelled(instanceId: string, threadId: string, revision: number): boolean {
    const watermark = this.cancelledRevisions.get(predictionThreadKey(instanceId, threadId));
    return watermark !== undefined && revision <= watermark;
  }

  /**
   * Record an explicit manual Stop (a cancelled latest turn) at the
   * thread's current revision/material. Monotonic in revision: a stop
   * for an older revision never overwrites a newer one.
   */
  raiseExplicitStop(instanceId: string, threadId: string, revision: number, materialSeq: number): void {
    const key = predictionThreadKey(instanceId, threadId);
    const current = this.explicitStops.get(key);
    if (!current || revision >= current.revision) {
      this.explicitStops.set(key, { revision, materialSeq });
    }
  }

  /**
   * True while an explicit Stop still fences this exact generation:
   * same revision, and the material has not advanced past the stop
   * point (the next real turn advances both and clears the stop).
   */
  isExplicitStopActive(
    instanceId: string,
    threadId: string,
    revision: number,
    materialSeq?: number,
  ): boolean {
    const stop = this.explicitStops.get(predictionThreadKey(instanceId, threadId));
    if (!stop || stop.revision !== revision) return false;
    return materialSeq === undefined || materialSeq <= stop.materialSeq;
  }

  /** Clear the explicit Stop once a newer revision or later material proves a fresh turn ran. */
  clearExplicitStopIfAdvanced(instanceId: string, threadId: string, revision: number, materialSeq: number): void {
    const key = predictionThreadKey(instanceId, threadId);
    const stop = this.explicitStops.get(key);
    if (!stop) return;
    if (revision > stop.revision || materialSeq > stop.materialSeq) {
      this.explicitStops.delete(key);
    }
  }

  clearAll(): void {
    this.cancelledRevisions.clear();
    this.explicitStops.clear();
  }
}
