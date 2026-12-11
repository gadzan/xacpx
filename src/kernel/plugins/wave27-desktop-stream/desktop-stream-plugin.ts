import { randomUUID } from "node:crypto";

import { defineRpc, RpcError, s } from "@ganglion/xacpx-relay-protocol";

import type { Context } from "../../context.js";
import { assertLocalInstance } from "../shared.js";
import {
  DESKTOP_STREAM_CODEC,
  DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS,
  DESKTOP_STREAM_TRANSPORTS,
  DESKTOP_VIDEO_CODEC,
  type DesktopStreamMode,
  type DesktopStreamProfile,
  type DesktopStreamQuality,
} from "./ids.js";
import {
  captureStillWithFfmpeg,
  createEncoderProbe,
  desktopCaptureSupport,
  startFfmpegCapture,
  buildMjpegCaptureArgs,
  type CaptureSupport,
  type EncoderProbe,
  type FrameSource,
  refitFrameWithFfmpeg,
  type RefitFrame,
  type StartCapture,
  type StillCapture,
} from "./capture.js";
import {
  createDesktopVideoHost,
  type CreateDesktopPeer,
  type DesktopSignalCandidate,
  type DesktopSignalDescription,
  type DesktopVideoHost,
} from "./webrtc-host.js";
import {
  DEFAULT_DESKTOP_STREAM_QUALITY,
  desktopStreamFrameBudgetBytes,
  desktopStreamWireBudgetBytes,
  desktopStreamWireBytesPerSecond,
  desktopStreamProfile,
} from "./profile.js";

/**
 * Host-side encoded desktop stream.
 *
 * The machine that is being watched captures its own screen and encodes it, so
 * what leaves the machine is bounded encoded video (default 1500 kbps / 15 fps /
 * 1280 px long edge) instead of a raw RFB framebuffer whose bitrate nobody on the
 * viewing side can influence. The default picture is a peer-to-peer H.264 video
 * track; the bounded JPEG frame path stays as the fallback when that cannot
 * connect. Capture, the transport ladder and the degraded still-frame path all
 * live behind this block; the viewer only picks a transport.
 *
 * The block never opens the legacy RFB tunnel and never takes the lease: it is
 * gated by the existing remote-control lease, so single-viewer, takeover,
 * disconnect, audit and wake-on-LAN keep their current semantics.
 */

export interface DesktopStreamPluginOptions {
  getInstanceId?: () => string;
  quality?: DesktopStreamQuality;
  /** Test seams: platform, display environment, encoder, capture process. */
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  probeEncoder?: EncoderProbe;
  startCapture?: StartCapture;
  captureStill?: StillCapture;
  refitFrame?: RefitFrame;
  /** Test seam for the peer-to-peer video connection (defaults to werift). */
  createPeer?: CreateDesktopPeer;
  /** Test seam for the H.264 capture feeding that connection. */
  startVideoCapture?: StartCapture;
  /** How long an answer waits for host ICE candidates before it is sent. */
  gatherTimeoutMs?: number;
  /** Default true: a stream only opens while the remote-control lease is active. */
  requireLease?: boolean;
  now?: () => number;
}

interface StreamSession {
  streamId: string;
  mode: DesktopStreamMode;
  profile: DesktopStreamProfile;
  budgetBytes: number;
  /** Wire budget (base64 + envelope) the relay actually carries per frame. */
  wireBudgetBytes: number;
  source: FrameSource | null;
  latest: { seq: number; frame: Buffer; capturedAt: string } | null;
  latestStill: { frame: Buffer; capturedAt: string } | null;
  seq: number;
  lastServedSeq: number;
  stillSeq: number;
  dropped: number;
  droppedStills: number;
  lastStillAt: number;
  /** The peer-to-peer video session, created on the first viewer offer. */
  video: DesktopVideoHost | null;
  /** Why this stream's video negotiation failed; the next open starts clean. */
  videoFailure: string | null;
  closed: boolean;
}

const instanceIdField = s.string().min(1).max(200).optional();
const qualitySchema = s.enum("relay", "balanced", "hd");
const transportsSchema = s.array(s.enum("webrtc", "direct", "relay", "screenshots")).max(4);

