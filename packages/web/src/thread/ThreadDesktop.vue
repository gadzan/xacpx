<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, ClipboardCopy, Expand, Gauge, LoaderCircle, Maximize, Minimize, Monitor, RotateCw, Unplug } from "lucide-vue-next";
import { connectDesktopRfb, type DesktopRfbConnection, type DesktopSecurity } from "../lib/desktop-client";
import PluginSlot from "./PluginSlot.vue";
import DesktopStreamView from "./DesktopStreamView.vue";
import type { ThreadEngine, ThreadScope } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  active?: boolean;
  locale?: ThreadLocale | string;
}>(), { active: true });

const host = ref<HTMLDivElement | null>(null);
/** The encoded stream is the default picture; RFB is an explicit fallback only. */
const mode = ref<"stream" | "rfb">("stream");
const status = ref<"idle" | "opening" | "auth" | "connecting" | "open" | "closed" | "error">("idle");
const error = ref("");
const password = ref("");
const username = ref("");
const security = ref<"none" | "password" | "token">("none");
const fit = ref(true);
const smooth = ref((() => {
  try { return localStorage.getItem("xacpx.desktopSmooth") === "1"; } catch { return false; }
})());
const reconnecting = ref(false);
const fullscreenActive = ref(false);
let reconnectCooldownUntil = 0;
let connection: DesktopRfbConnection | null = null;
let streamId: string | null = null;
let streamInstanceId: string | null = null;
let attempt = 0;
let mounted = false;
let lastHost: HTMLElement | null = null;
let unsubscribeReconnect: (() => void) | null = null;
const { t: i18nT } = useI18n();

const macosAuth = computed(() => security.value === "token");
const slotKey = computed(() => JSON.stringify({
  status: status.value,
  fit: fit.value,
  smooth: smooth.value,
  security: security.value,
}));
const overrideContext = computed(() => ({
  scope: props.scope,
  status: status.value,
  error: error.value,
  security: security.value,
  fit: fit.value,
  smooth: smooth.value,
  actions: {
    open,
    close,
    submitCredentials,
    toggleSmooth,
    toggleFit,
    fullscreen,
  },
}));
const overrideContextKey = computed(() => JSON.stringify({
  scope: props.scope,
  status: status.value,
  error: error.value,
  security: security.value,
  fit: fit.value,
  smooth: smooth.value,
}));

const label = computed(() => {
  if (reconnecting.value) return tr("Reconnecting…", "正在重新连接…");
  const locale = resolveThreadLocale(props.locale);
  switch (status.value) {
    case "opening": return threadText("opening", locale);
    case "auth": return macosAuth.value ? i18nT("desktop.statusMacos") : threadText("passwordRequired", locale);
    case "connecting": return threadText("connecting", locale);
    case "open": return threadText("connected", locale);
    case "closed": return threadText("closed", locale);
    case "error": return tr("Error", "出错");
    default: return threadText("desktop", locale);
  }
});
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));

function tr(en: string, zh: string): string {
  return resolveThreadLocale(props.locale) === "zh" ? zh : en;
}

const displayStatus = computed(() => reconnecting.value ? "connecting" : status.value);

interface RemoteCapabilities {
  transports?: string[];
  preferredTransport?: "auto" | "webrtc" | "rfb";
  rfbAvailable?: boolean;
  webrtcSignalingReady?: boolean;
  displays?: Array<{ id: string; label?: string; name?: string }>;
  policy?: {
    clipboardSyncEnabled?: boolean;
    allowTakeover?: boolean;
    preferredTransport?: "auto" | "webrtc" | "rfb";
  };
}

interface RemoteLease {
  leaseId?: string;
  id?: string;
}

const remoteCapabilities = ref<RemoteCapabilities | null>(null);
const remoteLease = ref<RemoteLease | null>(null);
/**
 * Instance the held lease belongs to, captured at acquire time. The
 * reuse fast-path in open() and every heartbeat/release must use
 * this binding, never the (possibly just switched) current scope:
 * reusing instance A's lease after the scope moved to B would
 * heartbeat/release against the wrong machine.
 */
let remoteLeaseInstanceId = "";
/** Resolves when the lease acquire in flight lands (or has already landed). */
let leaseReadyPromise: Promise<boolean> | null = null;
let leaseReadyResolve: ((ready: boolean) => void) | null = null;
let leaseReadyValue: boolean | null = null;
let leaseEpoch = 0;

function armLeaseWait(): void {
  leaseEpoch += 1;
  // A child that asked before open() ran is already waiting on this deferred;
  // reuse it instead of replacing the promise underneath it.
  if (leaseReadyPromise && leaseReadyResolve) return;
  leaseReadyValue = null;
  leaseReadyPromise = new Promise<boolean>((resolve) => { leaseReadyResolve = resolve; });
}

