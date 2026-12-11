export const DESKTOP_STREAM_PLUGIN_ID = "plugin-desktop-stream";

export const OFFICIAL_WAVE27_DESKTOP_STREAM_PLUGIN_IDS: ReadonlySet<string> = new Set([
  DESKTOP_STREAM_PLUGIN_ID,
]);

/** Wire format the JPEG fallback path produces and the viewer paints. */
export const DESKTOP_STREAM_CODEC = "image/jpeg";

/** Codec of the default picture: a real H.264 video track, not a polled frame. */
export const DESKTOP_VIDEO_CODEC = "video/H264";

/**
 * Viewer transport ladder, in the order the viewer tries them:
 * a peer-to-peer video track, a path that does not traverse the hub, the relay
 * path, and finally low-rate still frames that are explicitly marked as a
 * downgrade. `webrtc` is the default picture; nothing here reaches RFB.
 */
export const DESKTOP_STREAM_TRANSPORTS = ["webrtc", "direct", "relay", "screenshots"] as const;
export type DesktopStreamTransport = (typeof DESKTOP_STREAM_TRANSPORTS)[number];

export type DesktopStreamMode = "encoded" | "screenshots";
export type DesktopStreamQuality = "relay" | "balanced" | "hd";

export interface DesktopStreamProfile {
  quality: DesktopStreamQuality;
  maxBitrateKbps: number;
  maxFps: number;
  maxEdge: number;
  /** ffmpeg MJPEG quantiser (2 = best, 31 = worst). */
  jpegQuality: number;
}

/**
 * Nothing above these numbers is reachable from a policy, a config or a caller:
 * the whole point of host-side encoding is that a single viewer can no longer
 * push a full-quality screen through the relay.
 */
export const DESKTOP_STREAM_HARD_CAPS = {
  maxBitrateKbps: 4_000,
  maxFps: 30,
  maxEdge: 1_920,
  minBitrateKbps: 300,
  minFps: 1,
  minEdge: 320,
  /** A single JPEG frame is refused above this size. */
  maxFrameBytes: 600_000,
} as const;

/** Still frames are pulled at most once a second; this is the degraded path. */
export const DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS = 1_000;

export const DESKTOP_STREAM_ERROR_CODES = [
  "stream-unavailable",
  "stream-unsupported-platform",
  "stream-encoder-missing",
  "stream-lease-required",
  "stream-not-found",
  "stream-frame-unavailable",
  "stream-peer-unavailable",
] as const;
export type DesktopStreamErrorCode = (typeof DESKTOP_STREAM_ERROR_CODES)[number];
