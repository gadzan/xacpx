<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { LoaderCircle, MonitorOff, RotateCw } from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "./store";
import { resolveThreadLocale, type ThreadLocale } from "./text";
import {
  DESKTOP_TRANSPORT_TIMEOUT_MS,
  desktopFrameDataUrl,
  desktopFrameIntervalMs,
  desktopTransportRungs,
  runDesktopLadder,
  type DesktopFrame,
  type DesktopStreamOpen,
  type DesktopStreamProfile,
  type DesktopStreamStatus,
  type DesktopStillFrame,
  type DesktopTransport,
} from "../lib/desktop-stream";

/**
 * The default desktop picture: a peer-to-peer H.264 video track negotiated with
 * the instance over `plugin.desktop_stream.signal`. Only signaling (offer,
 * answer, candidate) travels over RPC; the media bytes go peer to peer and land
 * on a `<video>` element.
 *
 * When that cannot connect — no `RTCPeerConnection`, signaling refused, ICE
 * failure — the view falls back to the encoded JPEG picture it painted before
 * (direct, then relay, then one still frame a second). The legacy RFB tunnel is
 * not used here; `@legacy` offers it as an explicit fallback for platforms that
 * cannot capture locally.
 */
const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  active?: boolean;
  locale?: ThreadLocale | string;
  /** Resolves once the remote-control lease is held on the parent. */
  leaseReady?: () => Promise<boolean>;
  /** Test seam: the peer connection to negotiate with. */
  createPeer?: CreateViewerPeer;
}>(), { active: true });

type ViewerTransport = DesktopTransport | "webrtc";

interface SignalCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}
type InboundSignal =
  | { kind: "offer"; payload: { type: "offer"; sdp: string } }
  | { kind: "candidate"; payload: SignalCandidate };
type OutboundSignal =
  | { kind: "answer"; payload: { type: "answer"; sdp: string } }
  | { kind: "candidate"; payload: SignalCandidate };
interface VideoCapability {
  available: boolean;
  codec: string;
  reason?: string;
}

/** The slice of `RTCPeerConnection` this view needs, so a test can stand in. */
interface ViewerPeer {
  addTransceiver(kind: "video", options: { direction: "recvonly" }): unknown;
  createOffer(): Promise<{ type: "offer"; sdp: string }>;
  setLocalDescription(description: { type: "offer"; sdp: string }): Promise<unknown>;
  setRemoteDescription(description: { type: "answer"; sdp: string }): Promise<unknown>;
  addIceCandidate(candidate: SignalCandidate): Promise<unknown>;
  onTrack(listener: (track: { kind: string; attach(element: HTMLVideoElement): void }) => void): void;
  onIceCandidate(listener: (candidate: SignalCandidate | null) => void): void;
  /** "connected" once media can flow; anything else means the picture failed. */
  connectionState(): string;
  /**
   * Terminal transitions of this peer after the picture went live. A real
   * browser reports connected -> disconnected (ICE re-pairing, ~6s) -> failed
   * when the remote machine is gone, so `failed` and `closed` (the connection
   * ended while we did not close it) mean the picture will not resume by
   * itself. `disconnected` alone is not terminal.
   */
  onConnectionState?(listener: (state: string) => void): void;
  close(): void;
}
type CreateViewerPeer = () => ViewerPeer;

/** How long the peer-to-peer attempt may take before the JPEG picture takes over. */
const WEBRTC_CONNECT_TIMEOUT_MS = 8_000;

function createBrowserPeer(): ViewerPeer {
  if (typeof RTCPeerConnection === "undefined") throw new Error("this browser has no RTCPeerConnection");
  const pc = new RTCPeerConnection();
  let state = "new";
  const stateListeners: Array<(state: string) => void> = [];
  pc.addEventListener("connectionstatechange", () => {
    state = pc.connectionState;
    for (const listener of [...stateListeners]) listener(state);
  });
  return {
    addTransceiver: (kind, options) => pc.addTransceiver(kind, options),
    createOffer: async () => {
      const offer = await pc.createOffer();
      return { type: "offer" as const, sdp: offer.sdp ?? "" };
    },
    setLocalDescription: (description) => pc.setLocalDescription(description),
    setRemoteDescription: (description) => pc.setRemoteDescription(description),
    addIceCandidate: (candidate) => pc.addIceCandidate(candidate),
    onTrack: (listener) => {
      pc.addEventListener("track", (event) => {
        listener({
          kind: event.track.kind,
          attach: (element) => {
            const stream = event.streams[0] ?? new MediaStream([event.track]);
            if (element.srcObject !== stream) element.srcObject = stream;
          },
        });
      });
    },
    onIceCandidate: (listener) => {
      pc.addEventListener("icecandidate", (event) => {
        listener(event.candidate ? {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
          usernameFragment: event.candidate.usernameFragment,
        } : null);
      });
    },
    connectionState: () => (state === "new" ? pc.connectionState : state),
    onConnectionState: (listener) => { stateListeners.push(listener); },
    close: () => pc.close(),
  };
}

