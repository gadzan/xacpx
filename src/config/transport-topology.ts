import type { TransportConfig } from "./types";

/**
 * Transport topology fields are restart-required: the live transport object
 * (RuntimeTransport) is constructed once in buildApp() and cannot be rebuilt in
 * place. There is exactly one topology today, so this only matters if a future
 * one is added — the hook stays so the pending-restart semantics keep a home.
 */
export function isRestartRequiredTransportChange(
  current: Pick<TransportConfig, "type">,
  next: Pick<TransportConfig, "type">,
): boolean {
  return next.type !== current.type;
}