function settleLeaseWait(ready: boolean): void {
  leaseReadyValue = ready;
  leaseReadyResolve?.(ready);
  leaseReadyResolve = null;
}

/** Lease readiness for the encoded stream: true once our own acquire landed. */
async function ensureStreamLease(): Promise<boolean> {
  if (remoteLease.value?.leaseId || remoteLease.value?.id) return true;
  if (leaseReadyValue === false) return false;
  // Nobody armed a wait yet (the stream view mounted before open() ran): arm
  // one now so open()'s acquire settles this same promise when it lands.
  if (!leaseReadyPromise) armLeaseWait();
  if (leaseReadyValue !== null) return leaseReadyValue && Boolean(remoteLease.value?.leaseId || remoteLease.value?.id);
  const ready = await leaseReadyPromise!;
  return ready && Boolean(remoteLease.value?.leaseId || remoteLease.value?.id);
}

const remoteConflict = ref(false);
const remoteBusy = ref(false);
const remoteNotice = ref("");
const remoteTakeoverArmed = ref(false);
const selectedDisplayId = ref("");
let remoteHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
let remoteTakeoverTimer: ReturnType<typeof setTimeout> | null = null;
let remoteEpoch = 0;

const remoteTransport = computed(() => {
  if (!remoteLease.value) return null;
  const preferred = remoteCapabilities.value?.policy?.preferredTransport ?? remoteCapabilities.value?.preferredTransport;
  if (preferred === "rfb") return "rfb";
  if (preferred === "webrtc") return "webrtc";
  return remoteCapabilities.value?.rfbAvailable ? "rfb" : "webrtc";
});
const remoteDisplays = computed(() => remoteCapabilities.value?.displays ?? []);
const showRemoteDisplayPicker = computed(() => Boolean(remoteLease.value) && remoteDisplays.value.length > 1);
const showRemoteClipboard = computed(() => Boolean(remoteLease.value) && remoteCapabilities.value?.policy?.clipboardSyncEnabled === true);
const showRemoteTakeover = computed(() => remoteConflict.value && remoteCapabilities.value?.policy?.allowTakeover === true);

function remoteLeaseId(): string {
  return remoteLease.value?.leaseId || remoteLease.value?.id || "";
}

/**
 * Panel-granular holder identity for audit: the kernel keeps one lease per
 * instance and does not release it by holderId, so this distinguishes who
 * holds the lease (and prepares finer-grained leasing) rather than letting
 * a second panel in the same tab acquire it concurrently.
 */
const remoteHolderId = ((): string => {
  const piece = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 48) || "thread";
  let tabId = "";
  try {
    tabId = sessionStorage.getItem("xacpx.remoteTabId") || "";
    if (!tabId) {
      tabId = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem("xacpx.remoteTabId", tabId);
    }
  } catch { /* ignore */ }
  if (!tabId) tabId = `${Date.now()}`;
  return `web-${piece(tabId)}-${piece(props.scope.instanceId)}-${piece(props.scope.threadId)}`;
})();

function isLeaseOccupied(error: unknown): boolean {
  const text = error instanceof Error ? `${error.message} ${(error as { code?: string }).code ?? ""}` : String(error);
  return text.includes("lease-occupied");
}

function stopRemoteHeartbeat(): void {
  if (remoteHeartbeatTimer) clearInterval(remoteHeartbeatTimer);
  remoteHeartbeatTimer = null;
}

async function releaseRemoteLease(): Promise<void> {
  stopRemoteHeartbeat();
  const lease = remoteLease.value;
  remoteLease.value = null;
  remoteConflict.value = false;
  const leaseId = lease?.leaseId || lease?.id;
  const boundInstanceId = remoteLeaseInstanceId;
  remoteLeaseInstanceId = "";
  if (!leaseId || !boundInstanceId) return;
  await props.store.rpc("plugin.remote_ctrl.lease.release", {
    instanceId: boundInstanceId,
    leaseId,
  }).catch(() => {});
}

function startRemoteHeartbeat(epoch: number): void {
  stopRemoteHeartbeat();
  const boundInstanceId = remoteLeaseInstanceId;
  remoteHeartbeatTimer = setInterval(() => {
    if (epoch !== remoteEpoch || !remoteLeaseId() || !boundInstanceId) return;
    void props.store.rpc<{ active?: boolean; stopReason?: string }>("plugin.remote_ctrl.lease.heartbeat", {
      instanceId: boundInstanceId,
      leaseId: remoteLeaseId(),
    }).then((result) => {
      if (epoch !== remoteEpoch) return;
      if (result?.active === false) {
        stopRemoteHeartbeat();
        remoteLease.value = null;
        remoteLeaseInstanceId = "";
        if (result.stopReason === "takeover") remoteConflict.value = true;
      }
    }).catch(() => {});
  }, 4000);
}

