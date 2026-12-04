import type { TransportConfig } from "./types";
export function isRestartRequiredTransportChange(current: Pick<TransportConfig, "type">, next: Pick<TransportConfig, "type">): boolean {
  return next.type !== current.type;
}
