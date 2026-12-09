<script setup lang="ts">
import { computed } from "vue";
import type { TraceRunDetail } from "../lib/topic-worktree-trace-api";
import ConversationRunDetailContent from "./ConversationRunDetailContent.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  detail: TraceRunDetail;
  locale?: ThreadLocale | string;
  stopping?: boolean;
  canStop?: boolean;
  respondingIds?: ReadonlySet<string>;
}>();

const emit = defineEmits<{
  stop: [turnId: string];
  respond: [interactionId: string, answer: string];
  fork: [turnId: string];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const zh = () => resolveThreadLocale(props.locale) === "zh";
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
  if (labels) return labels[zh() ? 1 : 0];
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
const runningMembers = computed(() => props.detail.members.filter((member) => member.status === "running" || member.status === "accepted").length);
const completedMembers = computed(() => props.detail.members.filter((member) => member.status === "completed").length);
</script>

<template>
  <div class="group-run-detail" data-test="group-run-detail-content">
    <div v-if="detail.rounds?.roundtable" class="group-run-rounds" data-test="group-run-rounds">
      <span>{{ t("traceRounds") }}</span>
      <strong>{{ detail.rounds.currentRound ?? detail.rounds.rounds }} / {{ detail.rounds.rounds }}</strong>
      <span class="group-run-state" :class="roundStateTone(detail.rounds.state)" :data-state="detail.rounds.state">{{ roundStateLabel(detail.rounds.state) }}</span>
      <span class="group-run-members">{{ detail.members.length }} {{ t("traceMembers").toLowerCase() }}</span>
      <span class="group-run-metric is-running">{{ runningMembers }} {{ zh() ? "运行中" : "running" }}</span>
      <span class="group-run-metric is-success">{{ completedMembers }} {{ zh() ? "已完成" : "completed" }}</span>
    </div>
    <ConversationRunDetailContent
      :detail="detail"
      :locale="locale"
      :stopping="stopping"
      :can-stop="canStop"
      :responding-ids="respondingIds"
      hide-rounds-header
      @stop="emit('stop', $event)"
      @respond="(id, answer) => emit('respond', id, answer)"
      @fork="emit('fork', $event)"
    />
  </div>
</template>

<style scoped>
.group-run-detail { display: grid; min-width: 0; }
.group-run-rounds { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin: 0.75rem 0.75rem 0; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); padding: 0.375rem 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.group-run-rounds strong { color: var(--fg); font-variant-numeric: tabular-nums; }
.group-run-state { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; font-size: 0.625rem; }
.group-run-state.is-running { background: var(--accent-soft); color: var(--accent); }
.group-run-state.is-success { color: var(--accent); }
.group-run-state.is-danger { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.group-run-state.is-warning { color: var(--warning, var(--accent)); }
.group-run-state.is-unknown { color: var(--fg-muted); }
.group-run-members { margin-left: auto; font-size: 0.6875rem; }
.group-run-metric { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; font-size: 0.625rem; }
.group-run-metric.is-running { background: var(--accent-soft); color: var(--accent); }
.group-run-metric.is-success { color: var(--accent); }
@media (max-width: 500px) {
  .group-run-rounds { margin: 0.625rem 0.625rem 0; }
  .group-run-members { margin-left: 0; }
}
</style>