async function acquireRemoteLease(epoch: number, takeover = false): Promise<boolean> {
  const result = await props.store.rpc<{ lease?: RemoteLease; leaseId?: string; id?: string; conflict?: boolean; inUse?: boolean }>(
    "plugin.remote_ctrl.lease.acquire",
    {
      instanceId: props.scope.instanceId,
      holderId: remoteHolderId,
      holderName: "Web workbench",
      displayId: selectedDisplayId.value || undefined,
      takeover,
    },
  );
  if (epoch !== remoteEpoch) return false;
  if (result?.conflict || result?.inUse) {
    remoteConflict.value = true;
    settleLeaseWait(false);
    return false;
  }
  const lease = result?.lease ?? result;
  if (!lease || !(lease.leaseId || lease.id)) {
    settleLeaseWait(false);
    return false;
  }
  remoteLease.value = lease;
  remoteLeaseInstanceId = props.scope.instanceId;
  remoteConflict.value = false;
  startRemoteHeartbeat(epoch);
  settleLeaseWait(true);
  return true;
}

async function probeRemoteControl(epoch: number): Promise<boolean> {
  try {
    const result = await props.store.rpc<{ capabilities?: RemoteCapabilities } & RemoteCapabilities>(
      "plugin.remote_ctrl.capabilities",
      { instanceId: props.scope.instanceId },
    );
    if (epoch !== remoteEpoch) return false;
    const capabilities = result?.capabilities ?? result;
    if (!capabilities || typeof capabilities !== "object") {
      settleLeaseWait(false);
      return false;
    }
    const hasTransport = Boolean(capabilities.rfbAvailable || capabilities.webrtcSignalingReady || (Array.isArray(capabilities.transports) && capabilities.transports.length > 0));
    if (!hasTransport) {
      // No lease will be acquired on this path; a stream view waiting on
      // ensureStreamLease() must be released with `false`, not left pending.
      settleLeaseWait(false);
      return false;
    }
    remoteCapabilities.value = capabilities;
    if (!selectedDisplayId.value && Array.isArray(capabilities.displays) && capabilities.displays[0]) selectedDisplayId.value = capabilities.displays[0].id;
    return await acquireRemoteLease(epoch);
  } catch (cause) {
    if (epoch === remoteEpoch) {
      settleLeaseWait(false);
      if (isLeaseOccupied(cause)) {
        // Keep the probed capabilities/policy so the takeover affordance can show.
        remoteConflict.value = true;
        remoteLease.value = null;
      } else {
        remoteCapabilities.value = null;
        remoteLease.value = null;
      }
    }
    return false;
  }
}

function disarmTakeover(): void {
  remoteTakeoverArmed.value = false;
  if (remoteTakeoverTimer) clearTimeout(remoteTakeoverTimer);
  remoteTakeoverTimer = null;
}

function armTakeover(): void {
  remoteTakeoverArmed.value = true;
  if (remoteTakeoverTimer) clearTimeout(remoteTakeoverTimer);
  remoteTakeoverTimer = setTimeout(() => {
    remoteTakeoverArmed.value = false;
    remoteTakeoverTimer = null;
    if (remoteNotice.value === i18nT("remoteDesktop.takeoverConfirm")) remoteNotice.value = "";
  }, 6000);
}

async function takeoverRemote(): Promise<void> {
  if (remoteBusy.value) return;
  if (!remoteTakeoverArmed.value) {
    armTakeover();
    remoteNotice.value = i18nT("remoteDesktop.takeoverConfirm");
    return;
  }
  disarmTakeover();
  const epoch = ++remoteEpoch;
  remoteBusy.value = true;
  try {
    await acquireRemoteLease(epoch, true);
  } catch {
    if (epoch === remoteEpoch) remoteConflict.value = true;
  } finally {
    if (epoch === remoteEpoch) remoteBusy.value = false;
  }
}

async function selectRemoteDisplay(displayId: string): Promise<void> {
  selectedDisplayId.value = displayId;
  if (!remoteLease.value || remoteBusy.value) return;
  remoteBusy.value = true;
  try {
    await props.store.rpc("plugin.remote_ctrl.display.select", {
      instanceId: props.scope.instanceId,
      leaseId: remoteLeaseId(),
      displayId,
    });
  } catch {
    // Display switching is an enhancement; the current RFB surface stays usable.
  } finally {
    remoteBusy.value = false;
  }
}

async function syncRemoteClipboard(): Promise<void> {
  if (remoteBusy.value || !remoteLease.value) return;
  remoteBusy.value = true;
  remoteNotice.value = "";
  try {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      text = "";
    }
    await props.store.rpc("plugin.remote_ctrl.clipboard.sync", {
      instanceId: props.scope.instanceId,
      leaseId: remoteLeaseId(),
      action: "push",
      text,
    });
    remoteNotice.value = i18nT("remoteDesktop.clipboardSynced");
  } catch {
    remoteNotice.value = "";
  } finally {
    remoteBusy.value = false;
  }
}

