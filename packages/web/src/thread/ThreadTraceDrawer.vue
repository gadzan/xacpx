<script setup lang="ts">
import { X } from "lucide-vue-next";
import type { ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadTracePage } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";
import ThreadTimeline from "./ThreadTimeline.vue";

const props = withDefaults(defineProps<{
  open: boolean;
  trace: ThreadTracePage | null;
  kind: ThreadKind;
  driver?: string | null;
  loading?: boolean;
  error?: string | null;
  locale?: ThreadLocale | string;
}>(), {
  driver: null,
  loading: false,
  error: null,
});

const emit = defineEmits<{ close: []; loadOlder: [] }>();
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));
</script>

<template>
  <div v-if="open" class="thread-trace-backdrop" data-test="thread-trace-backdrop" @click.self="emit('close')">
    <aside class="thread-trace" data-test="thread-trace" role="dialog" aria-modal="true" :aria-label="t('trace')">
      <header class="thread-trace-bar">
        <strong>{{ t('trace') }}</strong>
        <span v-if="trace" class="thread-trace-state">{{ trace.recordingState }}</span>
        <span v-if="trace" class="thread-trace-completeness">{{ trace.completenessReason ?? "" }}</span>
        <button type="button" class="thread-trace-close" data-test="thread-trace-close" :aria-label="t('closeTrace')" @click="emit('close')">
          <X :size="15" />
        </button>
      </header>
      <p v-if="error" class="thread-trace-error" role="alert" data-test="thread-trace-error">{{ error }}</p>
      <ThreadTimeline
        v-else
        :events="trace?.events ?? []"
        :kind="kind"
        :driver="driver"
        :loading="loading"
        :has-more="trace?.hasMore ?? false"
        :loading-older="loading"
        :locale="locale"
        @load-older="emit('loadOlder')"
      />
      <p v-if="loading && !trace" class="thread-trace-loading" data-test="thread-trace-loading">{{ t('loadingTrace') }}</p>
    </aside>
  </div>
</template>

<style scoped>
.thread-trace-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  justify-content: flex-end;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
}
.thread-trace {
  display: flex;
  flex-direction: column;
  width: min(34rem, 92vw);
  min-height: 0;
  height: 100%;
  border-left: 1px solid var(--border);
  background: var(--surface);
  box-shadow: -1rem 0 3rem color-mix(in srgb, var(--bg) 40%, transparent);
}
.thread-trace-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0 0.75rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg);
  font-size: 0.875rem;
}
.thread-trace-state {
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.0625rem 0.5rem;
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-trace-completeness {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.thread-trace-close {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  margin-left: auto;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
}
.thread-trace-close:hover {
  background: var(--bg);
  color: var(--fg);
}
.thread-trace-error {
  margin: 0;
  padding: 0.75rem;
  color: var(--danger);
  font-size: 0.8125rem;
}
.thread-trace-loading {
  margin: 0;
  padding: 0.75rem;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
:deep(.thread-timeline) {
  flex: 1;
  min-height: 0;
}
</style>
