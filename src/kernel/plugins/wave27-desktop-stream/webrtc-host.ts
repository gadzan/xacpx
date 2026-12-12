import {
  H264Packetizer,
  MediaStreamTrack,
  RTCPeerConnection,
  RTCRtpCodecParameters,
} from "werift";

import {
  buildH264CaptureArgs,
  startFfmpegH264Capture,
  type CaptureSupport,
  type FrameSource,
  type StartCapture,
} from "./capture.js";
import type { DesktopStreamProfile } from "./ids.js";

/**
 * Host side of the peer-to-peer desktop picture.
 *
 * The daemon is not a browser: it cannot call `getDisplayMedia`, so the screen
 * still comes from ffmpeg — but it now comes out as H.264 access units that are
 * packetized straight onto the RTP track of a pure-JavaScript
 * `RTCPeerConnection` (werift). The viewer offers, this host answers, and only
 * signaling (offer, answer, ICE candidate) travels over RPC: the media bytes go
 * peer to peer.
 *
 * The connection is created through {@link CreateDesktopPeer}, so a test drives
 * the whole offer/answer/candidate exchange without a real network.
 */

export const DESKTOP_VIDEO_CLOCK_RATE = 90_000;

const H264_CODEC = new RTCRtpCodecParameters({
  mimeType: "video/H264",
  clockRate: DESKTOP_VIDEO_CLOCK_RATE,
  rtcpFeedback: [{ type: "nack" }, { type: "nack", parameter: "pli" }],
  parameters: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
});

export interface DesktopSignalCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface DesktopSignalDescription {
  type: "offer" | "answer";
  sdp: string;
}

export interface DesktopSignalAnswer {
  type: "answer";
  sdp: string;
}

/** The slice of `RTCPeerConnection` this host needs, so a test can stand in. */
export interface DesktopVideoPeer {
  /** Attach the local video track; returns the SSRC its sender will use. */
  addTrack(track: MediaStreamTrack): number | undefined;
  setRemoteDescription(description: DesktopSignalDescription): Promise<unknown>;
  createAnswer(): Promise<DesktopSignalAnswer>;
  setLocalDescription(description: DesktopSignalDescription): Promise<unknown>;
  addIceCandidate(candidate: DesktopSignalCandidate): Promise<unknown>;
  close(): Promise<unknown>;
  /** Host candidates as they are gathered; `null` marks end-of-candidates. */
  onIceCandidate(listener: (candidate: DesktopSignalCandidate | null) => void): void;
  /** "complete" once gathering finished. */
  iceGatheringState(): string;
}

export type CreateDesktopPeer = () => DesktopVideoPeer;

/** The real thing: a werift peer restricted to H.264, no STUN, no data channel. */
export const createWeriftPeer: CreateDesktopPeer = () => {
  const pc = new RTCPeerConnection({
    codecs: { video: [H264_CODEC], audio: [] },
    iceServers: [],
    iceUseDefaultStunServer: false,
  });
  return {
    addTrack: (track) => pc.addTrack(track).ssrc,
    setRemoteDescription: (description) => pc.setRemoteDescription(description),
    createAnswer: async () => {
      const answer = await pc.createAnswer();
      return { type: "answer" as const, sdp: answer.sdp };
    },
    setLocalDescription: (description) => pc.setLocalDescription(description),
    addIceCandidate: (candidate) => pc.addIceCandidate(candidate),
    close: () => pc.close(),
    onIceCandidate: (listener) => {
      pc.onIceCandidate.subscribe((candidate) => {
        listener(
          candidate
            ? {
                candidate: candidate.candidate,
                ...(candidate.sdpMid !== undefined ? { sdpMid: candidate.sdpMid } : {}),
                ...(candidate.sdpMLineIndex !== undefined ? { sdpMLineIndex: candidate.sdpMLineIndex } : {}),
                ...(candidate.usernameFragment !== undefined ? { usernameFragment: candidate.usernameFragment } : {}),
              }
            : null,
        );
      });
    },
    iceGatheringState: () => pc.iceGatheringState,
  };
};