const showUnavailable = computed(() => !reconnecting.value && (status.value === "idle"
  || status.value === "closed"
  || status.value === "error"));
const stateTitle = computed(() => {
  if (status.value === "error") return tr("Could not open the remote desktop", "无法打开远程桌面");
  if (status.value === "closed") return tr("Remote desktop disconnected", "远程桌面已断开");
  return tr("Remote desktop not connected", "远程桌面未连接");
});
const stateDetail = computed(() => status.value === "error" ? error.value.trim() : "");
const stateHint = computed(() => {
  if (status.value === "error") {
    return tr(
      "Check that the instance is online and desktop sharing is enabled, then retry.",
      "请确认实例在线且已启用桌面共享，然后重试。",
    );
  }
  if (status.value === "closed") {
    return tr("The connection ended. Reconnect to continue.", "连接已结束，重新连接即可继续。");
  }
  return tr("Open a remote desktop for this instance.", "为此实例打开远程桌面。");
});
const canReconnect = computed(() => props.active
  && !reconnecting.value
  && status.value !== "opening"
  && status.value !== "connecting"
  && status.value !== "open");

/** The RFB connector speaks the daemon's two inner security modes. */
function securityFor(value: "none" | "password" | "token"): DesktopSecurity {
  return value === "password" ? "vnc-auth" : "ard";
}