/** Signaling is small JSON by construction: an SDP or one ICE candidate. */
const SIGNAL_MAX_SDP_CHARS = 64_000;
const SIGNAL_MAX_CANDIDATE_CHARS = 4_000;

const sdpSchema = s.string().min(1).max(SIGNAL_MAX_SDP_CHARS);
const signalCandidateSchema = s.object({
  candidate: s.string().min(1).max(SIGNAL_MAX_CANDIDATE_CHARS),
  sdpMid: s.string().max(120).nullable().optional(),
  sdpMLineIndex: s.number().int().min(0).max(16).nullable().optional(),
  usernameFragment: s.string().max(256).nullable().optional(),
});
/** Viewer → host: the offer it created and the candidates it gathered. */
const inboundSignalSchema = s.union(
  s.object({ kind: s.literal("offer"), payload: s.object({ type: s.literal("offer"), sdp: sdpSchema }) }),
  s.object({ kind: s.literal("candidate"), payload: signalCandidateSchema }),
);
/** Host → viewer: the answer to that offer and the host's own candidates. */
const outboundSignalSchema = s.union(
  s.object({ kind: s.literal("answer"), payload: s.object({ type: s.literal("answer"), sdp: sdpSchema }) }),
  s.object({ kind: s.literal("candidate"), payload: signalCandidateSchema }),
);

const videoSchema = s.object({
  available: s.boolean(),
  codec: s.string(),
  reason: s.string().optional(),
});

const profileSchema = s.object({
  quality: qualitySchema,
  maxBitrateKbps: s.number().int().min(1),
  maxFps: s.number().int().min(1),
  maxEdge: s.number().int().min(1),
  jpegQuality: s.number().int().min(2).max(31),
});

const statusRpc = defineRpc(
  "plugin.desktop_stream.status",
  "desktop-stream",
  s.object({ instanceId: instanceIdField }),
  s.object({
    instanceId: s.string(),
    available: s.boolean(),
    platform: s.string(),
    capture: s.object({
      supported: s.boolean(),
      backend: s.string().optional(),
      reason: s.string().optional(),
    }),
    encoder: s.object({
      present: s.boolean(),
      version: s.string().optional(),
      error: s.string().optional(),
    }),
    codec: s.string(),
    mode: s.enum("encoded", "screenshots", "none"),
    profile: profileSchema,
    frameBudgetBytes: s.number().int().min(0),
    wireBudgetBytes: s.number().int().min(0),
    wireBytesPerSecond: s.number().int().min(0),
    transports: transportsSchema,
    video: videoSchema,
    leaseRequired: s.boolean(),
    screenshotIntervalMs: s.number().int().min(0),
  }),
);

const openRpc = defineRpc(
  "plugin.desktop_stream.open",
  "desktop-stream",
  s.object({ instanceId: instanceIdField, quality: qualitySchema.optional() }),
  s.object({
    streamId: s.string(),
    mode: s.enum("encoded", "screenshots"),
    codec: s.string(),
    profile: profileSchema,
    frameBudgetBytes: s.number().int().min(0),
    wireBudgetBytes: s.number().int().min(0),
    wireBytesPerSecond: s.number().int().min(0),
    transports: transportsSchema,
    video: videoSchema,
    degraded: s.boolean(),
    degradedReason: s.string().optional(),
  }),
);

const frameRpc = defineRpc(
  "plugin.desktop_stream.frame",
  "desktop-stream",
  s.object({ instanceId: instanceIdField, streamId: s.string().min(1).max(200) }),
  s.object({
    seq: s.number().int().min(0),
    contentType: s.string(),
    /** Empty when `reused` is true — the picture did not change, send no bytes. */
    dataBase64: s.string(),
    bytes: s.number().int().min(0),
    capturedAt: s.string(),
    /** True when this is the frame the viewer already has. */
    reused: s.boolean(),
    dropped: s.number().int().min(0),
  }),
);

