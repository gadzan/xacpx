<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Expand, Gauge, Maximize, Minimize, Monitor, RotateCw, Unplug } from "lucide-vue-next";
import { connectDesktopRfb, type DesktopRfbConnection, type DesktopSecurity } from "../lib/desktop-client";
import PluginSlot from "./PluginSlot.vue";
import type { ThreadEngine, ThreadScope } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";

const props = withDefaults(defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  active?: boolean;
  locale?: ThreadLocale | string;
}>(), { active: true });

const host = ref<HTMLDivElement | null>(null);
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
  if (!props.active || !host.value) return;
  const myAttempt = ++attempt;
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
  else void close();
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
  <section class="thread-desktop" data-test="thread-desktop">
    <header class="thread-desktop-bar">
      <div class="thread-desktop-identity">
        <Monitor :size="14" class="thread-desktop-icon" aria-hidden="true" />
        <span class="thread-desktop-title" :title="scope.instanceId">{{ scope.instanceId }}</span>
        <span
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
        <PluginSlot
          name="desktop.toolbar"
          :context-key="slotKey"
          :context="{ scope, status, fit, smooth, security }"
        />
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
.thread-desktop-status[data-status="open"] {
  color: var(--success, var(--accent));
}
.thread-desktop-status[data-status="open"] .thread-desktop-status-dot {
  background: var(--success, var(--accent));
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
  .thread-desktop-status-dot { transition: none; }
  .thread-desktop-state { animation: none; }
  .spin { animation: none; }
}
</style>
