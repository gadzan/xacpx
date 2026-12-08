<script setup lang="ts">
import { computed, inject } from "vue";
import { useI18n } from "vue-i18n";
import { Activity, Archive, GitBranch, GitFork, Gauge, MessagesSquare, RotateCcw, Shield, Sparkles, Trash2, Users } from "lucide-vue-next";
import AgentIcon from "../components/AgentIcon.vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import ThreadSwitchControl from "./ThreadSwitchControl.vue";
import PluginSlot from "./PluginSlot.vue";
import TopicSwitcher from "../components/TopicSwitcher.vue";
import type { ThreadEngine, ThreadScope, ThreadSwitchTarget } from "./store";
import type { ThreadKindAdapter as KindAdapter } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName } from "./instance-name";
import { avatarForThread } from "../lib/bot-avatar-state";
import BotAvatar from "../components/BotAvatar.vue";
import GroupAvatarStack, { type AvatarMember } from "../components/GroupAvatarStack.vue";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import type { UsageSnapshot } from "../lib/turn-parts";
import type { UsageSource } from "../components/usage-state";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread | null;
  adapter: KindAdapter;
  driver?: string | null;
  avatar?: BotAvatarConfig;
  executionLabel?: string;
  description?: string;
  botDisabled?: boolean;
  members?: AvatarMember[];
  switchPending?: ThreadSwitchTarget | null;
  switchError?: string | null;
  usage?: UsageSnapshot | null;
  usageSource?: UsageSource;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  switch: [target: ThreadSwitchTarget];
  cancelSwitch: [revision: number];
  archive: [archived: boolean];
  fork: [];
  clear: [];
  delete: [];
  open: [scope: ThreadScope];
  members: [];
  policy: [];
  persona: [];
  topic: [];
  worktree: [];
  roundtable: [];
  trace: [];
  usage: [];
}>();

const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const adapter = computed(() => pluginHost?.adapterFor(props.thread?.kind ?? props.adapter.kind) ?? props.adapter);
const title = computed(() => props.thread?.title || adapter.value.fallbackTitle);
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const archived = computed(() => props.thread?.status === "archived");
const targetAgent = computed(() => props.thread?.switchTarget?.agent ?? props.thread?.executionDriver ?? "");
const targetMachine = computed(() => props.thread?.executionInstanceId ?? props.scope.instanceId);
const machineName = computed(() => displayInstanceName(props.store, targetMachine.value));
const showTopics = computed(() => adapter.value.kind === "direct" || adapter.value.kind === "group" || adapter.value.kind === "topic");
// A plain Session is the default thing this workbench opens, so its kind label is noise.
// Keep it only for a kind whose type the reader actually has to tell apart.
const showKindLabel = computed(() => adapter.value.kind !== "session");
const agentDriver = computed(() => {
  const explicit = (props.driver ?? "").trim();
  return explicit || props.store.driverForThread(props.thread, props.scope.instanceId) || "";
});
const canDelete = computed(() => adapter.value.kind === "topic" || adapter.value.kind === "session");
const { t: i18nT } = useI18n();
const usagePercent = computed(() => props.usage ? `${Math.round(props.usage.percent)}%` : "");
const usageLabel = computed(() => props.usage
  ? i18nT("chat.contextUsage", { used: props.usage.contextTokens.toLocaleString(), size: props.usage.contextWindow.toLocaleString() })
  : i18nT("chat.usage.contextWindow"));

const overrideContext = computed(() => ({
  scope: props.scope,
  store: props.store,
  thread: props.thread,
  adapter: adapter.value,
  title: title.value,
  driver: props.driver,
  executionLabel: props.executionLabel,
  description: props.description,
  botDisabled: props.botDisabled,
  members: props.members,
  switchPending: props.switchPending,
  switchError: props.switchError,
  usage: props.usage,
  usageSource: props.usageSource,
  archived: archived.value,
  canDelete: canDelete.value,
  switchTarget: (target: ThreadSwitchTarget) => emit("switch", target),
  cancelSwitch: (revision: number) => emit("cancelSwitch", revision),
  setArchived: (value: boolean) => emit("archive", value),
  fork: () => emit("fork"),
  clear: () => emit("clear"),
  remove: () => emit("delete"),
  openScope: (scope: ThreadScope) => emit("open", scope),
  openMembers: () => emit("members"),
  openPolicy: () => emit("policy"),
  openPersona: () => emit("persona"),
  openTopic: () => emit("topic"),
  openWorktree: () => emit("worktree"),
  openRoundtable: () => emit("roundtable"),
  openTrace: () => emit("trace"),
  openUsage: () => emit("usage"),
}));
const overrideContextKey = computed(() => [
  props.scope.instanceId,
  props.scope.threadId,
  props.thread?.revision,
  props.thread?.status,
  title.value,
  props.driver,
  targetAgent.value,
  targetMachine.value,
  props.description,
  props.botDisabled,
  props.members?.map((member) => `${member.id}:${member.enabled}`).join(","),
  props.switchPending?.agent,
  props.switchPending?.model,
  props.switchPending?.effort,
  props.switchPending?.executionInstanceId,
  props.switchError,
  props.usage?.percent,
  props.usage?.contextTokens,
  props.usage?.contextWindow,
  props.usageSource,
].join("|"));
</script>

