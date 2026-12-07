<script setup lang="ts">
import { computed, ref } from "vue";
import { CircleStop, Clock3, GitFork, LoaderCircle, MessageSquare } from "lucide-vue-next";
import type { TraceRunDetail } from "../lib/topic-worktree-trace-api";
import { formatDuration, formatTime, usageChips } from "../lib/trace-format";
import GroupTraceTimeline from "./GroupTraceTimeline.vue";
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
const answers = ref<Record<string, string>>({});
const localeCode = computed(() => resolveThreadLocale(props.locale));
const chips = computed(() => usageChips(props.detail.usage, localeCode.value));
const duration = computed(() => formatDuration(props.detail.turn.durationMs));
const members = computed(() => props.detail.members);
const running = computed(() => props.detail.turn.status === "running" || props.detail.turn.status === "accepted" || props.detail.turn.status === "waiting-human");

function submit(interactionId: string): void {
  const answer = (answers.value[interactionId] ?? "").trim();
  if (!answer) return;
  emit("respond", interactionId, answer);
  answers.value[interactionId] = "";
}

function permission(interactionId: string, answer: string): void {
  emit("respond", interactionId, answer);
}
</script>

<template>
  <div class="run-detail" data-test="conversation-run-detail">
    <section class="run-summary" data-test="run-detail-summary">
      <div class="run-summary-main">
        <span class="run-state" :data-state="detail.turn.status">{{ detail.turn.status }}</span>
        <span v-if="duration" class="run-meta"><Clock3 :size="12" /> {{ t("traceDuration") }} {{ duration }}</span>
        <span v-if="detail.turn.createdAt" class="run-meta">{{ formatTime(detail.turn.createdAt, localeCode) }}</span>
      </div>
      <div class="run-actions">
        <button type="button" class="run-action" data-test="run-fork" @click="emit('fork', detail.turn.id)">
          <GitFork :size="13" /> {{ t("forkFromHere") }}
        </button>
        <button
          v-if="canStop && running"
          type="button"
          class="run-action is-danger"
          data-test="run-stop"
          :disabled="stopping"
          @click="emit('stop', detail.turn.id)"
        >
          <LoaderCircle v-if="stopping" :size="13" class="spinning" />
          <CircleStop v-else :size="13" />
          {{ stopping ? t("traceStopping") : t("traceStop") }}
        </button>
      </div>
    </section>

    <section v-if="members.length" class="run-members" data-test="run-members">
      <h3>{{ t("traceMembers") }}</h3>
      <ul>
        <li v-for="member in members" :key="member.workItemId" data-test="run-member">
          <span class="run-member-name">{{ member.name }}</span>
          <span class="run-member-role">{{ member.role }}</span>
          <span class="run-member-state" :data-state="member.status">{{ member.status }}</span>
          <span v-if="member.round > 1" class="run-member-meta">{{ t("traceRound") }} {{ member.round }}</span>
          <span v-if="member.durationMs !== undefined" class="run-member-meta">{{ formatDuration(member.durationMs) }}</span>
        </li>
      </ul>
    </section>

    <section v-if="chips.length" class="run-usage" data-test="run-usage">
      <h3>{{ t("traceUsage") }}</h3>
      <div class="run-chips">
        <span v-for="chip in chips" :key="chip.label" class="run-chip"><b>{{ chip.label }}</b> {{ chip.value }}</span>
      </div>
    </section>

    <section v-if="detail.pendingInteractions.length" class="run-pending" data-test="run-pending">
      <h3><MessageSquare :size="12" /> {{ t("tracePending") }}</h3>
      <div v-for="interaction in detail.pendingInteractions" :key="interaction.id" class="run-pending-item" :data-test="`run-interaction-${interaction.id}`">
        <p>{{ interaction.prompt }}</p>
        <div v-if="interaction.kind === 'permission' || interaction.kind === 'approval'" class="run-permission-actions">
          <button type="button" class="run-action" :data-test="`run-approve-${interaction.id}`" @click="permission(interaction.id, 'allow_once')">{{ t("traceApprove") }}</button>
          <button type="button" class="run-action is-danger" :data-test="`run-reject-${interaction.id}`" @click="permission(interaction.id, 'reject_once')">{{ t("traceReject") }}</button>
        </div>
        <form v-else class="run-answer" @submit.prevent="submit(interaction.id)">
          <input v-model="answers[interaction.id]" :data-test="`run-answer-${interaction.id}`" :aria-label="t('traceRespond')" :disabled="stopping" />
          <button type="submit" class="run-action" :data-test="`run-respond-${interaction.id}`" :disabled="!answers[interaction.id]?.trim()">{{ t("traceRespond") }}</button>
        </form>
      </div>
    </section>

    <GroupTraceTimeline :steps="detail.toolSteps" :rounds="detail.rounds" :locale="locale" />
  </div>
</template>

<style scoped>
.run-detail { display: grid; gap: 0.75rem; min-width: 0; padding: 0.75rem; }
.run-summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
.run-summary-main, .run-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.run-state { border-radius: 999px; background: var(--fill-strong); padding: 0.125rem 0.5rem; color: var(--fg); font-size: 0.6875rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; }
.run-state[data-state="running"], .run-state[data-state="accepted"] { background: var(--accent-soft); color: var(--accent); }
.run-state[data-state="failed"], .run-state[data-state="cancelled"] { background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }
.run-meta { display: inline-flex; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.run-action {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 1.875rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
}
.run-action.is-danger { border-color: color-mix(in srgb, var(--danger) 40%, var(--border)); color: var(--danger); }
.run-action:disabled { opacity: 0.55; cursor: default; }
.run-members h3, .run-usage h3, .run-pending h3 { display: flex; align-items: center; gap: 0.25rem; margin: 0 0 0.375rem; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; }
.run-members ul { display: grid; gap: 0.25rem; margin: 0; padding: 0; list-style: none; }
.run-members li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); padding: 0.375rem 0.5rem; font-size: 0.75rem; }
.run-member-name { font-weight: 600; }
.run-member-role, .run-member-meta { color: var(--fg-muted); font-size: 0.6875rem; }
.run-member-state { border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; color: var(--fg-muted); font-size: 0.625rem; }
.run-chips { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.run-chip { border: 1px solid var(--border); border-radius: 999px; background: var(--bg); padding: 0.125rem 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; }
.run-chip b { color: var(--fg); font-weight: 600; }
.run-pending-item { display: grid; gap: 0.375rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); padding: 0.5rem; }
.run-pending-item p { margin: 0; font-size: 0.75rem; line-height: 1.45; }
.run-permission-actions, .run-answer { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.run-answer input { min-width: 0; flex: 1 1 10rem; min-height: 1.875rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.75rem; }
@media (max-width: 640px) {
  .run-detail { padding: 0.625rem; }
}
</style>
