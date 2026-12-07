<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Expand, Gauge, Maximize, Minimize, Monitor } from "lucide-vue-next";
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
let connection: DesktopRfbConnection | null = null;
let streamId: string | null = null;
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
  const locale = resolveThreadLocale(props.locale);
  switch (status.value) {
    case "opening": return threadText("opening", locale);
    case "auth": return macosAuth.value ? i18nT("desktop.statusMacos") : threadText("passwordRequired", locale);
    case "connecting": return threadText("connecting", locale);
    case "open": return threadText("connected", locale);
    case "closed": return threadText("closed", locale);
    case "error": return error.value || threadText("desktopUnavailable", locale);
    default: return threadText("desktop", locale);
  }
});
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));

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
  await close();
  const currentAttempt = ++attempt;
  status.value = "opening";
  error.value = "";
  password.value = "";
  username.value = "";
  try {
    const opened = await props.store.client.rpc["desktop.open"]({ instanceId: props.scope.instanceId });
    if (currentAttempt !== attempt) {
      void props.store.client.rpc["desktop.close"]({
        instanceId: props.scope.instanceId,
        streamId: opened.streamId,
      }).catch(() => {});
      return;
    }
    streamId = opened.streamId;
    security.value = opened.security;
    status.value = "connecting";
    connection = connectDesktopRfb({
      url: absoluteWebSocketPath(opened.wsPath),
      security: securityFor(opened.security),
      target: host.value,
      fit: fit.value,
      smooth: smooth.value,
      hooks: {
        onConnect: () => { status.value = "open"; },
        onDisconnect: (detail) => {
          if (status.value === "open") {
            status.value = "closed";
            if (!detail.clean) error.value = detail.reason || t("desktopDisconnected");
          }
        },
        onCredentialsRequired: () => { status.value = "auth"; },
        onSecurityFailure: (failure) => {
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
    if (currentAttempt !== attempt) return;
    status.value = "error";
    error.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function close(): Promise<void> {
  attempt++;
  connection?.dispose();
  connection = null;
  const id = streamId;
  streamId = null;
  status.value = "closed";
  if (!id) return;
  await props.store.client.rpc["desktop.close"]({
    instanceId: props.scope.instanceId,
    streamId: id,
  }).catch(() => {});
}

function submitCredentials(passwordValue: string, usernameValue?: string): void {
  if (!connection || !passwordValue || (macosAuth.value && !usernameValue?.trim())) return;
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
  unsubscribeReconnect = props.store.client.onReconnect(() => { void open(); });
  if (props.active) void open();
});

onBeforeUnmount(() => {
  mounted = false;
  unsubscribeReconnect?.();
  unsubscribeReconnect = null;
  void close();
});
</script>

<template>
  <PluginSlot name="desktop.view" replace :context="overrideContext" :context-key="overrideContextKey">
  <section class="thread-desktop" data-test="thread-desktop">
    <header class="thread-desktop-bar">
      <Monitor :size="14" />
      <span class="thread-desktop-title">{{ scope.instanceId }}</span>
      <span class="thread-desktop-status" data-test="thread-desktop-status" :data-status="status">{{ label }}</span>
      <div class="thread-desktop-actions">
        <PluginSlot
          name="desktop.toolbar"
          :context-key="slotKey"
          :context="{ scope, status, fit, smooth, security }"
        />
        <button v-if="status === 'error'" type="button" class="thread-desktop-retry" data-test="thread-desktop-retry" @click="void open()">{{ t('retry') }}</button>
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
        <button type="button" data-test="thread-desktop-fullscreen" :aria-label="i18nT('desktop.fullscreen')" :title="i18nT('desktop.fullscreen')" @click="void fullscreen()">
          <Expand :size="14" />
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
    </form>
    <div v-show="status !== 'auth'" ref="host" class="thread-desktop-host" data-test="thread-desktop-host" />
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
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  padding: 0 0.5rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-desktop-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-desktop-status {
  margin-left: auto;
  color: var(--fg-muted);
}
.thread-desktop-status[data-status="open"] {
  color: var(--success, var(--accent));
}
.thread-desktop-status[data-status="error"] {
  color: var(--danger);
}
.thread-desktop-actions {
  display: flex;
  gap: 0.125rem;
}
.thread-desktop-actions button {
  display: grid;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-desktop-actions button:hover {
  background: var(--surface);
  color: var(--fg);
}
.thread-desktop-actions button.active {
  background: color-mix(in srgb, var(--accent) 12%, var(--surface));
  color: var(--accent);
}
.thread-desktop-actions .thread-desktop-retry {
  width: auto;
  padding: 0 0.4rem;
  font: inherit;
}
.thread-desktop-host {
  flex: 1;
  min-height: 0;
  overflow: hidden;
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
</style>
