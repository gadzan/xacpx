import { terminalLocalKey, type useTerminalStore } from "../stores/terminal";

/**
 * Best-effort detach for a session's local terminal tab. Does NOT terminate the shared
 * RMUX resource — archive/delete/logout retirement is owned by channel-relay.
 */
export function detachSessionTerminal(
  _sessionKey: string,
  instanceId: string,
  sessionAlias: string,
  terminals: ReturnType<typeof useTerminalStore>,
): void {
  terminals.detach(terminalLocalKey(instanceId, sessionAlias));
}
