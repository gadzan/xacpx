<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { MonitorOff } from "lucide-vue-next";
import type { ThreadEngine } from "../thread/store";
import { resolveThreadLocale, type ThreadLocale } from "../thread/text";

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
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let mounted = false;

const english = computed(() => resolveThreadLocale(props.locale) === "en");
function tr(en: string, zh: string): string {
  return english.value ? en : zh;
}

const holder = computed(() => lease.value?.holderName?.trim() || tr("another session", "另一处会话"));
const transportLabel = computed(() => (lease.value?.transport === "webrtc" ? "WebRTC" : "RFB"));
const visible = computed(() => Boolean(props.instanceId) && Boolean(lease.value?.leaseId));

async function refresh(): Promise<void> {
  const instanceId = props.instanceId;
  if (!instanceId || inFlight) return;
  inFlight = true;
  try {
    const result = await props.store.rpc<{ active?: boolean; lease?: HostLease }>(
      "plugin.remote_ctrl.lease.status",
      { instanceId },
    );
    if (!mounted || instanceId !== props.instanceId) return;
    lease.value = result?.active && result.lease?.leaseId ? result.lease : null;
  } catch {
    // Plugin missing or unreachable: no banner rather than a false claim.
    if (mounted && instanceId === props.instanceId) lease.value = null;
  } finally {
    inFlight = false;
  }
}

async function disconnect(): Promise<void> {
  const leaseId = lease.value?.leaseId;
  const instanceId = props.instanceId;
  if (!leaseId || !instanceId || busy.value) return;
  busy.value = true;
  releaseError.value = "";
  try {
    await props.store.rpc("plugin.remote_ctrl.lease.release", {
      instanceId,
      leaseId,
      reason: "user-stop",
    });
    lease.value = null;
  } catch (cause) {
    releaseError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    busy.value = false;
  }
}

function stopPolling(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

function startPolling(): void {
  stopPolling();
  if (!props.instanceId) {
    lease.value = null;
    return;
  }
  void refresh();
  timer = setInterval(() => { void refresh(); }, props.pollMs);
}

watch(() => [props.instanceId, props.pollMs] as const, () => startPolling());

onMounted(() => {
  mounted = true;
  startPolling();
});

onBeforeUnmount(() => {
  mounted = false;
  stopPolling();
});
</script>

<template>
  <div
    v-if="visible"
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
