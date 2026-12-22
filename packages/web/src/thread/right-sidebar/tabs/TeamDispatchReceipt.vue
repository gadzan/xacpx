<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  CircleAlert,
  CircleCheck,
  CircleX,
  LoaderCircle,
  Send,
  Square,
} from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import { avatarForThread } from "../../../lib/bot-avatar-state";
import {
  dispatchMemberScope,
  dispatchMemberScopeKey,
  memberScopeKey,
  type TeamDispatch,
  type TeamDispatchStatus,
  type TeamMember,
} from "../../team-client";
import BotAvatar from "../../../components/BotAvatar.vue";

const props = withDefaults(defineProps<{
  dispatch?: TeamDispatch | null;
  member?: TeamMember | null;
  store?: ThreadEngine | null;
  thread?: Thread | null;
  locale?: string;
}>(), {
  dispatch: null,
  member: null,
  store: null,
  thread: null,
  locale: "en",
});

const emit = defineEmits<{
  inspect: [dispatch: TeamDispatch];
}>();

const { t: i18nT, locale: i18nLocale } = useI18n();
const localeCode = computed(() => (
  String(props.locale ?? i18nLocale.value ?? "en").toLowerCase().startsWith("zh") ? "zh-CN" : "en"
));
const tr = (key: string, params: Record<string, unknown> = {}): string =>
  i18nT(`teamMember.${key}`, params, { locale: localeCode.value });

const dispatch = computed<TeamDispatch | null>(() => props.dispatch ?? null);
const summaryExpanded = ref(false);
watch(() => dispatch.value?.id, () => { summaryExpanded.value = false; });

const memberScope = computed<ThreadScope | null>(() => (
  dispatch.value?.instanceId && dispatch.value.memberThreadId
    ? dispatchMemberScope(dispatch.value)
    : null
));
const resolvedThread = computed<Thread | null>(() => (
  props.thread
  ?? (props.store && memberScope.value ? props.store.pane(memberScope.value)?.thread ?? null : null)
));
const matchedMember = computed<TeamMember | null>(() => {
  const member = props.member;
  const current = dispatch.value;
  if (!member || !current) return null;
  if (member.memberThreadId !== current.memberThreadId) return null;
  const dispatchInstance = current.memberInstanceId?.trim();
  if (!dispatchInstance) return member.instanceId === current.instanceId ? member : null;
  return memberScopeKey(member) === dispatchMemberScopeKey(current) ? member : null;
});
const memberName = computed(() => (
  matchedMember.value?.label?.trim()
  || resolvedThread.value?.title?.trim()
  || dispatch.value?.memberThreadId
  || tr("receipt.unavailable")
));
const avatar = computed(() => {
  const thread = resolvedThread.value;
  if (!thread) return undefined;
  const events = props.store && memberScope.value ? props.store.pane(memberScope.value)?.events ?? [] : [];
  return avatarForThread(thread, events);
});
const driver = computed(() => {
  const thread = resolvedThread.value;
  if (!thread) return "";
  return thread.switchTarget?.agent
    ?? thread.executionDriver
    ?? (props.store && memberScope.value
      ? props.store.driverForThread(thread, memberScope.value.instanceId)
      : "")
    ?? "";
});
const statusIcon = computed(() => {
  const icons: Record<TeamDispatchStatus, unknown> = {
    delivered: Send,
    running: LoaderCircle,
    needs_approval: CircleAlert,
    completed: CircleCheck,
    failed: CircleX,
    stopped: Square,
  };
  const status = dispatch.value?.status;
  return (status ? icons[status] : undefined) ?? Send;
});
const summary = computed(() => dispatch.value?.resultSummary?.trim() ?? "");
const errorText = computed(() => {
  const reason = dispatch.value?.error?.trim();
  if (reason) return reason;
  if (dispatch.value?.status === "failed" || dispatch.value?.status === "stopped") return tr("receipt.noReason");
  return "";
});
const promptPreview = computed(() => dispatch.value?.promptPreview?.trim() || dispatch.value?.memberThreadId || "");

function toggleSummary(): void {
  summaryExpanded.value = !summaryExpanded.value;
}
</script>