const screenshotRpc = defineRpc(
  "plugin.desktop_stream.screenshot",
  "desktop-stream",
  s.object({ instanceId: instanceIdField, streamId: s.string().min(1).max(200) }),
  s.object({
    seq: s.number().int().min(0),
    contentType: s.string(),
    /** Empty when `reused` is true — an identical still ships no bytes. */
    dataBase64: s.string(),
    bytes: s.number().int().min(0),
    capturedAt: s.string(),
    reused: s.boolean(),
    droppedStills: s.number().int().min(0),
  }),
);

const closeRpc = defineRpc(
  "plugin.desktop_stream.close",
  "desktop-stream",
  s.object({ instanceId: instanceIdField, streamId: s.string().min(1).max(200) }),
  s.object({ ok: s.literal(true) }),
);

/**
 * WebRTC signaling and nothing else: an offer, an answer or one ICE candidate
 * in, the host's own answer/candidates out. Media bytes never travel here —
 * they go peer to peer on the negotiated track.
 */
const signalRpc = defineRpc(
  "plugin.desktop_stream.signal",
  "desktop-stream",
  s.object({
    instanceId: instanceIdField,
    streamId: s.string().min(1).max(200),
    signal: inboundSignalSchema.optional(),
  }),
  s.object({ ok: s.literal(true), signals: s.array(outboundSignalSchema).max(64) }),
);

