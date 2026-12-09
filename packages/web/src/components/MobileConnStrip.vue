<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { CloudOff, LoaderCircle, RotateCw } from "lucide-vue-next";
import type { ConnectionStatus } from "./connection-state";

const props = withDefaults(defineProps<{
  status: ConnectionStatus;
  locale?: string;
  /** Optional non-destructive recovery hook. The retry control only renders
   *  when a caller supplies one so a tap never reloads the page and discards
   *  unsaved file or composer drafts. */
  retry?: () => void;
}>(), { locale: "en" });

const copy = computed(() => {
  const zh = props.locale.startsWith("zh");
  return zh
    ? {
      offline: {
        title: "当前处于离线状态",
        hint: "网络恢复后会自动重连",
        retry: "重试",
        retrying: "正在重试…",
      },
      connecting: {
        title: "正在连接…",
        hint: "正在建立与工作台的连接",
        retry: "重试",
        retrying: "正在重试…",
      },
      reconnecting: {
        title: "连接中断，正在重新连接…",
        hint: "恢复后会自动同步",
        retry: "重试",
        retrying: "正在重试…",
      },
      online: {
        title: "在线",
        hint: "工作台已连接",
        retry: "重试",
        retrying: "正在重试…",
      },
      retryTitle: "立即尝试重新连接",
    }
    : {
      offline: {
        title: "You're offline",
        hint: "Reconnects automatically when the network returns",
        retry: "Retry",
        retrying: "Retrying…",
      },
      connecting: {
        title: "Connecting…",
        hint: "Opening a connection to the workbench",
        retry: "Retry",
        retrying: "Retrying…",
      },
      reconnecting: {
        title: "Connection lost — reconnecting…",
        hint: "Sync resumes automatically",
        retry: "Retry",
        retrying: "Retrying…",
      },
      online: {
        title: "Online",
        hint: "The workbench is connected",
        retry: "Retry",
        retrying: "Retrying…",
      },
      retryTitle: "Retry connection",
    };
});
const current = computed(() => copy.value[props.status]);
const canRetry = computed(() => typeof props.retry === "function" && props.status !== "connecting");
const retrying = ref(false);
const retryLabel = computed(() => (retrying.value ? current.value.retrying : current.value.retry));
const icon = computed(() => (props.status === "offline" && !retrying.value ? CloudOff : LoaderCircle));
const spinning = computed(() => props.status !== "offline" || retrying.value);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

function clearResetTimer(): void {
  if (resetTimer !== undefined) {
    clearTimeout(resetTimer);
    resetTimer = undefined;
  }
}

function retryConnection(): void {
  if (retrying.value || !canRetry.value || !props.retry) return;
  retrying.value = true;
  props.retry();
  clearResetTimer();
  resetTimer = setTimeout(() => {
    retrying.value = false;
    resetTimer = undefined;
  }, 900);
}

watch(() => props.status, () => {
  retrying.value = false;
  clearResetTimer();
});
onBeforeUnmount(clearResetTimer);
</script>

<template>
  <div
    v-if="status !== 'online'"
    class="mobile-connection-strip"
    :class="`is-${status}`"
    data-test="mobile-connection-strip"
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    <span class="mobile-connection-icon" aria-hidden="true">
      <component :is="icon" :size="14" :class="{ 'is-spinning': spinning }" />
    </span>
    <span class="mobile-connection-copy">
      <span class="mobile-connection-title">{{ current.title }}</span>
      <span class="mobile-connection-hint">{{ current.hint }}</span>
    </span>
    <button
      v-if="canRetry"
      type="button"
      class="mobile-connection-retry"
      data-test="mobile-connection-retry"
      :disabled="retrying"
      :aria-label="retryLabel"
      :title="copy.retryTitle"
      @click="retryConnection"
    >
      <RotateCw :size="12" :class="{ 'is-spinning': retrying }" aria-hidden="true" />
      <span>{{ retryLabel }}</span>
    </button>
  </div>
</template>

<style scoped>
.mobile-connection-strip {
  display: none;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0.375rem 0.75rem;
  color: rgb(var(--c-accent-text));
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 18%, var(--hairline));
  font-size: 0.75rem;
  line-height: 1.25;
}
@media (max-width: 1023px) {
  .mobile-connection-strip {
    --conn-bar-inset: var(--mobile-bar-inset, calc(3.25rem + env(safe-area-inset-top, 0px)));
    position: relative;
    z-index: 1;
    display: flex;
    /* The glass bar is fixed, while ThreadPane already pads its first row by
       the same inset. Offset the strip and pull the body back by that inset so
       the banner uses the reserved band instead of adding a second gap. */
    margin-top: var(--conn-bar-inset);
    margin-bottom: calc(-1 * var(--conn-bar-inset));
    padding: 0 0.75rem;
  }
}
.mobile-connection-strip.is-offline {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  border-bottom-color: color-mix(in srgb, var(--danger) 20%, var(--hairline));
}
.mobile-connection-strip.is-connecting {
  color: var(--fg-muted);
  background: color-mix(in srgb, var(--fg-muted) 6%, var(--surface));
  border-bottom-color: var(--hairline);
}
.mobile-connection-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.25rem;
  color: currentColor;
}
.is-spinning {
  animation: mobile-connection-spin 1s linear infinite;
}
.mobile-connection-copy {
  display: grid;
  flex: 1;
  min-width: 0;
  gap: 1px;
  text-align: left;
}
.mobile-connection-title {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.mobile-connection-hint {
  color: currentColor;
  opacity: .82;
  font-size: 0.6875rem;
  font-weight: 400;
  overflow-wrap: anywhere;
}
.mobile-connection-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  min-width: 2rem;
  min-height: 2rem;
  flex: none;
  padding: 0 0.5rem;
  border: 1px solid color-mix(in srgb, currentColor 28%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 55%, transparent);
  color: currentColor;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 650;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease);
}
.mobile-connection-retry:hover:not(:disabled) {
  background: color-mix(in srgb, var(--surface) 30%, var(--fill-hover));
}
.mobile-connection-retry:disabled {
  cursor: default;
  opacity: .6;
}
.mobile-connection-retry:focus-visible {
  outline: 2px solid color-mix(in srgb, currentColor 45%, transparent);
  outline-offset: 2px;
}
@media (max-width: 720px), (pointer: coarse) {
  .mobile-connection-retry {
    min-width: 2.75rem;
    min-height: 2.75rem;
    padding: 0 0.625rem;
    font-size: 0.75rem;
  }
}
@keyframes mobile-connection-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .is-spinning { animation: none; }
  .mobile-connection-retry { transition: none; }
}
</style>
