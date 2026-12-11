import type { DesktopStreamStatus } from "./desktop-stream";

/**
 * Whether this instance can show a desktop at all.
 *
 * A workbench must not offer a desktop button that cannot open: the entry is
 * hidden when the instance answers that host-side capture is unavailable, and
 * only a silent/unknown answer (transport hiccup) leaves the entry in place,
 * because then we genuinely cannot tell.
 */
export type DesktopStreamCapability =
  | { state: "available"; status: DesktopStreamStatus }
  | { state: "unavailable"; reason: string }
  | { state: "unknown" };

type Rpc = (name: string, input: unknown) => Promise<unknown>;

const CAPABILITY_TTL_MS = 30_000;
const cache = new Map<string, { at: number; capability: DesktopStreamCapability }>();

export function resetDesktopStreamCapabilityCache(): void {
  cache.clear();
}

function unavailableCodes(code: string): boolean {
  return code === "unknown-rpc" || code === "method-not-found" || code === "invalid-rpc-name";
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code.toLowerCase().replace(/_/g, "-");
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (/^\s*([a-z][a-z0-9_.-]*)\s*:/.exec(message)?.[1] ?? "").toLowerCase();
}

export async function loadDesktopStreamCapability(
  rpc: Rpc,
  instanceId: string,
  now = Date.now(),
): Promise<DesktopStreamCapability> {
  const cached = cache.get(instanceId);
  if (cached && now - cached.at < CAPABILITY_TTL_MS) return cached.capability;
  let capability: DesktopStreamCapability;
  try {
    const status = await rpc("plugin.desktop_stream.status", { instanceId }) as DesktopStreamStatus;
    capability = status?.available === true
      ? { state: "available", status }
      : {
          state: "unavailable",
          reason: status?.capture?.supported === false
            ? status.capture.reason ?? "screen capture is not supported on that machine"
            : status?.encoder?.present === false
              ? status.encoder.error ?? "the encoder (ffmpeg) is missing on that machine"
              : "desktop streaming is off on that machine",
        };
  } catch (error) {
    capability = unavailableCodes(errorCode(error))
      ? { state: "unavailable", reason: "the desktop stream plugin is not enabled on that instance" }
      : { state: "unknown" };
  }
  cache.set(instanceId, { at: now, capability });
  return capability;
}
