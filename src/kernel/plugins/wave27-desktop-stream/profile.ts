import {
  DESKTOP_STREAM_HARD_CAPS,
  type DesktopStreamProfile,
  type DesktopStreamQuality,
} from "./ids.js";

/**
 * Encoder profiles. The default tier is deliberately relay-sized: 1500 kbps at
 * 15 fps and a 1280 px long edge, which is a fraction of what a busy desktop
 * costs when raw RFB bytes are pushed through the hub.
 */
const TIERS: Record<DesktopStreamQuality, DesktopStreamProfile> = {
  relay: { quality: "relay", maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280, jpegQuality: 7 },
  balanced: { quality: "balanced", maxBitrateKbps: 2_500, maxFps: 20, maxEdge: 1_600, jpegQuality: 5 },
  hd: { quality: "hd", maxBitrateKbps: 4_000, maxFps: 30, maxEdge: 1_920, jpegQuality: 4 },
};

export const DEFAULT_DESKTOP_STREAM_QUALITY: DesktopStreamQuality = "relay";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * A tier, clamped to the hard caps. Every number a caller can influence passes
 * through here, so "hd" can never mean 60 fps and no profile can exceed the caps.
 */
export function desktopStreamProfile(
  quality: DesktopStreamQuality = DEFAULT_DESKTOP_STREAM_QUALITY,
  overrides: Partial<Pick<DesktopStreamProfile, "maxBitrateKbps" | "maxFps" | "maxEdge">> = {},
): DesktopStreamProfile {
  const tier = TIERS[quality] ?? TIERS[DEFAULT_DESKTOP_STREAM_QUALITY];
  return {
    ...tier,
    maxBitrateKbps: clamp(
      overrides.maxBitrateKbps ?? tier.maxBitrateKbps,
      DESKTOP_STREAM_HARD_CAPS.minBitrateKbps,
      DESKTOP_STREAM_HARD_CAPS.maxBitrateKbps,
    ),
    maxFps: clamp(
      overrides.maxFps ?? tier.maxFps,
      DESKTOP_STREAM_HARD_CAPS.minFps,
      DESKTOP_STREAM_HARD_CAPS.maxFps,
    ),
    maxEdge: clamp(
      overrides.maxEdge ?? tier.maxEdge,
      DESKTOP_STREAM_HARD_CAPS.minEdge,
      DESKTOP_STREAM_HARD_CAPS.maxEdge,
    ),
    jpegQuality: clamp(tier.jpegQuality, 2, 31),
  };
}

/**
 * Bytes ON THE WIRE one frame may occupy, base64 and the JSON/RPC envelope
 * included. The profile's nominal bitrate already means *wire* bytes, so
 * there is no 1.5x headroom to spend: a viewer polling at the profile's
 * frame rate cannot exceed the nominal bitrate, whatever the picture does.
 *
 * The binary (JPEG) budget the encoder is held to is derived from this:
 * base64 inflates by 4/3 and the envelope adds a fixed allowance.
 */
export function desktopStreamWireBudgetBytes(profile: DesktopStreamProfile): number {
  const perSecond = (profile.maxBitrateKbps * 1_000) / 8;
  const perFrame = Math.max(2_048, Math.round(perSecond / Math.max(1, profile.maxFps)));
  // Never let a single (still) frame claim more than half a second of budget:
  // a 1 fps still must not be allowed 8x the per-second allowance.
  return Math.min(Math.round(perSecond / 2), perFrame, DESKTOP_STREAM_HARD_CAPS.maxFrameBytes * 4);
}

/** Envelope allowance (contentType, seq, timestamps, JSON braces) per frame. */
export const DESKTOP_STREAM_ENVELOPE_BYTES = 256;

/** Wire bytes per second the ladder actually carries at the profile's rate. */
export function desktopStreamWireBytesPerSecond(profile: DesktopStreamProfile): number {
  return Math.round((profile.maxBitrateKbps * 1_000) / 8);
}

/**
 * Binary (JPEG) bytes one frame may occupy. The wire budget minus the
 * envelope, deflated by base64's 4/3, so the total on the wire — base64
 * included — stays inside the wire budget.
 */
export function desktopStreamFrameBudgetBytes(profile: DesktopStreamProfile): number {
  const wire = desktopStreamWireBudgetBytes(profile);
  return Math.max(1_536, Math.floor((wire - DESKTOP_STREAM_ENVELOPE_BYTES) * 3 / 4));
}

/** The still-frame path keeps one frame per second and stays inside one frame budget. */
export function desktopStreamStillProfile(profile: DesktopStreamProfile): DesktopStreamProfile {
  return { ...profile, maxFps: 1, jpegQuality: clamp(profile.jpegQuality + 3, 2, 31) };
}