<template>
  <PluginSlot name="thread.header" replace :context="overrideContext" :context-key="overrideContextKey">
  <header class="thread-header" data-test="thread-header">
    <div class="thread-header-main">
      <div class="thread-header-title">
        <BotAvatar v-if="adapter.kind === 'direct'" :avatar="avatar ?? (thread ? avatarForThread(thread) : undefined)" :driver="driver" :name="title" :size="36" static class="thread-header-avatar" />
        <GroupAvatarStack v-else-if="adapter.kind === 'group' || adapter.kind === 'topic'" :bots="members ?? []" :size="36" :name="title" :total-count="members?.length ?? 0" :disabled-count="members?.filter((member) => member.enabled === false).length ?? 0" class="thread-header-avatar" />
        <span v-show="showKindLabel" class="thread-header-kind" data-test="thread-kind">{{ adapter.kind }}</span>
        <AgentIcon
          v-if="adapter.kind === 'session' && agentDriver"
          :driver="agentDriver"
          :size="18"
          :title="agentDriver"
          class="thread-header-agent"
        />
        <h1 class="thread-header-name" data-test="thread-title">{{ title }}</h1>
        <span v-if="botDisabled" class="thread-header-status" data-test="thread-bot-disabled">{{ i18nT('bot.status.disabled') }}</span>
        <span v-if="targetMachine !== scope.instanceId" class="thread-header-execution" data-test="thread-execution" :title="targetMachine">{{ machineName }}</span>
      </div>

      <div class="thread-header-actions">
        <div class="thread-header-controls">
        <ThreadSwitchControl
          v-if="adapter.capabilities.switchTarget && targetAgent"
          :store="store"
          :scope="scope"
          :thread="thread"
          :agent="targetAgent"
          :execution-instance-id="targetMachine"
          :model="thread?.switchTarget?.model"
          :effort="thread?.switchTarget?.effort"
          :locale="locale"
          @apply="emit('switch', $event)"
        />
        <button
          v-if="switchPending"
          type="button"
          class="thread-header-button"
          data-test="thread-switch-cancel"
          @click="emit('cancelSwitch', thread?.revision ?? 0)"
        >{{ t('cancelSwitch') }}</button>
        <button
          v-if="usage"
          type="button"
          class="thread-header-button thread-header-usage"
          data-test="thread-usage"
          :aria-label="usageLabel"
          :title="usageLabel"
          :data-source="usageSource ?? 'none'"
          @click="emit('usage')"
        >
          <Gauge :size="15" />
          <span v-if="usagePercent" data-test="thread-usage-percent">{{ usagePercent }}</span>
        </button>
        </div>
        <div class="thread-header-tools">
        <button
          v-if="adapter.capabilities.persona"
          type="button"
          class="thread-header-button"
          data-test="thread-persona"
          :aria-label="t('persona')"
          :title="t('persona')"
          @click="emit('persona')"
        ><Sparkles :size="16" /></button>
        <button
          v-if="adapter.capabilities.worktree"
          type="button"
          class="thread-header-button"
          data-test="thread-worktree"
          :aria-label="t('worktree')"
          :title="t('worktree')"
          @click="emit('worktree')"
        ><GitBranch :size="16" /></button>
        <button
          v-if="adapter.capabilities.roundtable"
          type="button"
          class="thread-header-button"
          data-test="thread-roundtable"
          :aria-label="t('collaborationRoundtable')"
          :title="t('collaborationRoundtable')"
          @click="emit('roundtable')"
        ><MessagesSquare :size="16" /></button>
        <button
          v-if="adapter.capabilities.participants"
          type="button"
          class="thread-header-button"
          data-test="thread-members"
          :aria-label="t('participants')"
          @click="emit('members')"
        ><Users :size="16" /></button>
        <button
          v-if="adapter.capabilities.policies"
          type="button"
          class="thread-header-button"
          data-test="thread-policy"
          :aria-label="t('policy')"
          :title="t('policy')"
          @click="emit('policy')"
        ><Shield :size="16" /></button>
        <button
          type="button"
          class="thread-header-button"
          data-test="thread-trace-open"
          :aria-label="t('traceDetail')"
          :title="t('traceDetail')"
          @click="emit('trace')"
        ><Activity :size="16" /></button>
        <button
          v-if="adapter.capabilities.fork"
          type="button"
          class="thread-header-button"
          data-test="thread-fork"
          :aria-label="t('forkThread')"
          @click="emit('fork')"
        ><GitFork :size="16" /></button>
        <button
          type="button"
          class="thread-header-button"
          data-test="thread-clear"
          :aria-label="t('clearContext')"
          @click="emit('clear')"
        ><RotateCcw :size="16" /></button>
        <button
          v-if="canDelete"
          type="button"
          class="thread-header-button is-danger"
          data-test="thread-delete"
          :aria-label="t('deleteThread')"
          @click="emit('delete')"
        ><Trash2 :size="16" /></button>
        <button
          type="button"
          class="thread-header-button"
          data-test="thread-archive"
          :aria-label="archived ? 'Unarchive thread' : 'Archive thread'"
          @click="emit('archive', !archived)"
        ><Archive :size="16" /></button>
        <PluginSlot name="pane.header.actions" :context="{ scope, thread: thread ?? undefined }" />
        </div>
      </div>
    </div>

    <p v-if="description" class="thread-header-description" :title="description" data-test="thread-group-description">{{ description }}</p>
    <div v-if="showTopics" class="thread-header-topics">
      <PluginSlot name="thread.topics" :context="{ scope, thread: thread ?? undefined, store, locale }">
        <TopicSwitcher :store="store" :scope="scope" :thread="thread" :locale="locale" @open="emit('open', $event)" />
      </PluginSlot>
    </div>

    <p v-if="switchError" class="thread-header-error" role="alert" data-test="thread-switch-error">
      {{ switchError }}
    </p>
  </header>
  </PluginSlot>
