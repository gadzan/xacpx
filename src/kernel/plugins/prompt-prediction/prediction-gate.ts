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
  agent: string;
}

export function predictionThreadKey(instanceId: string, threadId: string): string {
  return `${instanceId}\u0000${threadId}`;
}

export function fingerprintEquals(a: PredictionFingerprint, b: PredictionFingerprint): boolean {
  return a.instanceId === b.instanceId
    && a.threadId === b.threadId
    && a.revision === b.revision
    && a.clearEpoch === b.clearEpoch
    && a.workspaceId === b.workspaceId
    && a.agent === b.agent;
}

export class PredictionStopLedger {
  private readonly cancelledRevisions = new Map<string, number>();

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

  clearAll(): void {
    this.cancelledRevisions.clear();
  }
}
