/**
 * Which desktop entry a surface offers, from the instance's own answer.
 *
 * One answer rules both the desktop menu and the mobile sheet:
 *
 * - `stream`  — the machine can capture + encode; the picture is the encoded
 *   stream. Hiding the entry is never right here.
 * - `legacy`  — the machine cannot capture or has no encoder, but the old RFB
 *   tunnel is still there, so the entry stays and goes straight to the legacy
 *   picture instead of landing on a panel that cannot paint.
 * - `none`    — the desktop-stream plugin is not enabled on the instance
 *   (or the answer is invalid). No entry anywhere; an unreachable probe is
 *   also `none` for the menu, because then we cannot tell, and showing a
 *   desktop button that cannot open helps nobody.
 */

export type DesktopEntryMode = "stream" | "legacy" | "none";

export interface DesktopEntryDecision {
  mode: DesktopEntryMode;
  reason?: string;
  /** True when the shared probe could not answer at all. */
  unknown?: boolean;
}

export function desktopEntryDecision(input: {
  available: boolean;
  captureSupported?: boolean;
  captureReason?: string;
  encoderPresent?: boolean;
  encoderError?: string;
}): DesktopEntryDecision {
  if (input.available) return { mode: "stream" };
  if (input.captureSupported === false) return { mode: "legacy", ...(input.captureReason ? { reason: input.captureReason } : {}) };
  if (input.encoderPresent === false) return { mode: "legacy", ...(input.encoderError ? { reason: input.encoderError } : {}) };
  return { mode: "legacy" };
}

export function desktopEntryDecisionFromError(code: string): DesktopEntryDecision {
  const normalized = code.trim().toLowerCase();
  if (
    normalized === "unknown-rpc"
    || normalized === "method-not-found"
    || normalized === "invalid-rpc-name"
  ) {
    return { mode: "none", reason: "the desktop stream plugin is not enabled" };
  }
  return { mode: "none", unknown: true, reason: "could not reach the desktop stream status" };
}
