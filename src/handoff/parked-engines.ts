/**
 * Parked-engine session registry.
 *
 * When a session switches engines on the same machine, the old engine's
 * native session can be parked under `instanceId :: agent :: agentLaunchKey ::
 * cwd` and resumed later instead of replaying a full handoff. Cross-machine
 * moves must never consult this registry (see `classifySwitchPlan`), and a
 * failed resume evicts the anchor so the next attempt falls back
 * deterministically to the full handoff.
 */

export interface ParkedEngineKey {
  instanceId: string;
  agent: string;
  agentLaunchKey: string;
  cwd: string;
}

export interface ParkedEngineAnchor extends ParkedEngineKey {
  agentSessionId: string;
  transportSession?: string;
  /** Source message sequence the anchor was taken at. */
  anchorSeq: number;
  parkedAt: string;
}

export function parkedEngineKeyOf(key: ParkedEngineKey): string {
  return JSON.stringify([key.instanceId, key.agent, key.agentLaunchKey, key.cwd]);
}

export class ParkedEngineRegistry {
  private readonly anchors = new Map<string, ParkedEngineAnchor>();

  park(anchor: ParkedEngineAnchor): string {
    const key = parkedEngineKeyOf(anchor);
    this.anchors.set(key, { ...anchor, parkedAt: new Date().toISOString() });
    return key;
  }

  /** Look up a resume anchor without removing it; evict explicitly on failure. */
  lookup(key: ParkedEngineKey | string): ParkedEngineAnchor | undefined {
    const encoded = typeof key === "string" ? key : parkedEngineKeyOf(key);
    const anchor = this.anchors.get(encoded);
    return anchor ? { ...anchor } : undefined;
  }

  /** Evict after a failed resume (or an explicit release). */
  evict(key: ParkedEngineKey | string): boolean {
    const encoded = typeof key === "string" ? key : parkedEngineKeyOf(key);
    return this.anchors.delete(encoded);
  }

  /** Drop every anchor matching the predicate; returns the evicted count. */
  prune(predicate: (anchor: ParkedEngineAnchor) => boolean): number {
    let evicted = 0;
    for (const [key, anchor] of this.anchors) {
      if (predicate({ ...anchor })) {
        this.anchors.delete(key);
        evicted += 1;
      }
    }
    return evicted;
  }

  /** Drop anchors parked at or before `beforeMs` (epoch millis). */
  pruneOlderThan(beforeMs: number): number {
    return this.prune((anchor) => {
      const parkedAt = Date.parse(anchor.parkedAt);
      return Number.isNaN(parkedAt) || parkedAt <= beforeMs;
    });
  }

  list(): ParkedEngineAnchor[] {
    return [...this.anchors.values()].map((anchor) => ({ ...anchor }));
  }

  get size(): number {
    return this.anchors.size;
  }
}
