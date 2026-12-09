<script setup lang="ts">
import { computed } from "vue";
import type { ConnectionStatus } from "./connection-state";

const props = withDefaults(defineProps<{ status: ConnectionStatus; locale?: string }>(), { locale: "en" });
const copy = computed(() => {
  const zh = props.locale.startsWith("zh");
  return zh
    ? {
      online: { label: "在线", hint: "工作台已连接" },
      connecting: { label: "连接中", hint: "正在建立与工作台的连接" },
      reconnecting: { label: "重连中", hint: "连接中断，正在自动重连" },
      offline: { label: "离线", hint: "网络恢复后会自动重连" },
    }
    : {
      online: { label: "Online", hint: "The workbench is connected" },
      connecting: { label: "Connecting", hint: "Opening a connection to the workbench" },
      reconnecting: { label: "Reconnecting", hint: "Connection lost — retrying automatically" },
      offline: { label: "Offline", hint: "Reconnects automatically when the network returns" },
    };
});
const label = computed(() => copy.value[props.status].label);
const hint = computed(() => copy.value[props.status].hint);
</script>

<template>
  <div
    class="connection-badge"
    :class="`is-${status}`"
    data-test="connection-badge"
    role="status"
    aria-live="polite"
    aria-atomic="true"
    :aria-label="label"
    :title="hint"
  >
    <span class="connection-dot" aria-hidden="true" />
    <span class="connection-label">{{ label }}</span>
  </div>
</template>

<style scoped>
.connection-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 1.75rem;
  padding: 0 0.5rem;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--fg-muted);
  font-size: 0.75rem;
  font-weight: 500;
  white-space: nowrap;
  transition: color var(--dur-base) var(--ease), background-color var(--dur-base) var(--ease), border-color var(--dur-base) var(--ease);
}
.connection-badge.is-online {
  color: var(--success);
  background: color-mix(in srgb, var(--success) 7%, transparent);
  border-color: color-mix(in srgb, var(--success) 16%, transparent);
}
.connection-badge.is-connecting {
  color: rgb(var(--c-accent-text));
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  border-color: color-mix(in srgb, var(--accent) 16%, transparent);
}
.connection-badge.is-reconnecting {
  color: rgb(var(--c-accent-text));
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  border-color: color-mix(in srgb, var(--accent) 24%, transparent);
}
.connection-badge.is-offline {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  border-color: color-mix(in srgb, var(--danger) 20%, transparent);
}
.connection-dot {
  width: 0.4375rem;
  height: 0.4375rem;
  flex: none;
  border-radius: 999px;
  background: currentColor;
}
.connection-badge.is-online .connection-dot { background: var(--success); }
.connection-badge.is-connecting .connection-dot,
.connection-badge.is-reconnecting .connection-dot { background: var(--accent); }
.connection-badge.is-offline .connection-dot { background: var(--danger); }
.connection-badge.is-reconnecting .connection-dot {
  animation: connection-badge-pulse 1.6s ease-out infinite;
}
@keyframes connection-badge-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--accent) 36%, transparent); }
  70%, 100% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--accent) 0%, transparent); }
}
@media (max-width: 720px) {
  .connection-label { display: none; }
  .connection-badge { width: 1.75rem; justify-content: center; padding: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .connection-badge { transition: none; }
  .connection-badge.is-reconnecting .connection-dot { animation: none; }
}
</style>
