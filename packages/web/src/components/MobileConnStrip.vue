<script setup lang="ts">
import { computed } from "vue";
import { CloudOff } from "lucide-vue-next";
import type { ConnectionStatus } from "./connection-state";

const props = withDefaults(defineProps<{ status: ConnectionStatus; locale?: string }>(), { locale: "en" });
const label = computed(() => {
  const zh = props.locale.startsWith("zh");
  if (props.status === "offline") return zh ? "当前处于离线状态，恢复网络后会自动重连" : "You are offline — reconnect resumes automatically";
  if (props.status === "connecting") return zh ? "正在连接…" : "Connecting…";
  return zh ? "连接中断，正在重新连接…" : "Connection lost — reconnecting…";
});
</script>

<template>
  <div v-if="status !== 'online'" class="mobile-connection-strip" :class="`is-${status}`" data-test="mobile-connection-strip" role="status">
    <CloudOff :size="13" aria-hidden="true" />
    <span>{{ label }}</span>
  </div>
</template>

<style scoped>
.mobile-connection-strip {
  display: none;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  min-height: 1.75rem;
  padding: 0.25rem 0.75rem;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 20%, var(--hairline));
  font-size: 0.75rem;
}
@media (max-width: 1023px) {
  .mobile-connection-strip { display: flex; }
}
.mobile-connection-strip.is-offline {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
  border-bottom-color: color-mix(in srgb, var(--danger) 22%, var(--hairline));
}
.mobile-connection-strip.is-connecting {
  color: var(--fg-muted);
  background: color-mix(in srgb, var(--fg-muted) 8%, var(--surface));
  border-bottom-color: var(--hairline);
}
</style>