<template>
  <article
    v-if="dispatch"
    class="team-dispatch-receipt"
    data-test="team-dispatch-receipt"
    :data-status="dispatch.status"
    role="status"
    aria-live="polite"
  >
    <header class="team-dispatch-head" data-test="team-dispatch-receipt-header">
      <div class="team-dispatch-target">
        <span class="team-dispatch-sent">{{ tr("receipt.sentTo") }}</span>
        <span class="team-dispatch-avatar" data-test="team-dispatch-receipt-avatar">
          <BotAvatar
            :avatar="avatar"
            :driver="driver"
            :name="memberName"
            :size="18"
            static
          />
        </span>
        <span class="team-dispatch-member" data-test="team-dispatch-receipt-member" :title="memberName">{{ memberName }}</span>
      </div>
      <div class="team-dispatch-status-wrap">
        <Transition name="receipt-status" mode="out-in">
          <span
            :key="dispatch.status"
            class="team-dispatch-status"
            :class="`is-${dispatch.status}`"
            data-test="team-dispatch-receipt-status"
            :data-status="dispatch.status"
          >
            <component
              :is="statusIcon"
              :size="13"
              :class="{ 'is-spinning': dispatch.status === 'running' }"
              aria-hidden="true"
            />
            <span>{{ tr(`receipt.status.${dispatch.status}`) }}</span>
          </span>
        </Transition>
      </div>
      <button
        type="button"
        class="team-dispatch-inspect"
        data-test="team-dispatch-receipt-inspect"
        :aria-label="`${tr('receipt.view')} ${memberName}`"
        :title="tr('receipt.view')"
        @click="emit('inspect', dispatch)"
      >{{ tr("receipt.view") }}</button>
    </header>

    <p class="team-dispatch-preview" data-test="team-dispatch-receipt-preview" :title="promptPreview">
      {{ promptPreview }}
    </p>

    <div v-if="dispatch.status === 'completed' && summary" class="team-dispatch-summary-row">
      <button
        type="button"
        class="team-dispatch-summary-toggle"
        data-test="team-dispatch-receipt-toggle-summary"
        :aria-expanded="summaryExpanded"
        @click="toggleSummary"
      >{{ summaryExpanded ? tr("receipt.hideSummary") : tr("receipt.showSummary") }}</button>
      <p
        v-if="summaryExpanded"
        class="team-dispatch-summary"
        data-test="team-dispatch-receipt-summary"
      >{{ summary }}</p>
    </div>

    <p
      v-if="errorText"
      class="team-dispatch-error"
      data-test="team-dispatch-receipt-error"
    >{{ errorText }}</p>
  </article>
  <article
    v-else
    class="team-dispatch-receipt is-unavailable"
    data-test="team-dispatch-receipt"
    data-status="unavailable"
    role="status"
    aria-live="polite"
  >
    <p class="team-dispatch-preview" data-test="team-dispatch-receipt-unavailable">{{ tr("receipt.unavailable") }}</p>
  </article>
</template>

<style scoped>
.team-dispatch-receipt {
  display: flex;
  min-width: 0;
  min-height: 6rem;
  flex-direction: column;
  gap: 0.375rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-card);
  background: var(--raised);
  color: var(--fg);
}
.team-dispatch-head {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  min-height: 1.5rem;
}
.team-dispatch-target {
  display: flex;
  min-width: 0;
  flex: 1;
  align-items: center;
  gap: 0.3125rem;
}
.team-dispatch-sent {
  flex: none;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  white-space: nowrap;
}
.team-dispatch-avatar {
  display: grid;
  width: 18px;
  height: 18px;
  flex: none;
  place-items: center;
}
.team-dispatch-member {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  font-weight: 600;
}
.team-dispatch-status-wrap {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  min-width: 5.25rem;
  min-height: 1.25rem;
}
.team-dispatch-status {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  white-space: nowrap;
}
.team-dispatch-status.is-running { color: rgb(var(--c-run)); }
.team-dispatch-status.is-needs_approval { color: rgb(var(--c-warn)); }
.team-dispatch-status.is-completed { color: rgb(var(--c-run)); }
.team-dispatch-status.is-failed { color: rgb(var(--c-danger-text)); }
.team-dispatch-status.is-delivered { color: var(--fg-muted); }
.team-dispatch-status.is-stopped { color: var(--fg-muted); }
.team-dispatch-inspect {
  flex: none;
  min-height: 28px;
  padding: 0.25rem 0.5rem;
  border: 1px solid var(--hairline);
  border-radius: var(--r-btn);
  background: var(--surface);
  color: var(--fg);
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}
.team-dispatch-inspect:hover { background: var(--fill-hover); }
.team-dispatch-inspect:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.team-dispatch-preview {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
}
.team-dispatch-summary-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.375rem; }
.team-dispatch-summary-toggle {
  padding: 0;
  border: 0;
  background: transparent;
  color: rgb(var(--c-accent-text));
  font: inherit;
  font-size: 0.6875rem;
  text-decoration: underline;
  cursor: pointer;
}
.team-dispatch-summary-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.team-dispatch-summary {
  margin: 0;
  flex-basis: 100%;
  color: var(--fg);
  font-size: 0.75rem;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.team-dispatch-error {
  margin: 0;
  color: rgb(var(--c-danger-text));
  font-size: 0.6875rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}
.receipt-status-enter-active,
.receipt-status-leave-active {
  transition: opacity 140ms var(--ease), transform 140ms var(--ease);
}
.receipt-status-enter-from { opacity: 0; transform: translateY(2px); }
.receipt-status-leave-to { opacity: 0; transform: translateY(-2px); }
.is-spinning { animation: dispatch-receipt-spin 900ms linear infinite; }
@keyframes dispatch-receipt-spin { to { transform: rotate(360deg); } }
@media (pointer: coarse) {
  .team-dispatch-inspect { min-height: 44px; }
  .team-dispatch-summary-toggle { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .receipt-status-enter-active,
  .receipt-status-leave-active { transition: none; }
  .is-spinning { animation: none; }
}
</style>
