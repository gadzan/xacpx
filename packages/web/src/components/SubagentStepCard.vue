<script setup lang="ts">
import { computed } from "vue";
import { AlertCircle, CheckCircle2, ChevronRight, Clock3, LoaderCircle, XCircle } from "lucide-vue-next";
import type { TraceSubagent } from "../lib/topic-worktree-trace-api";
import { formatDuration } from "../lib/trace-format";
import ToolDetail from "./ToolDetail.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  subagent: TraceSubagent;
  locale?: ThreadLocale | string;
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const duration = computed(() => formatDuration(props.subagent.durationMs));
const running = computed(() => props.subagent.status === "running" || props.subagent.status === "pending");
const statusLabel = computed(() => {
  const zh = resolveThreadLocale(props.locale) === "zh";
  const status = props.subagent.status.toLowerCase();
  if (status === "running") return zh ? "运行中" : "Running";
  if (status === "pending") return zh ? "等待中" : "Pending";
  if (status === "done" || status === "completed" || status === "success") return zh ? "已完成" : "Completed";
  if (status === "failed" || status === "error") return zh ? "失败" : "Failed";
  if (status === "cancelled" || status === "canceled") return zh ? "已取消" : "Cancelled";
  return props.subagent.status;
});
const statusIcon = computed(() => {
  if (running.value) return LoaderCircle;
  const status = props.subagent.status.toLowerCase();
  if (status === "failed" || status === "error") return AlertCircle;
  if (status === "cancelled" || status === "canceled") return XCircle;
  if (status === "done" || status === "completed" || status === "success") return CheckCircle2;
  return Clock3;
});
const statusTone = computed(() => {
  if (running.value) return "is-running";
  const status = props.subagent.status.toLowerCase();
  if (status === "failed" || status === "error") return "is-failed";
  if (status === "cancelled" || status === "canceled") return "is-cancelled";
  if (status === "done" || status === "completed" || status === "success") return "is-completed";
  return "is-neutral";
});
</script>

<template>
  <article
    class="subagent-card"
    data-test="subagent-step-card"
    :data-depth="subagent.depth"
    :data-status="subagent.status"
    :style="{ marginLeft: `${Math.min(subagent.depth, 6) * 0.75}rem` }"
  >
    <header class="subagent-head">
      <component :is="statusIcon" :size="14" class="subagent-state" :class="[statusTone, { 'subagent-spin': running }]" />
      <strong class="subagent-title">{{ subagent.title }}</strong>
      <span class="subagent-status" :class="statusTone" data-test="subagent-status">{{ statusLabel }}</span>
      <span class="subagent-depth">{{ t("traceDepth") }} {{ subagent.depth }}</span>
      <span v-if="duration" class="subagent-duration">{{ duration }}</span>
    </header>
    <p v-if="subagent.parentToolCallId" class="subagent-parent">{{ subagent.parentToolCallId }}</p>
    <ol v-if="subagent.steps.length" class="subagent-steps">
      <li v-for="step in subagent.steps" :key="step.toolCallId" class="subagent-step" :data-test="`subagent-step-${step.toolCallId}`">
        <details>
          <summary>
            <ChevronRight :size="11" class="subagent-chevron" />
            <span class="subagent-step-name">{{ step.toolName }}</span>
            <span class="subagent-step-status">{{ step.status }}</span>
            <span v-if="step.durationMs !== undefined" class="subagent-step-meta">{{ formatDuration(step.durationMs) }}</span>
          </summary>
          <div class="subagent-step-body">
            <ToolDetail :input="step.input" :output="step.output" />
          </div>
        </details>
      </li>
    </ol>
    <p v-else class="subagent-empty">{{ t("traceNoSteps") }}</p>
  </article>
</template>

<style scoped>
.subagent-card { display: grid; min-width: 0; overflow: hidden; gap: 0.375rem; border: 1px solid var(--hairline); border-radius: var(--r-card); background: var(--surface); padding: 0.5rem 0.625rem; }
.subagent-head { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.subagent-state { flex: none; color: var(--fg-muted); }
.subagent-state.is-running { color: var(--warning); }
.subagent-state.is-completed { color: var(--success); }
.subagent-state.is-failed { color: var(--danger); }
.subagent-state.subagent-spin { animation: subagent-spin 1s linear infinite; }
@keyframes subagent-spin { to { transform: rotate(360deg); } }
.subagent-title { min-width: 5rem; flex: 1; overflow-wrap: anywhere; font-size: 0.8125rem; }
.subagent-status, .subagent-depth, .subagent-duration { flex: none; color: var(--fg-muted); font-size: 0.6875rem; }
.subagent-status { display: inline-flex; align-items: center; gap: 0.2rem; border-radius: 999px; padding: 0.0625rem 0.375rem; }
.subagent-status.is-running { color: var(--warning); background: color-mix(in srgb, var(--warning) 12%, transparent); }
.subagent-status.is-completed { color: var(--success); background: color-mix(in srgb, var(--success) 11%, transparent); }
.subagent-status.is-failed { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); }
.subagent-status.is-cancelled, .subagent-status.is-neutral { color: var(--fg-muted); background: var(--fill-strong); }
.subagent-parent { margin: 0; overflow-wrap: anywhere; color: var(--fg-muted); font-family: var(--font-mono); font-size: 0.625rem; }
.subagent-steps { display: grid; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.subagent-step { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.subagent-step summary { display: flex; align-items: center; gap: 0.375rem; padding: 0.375rem 0.5rem; cursor: pointer; list-style: none; font-size: 0.75rem; }
.subagent-step summary::-webkit-details-marker { display: none; }
.subagent-chevron { flex: none; color: var(--fg-muted); transition: transform 140ms ease; }
.subagent-step details[open] .subagent-chevron { transform: rotate(90deg); }
.subagent-step-name { flex: none; font-weight: 600; }
.subagent-step-status { min-width: 0; flex: 1; overflow-wrap: anywhere; color: var(--fg-muted); }
.subagent-step-meta { flex: none; color: var(--fg-muted); font-size: 0.625rem; }
.subagent-step-body { padding: 0.5rem; border-top: 1px solid var(--border); }
.subagent-empty { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
@media (pointer: coarse) {
  .subagent-step summary { min-height: 2.75rem; }
}
@media (max-width: 390px) {
  .subagent-card { padding: 0.5rem; }
  .subagent-head { gap: 0.3125rem; }
  .subagent-depth { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .subagent-state.subagent-spin { animation: none; }
  .subagent-chevron { transition: none; }
}
</style>
