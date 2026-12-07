<script setup lang="ts">
import { computed } from "vue";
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
      <span class="trace-round-state">{{ rounds.state }}</span>
    </div>
    <h3 class="trace-section-title">{{ t("traceToolSteps") }}</h3>
    <p v-if="!steps.length" class="trace-note" data-test="trace-no-steps">{{ t("traceNoSteps") }}</p>
    <ol v-else class="trace-steps">
      <li
        v-for="{ step, depth } in rows"
        :key="step.toolCallId"
        class="trace-step"
        :data-test="`trace-step-${step.toolCallId}`"
        :data-status="step.status"
        :style="{ marginLeft: `${Math.min(depth, 6) * 0.75}rem` }"
      >
        <details class="trace-step-details">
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
  </section>
</template>

<style scoped>
.group-trace { display: grid; gap: 0.5rem; min-width: 0; }
.trace-section-title { margin: 0; color: var(--fg-muted); font-size: 0.6875rem; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.trace-rounds { display: flex; align-items: center; gap: 0.375rem; color: var(--fg-muted); font-size: 0.75rem; }
.trace-rounds strong { color: var(--fg); font-variant-numeric: tabular-nums; }
.trace-round-state { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; font-size: 0.625rem; }
.trace-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
.trace-steps { display: grid; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.trace-step { min-width: 0; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.trace-step-details { min-width: 0; }
.trace-step-summary { display: flex; align-items: center; gap: 0.375rem; min-width: 0; padding: 0.375rem 0.5rem; cursor: pointer; list-style: none; font-size: 0.75rem; }
.trace-step-summary::-webkit-details-marker { display: none; }
.trace-step-chevron { flex: none; color: var(--fg-muted); transition: transform 140ms ease; }
.trace-step-details[open] > .trace-step-summary .trace-step-chevron { transform: rotate(90deg); }
.trace-step-state { flex: none; }
.trace-step-state.is-running { color: var(--accent); }
.trace-step-state.is-success { color: var(--accent); }
.trace-step-state.is-danger { color: var(--danger); }
.trace-step-badge { display: grid; flex: none; place-items: center; width: 1.125rem; height: 1.125rem; border-radius: 0.25rem; background: var(--accent-soft); color: var(--accent); }
.trace-step-name { flex: none; max-width: 10rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.trace-step-summary-text { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); }
.trace-step-meta { flex: none; color: var(--fg-muted); font-size: 0.625rem; }
.trace-step-body { padding: 0.5rem; border-top: 1px solid var(--border); }
@media (prefers-reduced-motion: reduce) {
  .trace-step-chevron { transition: none; }
}
</style>
