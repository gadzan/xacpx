<script setup lang="ts">
import type { TraceRunDetail } from "../lib/topic-worktree-trace-api";
import ConversationRunDetailContent from "./ConversationRunDetailContent.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  detail: TraceRunDetail;
  locale?: ThreadLocale | string;
  stopping?: boolean;
  canStop?: boolean;
}>();

const emit = defineEmits<{
  stop: [turnId: string];
  respond: [interactionId: string, answer: string];
  fork: [turnId: string];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
</script>

<template>
  <div class="group-run-detail" data-test="group-run-detail-content">
    <div v-if="detail.rounds?.roundtable" class="group-run-rounds" data-test="group-run-rounds">
      <span>{{ t("traceRounds") }}</span>
      <strong>{{ detail.rounds.currentRound ?? detail.rounds.rounds }} / {{ detail.rounds.rounds }}</strong>
      <span class="group-run-state">{{ detail.rounds.state }}</span>
      <span class="group-run-members">{{ detail.members.length }} {{ t("traceMembers").toLowerCase() }}</span>
    </div>
    <ConversationRunDetailContent
      :detail="detail"
      :locale="locale"
      :stopping="stopping"
      :can-stop="canStop"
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
.group-run-members { margin-left: auto; font-size: 0.6875rem; }
</style>