function absoluteWebSocketPath(path: string): string {
  if (/^wss?:\/\//.test(path)) return path;
  if (typeof location === "undefined") return path;
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${path.startsWith("/") ? path : `/${path}`}`;
}

async function open(): Promise<void> {
  if (!props.active) return;
  const myAttempt = ++attempt;
  const remote = ++remoteEpoch;
  armLeaseWait();
  // Reuse our own still-valid lease across mode switches on the SAME
  // instance: the kernel store holds ONE lease per instance, so
  // dropping it here and re-acquiring (stream -> RFB via
  // useLegacyRfb -> open()) throws lease-occupied against ourselves,
  // fakes a foreign conflict, and loses the heartbeat. Reuse is
  // bound to the instance the lease was acquired on: a scope switch
  // to another instance releases on the OLD address first, then
  // probes/acquires the new instance normally — never reusing,
  // heartbeating, or releasing a foreign lease against current scope.
  const sameInstanceLease = remoteLease.value && remoteLeaseId()
    && remoteLeaseInstanceId === props.scope.instanceId;
  if (sameInstanceLease) {
    remoteConflict.value = false;
    if (remoteHeartbeatTimer) startRemoteHeartbeat(remote);
    settleLeaseWait(true);
  } else {
    if (remoteLease.value && remoteLeaseId()) await releaseRemoteLease();
    if (myAttempt !== attempt) return;
    remoteCapabilities.value = null;
    remoteLease.value = null;
    remoteConflict.value = false;
    stopRemoteHeartbeat();
    void probeRemoteControl(remote);
  }
  remoteNotice.value = "";
  disarmTakeover();
  // The lease and the policy probe are mode-independent; only the picture path
  // below belongs to the legacy RFB tunnel, which is no longer the default.
  if (mode.value !== "rfb") return;
  if (!host.value) return;
  const instanceId = props.scope.instanceId;
  const ended = stopConnection();
  if (ended) await closeStream(ended);
  if (myAttempt !== attempt || !props.active || !host.value || instanceId !== props.scope.instanceId) return;
  status.value = "opening";
  error.value = "";
  password.value = "";
  username.value = "";
  try {
    const opened = await props.store.client.rpc["desktop.open"]({ instanceId });
    if (myAttempt !== attempt || !props.active || !host.value || instanceId !== props.scope.instanceId) {
      await closeStream({ instanceId, streamId: opened.streamId });
      return;
    }
    streamId = opened.streamId;
    streamInstanceId = instanceId;
    security.value = opened.security;
    status.value = "connecting";
    connection = connectDesktopRfb({
      url: absoluteWebSocketPath(opened.wsPath),
      security: securityFor(opened.security),
      target: host.value,
      fit: fit.value,
      smooth: smooth.value,
      hooks: {
        onConnect: () => {
          if (myAttempt !== attempt) return;
          status.value = "open";
        },
        onDisconnect: (detail) => {
          if (myAttempt !== attempt) return;
          if (status.value === "error") return;
          if (status.value === "auth") {
            status.value = "error";
            error.value = error.value || detail.reason || t("desktopDisconnected");
            return;
          }
          if (!detail.clean) {
            status.value = "error";
            error.value = detail.reason || t("desktopDisconnected");
            return;
          }
          if (status.value === "open" || status.value === "connecting") status.value = "closed";
        },
        onCredentialsRequired: () => {
          if (myAttempt !== attempt) return;
          status.value = "auth";
        },
        onSecurityFailure: (failure) => {
          if (myAttempt !== attempt) return;
          if (failure.credentialsSubmitted) {
            status.value = "auth";
            error.value = t("passwordRejected");
          } else {
            status.value = "error";
            error.value = failure.reason || t("securityUnsupported");
          }
        },
      },
    });
  } catch (cause) {
    if (myAttempt !== attempt) return;
    status.value = "error";
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

function stopConnection(): { instanceId: string; streamId: string } | null {
  connection?.dispose();
  connection = null;
  const id = streamId;
  const instanceId = streamInstanceId;
  streamId = null;
  streamInstanceId = null;
  return id && instanceId ? { instanceId, streamId: id } : null;
}

async function closeStream(target: { instanceId: string; streamId: string }): Promise<void> {
  await props.store.client.rpc["desktop.close"]({
    instanceId: target.instanceId,
    streamId: target.streamId,
  }).catch(() => {});
}

async function close(): Promise<void> {
  attempt++;
  remoteEpoch += 1;
  disarmTakeover();
  void releaseRemoteLease();
  const ended = stopConnection();
  status.value = "closed";
  if (!ended) return;
  await closeStream(ended);
}

async function reconnect(): Promise<void> {
  if (!canReconnect.value || Date.now() < reconnectCooldownUntil) return;
  reconnectCooldownUntil = Date.now() + 250;
  reconnecting.value = true;
  try {
    await open();
  } finally {
    reconnecting.value = false;
  }
}

async function useLegacyRfb(): Promise<void> {
  if (mode.value === "rfb") return;
  // Single open trigger: flipping mode mounts the RFB host element,
  // and the host watch (below) is the one place that calls open().
  // Opening here as well fired desktop.open twice per click (and,
  // after an eviction, acquired twice against ourselves).
  mode.value = "rfb";
}

async function useEncodedStream(): Promise<void> {
  if (mode.value === "stream") return;
  mode.value = "stream";
  // Switching pictures must not release our lease: close() would
  // free it and the stream view's next acquire could collide with
  // the just-released slot or a foreign holder. Just end the RFB
  // connection. A still-held lease needs nothing more (the stream
  // view's lease wait is already settled); only when we hold none
  // (e.g. after an eviction) does this single open() re-probe and
  // re-acquire — exactly once, with no second trigger racing it.
  attempt++;
  const ended = stopConnection();
  status.value = "idle";
  if (ended) await closeStream(ended);
  if (!remoteLeaseId()) void open();
}

function submitCredentials(passwordValue: string, usernameValue?: string): void {
  if (status.value !== "auth" || !connection || !passwordValue || (macosAuth.value && !usernameValue?.trim())) return;
  if (macosAuth.value) connection.sendCredentials(passwordValue, usernameValue!.trim());
  else connection.sendCredentials(passwordValue);
  password.value = "";
  username.value = "";
  status.value = "connecting";
}

function submitPassword(): void {
  submitCredentials(password.value, macosAuth.value ? username.value : undefined);
}

function toggleSmooth(): void {
  smooth.value = !smooth.value;
  connection?.setSmoothFirst(smooth.value);
  try { localStorage.setItem("xacpx.desktopSmooth", smooth.value ? "1" : "0"); } catch { /* ignore */ }
}

function toggleFit(): void {
  fit.value = !fit.value;
  connection?.setScaleViewport(fit.value);
}

async function fullscreen(): Promise<void> {
  const element = host.value?.closest("[data-test='thread-desktop']") as HTMLElement | null;
  if (!element) return;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await element.requestFullscreen();
  } catch {
    // Denied or unsupported; the panel stays inline.
  }
}

function syncFullscreenState(): void {
  const element = host.value?.closest("[data-test='thread-desktop']") ?? null;
  fullscreenActive.value = Boolean(element && document.fullscreenElement === element);
}

watch(
  () => [props.scope.instanceId, props.active] as const,
  ([, active]) => {
    if (active) void open();
    else void close();
  },
);

// A whole-surface plugin override unmounts the native child subtree but keeps
// this component alive. Disconnect the RFB stream when the native surface goes
// away, and reconnect when the plugin is disabled or unloaded.
watch(host, (element) => {
  if (!mounted || element === lastHost) return;
  lastHost = element;
  if (element) void open();
  else if (mode.value === "rfb") void close();
});

onMounted(() => {
  mounted = true;
  lastHost = host.value;
  document.addEventListener("fullscreenchange", syncFullscreenState);
  syncFullscreenState();
  unsubscribeReconnect = props.store.client.onReconnect(() => { void open(); });
  if (props.active) void open();
});

onBeforeUnmount(() => {
  mounted = false;
  remoteEpoch += 1;
  disarmTakeover();
  void releaseRemoteLease();
  document.removeEventListener("fullscreenchange", syncFullscreenState);
  unsubscribeReconnect?.();
  unsubscribeReconnect = null;
  if (fullscreenActive.value && document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
  }
  void close();
});
</script>

<template>
  <PluginSlot name="desktop.view" replace :context="overrideContext" :context-key="overrideContextKey">
  <DesktopStreamView
    v-if="mode === 'stream'"
    :store="store"
    :scope="scope"
    :active="active"
    :locale="locale"
    :lease-ready="ensureStreamLease"
    @legacy="useLegacyRfb"
  />
  <section v-else class="thread-desktop" data-test="thread-desktop">
    <header class="thread-desktop-bar">
      <div class="thread-desktop-identity">
        <Monitor :size="14" class="thread-desktop-icon" aria-hidden="true" />
        <span class="thread-desktop-title" :title="scope.instanceId">{{ scope.instanceId }}</span>
        <span
          v-if="displayStatus !== 'open'"
          class="thread-desktop-status"
          data-test="thread-desktop-status"
          :data-status="displayStatus"
          role="status"
          aria-live="polite"
        >
          <span class="thread-desktop-status-dot" aria-hidden="true" />
          <span class="thread-desktop-status-label">{{ label }}</span>
        </span>
      </div>
      <div class="thread-desktop-actions">
        <span v-if="remoteLease && remoteTransport" class="thread-desktop-transport" data-test="thread-desktop-transport">
          {{ remoteTransport === "webrtc" ? i18nT("remoteDesktop.transportWebrtc") : i18nT("remoteDesktop.transportRfb") }}
        </span>
        <label v-if="showRemoteDisplayPicker" class="thread-desktop-display">
          <span>{{ i18nT("remoteDesktop.display") }}</span>
          <select :value="selectedDisplayId" data-test="thread-desktop-display-select" :disabled="remoteBusy" @change="selectRemoteDisplay(($event.target as HTMLSelectElement).value)">
            <option v-for="display in remoteDisplays" :key="display.id" :value="display.id">{{ display.label || display.name || display.id }}</option>
          </select>
        </label>
        <button
          v-if="showRemoteClipboard"
          type="button"
          data-test="thread-desktop-clipboard-sync"
          :aria-label="i18nT('remoteDesktop.syncClipboard')"
          :title="i18nT('remoteDesktop.syncClipboard')"
          :disabled="remoteBusy"
          @click="syncRemoteClipboard"
        >
          <ClipboardCopy :size="14" />
        </button>
        <span v-if="remoteConflict" class="thread-desktop-remote-conflict" data-test="thread-desktop-in-use" role="status">{{ i18nT("remoteDesktop.inUseElsewhere") }}</span>
        <button
          v-if="showRemoteTakeover"
          type="button"
          class="thread-desktop-takeover"
          data-test="thread-desktop-takeover"
          :aria-pressed="remoteTakeoverArmed"
          :disabled="remoteBusy"
          @click="takeoverRemote"
        >
          <LoaderCircle v-if="remoteBusy" :size="13" class="spinning" aria-hidden="true" />
          {{ remoteTakeoverArmed ? i18nT("remoteDesktop.takeoverConfirmAction") : i18nT("remoteDesktop.takeover") }}
        </button>
        <span v-if="remoteNotice" class="thread-desktop-remote-notice" role="status">{{ remoteNotice }}</span>
        <PluginSlot
          name="desktop.toolbar"
          :context-key="slotKey"
          :context="{ scope, status, fit, smooth, security }"
        />
        <button
          type="button"
          data-test="thread-desktop-use-stream"
          :title="tr('Use the encoded stream', '改用编码画面')"
          :aria-label="tr('Use the encoded stream', '改用编码画面')"
          @click="void useEncodedStream()"
        >
          <Monitor :size="14" />
        </button>
        <button
          type="button"
          data-test="thread-desktop-reconnect"
          :title="tr('Reconnect', '重新连接')"
          :aria-label="tr('Reconnect', '重新连接')"
          :disabled="!canReconnect"
          @click="void reconnect()"
        >
          <RotateCw :size="14" :class="{ spin: reconnecting }" />
        </button>
        <button
          type="button"
          data-test="thread-desktop-fit"
          :aria-pressed="fit"
          :aria-label="i18nT(fit ? 'desktop.fit' : 'desktop.actual')"
          :title="i18nT(fit ? 'desktop.fit' : 'desktop.actual')"
          :class="{ active: fit }"
          @click="toggleFit"
        >
          <Minimize v-if="fit" :size="14" />
          <Maximize v-else :size="14" />
        </button>
        <button
          type="button"
          data-test="thread-desktop-smooth"
          :aria-pressed="smooth"
          :aria-label="i18nT(smooth ? 'desktop.smoothOn' : 'desktop.smoothOff')"
          :title="i18nT('desktop.smoothHint')"
          :class="{ active: smooth }"
          @click="toggleSmooth"
        >
          <Gauge :size="14" />
        </button>
        <button
          type="button"
          data-test="thread-desktop-fullscreen"
          :aria-pressed="fullscreenActive"
          :aria-label="fullscreenActive ? tr('Exit fullscreen', '退出全屏') : tr('Fullscreen', '全屏')"
          :title="fullscreenActive ? tr('Exit fullscreen', '退出全屏') : tr('Fullscreen', '全屏')"
          @click="void fullscreen()"
        >
          <Minimize v-if="fullscreenActive" :size="14" />
          <Expand v-else :size="14" />
        </button>
      </div>
    </header>
    <form v-if="status === 'auth'" class="thread-desktop-auth" data-test="thread-desktop-auth" @submit.prevent="submitPassword">
      <template v-if="macosAuth">
        <label for="thread-desktop-username">{{ i18nT('desktop.macosAccountName') }}</label>
        <input
          id="thread-desktop-username"
          v-model="username"
          type="text"
          autocomplete="username"
          data-test="thread-desktop-username"
        />
      </template>
      <label for="thread-desktop-password">{{ macosAuth ? i18nT('desktop.macosPassword') : t('vncPassword') }}</label>
      <input
        id="thread-desktop-password"
        v-model="password"
        type="password"
        autocomplete="off"
        data-test="thread-desktop-password"
      />
      <button type="submit" :disabled="!password || (macosAuth && !username.trim())">{{ t('connect') }}</button>
      <p v-if="error" class="thread-desktop-auth-error" data-test="thread-desktop-auth-error" role="alert">
        <AlertTriangle :size="14" aria-hidden="true" />
        <span>{{ error }}</span>
      </p>
    </form>
    <div class="thread-desktop-surface">
      <div v-show="status !== 'auth'" ref="host" class="thread-desktop-host" data-test="thread-desktop-host" />
      <div v-if="showUnavailable" class="thread-desktop-state" data-test="thread-desktop-unavailable" role="alert">
        <Unplug v-if="status !== 'error'" :size="24" aria-hidden="true" />
        <AlertTriangle v-else :size="24" aria-hidden="true" />
        <h3>{{ stateTitle }}</h3>
        <p v-if="stateDetail" class="thread-desktop-state-detail">{{ stateDetail }}</p>
        <p class="thread-desktop-state-hint">{{ stateHint }}</p>
        <button
          type="button"
          class="thread-desktop-state-action"
          data-test="thread-desktop-retry"
          :disabled="!canReconnect"
          @click="void reconnect()"
        >
          <RotateCw :size="14" :class="{ spin: reconnecting }" />
          {{ reconnecting ? tr('Reconnecting…', '正在重新连接…') : tr('Retry', '重试') }}
        </button>
      </div>
    </div>
  </section>
  </PluginSlot>
</template>

<style scoped>
.thread-desktop {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg);
}
.thread-desktop-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  min-height: 2.5rem;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-desktop-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem;
  row-gap: 0.25rem;
  flex: 1 1 12rem;
  min-width: 0;
}
.thread-desktop-icon {
  flex: 0 0 auto;
}
.thread-desktop-title {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-desktop-transport {
  flex: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  color: var(--accent);
  padding: 0.125rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 650;
}
.thread-desktop-display {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-desktop-display select {
  max-width: 9rem;
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.25rem 0.375rem;
  font: inherit;
  font-size: 0.75rem;
}
.thread-desktop-takeover {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  border: 0;
  border-radius: 999px;
  background: var(--danger, #c81e1e);
  color: #fff;
  padding: 0 0.75rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 650;
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-desktop-takeover[aria-pressed="true"] {
  outline: 2px solid color-mix(in srgb, var(--danger, #c81e1e) 55%, transparent);
  outline-offset: 1px;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger, #c81e1e) 18%, transparent);
}
.thread-desktop-takeover:hover:not(:disabled) { background: var(--c-accent-hover, var(--danger, #c81e1e)); }
.thread-desktop-takeover:active:not(:disabled) { transform: scale(0.97); }
.thread-desktop-takeover:disabled { opacity: 0.55; cursor: default; }
.thread-desktop-remote-conflict { color: var(--fg-muted); font-size: 0.75rem; }
.thread-desktop-remote-notice { color: var(--accent); font-size: 0.75rem; }
.thread-desktop-status {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  flex: 0 1 auto;
  min-width: 0;
  max-width: min(60vw, 18rem);
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 72%, transparent);
  color: var(--fg-muted);
  font-size: 0.6875rem;
  line-height: 1.25;
}
.thread-desktop-status-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-desktop-status-dot {
  flex: 0 0 auto;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--fg-muted);
}
.thread-desktop-status[data-status="opening"],
.thread-desktop-status[data-status="connecting"],
.thread-desktop-status[data-status="auth"] {
  color: var(--accent);
}
.thread-desktop-status[data-status="opening"] .thread-desktop-status-dot,
.thread-desktop-status[data-status="connecting"] .thread-desktop-status-dot,
.thread-desktop-status[data-status="auth"] .thread-desktop-status-dot {
  background: var(--accent);
}
.thread-desktop-status[data-status="error"] {
  color: var(--danger);
}
.thread-desktop-status[data-status="error"] .thread-desktop-status-dot {
  background: var(--danger);
}
.thread-desktop-status[data-status="closed"] .thread-desktop-status-dot {
  background: var(--danger);
}
.thread-desktop-status[data-status="idle"] .thread-desktop-status-dot {
  background: var(--fg-muted);
}
.thread-desktop-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.125rem;
  margin-left: auto;
  min-width: 0;
}
.thread-desktop-actions button {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
}
.thread-desktop-actions button:hover {
  background: var(--surface);
  color: var(--fg);
}
.thread-desktop-actions button.active {
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  color: var(--accent);
}
.thread-desktop-actions button:disabled {
  opacity: 0.42;
  cursor: default;
}
.thread-desktop-surface {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
}
.thread-desktop-state {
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
.thread-desktop-state h3 {
  margin: 0;
  color: var(--fg);
  font-size: 0.9375rem;
  font-weight: 600;
}
.thread-desktop-state-detail,
.thread-desktop-state-hint {
  max-width: 32rem;
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.thread-desktop-state-detail {
  color: var(--fg);
}
.thread-desktop-state-hint {
  color: var(--fg-muted);
}
.thread-desktop-state-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  min-height: 2rem;
  margin-top: 0.25rem;
  padding: 0 0.75rem;
  border: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
  border-radius: 0.5rem;
  background: var(--accent);
  color: var(--on-accent, #fff);
  font: inherit;
  font-size: 0.75rem;
  cursor: pointer;
  transition: background-color 120ms ease, opacity 120ms ease;
}
.thread-desktop-state-action:hover {
  background: color-mix(in srgb, var(--accent) 88%, #000);
}
.thread-desktop-state-action:disabled {
  opacity: 0.6;
  cursor: default;
}
.thread-desktop-auth {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 0.75rem;
  color: var(--fg);
  font-size: 0.8125rem;
}
.thread-desktop-auth label {
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-desktop-auth input {
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0.25rem 0.5rem;
  font: inherit;
}
.thread-desktop-auth button {
  border: 0;
  border-radius: 0.375rem;
  background: var(--accent);
  color: white;
  padding: 0.25rem 0.5rem;
  font: inherit;
  cursor: pointer;
}
.thread-desktop-auth-error {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex: 1 1 100%;
  min-width: 0;
  margin: 0;
  color: var(--danger);
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}
.thread-desktop-host {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 640px), (pointer: coarse) {
  .thread-desktop-identity {
    flex-basis: 100%;
  }
  .thread-desktop-actions {
    width: 100%;
    margin-left: 0;
    justify-content: flex-start;
  }
  .thread-desktop-actions button {
    width: 2.75rem;
    height: 2.75rem;
  }
  .thread-desktop-display select,
  .thread-desktop-takeover {
    min-width: 44px;
    min-height: 44px;
  }
  .thread-desktop-state {
    padding: 1rem;
  }
  .thread-desktop-state-action {
    min-height: 2.75rem;
    padding: 0 1rem;
  }
  .thread-desktop-auth input {
    min-height: 2.75rem;
  }
  .thread-desktop-auth button {
    min-height: 2.75rem;
    padding: 0 0.875rem;
  }
}

@keyframes thread-desktop-status-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.82); }
}
@keyframes thread-desktop-state-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes thread-desktop-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: no-preference) {
  .thread-desktop-status-dot {
    transition: background-color 140ms ease;
  }
  .thread-desktop-status[data-status="opening"] .thread-desktop-status-dot,
  .thread-desktop-status[data-status="connecting"] .thread-desktop-status-dot,
  .thread-desktop-status[data-status="auth"] .thread-desktop-status-dot {
    animation: thread-desktop-status-pulse 1.4s ease-in-out infinite;
  }
  .thread-desktop-state {
    animation: thread-desktop-state-in 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .spin {
    animation: thread-desktop-spin 900ms linear infinite;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-desktop-actions button,
  .thread-desktop-state-action,
  .thread-desktop-takeover,
  .thread-desktop-status-dot { transition: none; }
  .thread-desktop-takeover:active:not(:disabled) { transform: none; }
  .thread-desktop-state { animation: none; }
  .spin { animation: none; }
}
</style>
