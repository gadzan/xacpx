<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, ChevronDown, Clock3, Folder, Send } from "lucide-vue-next";
import type { AgentMessageView } from "../lib/turn-parts";
import BotAvatar from "./BotAvatar.vue";

const props = withDefaults(defineProps<{ message: AgentMessageView; anchored?: boolean }>(), { anchored: false });
const { t, locale } = useI18n();
const sent = computed(() => props.message.direction === "sent");
const peerName = computed(() => props.message.peer.displayName || props.message.peer.handle);
const expanded = ref(false);
const bodyRef = ref<HTMLElement | null>(null);
const collapsible = computed(() => props.message.text.length > 420 || props.message.text.split(/\r?\n/).length > 6);
const bodyStyle = computed(() => {
  if (!collapsible.value) return undefined;
  return { maxHeight: expanded.value ? `${bodyRef.value?.scrollHeight || 20_000}px` : "8.25rem" };
});
const toggleLabel = computed(() => {
  const zh = String(locale.value).toLowerCase().startsWith("zh");
  return expanded.value ? (zh ? "收起" : "Show less") : (zh ? "展开全文" : "Show more");
});
async function toggleExpanded(): Promise<void> {
  if (expanded.value && bodyRef.value) bodyRef.value.style.maxHeight = `${bodyRef.value.scrollHeight}px`;
  if (expanded.value) await nextTick();
  expanded.value = !expanded.value;
}
const duration = computed(() => {
  const ms = props.message.durationMs;
  if (typeof ms !== "number") return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
});
const pill = computed(() => {
  const { completion, completionStatus } = props.message;
  if (sent.value && completion && completion !== "none") {
    if (completionStatus === "completed") return { key: "msg-status-completed", icon: CheckCircle2, cls: "text-accent-text", pulse: false };
    if (completionStatus === "failed" || completionStatus === "cancelled") return { key: "msg-status-failed", icon: AlertCircle, cls: "text-danger-text", pulse: false };
    return { key: "msg-status-waiting", icon: Clock3, cls: "text-fg-muted", pulse: true };
  }
  if (props.message.status === "failed") return { key: "msg-status-failed", icon: AlertCircle, cls: "text-danger-text", pulse: false };
  if (props.message.status === "sending") return { key: "msg-status-sending", icon: Send, cls: "text-fg-muted", pulse: true };
  if (props.message.status === "delivered") return { key: "msg-status-delivered", icon: CheckCircle2, cls: "text-accent-text", pulse: false };
  if (sent.value) return { key: "msg-status-sent", icon: CheckCircle2, cls: "text-fg-muted", pulse: false };
  return null;
});
const pillLabel = computed(() => {
  const key = pill.value?.key;
  if (!key) return "";
  const labels: Record<string, string> = {
    "msg-status-completed": t("agentMessage.completed"),
    "msg-status-failed": t("agentMessage.failed"),
    "msg-status-waiting": t("agentMessage.waitingForCompletion"),
    "msg-status-sending": t("agentMessage.sending"),
    "msg-status-delivered": t("agentMessage.delivered"),
    "msg-status-sent": t("agentMessage.sent"),
  };
  return labels[key] ?? key;
});
</script>

<template>
  <div
    data-test="agent-message-card"
    class="agent-message-card my-2 w-full max-w-2xl overflow-hidden rounded-card border border-hairline transition-colors"
    :class="[sent ? 'bg-accent-soft' : 'bg-surface', anchored ? 'mr-auto' : 'mx-auto']"
    :data-direction="message.direction"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3.5 py-2 text-ui" :class="sent ? 'text-accent-text' : 'text-fg-muted'">
      <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 font-medium">
        <span class="inline-flex shrink-0 items-center gap-1">
          <BotAvatar :avatar="message.peer.avatar" :driver="message.peer.agent" :name="peerName" :size="18" static />
        </span>
        <span v-if="sent" data-test="direction-sent" class="inline-flex items-center gap-1 font-semibold text-accent-text">
          <ArrowRight :size="13" class="shrink-0" /><span>{{ t("chat.sentTo") }}</span>
        </span>
        <span v-else data-test="direction-received" class="inline-flex items-center gap-1 font-semibold text-fg">
          <ArrowLeft :size="13" class="shrink-0 text-accent" /><span>{{ t("chat.fromPeer") }}</span>
        </span>
        <span data-test="peer-name" class="min-w-0 max-w-[12rem] truncate font-semibold text-fg">{{ peerName }}</span>
        <span v-if="message.peer.agent || message.peer.model || message.peer.workspace" class="inline-flex min-w-0 flex-wrap items-center gap-1">
          <span v-if="message.peer.agent" data-test="peer-agent" class="inline-flex max-w-full shrink-0 items-center gap-1 truncate rounded-sm bg-fill-hover px-1.5 py-0.5 text-xs text-fg-muted">{{ message.peer.agent }}</span>
        <span v-if="message.peer.model" data-test="peer-model" class="inline-flex max-w-full shrink-0 items-center gap-1 truncate rounded-sm bg-fill-hover px-1.5 py-0.5 text-xs text-fg-muted">{{ message.peer.model }}</span>
          <span v-if="message.peer.workspace" data-test="peer-workspace" class="inline-flex min-w-0 max-w-full items-center gap-1 truncate rounded-sm bg-fill-hover px-1.5 py-0.5 text-xs text-fg-muted">
            <Folder :size="10" class="shrink-0 text-warn" /><span class="min-w-0 truncate" :title="message.peer.workspace">{{ message.peer.workspace }}</span>
          </span>
        </span>
      </div>
      <div v-if="pill || duration" class="ml-auto flex max-w-full shrink-0 items-center gap-2 text-xs text-fg-muted">
        <span v-if="duration" data-test="peer-duration" class="inline-flex items-center gap-1 tabular-nums">
          <Clock3 :size="11" />{{ duration }}
        </span>
        <span v-if="pill" :data-test="pill.key" class="inline-flex items-center gap-1" :class="pill.cls">
          <component :is="pill.icon" :size="11" :class="{ 'agent-message-pulse': pill.pulse }" />
          {{ pillLabel }}
        </span>
      </div>
    </div>
    <div class="border-t border-hairline px-3.5 py-2.5">
      <div
        ref="bodyRef"
        class="agent-message-body break-words whitespace-pre-wrap text-sm text-fg"
        :class="{ collapsed: collapsible && !expanded }"
        :style="bodyStyle"
      >{{ message.text }}</div>
      <button
        v-if="collapsible"
        type="button"
        class="agent-message-toggle mt-1.5 inline-flex min-h-9 items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
        data-test="agent-message-toggle"
        :aria-expanded="expanded"
        @click="toggleExpanded"
      >
        <ChevronDown :size="13" class="agent-message-chevron" :class="{ expanded }" />
        {{ toggleLabel }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.agent-message-body { max-width: 100%; transition: max-height 180ms var(--ease); }
.agent-message-body.collapsed { overflow: hidden; }
.agent-message-toggle { justify-content: flex-start; }
.agent-message-chevron { flex: none; transition: transform 160ms var(--ease); }
.agent-message-chevron.expanded { transform: rotate(180deg); }
.agent-message-pulse { animation: softpulse 2s ease-in-out infinite; }
@media (pointer: coarse) {
  .agent-message-toggle { min-height: 2.75rem; padding-inline: 0.5rem; }
}
@media (prefers-reduced-motion: reduce) {
  .agent-message-pulse { animation: none; }
  .agent-message-body, .agent-message-chevron { transition: none; }
}
</style>