export interface DesktopVideoHostOptions {
  support: CaptureSupport;
  profile: DesktopStreamProfile;
  env?: NodeJS.ProcessEnv;
  startCapture?: StartCapture;
  createPeer?: CreateDesktopPeer;
  /** How long the answer waits for host candidates before it is sent anyway. */
  gatherTimeoutMs?: number;
}

export interface DesktopVideoAnswer {
  answer: DesktopSignalAnswer;
  candidates: DesktopSignalCandidate[];
}

export interface DesktopVideoHost {
  /** Answer a viewer offer and return the host's own candidates with it. */
  acceptOffer(offer: DesktopSignalDescription): Promise<DesktopVideoAnswer>;
  addCandidate(candidate: DesktopSignalCandidate): Promise<void>;
  /** Host candidates gathered since the last drain (after the answer went out). */
  drainCandidates(): DesktopSignalCandidate[];
  close(): Promise<void>;
}

/**
 * One peer-to-peer video session: an H.264 capture process feeding an RTP track.
 * Closing it stops the encoder and tears the connection down; nothing here
 * touches the lease, the plugin or the JPEG fallback path.
 */
export function createDesktopVideoHost(options: DesktopVideoHostOptions): DesktopVideoHost {
  const startCapture = options.startCapture ?? startFfmpegH264Capture;
  const createPeer = options.createPeer ?? createWeriftPeer;
  const gatherTimeoutMs = options.gatherTimeoutMs ?? 1_500;

  let closed = false;
  let peer: DesktopVideoPeer | null = null;
  let source: FrameSource | null = null;
  let packetizer: H264Packetizer | null = null;
  let track: MediaStreamTrack | null = null;
  const candidates: DesktopSignalCandidate[] = [];
  let gatheringDone: (() => void) | null = null;

  const closeHost = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    source?.stop();
    source = null;
    try { track?.stop(); } catch { /* already stopped */ }
    track = null;
    packetizer = null;
    const connection = peer;
    peer = null;
    try { await connection?.close(); } catch { /* already closed */ }
  };

  const pump = (): void => {
    void (async () => {
      let timestamp = 0;
      const step = Math.max(1, Math.round(DESKTOP_VIDEO_CLOCK_RATE / Math.max(1, options.profile.maxFps)));
      while (!closed && source && track && packetizer) {
        let unit: Buffer;
        try {
          unit = await source.next();
        } catch {
          // A definite capture failure (process exit, read timeout) after the
          // picture went live: tear the session down so the viewer reaches
          // its disconnected state instead of holding a healthy connection
          // over a frozen picture. A rejection caused by our own close()
          // lands here too, but `closed` guards it into a no-op.
          if (!closed) void closeHost();
          return;
        }
        if (closed || !track || !packetizer) return;
        for (const packet of packetizer.packetize(unit, timestamp)) track.writeRtp(packet);
        timestamp += step;
      }
    })();
  };

  return {
    async acceptOffer(offer) {
      if (closed) throw new Error("desktop video host is closed");
      const connection = createPeer();
      peer = connection;
      connection.onIceCandidate((candidate) => {
        if (candidate) candidates.push(candidate);
        else gatheringDone?.();
      });
      track = new MediaStreamTrack({ kind: "video" });
      const ssrc = connection.addTrack(track);
      packetizer = new H264Packetizer({ payloadType: H264_CODEC.payloadType, ...(ssrc ? { ssrc } : {}) });

      await connection.setRemoteDescription(offer);
      const answer = await connection.createAnswer();
      await connection.setLocalDescription(answer);

      // There is no trickle channel back to the viewer, so wait (briefly) for
      // the host candidates and ship them with the answer.
      if (connection.iceGatheringState() !== "complete" && candidates.length === 0) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, gatherTimeoutMs);
          gatheringDone = () => { clearTimeout(timer); resolve(); };
        });
        gatheringDone = null;
      }

      source = startCapture(buildH264CaptureArgs(options.support, options.profile, options.env ?? process.env));
      pump();
      return { answer, candidates: candidates.splice(0) };
    },
    async addCandidate(candidate) {
      if (closed || !peer) return;
      await peer.addIceCandidate(candidate);
    },
    drainCandidates() {
      return candidates.splice(0);
    },
    close: closeHost,
  };
}
