<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { MonitorOff } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import { resolveThreadLocale, type ThreadLocale } from "../thread/text";
import { publishRemoteNoticeHeight } from "../lib/remote-notice-height";

/**
 * Tells the person at this machine that its desktop is held by a remote viewer
 * over the encoded stream, and lets them take it back.
 *
 * The lease is the only truth here: `plugin.remote_ctrl.lease.status` decides
 * whether anything renders, and a missing plugin answers `unknown-rpc`, which
 * renders nothing. Disconnect releases this one lease via `lease.release`
 * (`reason: "user-stop"`) — never the plugin, its policy, or the encoded
 * picture channel behind it.
 */
const props = withDefaults(defineProps<{
  store: ThreadEngine;
  instanceId?: string;
  locale?: ThreadLocale | string;
  /** How often the lease holder is re-read. */
  pollMs?: number;
}>(), { pollMs: 5_000 });

interface HostLease {
  leaseId?: string;
  holderName?: string;
  transport?: "webrtc" | "rfb";
}

const lease = ref<HostLease | null>(null);
const busy = ref(false);
const releaseError = ref("");
const noticeEl = ref<HTMLElement | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;
let resizeObserver: ResizeObserver | null = null;
let publishedTarget: HTMLElement | null = null;
/** Captured at every scope (re)start: each instance visit is a new
 *  scope, so a result from an earlier visit to the SAME instance id
 *  must not be mistaken for the current visit's. */
let scopeToken = 0;
let statusInFlightToken = 0;
let mounted = false;

const english = computed(() => resolveThreadLocale(props.locale) === "en");
function tr(en: string, zh: string): string {
  return english.value ? en : zh;
}

const holder = computed(() => lease.value?.holderName?.trim() || tr("another session", "另一处会话"));

/**
 * Publish this row's real height as a CSS variable on the workbench shell, so
 * the narrow-desktop side panels dock below the topbar *and* below this row
 * instead of covering its buttons. No lease (or a 0 measurement) clears it and
 * the panels return to their plain 3.25rem dock.
 */
function measureAndPublish(): void {
  const el = noticeEl.value;
  if (!el) {
    if (publishedTarget) publishRemoteNoticeHeight(publishedTarget, 0);
    publishedTarget = null;
    return;
  }
  publishedTarget = (el.closest(".workbench-shell") as HTMLElement | null) ?? document.documentElement;
  publishRemoteNoticeHeight(publishedTarget, el.getBoundingClientRect().height);
}
const transportLabel = computed(() => (lease.value?.transport === "webrtc" ? "WebRTC" : "RFB"));
const visible = computed(() => Boolean(props.instanceId) && Boolean(lease.value?.leaseId));

async function refresh(): Promise<void> {
  const instanceId = props.instanceId;
  const token = scopeToken;
  if (!instanceId || statusInFlightToken === token) return;
  statusInFlightToken = token;
  const isCurrent = (): boolean => mounted && token === scopeToken && instanceId === props.instanceId;
  try {
    const result = await props.store.rpc<{ active?: boolean; lease?: HostLease }>(
      "plugin.remote_ctrl.lease.status",
      { instanceId },
    );
    if (!isCurrent()) return;
    lease.value = result?.active && result.lease?.leaseId ? result.lease : null;
  } catch {
    // Plugin missing or unreachable: no banner rather than a false claim.
    if (isCurrent()) lease.value = null;
  } finally {
    // Only this scope's own read may clear its in-flight marking; a
    // stale read finishing must not unblock or block the current scope.
    if (statusInFlightToken === token) statusInFlightToken = 0;
  }
}

