/**
 * Desktop (RFB) capability probing for the viewer.
 *
 * The desktop tab reopens every time a pane is focused or remounted, so probing
 * the same instance again on each open is pure latency. A successful probe is
 * therefore cached per instance and only thrown away when the transport
 * reconnects (capabilities may have changed while we were away) or the reader
 * explicitly asks for a fresh look.
 *
 * A failed probe carries the error code the kernel or connector already emits.
 * That code — never a new transport or a new error kind — decides whether a
 * retry can help: an offline or refused connection is worth retrying, while a
 * machine that never turned desktop sharing on, or a VNC server whose auth the
 * tunnel refuses, will fail the same way every time and needs an explanation
 * instead of a retry button.
 */

export interface DesktopDisplay {
  id: string;
  label?: string;
  name?: string;
}

export interface DesktopCapabilities {
  transports?: string[];
  preferredTransport?: "auto" | "webrtc" | "rfb";
  rfbAvailable?: boolean;
  webrtcSignalingReady?: boolean;
  displays?: DesktopDisplay[];
  policy?: {
    clipboardSyncEnabled?: boolean;
    allowTakeover?: boolean;
    preferredTransport?: "auto" | "webrtc" | "rfb";
  };
}

export interface DesktopFailure {
  code: string;
  retryable: boolean;
}

/** No transport handshake is available: the instance reports desktop sharing as off. */
export const DESKTOP_TRANSPORT_MISSING = "desktop-transport-missing";

/**
 * Codes where retrying repeats the same failure: nothing this page can change
 * makes the next attempt different. Anything else (offline, timeout, refused,
 * unknown) keeps the retry.
 */
const TERMINAL_CODES = new Set([
  DESKTOP_TRANSPORT_MISSING,
  "desktop-unavailable",     // this kernel has no desktop host configured
  "desktop-rfb-unavailable", // nothing listening on the instance's VNC port
  "desktop-not-rfb",         // the port answers, but not with VNC
  "desktop-auth-unsupported",// Tight-only / VeNCrypt / unauthenticated servers
  "desktop-protocol-error",  // handshake broke in a way a retry cannot fix
  "unknown-rpc",             // remote-control plugin is not enabled
  "method-not-found",
  "invalid-rpc-name",
]);

function normalizeCode(value: string): string {
  return value.trim().toLowerCase().replace(/_/g, "-");
}

/** The error code if it carries one; a plain `Error("...")` has none. */
function codeOf(cause: unknown): string {
  if (cause && typeof cause === "object") {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string" && code.trim()) return normalizeCode(code);
  }
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  // Transports prefix the code onto the message ("unknown-rpc: <rpc>"); keep that
  // shape classifiable so a missing plugin is terminal even without `code`.
  const prefixed = /^\s*([a-z][a-z0-9_.-]*)\s*:/.exec(message);
  return prefixed ? normalizeCode(prefixed[1]) : "";
}

export function classifyDesktopFailure(cause: unknown): DesktopFailure {
  const code = codeOf(cause);
  return { code, retryable: !TERMINAL_CODES.has(code) };
}

/** True when the instance reported no usable transport at all. */
export function hasDesktopTransport(capabilities: DesktopCapabilities): boolean {
  return Boolean(
    capabilities.rfbAvailable
    || capabilities.webrtcSignalingReady
    || (Array.isArray(capabilities.transports) && capabilities.transports.length > 0),
  );
}

/** Successfully probed capabilities, kept until the transport reconnects. */
const capabilitiesByInstance = new Map<string, DesktopCapabilities>();

export function cachedDesktopCapabilities(instanceId: string): DesktopCapabilities | null {
  return capabilitiesByInstance.get(instanceId) ?? null;
}

export function rememberDesktopCapabilities(instanceId: string, capabilities: DesktopCapabilities): void {
  capabilitiesByInstance.set(instanceId, capabilities);
}

export function forgetDesktopCapabilities(instanceId: string): void {
  capabilitiesByInstance.delete(instanceId);
}

/** A reconnect (or a test) invalidates every cached probe. */
export function resetDesktopProbeCache(): void {
  capabilitiesByInstance.clear();
}
