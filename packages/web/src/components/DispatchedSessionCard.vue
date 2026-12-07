<script setup lang="ts">
import { computed } from "vue";
import { ExternalLink, MessagesSquare } from "lucide-vue-next";
import type { DispatchedTraceSession } from "../lib/topic-worktree-trace-api";
import type { ThreadScope } from "../thread/store";
import { formatTime } from "../lib/trace-format";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  session: DispatchedTraceSession;
  instanceId: string;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{ open: [scope: ThreadScope] }>();
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const updated = computed(() => formatTime(props.session.updatedAt, resolveThreadLocale(props.locale)));
</script>

<template>
  <article class="dispatched-card" data-test="dispatched-session-card" :data-status="session.status">
    <div class="dispatched-icon"><MessagesSquare :size="15" /></div>
    <div class="dispatched-main">
      <strong>{{ session.title }}</strong>
      <span class="dispatched-meta">
        <span class="dispatched-status">{{ session.status }}</span>
        <span v-if="updated">{{ updated }}</span>
      </span>
    </div>
    <button
      type="button"
      class="dispatched-open"
      data-test="dispatched-session-open"
      :aria-label="t('traceOpenSplit')"
      :title="t('traceOpenSplit')"
      @click="emit('open', { instanceId, threadId: session.threadId })"
    ><ExternalLink :size="14" /></button>
  </article>
</template>

<style scoped>
.dispatched-card { display: flex; align-items: center; gap: 0.5rem; min-width: 0; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--surface); padding: 0.5rem 0.625rem; }
.dispatched-icon { display: grid; flex: none; place-items: center; width: 1.75rem; height: 1.75rem; border-radius: 0.5rem; background: var(--accent-soft); color: var(--accent); }
.dispatched-main { display: grid; gap: 0.125rem; min-width: 0; flex: 1; }
.dispatched-main strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8125rem; }
.dispatched-meta { display: flex; gap: 0.375rem; color: var(--fg-muted); font-size: 0.6875rem; }
.dispatched-status { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; }
.dispatched-open { display: grid; flex: none; place-items: center; width: 1.875rem; height: 1.875rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg-muted); cursor: pointer; }
.dispatched-open:hover { color: var(--accent); border-color: var(--accent); }
</style>