</template>

<style scoped>
.thread-header {
  border-bottom: 1px solid var(--hairline);
  padding: 0.4375rem 0.875rem;
  background: transparent;
}
.thread-header-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
}
.thread-header-name {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-header-execution {
  color: var(--fg-muted);
  font-size: 0.75rem;
}
.thread-header-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}
.thread-header-avatar {
  --avatar-ring: var(--raised);
}
.thread-header-kind {
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 7%, transparent);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.thread-header-agent {
  color: var(--fg-muted);
}
.thread-header-status {
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 8%, transparent);
  color: var(--fg-muted);
  padding: 0.0625rem 0.375rem;
  font-size: 0.625rem;
  font-weight: 600;
}
.thread-header-description {
  margin: 0.375rem 0 0 2.75rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.thread-header-actions {
  display: flex;
  align-items: center;
  gap: 0.125rem;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.thread-header-controls,
.thread-header-tools {
  display: contents;
}
.thread-header-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 1.75rem;
  min-width: 1.75rem;
  border: 1px solid transparent;
  border-radius: 0.4375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0 0.375rem;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease, border-color 120ms ease;
}
.thread-header-button:hover {
  color: var(--fg);
  background: var(--fill-hover);
}
.thread-header-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  color: var(--fg);
}
.thread-header-button.is-danger:hover {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.thread-header-topics {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin-top: 0.5rem;
  min-width: 0;
}
.thread-header-error {
  margin: 0.5rem 0 0;
  color: var(--danger);
  font-size: 0.75rem;
}
.thread-header-usage {
  gap: 0.25rem;
  font-variant-numeric: tabular-nums;
}
.thread-header-usage[data-source="trace"] {
  color: var(--fg-muted);
}
@media (max-width: 1023px) {
  .thread-header {
    display: flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.375rem 0.75rem;
  }
  .thread-header-main {
    flex: 1 1 auto;
    min-width: 0;
    align-items: center;
    flex-direction: row;
  }
  /* MobileSessionBar already owns the title in this range. Keep the heading
     in the DOM for a11y and text-based E2E assertions, but remove the row. */
  .thread-header-title {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .thread-header-description {
    display: none;
  }
  .thread-header-actions {
    flex: 1 1 auto;
    min-width: 0;
    flex-wrap: nowrap;
    justify-content: flex-start;
  }
  .thread-header-controls {
    display: flex;
    flex: 0 1 auto;
    min-width: 0;
    align-items: center;
    gap: 0.125rem;
  }
  .thread-header-controls :deep(.thread-switch-trigger) {
    max-width: min(10rem, 42vw);
  }
  .thread-header-tools {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    align-items: center;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
    -webkit-overflow-scrolling: touch;
  }
  .thread-header-tools::-webkit-scrollbar {
    display: none;
  }
  .thread-header-topics {
    flex: 0 0 auto;
    max-width: min(9rem, 38%);
    min-width: 0;
    margin-top: 0;
  }
  .thread-header-topics :deep(.topic-switcher-trigger) {
    max-width: 100%;
  }
  .thread-header-button {
    min-width: 2rem;
    min-height: 2rem;
  }
}
</style>
