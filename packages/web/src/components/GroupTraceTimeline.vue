<script setup lang="ts">
import { computed, ref } from "vue";
import { Bot, ChevronRight, CircleCheck, CircleDashed, CircleX, LoaderCircle } from "lucide-vue-next";
import type { TraceRounds, TraceToolStep } from "../lib/topic-worktree-trace-api";
import { formatDuration } from "../lib/trace-format";
import ToolDetail from "./ToolDetail.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  steps: readonly TraceToolStep[];
  rounds?: TraceRounds;
  locale?: ThreadLocale | string;
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
type StepFilter = "all" | "failed" | "subagents";
const filter = ref<StepFilter>("all");
const openSteps = ref<Set<string>>(new Set());
const ROUND_STATE_LABELS: Record<string, [English: string, Chinese: string]> = {
  running: ["Running", "运行中"],
  active: ["Running", "运行中"],
  completed: ["Completed", "已完成"],
  done: ["Completed", "已完成"],
  cancelled: ["Cancelled", "已取消"],
  failed: ["Failed", "失败"],
  "waiting-human": ["Waiting for you", "等待你处理"],
  indeterminate: ["Unknown", "结果未知"],
};
function roundStateLabel(state: string): string {
  const labels = ROUND_STATE_LABELS[state];
  if (labels) return labels[zh.value ? 1 : 0];
  return state.split(/[-_]/).filter(Boolean).map((part) => part[0]?.toUpperCase() + part.slice(1)).join(" ");
}
function roundStateTone(state: string): string {
  if (state === "failed" || state === "cancelled") return "is-danger";
  if (state === "waiting-human") return "is-warning";
  if (state === "indeterminate") return "is-unknown";
  if (state === "running" || state === "active") return "is-running";
  if (state === "completed" || state === "done") return "is-success";
  return "";
}

function stepDepth(step: TraceToolStep): number {
  const byId = new Map(props.steps.map((entry) => [entry.toolCallId, entry]));
  const seen = new Set<string>();
  let depth = 0;
  let parent = step.parentToolCallId;
  while (parent && !seen.has(parent) && depth < 12) {
    seen.add(parent);
    depth += 1;
    parent = byId.get(parent)?.parentToolCallId;
  }
  return depth;
}

const rows = computed(() => props.steps.map((step) => ({ step, depth: stepDepth(step) })));
const isFailure = (status: string) => status === "error" || status === "failed";
const failedCount = computed(() => props.steps.filter((step) => isFailure(step.status)).length);
const subagentCount = computed(() => props.steps.filter((step) => step.isSubagent).length);
const filteredRows = computed(() => rows.value.filter(({ step }) =>
  filter.value === "failed" ? isFailure(step.status)
    : filter.value === "subagents" ? step.isSubagent
      : true,
));
const allExpanded = computed(() => filteredRows.value.length > 0 && filteredRows.value.every(({ step }) => openSteps.value.has(step.toolCallId)));
function onStepToggle(id: string, event: Event): void {
  const target = event.currentTarget as HTMLDetailsElement;
  const next = new Set(openSteps.value);
  if (target.open) next.add(id);
  else next.delete(id);
  openSteps.value = next;
}
function toggleAll(): void {
  openSteps.value = allExpanded.value ? new Set() : new Set(filteredRows.value.map(({ step }) => step.toolCallId));
}

function rowStyle(depth: number): Record<string, string> {
  const capped = Math.min(depth, 6);
  return {
    "--trace-indent": `${capped * 0.75}rem`,
    "--trace-indent-compact": `${capped * 0.375}rem`,
  };
}

function statusIcon(status: string) {
  if (status === "running" || status === "pending") return LoaderCircle;
  if (status === "success" || status === "completed") return CircleCheck;
  if (status === "error" || status === "failed" || status === "cancelled") return CircleX;
  return CircleDashed;
}

function statusClass(status: string): string {
  if (status === "running" || status === "pending") return "is-running";
  if (status === "success" || status === "completed") return "is-success";
  if (status === "error" || status === "failed" || status === "cancelled") return "is-danger";
  return "";
}
</script>

