/** Cindy-style 4-bar signal scale: <=40ms 4 bars, <=180ms 3, <=400ms 2, else 1. Unknown latency is 0. */
export function signalBars(peer: { instanceId?: string; latencyMs?: number | null }): number {
  const ms = peer.latencyMs;
  if (typeof ms !== "number" || !Number.isFinite(ms)) return 0;
  if (ms <= 40) return 4;
  if (ms <= 180) return 3;
  if (ms <= 400) return 2;
  return 1;
}
