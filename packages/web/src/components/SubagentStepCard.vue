<script setup lang="ts">
import { computed } from "vue";
import { Bot, ChevronRight, LoaderCircle } from "lucide-vue-next";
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
      <LoaderCircle v-if="running" :size="14" class="spinning subagent-state" />
      <Bot v-else :size="14" class="subagent-state" />
      <strong class="subagent-title">{{ subagent.title }}</strong>
      <span class="subagent-status">{{ subagent.status }}</span>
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
.subagent-card { display: grid; gap: 0.375rem; min-width: 0; border: 1px solid var(--border); border-radius: 0.625rem; background: var(--surface); padding: 0.5rem 0.625rem; }
.subagent-head { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.subagent-state { flex: none; color: var(--accent); }
.subagent-title { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.8125rem; }
.subagent-status, .subagent-depth, .subagent-duration { flex: none; color: var(--fg-muted); font-size: 0.6875rem; }
.subagent-status { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; }
.subagent-parent { margin: 0; color: var(--fg-muted); font-family: var(--font-mono); font-size: 0.625rem; }
.subagent-steps { display: grid; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.subagent-step { border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); }
.subagent-step summary { display: flex; align-items: center; gap: 0.375rem; padding: 0.375rem 0.5rem; cursor: pointer; list-style: none; font-size: 0.75rem; }
.subagent-step summary::-webkit-details-marker { display: none; }
.subagent-chevron { flex: none; color: var(--fg-muted); transition: transform 140ms ease; }
.subagent-step details[open] .subagent-chevron { transform: rotate(90deg); }
.subagent-step-name { flex: none; font-weight: 600; }
.subagent-step-status { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-muted); }
.subagent-step-meta { flex: none; color: var(--fg-muted); font-size: 0.625rem; }
.subagent-step-body { padding: 0.5rem; border-top: 1px solid var(--border); }
.subagent-empty { margin: 0; color: var(--fg-muted); font-size: 0.75rem; }
@media (prefers-reduced-motion: reduce) {
  .subagent-chevron { transition: none; }
}
</style>