const phase = ref<"idle" | "opening" | "live" | "degraded" | "error">("idle");
/** True while a live peer reports `disconnected` but may still recover on
 *  the same track. Purely presentational: no reopen, no timer. */
const reconnecting = ref(false);
const transport = ref<ViewerTransport | null>(null);
const profile = ref<DesktopStreamProfile | null>(null);
const capability = ref<DesktopStreamStatus | null>(null);
const frameUrl = ref("");
const reason = ref("");
const degradedReason = ref("");
const framesSeen = ref(0);
const dropped = ref(0);
/** Still-frame cadence reported by the host (`screenshotIntervalMs`). */
const stillIntervalMs = ref(1_000);
const videoEl = ref<HTMLVideoElement | null>(null);

const emit = defineEmits<{ legacy: [] }>();

let pumpTimer: ReturnType<typeof setInterval> | null = null;
let streamId: string | null = null;
let instanceEpoch = 0;
let pumpFailures = 0;
let inFlight = false;
let peer: ViewerPeer | null = null;

const tr = (en: string, zh: string): string => resolveThreadLocale(props.locale) === "zh" ? zh : en;

const transportLabel = computed(() => {
  if (reconnecting.value) return tr("Reconnecting…", "正在重新连接…");
  if (transport.value === "webrtc") return tr("Peer-to-peer video", "点对点视频");
  if (transport.value === "direct") return tr("Direct", "直连");
  if (transport.value === "relay") return tr("Relay", "中继");
  if (transport.value === "screenshots") return tr("Still frames", "低频截图");
  return "";
});
const profileLabel = computed(() => {
  const value = profile.value;
  if (!value) return "";
  return `${value.maxEdge}px · ${value.maxFps}fps · ${Math.round(value.maxBitrateKbps)}kbps`;
});
const busy = computed(() => phase.value === "opening");

function stopPump(): void {
  if (pumpTimer) clearInterval(pumpTimer);
  pumpTimer = null;
}

function closePeer(): void {
  // Drop our reference first: the peer reports `closed` from inside close(), and
  // that transition is ours, not a live picture dying under the reader.
  const connection = peer;
  peer = null;
  // A closed peer can never recover on its own track: clear any flap note
  // here, the single lifecycle point every teardown (switch, close,
  // unmount, failure cleanup) already passes through.
  reconnecting.value = false;
  try { connection?.close(); } catch { /* already closed */ }
}

/**
 * The peer is the picture. Once the picture is live, a terminal peer state
 * (`failed`, or `closed` from a connection we did not close) means it cannot
 * resume on its own: say so on the surface the panel already has and keep the
 * Retry entry, which re-opens over the same transport preference. A brief
 * `disconnected` only softens the transport slot to a reconnecting note:
 * the browser escalates it to `failed` only when the link never comes
 * back, and a temporary flap resumes the same track (note clears itself).
 */
function watchPeer(connection: ViewerPeer, epoch: number): void {
  connection.onConnectionState?.((state) => {
    if (epoch !== instanceEpoch || peer !== connection || phase.value !== "live") return;
    if (state === "disconnected") { reconnecting.value = true; return; }
    if (state === "connected") { reconnecting.value = false; return; }
    if (state !== "failed" && state !== "closed") return;
    // Stop advertising a transport the reader can no longer watch.
    transport.value = null;
    fail(new Error(tr(
      "The live picture disconnected. Retry to reconnect over the same transport.",
      "实时画面已断开，可重试用同一传输重新连接。",
    )));
  });
}

