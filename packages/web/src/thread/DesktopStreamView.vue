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
import { loadDesktopEntry } from "../lib/desktop-stream-capability";

/**
 * The default desktop picture: the instance encodes its own screen and this view
 * paints the encoded frames. The transport ladder decides how those frames
 * arrive (direct, then relay, then still frames), and the picture loop is capped
 * by the profile the host reported, so the viewer cannot ask for more than the
 * caps allow.
 *
 * The legacy RFB tunnel is not used here; `@legacy` offers it as an explicit
 * fallback for platforms that cannot capture locally.
 */
const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  active?: boolean;
  locale?: ThreadLocale | string;
  /** Resolves once the remote-control lease is held on the parent. */
  leaseReady?: () => Promise<boolean>;
}>(), { active: true });

const phase = ref<"idle" | "opening" | "live" | "degraded" | "error">("idle");
const transport = ref<DesktopTransport | null>(null);
const profile = ref<DesktopStreamProfile | null>(null);
const capability = ref<DesktopStreamStatus | null>(null);
const frameUrl = ref("");
const reason = ref("");
const degradedReason = ref("");
const framesSeen = ref(0);
const dropped = ref(0);
const legacyAvailable = ref(false);
/** Still-frame cadence reported by the host (`screenshotIntervalMs`). */
const stillIntervalMs = ref(1_000);

const emit = defineEmits<{ legacy: [] }>();

let pumpTimer: ReturnType<typeof setInterval> | null = null;
let streamId: string | null = null;
let instanceEpoch = 0;
let pumpFailures = 0;
let inFlight = false;

const tr = (en: string, zh: string): string => resolveThreadLocale(props.locale) === "zh" ? zh : en;

const transportLabel = computed(() => {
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

function paint(frame: { contentType: string; dataBase64: string; reused?: boolean }): void {
  if (frame.reused && frameUrl.value) return;
  frameUrl.value = desktopFrameDataUrl(frame);
  framesSeen.value += 1;
}

async function closeStream(): Promise<void> {
  const id = streamId;
  streamId = null;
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
    // Status unreachable: ask the shared entry probe, which classifies the error.
    const decision = await loadDesktopEntry((name, input) => props.store.rpc(name, input), props.scope.instanceId);
    if (epoch !== instanceEpoch) return;
    legacyAvailable.value = decision.mode === "legacy";
    phase.value = "error";
    reason.value = decision.reason ?? tr("The desktop stream is unreachable right now.", "暂时联系不上桌面流服务。");
    return;
  }
  stillIntervalMs.value = fresh.screenshotIntervalMs;
  capability.value = fresh;
  if (fresh.available !== true) {
    legacyAvailable.value = true;
    phase.value = "error";
    reason.value = fresh.capture?.supported === false
      ? fresh.capture.reason ?? tr("This machine cannot capture its screen; the legacy RFB tunnel is still available.", "这台机器无法采集屏幕；旧版 RFB 直通仍可用。")
      : fresh.encoder?.present === false
        ? fresh.encoder.error ?? tr("This machine has no encoder; the legacy RFB tunnel is still available.", "这台机器没有编码器；旧版 RFB 直通仍可用。")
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
    degradedReason.value = outcome.degraded ? (outcome.reason ?? tr("the live transports failed", "实时画面不可用")) : "";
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
          <button
            v-if="legacyAvailable"
            type="button"
            data-test="desktop-stream-legacy-fallback"
            @click="emit('legacy')"
          >{{ tr("Use the legacy RFB tunnel", "改用旧版 RFB 直通") }}</button>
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
