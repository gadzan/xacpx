import type { Context } from "../../context.js";
import type { KernelPluginDefinition } from "../../plugin-host.js";
import { pluginDesktopStream, type DesktopStreamPluginOptions } from "./desktop-stream-plugin.js";
import { REMOTE_CONTROL_PLUGIN_ID } from "../wave19-remote-control/ids.js";
import { DESKTOP_PLUGIN_ID } from "../official-ids.js";

export {
  DESKTOP_STREAM_CODEC,
  DESKTOP_STREAM_ERROR_CODES,
  DESKTOP_STREAM_HARD_CAPS,
  DESKTOP_STREAM_PLUGIN_ID,
  DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS,
  DESKTOP_STREAM_TRANSPORTS,
  DESKTOP_VIDEO_CODEC,
  OFFICIAL_WAVE27_DESKTOP_STREAM_PLUGIN_IDS,
  type DesktopStreamErrorCode,
  type DesktopStreamMode,
  type DesktopStreamProfile,
  type DesktopStreamQuality,
  type DesktopStreamTransport,
} from "./ids.js";
export {
  DEFAULT_DESKTOP_STREAM_QUALITY,
  DESKTOP_STREAM_ENVELOPE_BYTES,
  desktopStreamFrameBudgetBytes,
  desktopStreamWireBudgetBytes,
  desktopStreamWireBytesPerSecond,
  desktopStreamProfile,
  desktopStreamStillProfile,
} from "./profile.js";
export {
  buildH264CaptureArgs,
  buildMjpegCaptureArgs,
  buildStillCaptureArgs,
  captureStillWithFfmpeg,
  createEncoderProbe,
  desktopCaptureSupport,
  splitH264AccessUnits,
  splitMjpegFrames,
  startFfmpegCapture,
  startFfmpegH264Capture,
  type CaptureCommand,
  type CaptureSupport,
  type EncoderInfo,
  type EncoderProbe,
  type FrameSource,
  type StartCapture,
  type StillCapture,
} from "./capture.js";
export {
  DESKTOP_VIDEO_CLOCK_RATE,
  createDesktopVideoHost,
  createWeriftPeer,
  type CreateDesktopPeer,
  type DesktopSignalCandidate,
  type DesktopSignalDescription,
  type DesktopVideoAnswer,
  type DesktopVideoHost,
  type DesktopVideoPeer,
} from "./webrtc-host.js";
export { pluginDesktopStream, type DesktopStreamPluginOptions } from "./desktop-stream-plugin.js";

export interface OfficialWave27DesktopStreamPluginsOptions {
  getInstanceId?: () => string;
  quality?: DesktopStreamPluginOptions["quality"];
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  probeEncoder?: DesktopStreamPluginOptions["probeEncoder"];
  startCapture?: DesktopStreamPluginOptions["startCapture"];
  captureStill?: DesktopStreamPluginOptions["captureStill"];
  requireLease?: boolean;
  now?: () => number;
}

/**
 * Wave 27 official block: host-side screen capture and encoding. This is what
 * replaces the raw RFB tunnel as the default desktop picture.
 */
export function officialWave27DesktopStreamPluginDefinitions(
  options: OfficialWave27DesktopStreamPluginsOptions = {},
): KernelPluginDefinition[] {
  const stream = Object.assign(
    (ctx: Context) => pluginDesktopStream(ctx, {
      ...(options.getInstanceId ? { getInstanceId: options.getInstanceId } : {}),
      ...(options.quality ? { quality: options.quality } : {}),
      ...(options.platform ? { platform: options.platform } : {}),
      ...(options.env ? { env: options.env } : {}),
      ...(options.probeEncoder ? { probeEncoder: options.probeEncoder } : {}),
      ...(options.startCapture ? { startCapture: options.startCapture } : {}),
      ...(options.captureStill ? { captureStill: options.captureStill } : {}),
      ...(options.requireLease !== undefined ? { requireLease: options.requireLease } : {}),
      ...(options.now ? { now: options.now } : {}),
    } satisfies DesktopStreamPluginOptions),
    { inject: pluginDesktopStream.inject },
  );
  return [
    {
      id: "plugin-desktop-stream",
      name: "Desktop Stream",
      version: "1.0.0",
      component: stream,
      rpcPrefixes: ["plugin.desktop_stream."],
      // A stream is gated on the remote-control lease; without that block the
      // lease check fails closed and the viewer gets `stream-lease-required`.
      // The sibling desktop.* block (RFB tunnel) is the degraded fallback
      // surface, likewise optional — the stream captures on its own.
      optionalRequires: [REMOTE_CONTROL_PLUGIN_ID, DESKTOP_PLUGIN_ID],
    },
  ];
}
