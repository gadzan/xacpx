/**
 * Embedding-host policy for the native ACP lane: the two host-side ceilings the
 * Runtime honours. Values land in the worker HOST process environment (they are
 * read by the ACP client / TerminalManager), never in `agentProcessEnv` (the
 * agent-child-only overlay).
 */

/** Config-surface shape: mirrors TransportConfig's two advanced options. */
export interface HostPolicy {
  acpxMaxIncomingMessageBytes?: number | null;
  acpxTerminalMaxOutputBytes?: number | null;
}

function checkedByteLimit(name: string, value: number | null | undefined, zeroMeaning: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer byte count (${zeroMeaning}); got ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Host process environment fragment for a worker. Empty when the policy is
 * unset (follow the defaults). Throws fail-closed on invalid values so a
 * misconfigured ceiling can never silently widen into `0`/unlimited.
 */
export function resolveHostPolicyEnv(policy: HostPolicy): Record<string, string> {
  const incoming = checkedByteLimit("acpxMaxIncomingMessageBytes", policy.acpxMaxIncomingMessageBytes, "0 disables the limit");
  const terminal = checkedByteLimit("acpxTerminalMaxOutputBytes", policy.acpxTerminalMaxOutputBytes, "0 lifts only the host ceiling (agent/requested limits still apply)");
  return {
    ...(incoming !== undefined ? { ACPX_MAX_ACP_MESSAGE_BYTES: String(incoming) } : {}),
    ...(terminal !== undefined ? { ACPX_TERMINAL_MAX_OUTPUT_BYTES: String(terminal) } : {}),
  };
}