<template>
  <section class="group-trace" data-test="group-trace-timeline">
    <div v-if="rounds?.roundtable" class="trace-rounds" data-test="trace-rounds">
      <span>{{ t("traceRounds") }}</span>
      <strong>{{ rounds.currentRound ?? rounds.rounds }} / {{ rounds.rounds }}</strong>
      <span class="trace-round-state" :class="roundStateTone(rounds.state)" :data-state="rounds.state">{{ roundStateLabel(rounds.state) }}</span>
    </div>
    <h3 class="trace-section-title">{{ t("traceToolSteps") }}</h3>
    <p v-if="!steps.length" class="trace-note" data-test="trace-no-steps">{{ t("traceNoSteps") }}</p>
    <template v-else>
      <div class="trace-step-controls" data-test="trace-step-controls">
        <div class="trace-stats" data-test="trace-step-stats">
          <span>{{ steps.length }} {{ zh ? "步骤" : "steps" }}</span>
          <span class="is-danger">{{ failedCount }} {{ zh ? "失败" : "failed" }}</span>
          <span>{{ subagentCount }} {{ t("traceSubagents").toLowerCase() }}</span>
        </div>
        <button type="button" class="trace-control" data-test="trace-toggle-all" :aria-expanded="allExpanded" @click="toggleAll()">
          <ChevronRight :size="11" :class="{ 'is-open': allExpanded }" />
          {{ allExpanded ? (zh ? "全部收起" : "Collapse all") : (zh ? "全部展开" : "Expand all") }}
        </button>
      </div>
      <div v-if="failedCount || subagentCount" class="trace-filters" data-test="trace-step-filters">
        <button type="button" class="trace-filter" :class="{ 'is-active': filter === 'all' }" :aria-pressed="filter === 'all'" data-test="trace-filter-all" @click="filter = 'all'">{{ zh ? "全部" : "All" }}</button>
        <button v-if="failedCount" type="button" class="trace-filter" :class="{ 'is-active': filter === 'failed' }" :aria-pressed="filter === 'failed'" data-test="trace-filter-failed" @click="filter = 'failed'">{{ zh ? "仅失败" : "Failed" }}</button>
        <button v-if="subagentCount" type="button" class="trace-filter" :class="{ 'is-active': filter === 'subagents' }" :aria-pressed="filter === 'subagents'" data-test="trace-filter-subagents" @click="filter = 'subagents'">{{ zh ? "仅子代理" : "Subagents" }}</button>
      </div>
      <p v-if="!filteredRows.length" class="trace-note" data-test="trace-no-matches">{{ zh ? "没有符合当前筛选的步骤。" : "No steps match this filter." }}</p>
      <ol v-else class="trace-steps">
      <li
        v-for="{ step, depth } in filteredRows"
        :key="step.toolCallId"
        class="trace-step"
        :data-test="`trace-step-${step.toolCallId}`"
        :data-status="step.status"
        :class="{ 'is-danger': statusClass(step.status) === 'is-danger' }"
        :style="rowStyle(depth)"
      >
        <details class="trace-step-details" :open="openSteps.has(step.toolCallId)" @toggle="onStepToggle(step.toolCallId, $event)">
          <summary class="trace-step-summary">
            <ChevronRight :size="12" class="trace-step-chevron" aria-hidden="true" />
            <component :is="statusIcon(step.status)" :size="14" :class="['trace-step-state', statusClass(step.status), { spinning: step.status === 'running' }]" />
            <span v-if="step.isSubagent" class="trace-step-badge" :title="t('traceSubagents')"><Bot :size="11" /></span>
            <span class="trace-step-name">{{ step.toolName }}</span>
            <span v-if="step.summary" class="trace-step-summary-text">{{ step.summary }}</span>
            <span class="trace-step-meta">{{ step.kind }}</span>
            <span v-if="step.durationMs !== undefined" class="trace-step-meta">{{ formatDuration(step.durationMs) }}</span>
          </summary>
          <div class="trace-step-body">
            <ToolDetail :input="step.input" :output="step.output" />
          </div>
        </details>
      </li>
    </ol>
    </template>
  </section>
