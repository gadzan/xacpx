<script setup lang="ts">
import { computed } from "vue";
import { AlertCircle, CheckCircle2, Clock3, ExternalLink, LoaderCircle, MessagesSquare, XCircle } from "lucide-vue-next";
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
const statusLabel = computed(() => {
  const zh = resolveThreadLocale(props.locale) === "zh";
  const labels: Record<string, [string, string]> = {
    running: ["Running", "运行中"], active: ["Active", "活跃"], pending: ["Pending", "等待中"],
    queued: ["Queued", "排队中"], completed: ["Completed", "已完成"], done: ["Completed", "已完成"],
    success: ["Completed", "已完成"], failed: ["Failed", "失败"], error: ["Failed", "失败"],
    cancelled: ["Cancelled", "已取消"], canceled: ["Cancelled", "已取消"], idle: ["Idle", "空闲"],
  };
  return labels[props.session.status.toLowerCase()]?.[zh ? 1 : 0] ?? (zh ? "未知" : "Unknown");
});
const statusIcon = computed(() => {
  const status = props.session.status.toLowerCase();
  if (status === "running" || status === "pending" || status === "queued") return LoaderCircle;
  if (status === "completed" || status === "done" || status === "success") return CheckCircle2;
  if (status === "failed" || status === "error") return AlertCircle;
  if (status === "cancelled" || status === "canceled") return XCircle;
  return Clock3;
});
const statusTone = computed(() => {
  const status = props.session.status.toLowerCase();
  if (status === "running" || status === "pending" || status === "queued") return "is-running";
  if (status === "completed" || status === "done" || status === "success") return "is-completed";
  if (status === "failed" || status === "error") return "is-failed";
  if (status === "cancelled" || status === "canceled") return "is-cancelled";
  return "is-neutral";
});
function openSession(): void {
  emit("open", { instanceId: props.instanceId, threadId: props.session.threadId });
}
</script>

<template>
  <article
    class="dispatched-card"
    data-test="dispatched-session-card"
    :data-status="session.status"
    role="button"
    tabindex="0"
    :aria-label="`${session.title} — ${t('traceOpenSplit')}`"
    @click="openSession"
    @keydown.enter.prevent="openSession"
    @keydown.space.prevent="openSession"
  >
    <div class="dispatched-icon"><MessagesSquare :size="15" /></div>
    <div class="dispatched-main">
      <strong>{{ session.title }}</strong>
      <span class="dispatched-meta">
        <span class="dispatched-status" :class="statusTone" data-test="dispatched-session-status">
          <component :is="statusIcon" :size="11" :class="{ spinning: statusTone === 'is-running' }" />
          {{ statusLabel }}
        </span>
        <span v-if="updated" class="dispatched-time">{{ updated }}</span>
      </span>
    </div>
    <button
      type="button"
      class="dispatched-open"
      data-test="dispatched-session-open"
      :aria-label="t('traceOpenSplit')"
      :title="t('traceOpenSplit')"
      @click.stop="openSession"
      @keydown.enter.stop
      @keydown.space.stop
    ><ExternalLink :size="14" /></button>
  </article>
</template>

<style scoped>
.dispatched-card { display: flex; align-items: center; gap: 0.5rem; min-width: 0; border: 1px solid var(--hairline); border-radius: var(--r-card); background: var(--surface); padding: 0.5rem 0.625rem; cursor: pointer; transition: border-color var(--dur-base) var(--ease), background-color var(--dur-base) var(--ease); }
.dispatched-card:hover { border-color: var(--hairline-strong); background: color-mix(in srgb, var(--surface) 94%, var(--fill-hover)); }
.dispatched-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.dispatched-icon { display: grid; flex: none; place-items: center; width: 1.75rem; height: 1.75rem; border-radius: 0.5rem; background: var(--accent-soft); color: var(--accent); }
.dispatched-main { display: grid; gap: 0.125rem; min-width: 0; flex: 1; }
.dispatched-main strong { color: var(--fg); overflow-wrap: anywhere; font-size: 0.8125rem; }
.dispatched-meta { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.375rem; color: var(--fg-muted); font-size: 0.6875rem; }
.dispatched-status { display: inline-flex; flex: none; align-items: center; gap: 0.25rem; max-width: 100%; border-radius: 999px; padding: 0.125rem 0.4375rem; font-size: 0.6875rem; line-height: 1.25; }
.dispatched-status.is-running { color: var(--warning); background: color-mix(in srgb, var(--warning) 12%, transparent); }
.dispatched-status.is-completed { color: var(--success); background: color-mix(in srgb, var(--success) 11%, transparent); }
.dispatched-status.is-failed { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); }
.dispatched-status.is-cancelled, .dispatched-status.is-neutral { color: var(--fg-muted); background: var(--fill-strong); }
.dispatched-status .spinning { animation: dispatched-spin 1s linear infinite; }
@keyframes dispatched-spin { to { transform: rotate(360deg); } }
.dispatched-time { flex: none; }
.dispatched-open { display: grid; flex: none; place-items: center; width: 2.75rem; height: 2.75rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); color: var(--fg-muted); cursor: pointer; transition: color var(--dur-base) var(--ease), border-color var(--dur-base) var(--ease); }
.dispatched-open:hover { color: var(--accent); border-color: var(--accent); }
.dispatched-open:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
@media (max-width: 390px) {
  .dispatched-card { padding: 0.5rem; }
  .dispatched-main strong { font-size: 0.78125rem; }
}
@media (prefers-reduced-motion: reduce) {
  .dispatched-card, .dispatched-open { transition: none; }
  .dispatched-status .spinning { animation: none; }
}
</style>
