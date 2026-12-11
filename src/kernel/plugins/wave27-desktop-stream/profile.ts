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
 * Bytes one frame may occupy before it is dropped instead of shipped. Derived
 * from the bitrate cap so the bandwidth ceiling holds even when a frame is
 * visually complex and the encoder overshoots the quantiser.
 */
export function desktopStreamFrameBudgetBytes(profile: DesktopStreamProfile): number {
  const perFrame = Math.round((profile.maxBitrateKbps * 1_000) / 8 / profile.maxFps);
  return Math.min(DESKTOP_STREAM_HARD_CAPS.maxFrameBytes, Math.max(16_000, Math.round(perFrame * 1.5)));
}

/** The still-frame path keeps one frame per second and stays inside one frame budget. */
export function desktopStreamStillProfile(profile: DesktopStreamProfile): DesktopStreamProfile {
  return { ...profile, maxFps: 1, jpegQuality: clamp(profile.jpegQuality + 3, 2, 31) };
}
