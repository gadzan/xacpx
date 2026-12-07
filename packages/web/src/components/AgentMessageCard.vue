<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { AlertCircle, ArrowLeft, ArrowRight, CheckCircle2, Clock3, Folder, Send } from "lucide-vue-next";
import type { AgentMessageView } from "../lib/turn-parts";
import BotAvatar from "./BotAvatar.vue";

const props = withDefaults(defineProps<{ message: AgentMessageView; anchored?: boolean }>(), { anchored: false });
const { t } = useI18n();
const sent = computed(() => props.message.direction === "sent");
const peerName = computed(() => props.message.peer.displayName || props.message.peer.handle);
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
    class="my-2 w-full max-w-2xl rounded-2xl border border-hairline transition-colors"
    :class="[sent ? 'bg-accent-soft' : 'bg-surface', anchored ? 'mr-auto' : 'mx-auto']"
    :data-direction="message.direction"
  >
    <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-3.5 py-2 text-ui" :class="sent ? 'text-accent-text' : 'text-fg-muted'">
      <div class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 font-medium">
        <span class="inline-flex items-center gap-1">
          <BotAvatar :avatar="message.peer.avatar" :driver="message.peer.agent" :name="peerName" :size="18" static />
        </span>
        <span v-if="sent" data-test="direction-sent" class="inline-flex items-center gap-1 font-semibold text-accent-text">
          <ArrowRight :size="13" class="shrink-0" /><span>{{ t("chat.sentTo") }}</span>
        </span>
        <span v-else data-test="direction-received" class="inline-flex items-center gap-1 font-semibold text-fg">
          <ArrowLeft :size="13" class="shrink-0 text-accent" /><span>{{ t("chat.fromPeer") }}</span>
        </span>
        <span data-test="peer-name" class="truncate font-semibold text-fg">{{ peerName }}</span>
        <span v-if="message.peer.agent || message.peer.model || message.peer.workspace" class="inline-flex min-w-0 flex-wrap items-center gap-1">
          <span v-if="message.peer.agent" data-test="peer-agent" class="inline-flex shrink-0 items-center gap-1 rounded-sm bg-fill-hover px-1.5 py-0.5 text-xs text-fg-muted">{{ message.peer.agent }}</span>
          <span v-if="message.peer.model" data-test="peer-model" class="inline-flex shrink-0 items-center gap-1 rounded-sm bg-fill-hover px-1.5 py-0.5 text-xs text-fg-muted">{{ message.peer.model }}</span>
          <span v-if="message.peer.workspace" data-test="peer-workspace" class="inline-flex shrink-0 items-center gap-1 rounded-sm bg-fill-hover px-1.5 py-0.5 text-xs text-fg-muted">
            <Folder :size="10" class="text-warn" /><span>{{ message.peer.workspace }}</span>
          </span>
        </span>
      </div>
      <div v-if="pill || duration" class="ml-auto flex shrink-0 items-center gap-2 text-xs text-fg-muted">
        <span v-if="duration" data-test="peer-duration" class="inline-flex items-center gap-1 tabular-nums">
          <Clock3 :size="11" />{{ duration }}
        </span>
        <span v-if="pill" :data-test="pill.key" class="inline-flex items-center gap-1" :class="pill.cls">
          <component :is="pill.icon" :size="11" :class="{ 'animate-pulse motion-reduce:animate-none': pill.pulse }" />
          {{ pillLabel }}
        </span>
      </div>
    </div>
    <div class="whitespace-pre-wrap break-words px-3.5 py-2.5 text-sm text-fg">{{ message.text }}</div>
  </div>
</template>