function paint(frame: { contentType: string; dataBase64: string; reused?: boolean }): void {
  if (frame.reused && frameUrl.value) return;
  frameUrl.value = desktopFrameDataUrl(frame);
  framesSeen.value += 1;
}

async function closeStream(): Promise<void> {
  const id = streamId;
  streamId = null;
  closePeer();
  if (!id) return;
  await props.store.rpc("plugin.desktop_stream.close", { instanceId: props.scope.instanceId, streamId: id }).catch(() => {});
}

function fail(error: unknown): void {
  phase.value = "error";
  reason.value = error instanceof Error ? error.message : String(error);
  stopPump();
  void closeStream();
}

async function pullFrame(): Promise<void> {
  const id = streamId;
  if (!id) throw new Error("desktop stream is not open");
  const frame = await props.store.rpc<DesktopFrame>("plugin.desktop_stream.frame", { instanceId: props.scope.instanceId, streamId: id });
  paint(frame);
  dropped.value = frame.dropped;
}

async function pullStill(): Promise<void> {
  const id = streamId;
  if (!id) throw new Error("desktop stream is not open");
  const still = await props.store.rpc<DesktopStillFrame>("plugin.desktop_stream.screenshot", { instanceId: props.scope.instanceId, streamId: id });
  paint(still);
}

function startPump(): void {
  stopPump();
  const degraded = phase.value === "degraded";
  const interval = degraded
    ? Math.max(500, stillIntervalMs.value)
    : desktopFrameIntervalMs(profile.value ?? { quality: "relay", maxBitrateKbps: 1_500, maxFps: 15, maxEdge: 1_280 });
  pumpTimer = setInterval(() => { void pumpTick(degraded); }, interval);
}

async function pumpTick(degraded: boolean): Promise<void> {
  if (inFlight || !streamId || (phase.value !== "live" && phase.value !== "degraded")) return;
  inFlight = true;
  try {
    if (degraded) await pullStill();
    else await pullFrame();
    pumpFailures = 0;
  } catch (error) {
    pumpFailures += 1;
    if (pumpFailures >= 3) fail(error);
  } finally {
    inFlight = false;
  }
}

async function hostMode(): Promise<"local" | "relay" | "unknown"> {
  try {
    const config = await props.store.client.config?.();
    return config?.hostMode ?? "unknown";
  } catch {
    return "unknown";
  }
}

function reasonFrom(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isLeaseRequired(error: unknown): boolean {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code.toLowerCase() === "stream-lease-required";
  }
  return /stream-lease-required/.test(reasonFrom(error));
}

async function awaitLease(epoch: number): Promise<boolean> {
  if (!props.leaseReady) return true;
  try {
    const ready = await props.leaseReady();
    return ready && epoch === instanceEpoch;
  } catch {
    return false;
  }
}

/**
 * Open the encoded stream, waiting on the lease first and retrying exactly once
 * if the lease was still being acquired when the first ask went out. Never a loop:
 * a lease that never lands is an error the reader can retry by hand.
 */
async function openStream(epoch: number): Promise<DesktopStreamOpen> {
  if (!(await awaitLease(epoch))) throw new Error("lease not acquired");
  if (epoch !== instanceEpoch) throw new Error("desktop stream superseded");
  try {
    return await props.store.rpc<DesktopStreamOpen>("plugin.desktop_stream.open", { instanceId: props.scope.instanceId });
  } catch (error) {
    if (!isLeaseRequired(error)) throw error;
    if (!(await awaitLease(epoch))) throw error;
    return props.store.rpc<DesktopStreamOpen>("plugin.desktop_stream.open", { instanceId: props.scope.instanceId });
  }
}

async function fetchStatus(): Promise<DesktopStreamStatus | null> {
  try {
    return await props.store.rpc<DesktopStreamStatus>("plugin.desktop_stream.status", { instanceId: props.scope.instanceId });
  } catch {
    return null;
  }
}

/**
 * Negotiate the peer-to-peer video track. Only the offer, the answer and ICE
 * candidates travel over `plugin.desktop_stream.signal`; the picture itself
 * arrives on the remote track and is painted on the `<video>` element.
 *
 * Resolves only once the peer reports a connected link *and* a video track was
 * attached, so a refused signal, a failed ICE pair or a silent peer throws and
 * the caller falls back to the encoded JPEG picture.
 */
