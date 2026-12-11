/**
 * Viewer side of the host-encoded desktop stream.
 *
 * The host captures and encodes its own screen, so the viewer never receives a
 * raw framebuffer. All this module does is pick the transport to carry those
 * encoded frames, in a fixed order:
 *
 *   1. `direct` — a path that does not traverse the relay hub.
 *   2. `relay`  — the same frames carried through the hub.
 *   3. `screenshots` — one still frame a second, explicitly marked as a downgrade.
 *
 * A rung that fails (error or timeout) hands over to the next one, so a broken
 * direct path still leaves a working picture, and only when nothing live works
 * does the viewer fall back to stills.
 */

export type DesktopTransport = "direct" | "relay" | "screenshots";

export const DESKTOP_TRANSPORT_TIMEOUT_MS = 1_500;

export interface DesktopStreamProfile {
  quality: string;
  maxBitrateKbps: number;
  maxFps: number;
  maxEdge: number;
  jpegQuality?: number;
}

export interface DesktopStreamStatus {
  available: boolean;
  platform: string;
  capture: { supported: boolean; backend?: string; reason?: string };
  encoder: { present: boolean; version?: string; error?: string };
  codec: string;
  mode: "encoded" | "screenshots" | "none";
  profile: DesktopStreamProfile;
  frameBudgetBytes: number;
  transports: DesktopTransport[];
  leaseRequired: boolean;
  screenshotIntervalMs: number;
}

export interface DesktopStreamOpen {
  streamId: string;
  mode: "encoded" | "screenshots";
  codec: string;
  profile: DesktopStreamProfile;
  frameBudgetBytes: number;
  transports: DesktopTransport[];
  degraded: boolean;
  degradedReason?: string;
}

export interface DesktopFrame {
  seq: number;
  contentType: string;
  dataBase64: string;
  bytes: number;
  capturedAt: string;
  reused: boolean;
  dropped: number;
}

export interface DesktopStillFrame {
  contentType: string;
  dataBase64: string;
  bytes: number;
  capturedAt: string;
  reused: boolean;
}

export interface DesktopTransportRung {
  transport: DesktopTransport;
  /** Resolves once this transport delivered something; rejects to fall through. */
  run: () => Promise<unknown>;
}

export interface DesktopTransportOutcome {
  transport: DesktopTransport;
  degraded: boolean;
  /** Why earlier rungs were skipped or failed, for the "now degraded" explanation. */
  reason?: string;
}

function withTimeout<T>(run: () => Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("transport timed out")), timeoutMs);
    void run().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Try each rung in order. The returned transport is what actually carried the
 * picture, and `degraded` is true only for the still-frame rung.
 */
export async function runDesktopLadder(
  rungs: readonly DesktopTransportRung[],
  timeoutMs = DESKTOP_TRANSPORT_TIMEOUT_MS,
): Promise<DesktopTransportOutcome> {
  const failures: string[] = [];
  for (const rung of rungs) {
    try {
      await withTimeout(rung.run, timeoutMs);
      const degraded = rung.transport === "screenshots";
      return {
        transport: rung.transport,
        degraded,
        ...(failures.length ? { reason: failures.join("; ") } : {}),
      };
    } catch (error) {
      failures.push(`${rung.transport}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(failures.length ? failures.join("; ") : "no desktop transport available");
}

/**
 * Rungs for a viewer that has a non-hub path, a hub path, or both. Each rung is
 * supplied by the caller: the ladder never invents a route it does not have.
 */
export function desktopTransportRungs(input: {
  direct?: () => Promise<unknown>;
  relay?: () => Promise<unknown>;
  screenshots: () => Promise<unknown>;
}): DesktopTransportRung[] {
  const rungs: DesktopTransportRung[] = [];
  if (input.direct) rungs.push({ transport: "direct", run: input.direct });
  if (input.relay) rungs.push({ transport: "relay", run: input.relay });
  rungs.push({ transport: "screenshots", run: input.screenshots });
  return rungs;
}

export function desktopFrameDataUrl(frame: { contentType: string; dataBase64: string }): string {
  return `data:${frame.contentType || "image/jpeg"};base64,${frame.dataBase64}`;
}

/** The picture loop runs at the profile's frame rate and never faster. */
export function desktopFrameIntervalMs(profile: DesktopStreamProfile): number {
  return Math.max(16, Math.round(1_000 / Math.max(1, profile.maxFps)));
}