export function pluginDesktopStream(ctx: Context, options: DesktopStreamPluginOptions = {}): void {
  const now = options.now ?? Date.now;
  const localInstanceId = () => options.getInstanceId?.() ?? "local";
  const support = desktopCaptureSupport(options.platform ?? process.platform, options.env ?? process.env);
  const probeEncoder = options.probeEncoder ?? createEncoderProbe();
  const startCapture = options.startCapture ?? startFfmpegCapture;
  const captureStill = options.captureStill ?? captureStillWithFfmpeg;
  const baseProfile = desktopStreamProfile(options.quality ?? DEFAULT_DESKTOP_STREAM_QUALITY);
  const refitFrame = options.refitFrame ?? refitFrameWithFfmpeg(baseProfile);
  const sessions = new Map<string, StreamSession>();

  /**
   * What the video path can do right now. A failed negotiation is reported on
   * that stream only — it never disables the plugin, so the next open tries
   * the peer-to-peer picture again instead of staying on JPEG until a restart.
   */
  const videoCapability = (available: boolean, reason?: string) => ({
    available,
    codec: DESKTOP_VIDEO_CODEC,
    ...(reason ? { reason } : {}),
  });

  const leaseActive = async (): Promise<boolean> => {
    if (options.requireLease === false) return true;
    try {
      const status = await ctx.rpc.dispatch("plugin.remote_ctrl.lease.status", { instanceId: localInstanceId() }) as { active?: boolean };
      return status?.active === true;
    } catch {
      return false;
    }
  };

  const capability = async () => {
    const encoder = await probeEncoder();
    const available = support.supported && encoder.present;
    return {
      support,
      encoder,
      available,
      mode: (available ? "encoded" : "none") as "encoded" | "screenshots" | "none",
    };
  };

  const pump = (session: StreamSession): void => {
    void (async () => {
      while (!session.closed && session.source) {
        let frame: Buffer;
        try {
          frame = await session.source.next();
        } catch {
          return;
        }
        if (session.closed) return;
        if (frame.length > session.budgetBytes) {
          // Over budget: try one smaller re-encode before dropping.
          const refitted = await refitFrame(frame, session.budgetBytes).catch(() => null);
          if (session.closed) return;
          if (!refitted || refitted.length === 0 || refitted.length > session.budgetBytes) {
            session.dropped += 1;
            continue;
          }
          frame = refitted;
        }
        session.seq += 1;
        session.latest = { seq: session.seq, frame, capturedAt: new Date(now()).toISOString() };
      }
    })();
  };

  /**
   * Start the JPEG encoder for a stream. It is the fallback picture, so it is
   * only started when the peer-to-peer video path is not carrying the screen:
   * running it alongside a connected video track would encode frames nobody
   * reads.
   */
  const startJpegFallback = (session: StreamSession, capture: CaptureSupport): void => {
    if (session.source || session.closed) return;
    try {
      session.source = startCapture(buildMjpegCaptureArgs(capture, session.profile, options.env ?? process.env));
    } catch {
      return;
    }
    pump(session);
  };

  const stopSession = (session: StreamSession): void => {
    session.closed = true;
    session.source?.stop();
    session.source = null;
    session.latest = null;
    session.latestStill = null;
    void session.video?.close().catch(() => {});
    session.video = null;
  };

  const sessionFor = (streamId: string): StreamSession => {
    const session = sessions.get(streamId);
    if (!session) throw new RpcError("stream-not-found", `desktop stream "${streamId}" is not open`);
    return session;
  };

  ctx.rpc.register(statusRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const { support: capture, encoder, available, mode } = await capability();
    return {
      instanceId: localInstanceId(),
      available,
      platform: String(capture.platform),
      capture: {
        supported: capture.supported,
        ...(capture.backend ? { backend: capture.backend } : {}),
        ...(capture.reason ? { reason: capture.reason } : {}),
      },
      encoder: {
        present: encoder.present,
        ...(encoder.version ? { version: encoder.version } : {}),
        ...(encoder.error ? { error: encoder.error } : {}),
      },
      codec: DESKTOP_STREAM_CODEC,
      mode,
      profile: baseProfile,
      frameBudgetBytes: desktopStreamFrameBudgetBytes(baseProfile),
      wireBudgetBytes: desktopStreamWireBudgetBytes(baseProfile),
      wireBytesPerSecond: desktopStreamWireBytesPerSecond(baseProfile),
      transports: [...DESKTOP_STREAM_TRANSPORTS],
      video: videoCapability(available),
      leaseRequired: options.requireLease !== false,
      screenshotIntervalMs: DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS,
    };
  });

  ctx.rpc.register(openRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const { available, support: capture } = await capability();
    if (!available) {
      throw new RpcError(
        "stream-unavailable",
        capture.supported ? "ffmpeg is not available on this machine" : capture.reason ?? "capture is not supported on this platform",
      );
    }
    if (!(await leaseActive())) {
      throw new RpcError("stream-lease-required", "open a remote-control lease before starting the desktop stream");
    }
    const profile = desktopStreamProfile(input.quality ?? baseProfile.quality);
    const session: StreamSession = {
      streamId: `ds_${randomUUID()}`,
      mode: "encoded",
      profile,
      budgetBytes: desktopStreamFrameBudgetBytes(profile),
      wireBudgetBytes: desktopStreamWireBudgetBytes(profile),
      source: null,
      latest: null,
      latestStill: null,
      seq: 0,
      lastServedSeq: 0,
      stillSeq: 0,
      dropped: 0,
      droppedStills: 0,
      lastStillAt: 0,
      video: null,
      videoFailure: null,
      closed: false,
    };
    sessions.set(session.streamId, session);
    return {
      streamId: session.streamId,
      mode: session.mode,
      codec: DESKTOP_STREAM_CODEC,
      profile,
      frameBudgetBytes: session.budgetBytes,
      wireBudgetBytes: session.wireBudgetBytes,
      wireBytesPerSecond: desktopStreamWireBytesPerSecond(profile),
      transports: [...DESKTOP_STREAM_TRANSPORTS],
      video: videoCapability(true),
      degraded: false,
    };
  });

  ctx.rpc.register(signalRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const session = sessionFor(input.streamId);
    const signal = input.signal;

    if (signal?.kind === "offer") {
      if (!(await leaseActive())) {
        throw new RpcError("stream-lease-required", "open a remote-control lease before negotiating the desktop video");
      }
      // One viewer per stream: a fresh offer replaces whatever peer was there,
      // and the JPEG fallback starts again if that negotiation fails.
      await session.video?.close().catch(() => {});
      session.video = null;
      session.videoFailure = null;
      try {
        session.video = createDesktopVideoHost({
          support,
          profile: session.profile,
          env: options.env ?? process.env,
          ...(options.createPeer ? { createPeer: options.createPeer } : {}),
          ...(options.startVideoCapture ? { startCapture: options.startVideoCapture } : {}),
          ...(options.gatherTimeoutMs !== undefined ? { gatherTimeoutMs: options.gatherTimeoutMs } : {}),
        });
        const answered = await session.video.acceptOffer(signal.payload as DesktopSignalDescription);
        // Video is carrying the picture now: stop the fallback encoder rather
        // than leaving it encoding frames nobody reads.
        session.source?.stop();
        session.source = null;
        session.latest = null;
        return {
          ok: true as const,
          signals: [
            { kind: "answer" as const, payload: answered.answer },
            ...answered.candidates.map((candidate: DesktopSignalCandidate) => ({ kind: "candidate" as const, payload: candidate })),
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        session.videoFailure = message;
        await session.video?.close().catch(() => {});
        session.video = null;
        // The viewer falls back to the JPEG picture, so start its encoder now.
        // The failure is this stream's alone: the next open tries video again.
        startJpegFallback(session, support);
        throw new RpcError("stream-peer-unavailable", `peer-to-peer video is unavailable on this host: ${message}`);
      }
    }

    if (signal?.kind === "candidate") {
      await session.video?.addCandidate(signal.payload as DesktopSignalCandidate);
      return { ok: true as const, signals: [] };
    }

    // No inbound signal: hand back any host candidates gathered after the answer.
    return { ok: true as const, signals: session.video?.drainCandidates().map((candidate) => ({ kind: "candidate" as const, payload: candidate })) ?? [] };
  });

  ctx.rpc.register(frameRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const session = sessionFor(input.streamId);
    // A viewer that never negotiated video (or whose negotiation failed) is
    // polling the fallback picture: start its encoder on first use.
    if (!session.video) startJpegFallback(session, support);
    const latest = session.latest;
    if (!latest) throw new RpcError("stream-frame-unavailable", "the encoder has not produced a frame yet");
    const reused = latest.seq === session.lastServedSeq;
    session.lastServedSeq = latest.seq;
    // A static picture is answered without bytes: re-sending the same JPEG
    // every poll is what turned a still screen into 375 KB/s of base64.
    return {
      seq: latest.seq,
      contentType: DESKTOP_STREAM_CODEC,
      dataBase64: reused ? "" : latest.frame.toString("base64"),
      bytes: reused ? 0 : latest.frame.length,
      capturedAt: latest.capturedAt,
      reused,
      dropped: session.dropped,
    };
  });

  ctx.rpc.register(screenshotRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const session = sessionFor(input.streamId);
    const at = now();
    if (session.latestStill && at - session.lastStillAt < DESKTOP_STREAM_SCREENSHOT_MIN_INTERVAL_MS) {
      const stillSeq = session.stillSeq;
      return {
        seq: stillSeq,
        contentType: DESKTOP_STREAM_CODEC,
        dataBase64: "",
        bytes: 0,
        capturedAt: session.latestStill.capturedAt,
        reused: true,
        droppedStills: session.droppedStills,
      };
    }
    const still = await captureStill(support, session.profile);
    // The still path obeys the same wire budget as the live path. An oversize
    // still is rejected (and counted) instead of shipped whole.
    if (still.length > session.budgetBytes) {
      session.droppedStills += 1;
      session.lastStillAt = at;
      throw new RpcError(
        "stream-frame-unavailable",
        `still frame of ${still.length} bytes exceeds the ${session.budgetBytes}-byte budget`,
      );
    }
    session.lastStillAt = at;
    session.stillSeq += 1;
    const identical = session.latestStill?.frame.equals(still) ?? false;
    session.latestStill = { frame: still, capturedAt: new Date(at).toISOString() };
    return {
      seq: session.stillSeq,
      contentType: DESKTOP_STREAM_CODEC,
      dataBase64: identical ? "" : still.toString("base64"),
      bytes: identical ? 0 : still.length,
      capturedAt: session.latestStill.capturedAt,
      reused: identical,
      droppedStills: session.droppedStills,
    };
  });

  ctx.rpc.register(closeRpc, async (input) => {
    assertLocalInstance(input.instanceId, localInstanceId());
    const session = sessions.get(input.streamId);
    if (session) {
      stopSession(session);
      sessions.delete(input.streamId);
    }
    return { ok: true as const };
  });

  ctx.effect(() => () => {
    for (const session of sessions.values()) stopSession(session);
    sessions.clear();
  }, "desktop-stream-sessions");
}

pluginDesktopStream.inject = ["rpc"];