async function negotiateVideo(epoch: number, id: string): Promise<void> {
  const element = videoEl.value;
  if (!element) throw new Error("no video element to paint the remote track on");
  const connection = (props.createPeer ?? createBrowserPeer)();
  peer = connection;
  let trackAttached = false;
  let offerSent = false;
  let remoteApplied = false;
  const pending: SignalCandidate[] = [];

  const send = (signal: InboundSignal) => props.store.rpc<{ signals?: OutboundSignal[] }>(
    "plugin.desktop_stream.signal",
    { instanceId: props.scope.instanceId, streamId: id, signal },
  );
  const apply = async (signals: OutboundSignal[] = []): Promise<void> => {
    for (const signal of signals) {
      // The host answers once; a repeated answer (or one after a candidate
      // exchange) would be an invalid state change on the peer.
      if (signal.kind === "answer") {
        if (remoteApplied) continue;
        remoteApplied = true;
        await connection.setRemoteDescription(signal.payload);
      } else {
        await connection.addIceCandidate(signal.payload);
      }
    }
  };

  connection.onTrack((track) => {
    if (track.kind !== "video") return;
    track.attach(element);
    trackAttached = true;
  });
  connection.onIceCandidate((candidate) => {
    if (!candidate) return;
    // Candidates gathered before the offer went out wait for it, so the host
    // always has a remote description when they arrive.
    if (!offerSent) { pending.push(candidate); return; }
    void send({ kind: "candidate", payload: candidate }).then((reply) => apply(reply.signals)).catch(() => {});
  });

  connection.addTransceiver("video", { direction: "recvonly" });
  const offer = await connection.createOffer();
  await connection.setLocalDescription(offer);
  const answered = await send({ kind: "offer", payload: offer });
  offerSent = true;
  if (!(answered.signals ?? []).some((signal) => signal.kind === "answer")) {
    throw new Error("the host did not answer the video offer");
  }
  await apply(answered.signals);
  for (const candidate of pending.splice(0)) {
    await apply((await send({ kind: "candidate", payload: candidate })).signals);
  }

  const deadline = Date.now() + WEBRTC_CONNECT_TIMEOUT_MS;
  for (;;) {
    if (epoch !== instanceEpoch) throw new Error("desktop stream superseded");
    const state = connection.connectionState();
    if (state === "failed" || state === "closed") throw new Error(`peer-to-peer video is ${state}`);
    if (state === "connected" && trackAttached) return;
    if (Date.now() > deadline) throw new Error("peer-to-peer video did not connect");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function start(): Promise<void> {
  if (!props.active) return;
  const epoch = ++instanceEpoch;
  stopPump();
  phase.value = "opening";
  frameUrl.value = "";
  reason.value = "";
  degradedReason.value = "";
  transport.value = null;
  framesSeen.value = 0;
  await closeStream();
  if (epoch !== instanceEpoch) return;

  // A cached "no" must not decide this panel: status is asked fresh here, the
  // entry decision (cached) only gates whether the menu shows the desktop at all.
  const fresh = await fetchStatus();
  if (epoch !== instanceEpoch) return;
  if (!fresh) {
    // Status unreachable: the stream plugin did not answer at all. Say so
    // on the controlled machine instead of pretending a picture exists.
    phase.value = "error";
    reason.value = tr(
      "The controlled machine did not answer the desktop-stream check. Make sure the instance is running on that machine and the desktop stream plugin is enabled there, then retry.",
      "被控机器没有回应桌面流检查。请确认该机器上的实例正在运行且桌面流插件已启用，然后重试。",
    );
    return;
  }
  stillIntervalMs.value = fresh.screenshotIntervalMs;
  capability.value = fresh;
  if (fresh.available !== true) {
    // Preflight failed on the CONTROLLED machine. Name the fix there.
    // The legacy RFB tunnel talks to a separate VNC service and stays
    // reachable from the header button; it is never auto-selected here.
    phase.value = "error";
    reason.value = fresh.capture?.supported === false
      ? fresh.platform === "linux"
        ? tr(
            "The controlled machine has no capturable display session. Sign in on that machine's desktop session under X11 (DISPLAY set), then retry.",
            "被控机器没有可采集的显示会话。请在该机器上登录 X11 桌面会话（DISPLAY 已设置），然后重试。",
          )
        : tr(
            "The controlled machine cannot be captured on this platform. The legacy RFB tunnel (header button) talks to its separate VNC service.",
            "该平台的被控机器无法采集画面。旧版 RFB 直通（页眉按钮）连接的是其独立的 VNC 服务。",
          )
      : fresh.encoder?.present === false
        ? tr(
            "The controlled machine has no ffmpeg encoder to stream its screen. Install ffmpeg on that machine, then retry. The legacy RFB tunnel (header button) uses a separate VNC service.",
            "被控机器缺少用于推流的 ffmpeg 编码器。请在该机器上安装 ffmpeg，然后重试。旧版 RFB 直通（页眉按钮）连接的是独立的 VNC 服务。",
          )
        : tr("Desktop streaming is off on this machine.", "这台机器没有开启桌面流。");
    return;
  }

  let opened: DesktopStreamOpen;
  try {
    opened = await openStream(epoch);
  } catch (error) {
    if (epoch !== instanceEpoch) return;
    fail(error);
    return;
  }
  if (epoch !== instanceEpoch) {
    await props.store.rpc("plugin.desktop_stream.close", { instanceId: props.scope.instanceId, streamId: opened.streamId }).catch(() => {});
    return;
  }
  streamId = opened.streamId;
  profile.value = opened.profile;
  dropped.value = 0;

  // The default picture is the peer-to-peer video track. Anything that stops it
  // (no RTCPeerConnection, refused signaling, ICE failure) falls through to the
  // encoded JPEG ladder below — never to RFB.
  const video = (opened as DesktopStreamOpen & { video?: VideoCapability }).video;
  let videoFailure = "";
  if (video?.available === true) {
    try {
      await negotiateVideo(epoch, opened.streamId);
      if (epoch !== instanceEpoch) return;
      transport.value = "webrtc";
      phase.value = "live";
      if (peer) watchPeer(peer, epoch);
      return;
    } catch (error) {
      closePeer();
      if (epoch !== instanceEpoch) return;
      videoFailure = `webrtc: ${reasonFrom(error)}`;
    }
  }

  const mode = await hostMode();
  // A local workbench has no hub in the path, so the first rung is the direct
  // one; a relay-served workbench only has the relay rung. Stills are last.
  const rungs = desktopTransportRungs({
    ...(mode === "local" ? { direct: pullFrame } : { relay: pullFrame }),
    screenshots: pullStill,
  });

  try {
    const outcome = await runDesktopLadder(rungs, DESKTOP_TRANSPORT_TIMEOUT_MS);
    if (epoch !== instanceEpoch) return;
    transport.value = outcome.transport;
    degradedReason.value = outcome.degraded
      ? [videoFailure, outcome.reason ?? tr("the live transports failed", "实时画面不可用")].filter(Boolean).join("; ")
      : "";
    phase.value = outcome.degraded ? "degraded" : "live";
    startPump();
  } catch (error) {
    fail(error);
  }
}

async function retry(): Promise<void> {
  await start();
}

onMounted(() => { void start(); });

watch(
  () => [props.scope.instanceId, props.active] as const,
  ([, active]) => {
    if (active) void start();
    else {
      instanceEpoch += 1;
      stopPump();
      phase.value = "idle";
      void closeStream();
    }
  },
);

onBeforeUnmount(() => {
  instanceEpoch += 1;
  stopPump();
  void closeStream();
});
</script>

<template>
  <section class="desktop-stream" data-test="desktop-stream">
    <header class="desktop-stream-bar">
      <span class="desktop-stream-title">{{ scope.instanceId }}</span>
      <span
        v-if="transport"
        class="desktop-stream-chip"
        data-test="desktop-stream-transport"
        :data-transport="transport"
        role="status"
      >{{ transportLabel }}</span>
      <span v-if="profileLabel" class="desktop-stream-caps" data-test="desktop-stream-profile">{{ profileLabel }}</span>
      <span v-if="framesSeen" class="desktop-stream-counters" data-test="desktop-stream-counters">
        {{ framesSeen }} {{ tr("frames", "帧") }}<template v-if="dropped"> · {{ dropped }} {{ tr("dropped", "丢帧") }}</template>
      </span>
      <button
        type="button"
        class="desktop-stream-legacy"
        data-test="desktop-stream-legacy"
        @click="emit('legacy')"
      >{{ tr("Legacy RFB tunnel", "旧版 RFB 直通") }}</button>
    </header>

    <p
      v-if="phase === 'degraded'"
      class="desktop-stream-degraded"
      data-test="desktop-stream-degraded"
      role="status"
    >
      <MonitorOff :size="14" aria-hidden="true" />
      <span>{{ tr("Degraded: one still frame per second", "已降级：每秒一张静态截图") }}</span>
      <span v-if="degradedReason" class="desktop-stream-degraded-reason">{{ degradedReason }}</span>
    </p>

    <div class="desktop-stream-surface">
      <video
        ref="videoEl"
        v-show="transport === 'webrtc'"
        class="desktop-stream-frame"
        data-test="desktop-stream-video"
        autoplay
        playsinline
        muted
      ></video>
      <img
        v-if="frameUrl"
        class="desktop-stream-frame"
        data-test="desktop-stream-frame"
        :src="frameUrl"
        :alt="tr('Remote desktop frame', '远程桌面画面')"
      />
      <div v-if="phase === 'opening'" class="desktop-stream-state" data-test="desktop-stream-opening" role="status">
        <LoaderCircle :size="20" class="spinning" aria-hidden="true" />
        <span>{{ tr("Starting the encoded stream…", "正在启动编码画面…") }}</span>
      </div>
      <div v-else-if="phase === 'error'" class="desktop-stream-state" data-test="desktop-stream-error" role="alert">
        <MonitorOff :size="22" aria-hidden="true" />
        <h3>{{ tr("No desktop picture", "没有可用的桌面画面") }}</h3>
        <p class="desktop-stream-reason">{{ reason }}</p>
        <div class="desktop-stream-actions">
          <button type="button" data-test="desktop-stream-retry" @click="void retry()">
            <RotateCw :size="14" aria-hidden="true" />
            {{ tr("Retry", "重试") }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.desktop-stream {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  background: var(--bg);
}
.desktop-stream-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  flex: none;
  min-height: 2.5rem;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.desktop-stream-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg);
  font-weight: 600;
}
.desktop-stream-chip {
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  padding: 0.125rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 650;
}
.desktop-stream-chip[data-transport="screenshots"] {
  background: color-mix(in srgb, var(--warning, var(--accent)) 14%, transparent);
  color: var(--warning, var(--accent));
}
.desktop-stream-caps {
  font-variant-numeric: tabular-nums;
}
.desktop-stream-counters {
  font-variant-numeric: tabular-nums;
  color: var(--fg-muted);
}
.desktop-stream-legacy {
  margin-left: auto;
  min-height: 1.75rem;
  padding: 0 0.5rem;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.desktop-stream-legacy:hover {
  color: var(--fg);
  border-color: color-mix(in srgb, var(--fg) 25%, var(--border));
}
.desktop-stream-degraded {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  flex: none;
  margin: 0;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--warning, var(--accent)) 10%, transparent);
  color: var(--fg);
  font-size: 0.75rem;
}
.desktop-stream-degraded svg {
  color: var(--warning, var(--accent));
}
.desktop-stream-degraded-reason {
  min-width: 0;
  color: var(--fg-muted);
}
.desktop-stream-surface {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bg);
}
.desktop-stream-frame {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #000;
}
.desktop-stream-state {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 1.5rem;
  background: color-mix(in srgb, var(--bg) 92%, transparent);
  color: var(--fg-muted);
  text-align: center;
}
.desktop-stream-state h3 {
  margin: 0;
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 600;
}
.desktop-stream-reason {
  max-width: 32rem;
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.desktop-stream-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  justify-content: center;
}
.desktop-stream-actions button {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  padding: 0 0.75rem;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
  border-radius: 0.5rem;
  background: var(--accent);
  color: var(--on-accent, #fff);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
}
.desktop-stream-actions button:last-child:not(:first-child) {
  background: transparent;
  color: var(--fg-muted);
  border-color: var(--border);
}

@media (max-width: 640px), (pointer: coarse) {
  .desktop-stream-legacy,
  .desktop-stream-actions button {
    min-height: 2.75rem;
  }
}

@keyframes desktop-stream-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: no-preference) {
  .spinning {
    animation: desktop-stream-spin 900ms linear infinite;
  }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
</style>