</template>

<style scoped>
.group-trace { display: grid; gap: 0.5rem; min-width: 0; }
.trace-section-title { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.trace-rounds { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; min-width: 0; color: var(--fg-muted); font-size: 0.75rem; }
.trace-rounds strong { color: var(--fg); font-variant-numeric: tabular-nums; }
.trace-round-state { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; font-size: 0.625rem; }
.trace-round-state.is-running { background: var(--accent-soft); color: var(--accent); }
.trace-round-state.is-success { color: var(--accent); }
.trace-round-state.is-danger { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.trace-round-state.is-warning { color: var(--warning, var(--accent)); }
.trace-round-state.is-unknown { color: var(--fg-muted); }
.trace-step-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.25rem; min-width: 0; }
.trace-stats, .trace-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; min-width: 0; color: var(--fg-muted); font-size: 0.625rem; }
.trace-stats .is-danger { color: var(--danger); }
.trace-control, .trace-filter { display: inline-flex; align-items: center; justify-content: center; gap: 0.1875rem; min-height: 1.75rem; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg-muted); padding: 0 0.4375rem; font: inherit; font-size: 0.625rem; font-weight: 600; cursor: pointer; }
.trace-control:hover, .trace-filter:hover { color: var(--fg); border-color: color-mix(in srgb, var(--fg) 18%, var(--border)); }
.trace-control > svg { transition: transform 140ms ease; }
.trace-control > svg.is-open { transform: rotate(90deg); }
.trace-filter.is-active { border-color: color-mix(in srgb, var(--accent) 38%, var(--border)); background: var(--accent-soft); color: var(--accent); }
.trace-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.trace-steps { display: grid; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.trace-step { min-width: 0; margin-left: min(var(--trace-indent, 0px), 2.25rem); overflow: hidden; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.trace-step.is-danger { border-color: color-mix(in srgb, var(--danger) 32%, var(--border)); background: color-mix(in srgb, var(--danger) 5%, var(--bg)); }
.trace-step-details { min-width: 0; }
.trace-step-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; min-width: 0; padding: 0.375rem 0.5rem; cursor: pointer; list-style: none; font-size: 0.75rem; }
.trace-step-summary::-webkit-details-marker { display: none; }
.trace-step-chevron { flex: none; color: var(--fg-muted); transition: transform 140ms ease; }
.trace-step-details[open] > .trace-step-summary .trace-step-chevron { transform: rotate(90deg); }
.trace-step-state { flex: none; }
.trace-step-state.is-running { color: var(--accent); }
.trace-step-state.is-success { color: var(--accent); }
.trace-step-state.is-danger { color: var(--danger); }
.trace-step-state.spinning { animation: trace-step-spin 1s linear infinite; }
@keyframes trace-step-spin { to { transform: rotate(360deg); } }
.trace-step-badge { display: grid; flex: none; place-items: center; width: 1.125rem; height: 1.125rem; border-radius: 0.25rem; background: var(--accent-soft); color: var(--accent); }
.trace-step-name { flex: 0 1 auto; min-width: 0; max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.trace-step-summary-text { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); }
.trace-step-meta { flex: none; color: var(--fg-muted); font-size: 0.625rem; }
.trace-step-body { padding: 0.5rem; border-top: 1px solid var(--border); }
@media (pointer: coarse), (max-width: 1023px) {
  .trace-control, .trace-filter { min-height: 2.75rem; padding: 0 0.625rem; }
  .trace-step-summary { min-height: 2.25rem; }
}
@media (max-width: 390px) {
  .trace-step { margin-left: min(var(--trace-indent-compact, 0px), 1.125rem); }
  .trace-step-summary { gap: 0.25rem; padding: 0.4375rem; }
  .trace-step-summary-text { flex-basis: 100%; order: 2; padding-left: 1.25rem; }
  .trace-step-meta { font-size: 0.5625rem; }
}
@media (prefers-reduced-motion: reduce) {
  .trace-step-chevron, .trace-control > svg { transition: none; }
  .trace-step-state.spinning { animation: none; }
}
</style>
