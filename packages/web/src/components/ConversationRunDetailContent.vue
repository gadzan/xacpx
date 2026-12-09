<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { CircleStop, Clock3, CircleCheck, CircleX, CircleDashed, GitFork, LoaderCircle, MessageSquare, Hourglass, ShieldAlert, UserRound } from "lucide-vue-next";
import type { TraceRunDetail } from "../lib/topic-worktree-trace-api";
import { formatDuration, formatTime, usageChips } from "../lib/trace-format";
import GroupTraceTimeline from "./GroupTraceTimeline.vue";
import BotAvatar from "./BotAvatar.vue";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  detail: TraceRunDetail;
  locale?: ThreadLocale | string;
  stopping?: boolean;
  canStop?: boolean;
  hideRoundsHeader?: boolean;
  respondingIds?: ReadonlySet<string>;
}>();

const emit = defineEmits<{
  stop: [turnId: string];
  respond: [interactionId: string, answer: string];
  fork: [turnId: string];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const answers = ref<Record<string, string>>({});
const submittedInteractions = ref<Set<string>>(new Set());
const composingAnswer = ref("");
const localeCode = computed(() => resolveThreadLocale(props.locale));
const zh = computed(() => localeCode.value === "zh");
const chips = computed(() => usageChips(props.detail.usage, localeCode.value));
const duration = computed(() => formatDuration(props.detail.turn.durationMs));
const members = computed(() => props.detail.members);
const leadMemberId = computed(() => members.value.find((member) => member.role === "lead")?.memberId);
const running = computed(() => props.detail.turn.status === "running" || props.detail.turn.status === "accepted" || props.detail.turn.status === "waiting-human");

function isResponding(interactionId: string): boolean {
  return props.respondingIds ? props.respondingIds.has(interactionId) : submittedInteractions.value.has(interactionId);
}

function submit(interactionId: string): void {
  const answer = (answers.value[interactionId] ?? "").trim();
  if (!answer || isResponding(interactionId)) return;
  if (!props.respondingIds) {
    submittedInteractions.value = new Set([...submittedInteractions.value, interactionId]);
    answers.value[interactionId] = "";
  }
  emit("respond", interactionId, answer);
}

function permission(interactionId: string, answer: string): void {
  if (isResponding(interactionId)) return;
  if (!props.respondingIds) {
    submittedInteractions.value = new Set([...submittedInteractions.value, interactionId]);
  }
  emit("respond", interactionId, answer);
}

function onAnswerKeydown(event: KeyboardEvent, interactionId: string): void {
  if (event.key !== "Enter") return;
  if (event.isComposing || composingAnswer.value === interactionId) {
    event.stopPropagation();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  submit(interactionId);
}

const STATUS_LABELS: Record<string, [English: string, Chinese: string]> = {
  accepted: ["Accepted", "已受理"],
  routing: ["Routing", "路由中"],
  running: ["Running", "运行中"],
  paused: ["Paused", "已暂停"],
  blocked: ["Blocked", "已阻塞"],
  "waiting-human": ["Waiting for you", "等待你处理"],
  completed: ["Completed", "已完成"],
  failed: ["Failed", "失败"],
  cancelled: ["Cancelled", "已取消"],
  indeterminate: ["Unknown", "结果未知"],
  queued: ["Queued", "排队中"],
  waiting: ["Waiting", "等待中"],
  pending: ["Pending", "待处理"],
};

function statusLabel(status: string): string {
  const labels = STATUS_LABELS[status];
  if (labels) return labels[zh.value ? 1 : 0];
  return status.split(/[-_]/).filter(Boolean).map((part) => part[0]?.toUpperCase() + part.slice(1)).join(" ");
}

function statusTone(status: string): string {
  if (status === "failed" || status === "cancelled") return "is-danger";
  if (status === "waiting-human" || status === "waiting") return "is-warning";
  if (status === "indeterminate") return "is-unknown";
  if (status === "running" || status === "accepted") return "is-running";
  if (status === "completed") return "is-success";
  return "";
}

function statusGlyph(status: string) {
  if (status === "running" || status === "accepted") return LoaderCircle;
  if (status === "completed") return CircleCheck;
  if (status === "failed" || status === "cancelled") return CircleX;
  if (status === "waiting-human" || status === "waiting" || status === "pending") return Hourglass;
  if (status === "indeterminate") return ShieldAlert;
  return CircleDashed;
}

function roleLabel(role: string): string {
  if (role === "lead") return zh.value ? "主持" : "Lead";
  if (role === "member") return zh.value ? "成员" : "Member";
  if (role === "observer") return zh.value ? "观察者" : "Observer";
  return role;
}

watch(
  () => `${props.detail.turn.id}|${props.detail.pendingInteractions.map((interaction) => interaction.id).join(",")}`,
  (nextKey, previousKey) => {
    const nextTurn = nextKey.split("|", 1)[0];
    const prevTurn = previousKey?.split("|", 1)[0];
    if (nextTurn !== prevTurn) {
      answers.value = {};
    } else {
      const liveIds = new Set(props.detail.pendingInteractions.map((interaction) => interaction.id));
      for (const key of Object.keys(answers.value)) {
        if (!liveIds.has(key)) delete answers.value[key];
      }
    }
    submittedInteractions.value = new Set();
    composingAnswer.value = "";
  },
);
</script>

<template>
  <div class="run-detail" data-test="conversation-run-detail">
    <section class="run-summary" data-test="run-detail-summary">
      <div class="run-summary-main">
        <span class="run-state" :class="statusTone(detail.turn.status)" :data-state="detail.turn.status">
          <component :is="statusGlyph(detail.turn.status)" :size="12" :class="{ spinning: detail.turn.status === 'running' || detail.turn.status === 'accepted' }" />
          {{ statusLabel(detail.turn.status) }}
        </span>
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
        <li v-for="member in members" :key="member.workItemId" class="run-member" data-test="run-member">
          <BotAvatar :name="member.name" :size="20" static />
          <span class="run-member-name">{{ member.name }}</span>
          <span class="run-member-role" :class="{ 'is-lead': member.role === 'lead' || member.memberId === leadMemberId }">
            <UserRound v-if="member.role === 'lead' || member.memberId === leadMemberId" :size="10" />
            {{ roleLabel(member.role) }}
          </span>
          <span class="run-member-state" :class="statusTone(member.status)" :data-state="member.status">
            <component :is="statusGlyph(member.status)" :size="10" :class="{ spinning: member.status === 'running' || member.status === 'accepted' }" />
            {{ statusLabel(member.status) }}
          </span>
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
          <button type="button" class="run-action" :data-test="`run-approve-${interaction.id}`" :disabled="isResponding(interaction.id) || stopping" @click="permission(interaction.id, 'allow_once')">{{ t("traceApprove") }}</button>
          <button type="button" class="run-action is-danger" :data-test="`run-reject-${interaction.id}`" :disabled="isResponding(interaction.id) || stopping" @click="permission(interaction.id, 'reject_once')">{{ t("traceReject") }}</button>
        </div>
        <form v-else class="run-answer" @submit.prevent="submit(interaction.id)">
          <input
            v-model="answers[interaction.id]"
            :data-test="`run-answer-${interaction.id}`"
            :aria-label="t('traceRespond')"
            :disabled="stopping || isResponding(interaction.id)"
            @compositionstart="composingAnswer = interaction.id"
            @compositionend="composingAnswer = ''"
            @keydown="onAnswerKeydown($event, interaction.id)"
          />
          <button type="submit" class="run-action" :data-test="`run-respond-${interaction.id}`" :disabled="!answers[interaction.id]?.trim() || isResponding(interaction.id) || stopping">
            <LoaderCircle v-if="isResponding(interaction.id)" :size="12" class="spinning" />
            {{ isResponding(interaction.id) ? (props.respondingIds ? (zh ? "发送中…" : "Sending…") : (zh ? "已发送" : "Sent")) : t("traceRespond") }}
          </button>
        </form>
      </div>
    </section>

    <GroupTraceTimeline :steps="detail.toolSteps" :rounds="hideRoundsHeader ? undefined : detail.rounds" :locale="locale" />
  </div>
</template>

<style scoped>
.run-detail { display: grid; gap: 0.75rem; min-width: 0; padding: 0.75rem; }
.run-summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
.run-summary-main, .run-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; }
.run-state { display: inline-flex; align-items: center; gap: 0.25rem; max-width: 100%; border-radius: 999px; background: var(--fill-strong); padding: 0.125rem 0.5rem; color: var(--fg); font-size: 0.6875rem; font-weight: 700; letter-spacing: 0.02em; }
.run-state.is-running { background: var(--accent-soft); color: var(--accent); }
.run-state.is-success { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.run-state.is-danger { background: color-mix(in srgb, var(--danger) 14%, transparent); color: var(--danger); }
.run-state.is-warning { background: color-mix(in srgb, var(--warning, var(--accent)) 15%, transparent); color: var(--warning, var(--accent)); }
.run-state.is-unknown { background: var(--fill-strong); color: var(--fg-muted); }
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
.run-member { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; min-width: 0; overflow: hidden; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); padding: 0.375rem 0.5rem; font-size: 0.75rem; }
.run-member > .bot-avatar { flex: none; }
.run-member-name { min-width: 0; max-width: 12rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.run-member-role, .run-member-meta { color: var(--fg-muted); font-size: 0.6875rem; }
.run-member-role.is-lead { display: inline-flex; align-items: center; gap: 0.125rem; border-radius: 999px; background: var(--accent-soft); color: var(--accent); padding: 0.0625rem 0.375rem; font-weight: 700; }
.run-member-state { display: inline-flex; align-items: center; gap: 0.1875rem; min-width: 0; max-width: 100%; border-radius: 999px; background: var(--fill-strong); padding: 0 0.375rem; color: var(--fg-muted); font-size: 0.625rem; }
.run-member-state.is-running { background: var(--accent-soft); color: var(--accent); }
.run-member-state.is-success { color: var(--accent); }
.run-member-state.is-danger { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.run-member-state.is-warning { color: var(--warning, var(--accent)); }
.run-member-state.is-unknown { color: var(--fg-muted); }
.run-chips { display: flex; flex-wrap: wrap; gap: 0.25rem; }
.run-chip { border: 1px solid var(--border); border-radius: 999px; background: var(--bg); padding: 0.125rem 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; }
.run-chip b { color: var(--fg); font-weight: 600; }
.run-pending-item { display: grid; gap: 0.375rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); padding: 0.5rem; }
.run-pending-item p { margin: 0; font-size: 0.75rem; line-height: 1.45; }
.run-permission-actions, .run-answer { display: flex; flex-wrap: wrap; gap: 0.375rem; }
.run-answer input { min-width: 0; flex: 1 1 10rem; min-height: 1.875rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.75rem; }
.spinning { animation: run-detail-spin 1s linear infinite; }
@keyframes run-detail-spin { to { transform: rotate(360deg); } }
@media (pointer: coarse), (max-width: 1023px) {
  .run-action { min-height: 2.75rem; min-width: 2.75rem; }
  .run-answer input, .run-answer .run-action, .run-permission-actions .run-action { min-height: 2.75rem; }
}
@media (max-width: 640px) {
  .run-detail { padding: 0.625rem; }
  .run-member-name { max-width: 8rem; }
}
@media (max-width: 390px) {
  .run-member { padding: 0.375rem; }
  .run-member-meta { font-size: 0.625rem; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
</style>