async function disconnect(): Promise<void> {
  const leaseId = lease.value?.leaseId;
  const instanceId = props.instanceId;
  const token = scopeToken;
  if (!leaseId || !instanceId || busy.value) return;
  const isCurrent = (): boolean => mounted && token === scopeToken && instanceId === props.instanceId;
  busy.value = true;
  releaseError.value = "";
  try {
    await props.store.rpc("plugin.remote_ctrl.lease.release", {
      instanceId,
      leaseId,
      reason: "user-stop",
    });
    // The reader may have switched instances (or left and returned to
    // this one) while this release was in flight: a late outcome from a
    // previous scope must not clear or rewrite the current scope's notice.
    if (isCurrent()) lease.value = null;
  } catch (cause) {
    if (isCurrent()) {
      releaseError.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    // Only the scope that started this disconnect may release its busy
    // state; after a switch the new scope owns the button.
    if (isCurrent()) busy.value = false;
  }
}

function stopPolling(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

let pollingInstanceId: string | undefined;

function restartPollingTimer(): void {
  stopPolling();
  if (!props.instanceId) return;
  timer = setInterval(() => { void refresh(); }, props.pollMs);
}

function startPolling(): void {
  // Scope ownership is initialized only when the instance itself is
  // (re)entered: bumping the token makes any earlier visit's in-flight
  // result inert, resetting the status mark lets this scope read
  // immediately instead of waiting out the previous visit's pending
  // read, and the previous instance's lease/error/busy state drops so
  // its banner (and Disconnect) never shows as this instance's.
  scopeToken += 1;
  statusInFlightToken = 0;
  lease.value = null;
  releaseError.value = "";
  busy.value = false;
  pollingInstanceId = props.instanceId;
  // Timer (re)scheduling — including stopping when no instance is
  // selected — goes through the one restart entry; a present instance
  // additionally reads immediately.
  if (props.instanceId) void refresh();
  restartPollingTimer();
}

watch(() => props.instanceId, () => startPolling());

// pollMs alone only retimes the interval for the SAME scope: no token
// bump, no state clearing, no extra read — an in-flight status or
// Disconnect result still lands on this instance exactly as before.
watch(() => props.pollMs, () => {
  if (props.instanceId && props.instanceId === pollingInstanceId) restartPollingTimer();
});

watch(noticeEl, (el) => {
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (!el) {
    measureAndPublish();
    return;
  }
  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => measureAndPublish());
    resizeObserver.observe(el);
  }
  measureAndPublish();
});

watch(visible, async (isVisible) => {
  if (!isVisible) {
    measureAndPublish();
    return;
  }
  await nextTick();
  measureAndPublish();
});

onMounted(() => {
  mounted = true;
  startPolling();
});

onBeforeUnmount(() => {
  mounted = false;
  stopPolling();
  resizeObserver?.disconnect();
  resizeObserver = null;
  if (publishedTarget) publishRemoteNoticeHeight(publishedTarget, 0);
  publishedTarget = null;
});
</script>

<template>
  <div
    v-if="visible"
    ref="noticeEl"
    class="remote-control-notice"
    data-test="remote-control-notice"
    role="status"
    aria-live="polite"
  >
    <MonitorOff :size="14" class="remote-control-notice-icon" aria-hidden="true" />
    <p class="remote-control-notice-text">
      <strong>{{ tr("This machine's desktop is being controlled remotely", "这台机器的桌面正在被远程控制") }}</strong>
      <span class="remote-control-notice-meta" data-test="remote-control-notice-holder">{{ holder }} · {{ transportLabel }}</span>
    </p>
    <span v-if="releaseError" class="remote-control-notice-error" data-test="remote-control-notice-error" role="alert">
      {{ releaseError }}
    </span>
    <button
      type="button"
      class="remote-control-notice-disconnect"
      data-test="remote-control-notice-disconnect"
      :disabled="busy"
      @click="void disconnect()"
    >
      {{ busy ? tr("Disconnecting…", "正在断开…") : tr("Disconnect", "断开") }}
    </button>
  </div>
</template>

<style scoped>
.remote-control-notice {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.5rem;
  min-width: 0;
  padding: 0.375rem 0.5rem;
  border-bottom: 1px solid var(--hairline);
  background: color-mix(in srgb, var(--warning, var(--accent)) 10%, transparent);
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.4;
}
.remote-control-notice-icon {
  flex: 0 0 auto;
  color: var(--warning, var(--accent));
}
.remote-control-notice-text {
  display: flex;
  flex: 1 1 12rem;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.5rem;
  min-width: 0;
  margin: 0;
}
.remote-control-notice-text strong {
  font-weight: 650;
}
.remote-control-notice-meta {
  min-width: 0;
  overflow: hidden;
  color: var(--fg-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.remote-control-notice-error {
  flex: 1 1 100%;
  min-width: 0;
  color: var(--danger);
  overflow-wrap: anywhere;
}
.remote-control-notice-disconnect {
  flex: none;
  min-height: 1.75rem;
  padding: 0 0.625rem;
  border: 1px solid color-mix(in srgb, var(--danger) 45%, var(--hairline));
  border-radius: 0.5rem;
  background: transparent;
  color: var(--danger);
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
}
.remote-control-notice-disconnect:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
}
.remote-control-notice-disconnect:disabled {
  opacity: 0.6;
  cursor: default;
}

@media (max-width: 640px), (pointer: coarse) {
  .remote-control-notice-text {
    flex-basis: 100%;
  }
  .remote-control-notice-disconnect {
    min-height: 2.75rem;
    padding: 0 0.875rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .remote-control-notice-disconnect { transition: none; }
}
</style>
