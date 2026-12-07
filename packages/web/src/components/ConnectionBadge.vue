<script setup lang="ts">
import { computed } from "vue";
import type { ConnectionStatus } from "./connection-state";

const props = withDefaults(defineProps<{ status: ConnectionStatus; locale?: string }>(), { locale: "en" });
const label = computed(() => {
  const zh = props.locale.startsWith("zh");
  if (props.status === "online") return zh ? "在线" : "Online";
  if (props.status === "connecting") return zh ? "连接中" : "Connecting";
  if (props.status === "reconnecting") return zh ? "重连中" : "Reconnecting";
  return zh ? "离线" : "Offline";
});
</script>

<template>
  <div
    class="connection-badge"
    :class="`is-${status}`"
    data-test="connection-badge"
    role="img"
    :aria-label="label"
    :title="label"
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
  white-space: nowrap;
}
.connection-badge.is-online { color: var(--success); }
.connection-badge.is-connecting { color: var(--accent); }
.connection-badge.is-reconnecting { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 30%, transparent); }
.connection-badge.is-offline { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 30%, transparent); }
.connection-dot { width: 0.375rem; height: 0.375rem; border-radius: 999px; background: currentColor; }
.connection-badge.is-online .connection-dot { box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 18%, transparent); }
@media (max-width: 720px) {
  .connection-label { display: none; }
  .connection-badge { width: 1.75rem; justify-content: center; padding: 0; }
}
</style>
