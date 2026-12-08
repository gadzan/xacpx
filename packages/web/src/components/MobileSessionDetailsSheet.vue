<script lang="ts">
export type MobileWorkbenchAction = "files" | "terminal" | "desktop" | "sessions" | "search" | "inbox" | "split" | "create";
export type MobileConversationAction = "trace" | "members" | "policy" | "persona" | "worktree" | "roundtable" | "fork" | "clear" | "archive" | "delete";
</script>

<script setup lang="ts">
import { computed, watch, type Component } from "vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import { Activity, Archive, ArchiveRestore, ChevronRight, Columns2, FolderTree, GitBranch, GitFork, Inbox, List, MessagesSquare, Monitor, Plus, RotateCcw, Search, Shield, Sparkles, TerminalSquare, Trash2, Users } from "lucide-vue-next";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { threadProfileId } from "../lib/bot-group-api";
import type { UsageSnapshot } from "../lib/turn-parts";
import type { ThreadKindAdapter } from "../thread/kind-adapters";
import { displayInstanceName } from "../thread/instance-name";
import PluginSlot from "../thread/PluginSlot.vue";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadTextKey } from "../thread/text";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import GroupAvatarStack, { type AvatarMember } from "./GroupAvatarStack.vue";
import MobileSheet from "./MobileSheet.vue";
import TopicSwitcher from "./TopicSwitcher.vue";
import UsageBody from "./UsageBody.vue";
import type { UsageSource } from "./usage-state";

const props = defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  thread: Thread | null;
  adapter: ThreadKindAdapter;
  driver?: string | null;
  avatar?: BotAvatarConfig;
  description?: string;
  members: AvatarMember[];
  usage: UsageSnapshot | null;
  usageSource: UsageSource;
  inboxCount: number;
  canCreate?: boolean;
  locale?: string;
}>();
const emit = defineEmits<{
  close: [];
  workbench: [action: MobileWorkbenchAction];
  conversation: [action: MobileConversationAction];
  open: [scope: ThreadScope];
}>();

const locale = computed(() => resolveThreadLocale(props.locale));
const zh = computed(() => locale.value === "zh");
const t = (key: ThreadTextKey) => threadText(key, locale.value);
const title = computed(() => props.thread?.title || props.adapter.fallbackTitle);
const machine = computed(() => props.store.executionInstanceIdFor(props.scope));
const agent = computed(() => props.thread?.switchTarget?.agent ?? props.driver ?? props.thread?.executionDriver);
const model = computed(() => {
  const id = props.thread?.switchTarget?.model;
  if (!id) return null;
  return agent.value
    ? props.store.cachedModelsFor(machine.value, agent.value)?.find((entry) => entry.modelId === id)?.name || id
    : id;
});
const kind = computed(() => props.thread?.kind ?? props.adapter.kind);
const kindLabel = computed(() => {
  const names = zh.value
    ? { session: "会话", direct: "私聊", group: "群组", topic: "话题" }
    : { session: "Session", direct: "Direct", group: "Group", topic: "Topic" };
  return names[kind.value] ?? kind.value;
});
const memberNames = computed(() => {
  if (!props.members.length) return [];
  const profiles = new Map(props.store.pane(props.scope)?.members.map((member) => [member.id, member.profileId]));
  const bots = props.store.threadsForKinds(props.scope.instanceId, ["direct"]);
  return props.members.filter((member) => !member.retired).map((member) => {
    const id = profiles.get(member.id);
    return (id && bots.find((bot) => threadProfileId(bot) === id)?.title) || member.name || member.id;
  });
});
const workspacePath = computed(() => props.store.workspacesFor(props.scope).find((workspace) => workspace.id === props.thread?.workspaceId)?.cwd);
watch([machine, () => props.thread?.workspaceId], ([, workspaceId]) => {
  if (workspaceId && !workspacePath.value) void props.store.loadWorkspaces(props.scope).catch(() => {});
}, { immediate: true });
const archived = computed(() => props.thread?.status === "archived");
const context = computed(() => ({ scope: props.scope, thread: props.thread ?? undefined }));

interface Row {
  testId: string;
  label: string;
  icon: Component;
  run: () => void;
  badge?: number;
  danger?: boolean;
  show?: boolean;
}
const groups = computed((): { id: string; label: string; rows: Row[] }[] => {
  const { capabilities } = props.adapter;
  const workbench = (id: MobileWorkbenchAction) => () => emit("workbench", id);
  const conversation = (id: MobileConversationAction) => () => emit("conversation", id);
  return [
    { id: "open", label: zh.value ? "打开" : "Open", rows: [
      { testId: "thread-trace-open", label: t("traceDetail"), icon: Activity, run: conversation("trace") },
      { testId: "workbench-files-toggle", label: t("showFiles"), icon: FolderTree, run: workbench("files") },
      { testId: "workbench-tool-terminal", label: zh.value ? "终端" : "Terminal", icon: TerminalSquare, run: workbench("terminal") },
      { testId: "workbench-tool-desktop", label: zh.value ? "桌面" : "Desktop", icon: Monitor, run: workbench("desktop") },
      { testId: "workbench-sidebar-toggle", label: zh.value ? "全部会话" : "All conversations", icon: List, run: workbench("sessions") },
      { testId: "workbench-command-open", label: zh.value ? "快速跳转" : "Quick jump", icon: Search, run: workbench("search") },
      { testId: "workbench-inbox-open", label: zh.value ? "待你处理" : "Needs you", icon: Inbox, run: workbench("inbox"), badge: props.inboxCount },
      { testId: "mobile-session-split", label: t("openInSplit"), icon: Columns2, run: workbench("split") },
      { testId: "workbench-new", label: t("newThread"), icon: Plus, run: workbench("create"), show: props.canCreate === true },
    ].filter((row) => row.show !== false) },
    { id: "conversation", label: zh.value ? "会话" : "Conversation", rows: [
      { testId: "thread-members", label: t("participants"), icon: Users, run: conversation("members"), show: capabilities.participants },
      { testId: "thread-policy", label: t("policy"), icon: Shield, run: conversation("policy"), show: capabilities.policies },
      { testId: "thread-persona", label: t("persona"), icon: Sparkles, run: conversation("persona"), show: capabilities.persona },
      { testId: "thread-worktree", label: t("worktree"), icon: GitBranch, run: conversation("worktree"), show: capabilities.worktree },
      { testId: "thread-roundtable", label: t("collaborationRoundtable"), icon: MessagesSquare, run: conversation("roundtable"), show: capabilities.roundtable },
      { testId: "thread-fork", label: t("forkThread"), icon: GitFork, run: conversation("fork"), show: capabilities.fork },
      { testId: "thread-clear", label: t("clearContext"), icon: RotateCcw, run: conversation("clear") },
      { testId: "thread-archive", label: t(archived.value ? "unarchiveThread" : "archiveThread"), icon: archived.value ? ArchiveRestore : Archive, run: conversation("archive") },
      { testId: "thread-delete", label: t("deleteThread"), icon: Trash2, run: conversation("delete"), show: kind.value === "topic" || kind.value === "session", danger: true },
    ].filter((row) => row.show !== false) },
  ];
});

function openScope(scope: ThreadScope): void {
  emit("open", scope);
}
</script>

<template>
  <MobileSheet :title="zh ? '会话详情' : 'Conversation details'" test-id="mobile-session-details-sheet" :locale="locale" @close="emit('close')">
    <div class="session-details">
      <section class="details-card details-summary" data-test="mobile-session-usage-card" :aria-label="zh ? '会话概览' : 'Conversation overview'">
        <div class="details-identity">
          <BotAvatar v-if="kind === 'direct'" :avatar="avatar" :driver="driver" :name="title" :size="40" static />
          <GroupAvatarStack v-else-if="kind === 'group' || kind === 'topic'" :bots="members" :name="title" :size="40" :total-count="members.length" :disabled-count="members.filter((member) => member.enabled === false).length" decorative />
          <AgentIcon v-else :driver="driver" :size="32" />
          <div class="details-identity-text">
            <h3>{{ title }}</h3>
            <p data-test="mobile-session-kind">{{ [kindLabel, displayInstanceName(store, machine), agent, model ?? (agent && (zh ? '默认模型' : 'Default model'))].filter(Boolean).join(' · ') }}</p>
          </div>
        </div>
        <dl v-if="workspacePath || memberNames.length" class="details-metadata">
          <div v-if="workspacePath">
            <dt>{{ zh ? '工作区' : 'Workspace' }}</dt>
            <dd data-test="mobile-session-workspace">{{ workspacePath }}</dd>
          </div>
          <div v-if="memberNames.length">
            <dt>{{ zh ? `${memberNames.length} 位成员` : `${memberNames.length} ${memberNames.length === 1 ? 'member' : 'members'}` }}</dt>
            <dd data-test="mobile-session-members">{{ memberNames.join(zh ? '、' : ', ') }}</dd>
          </div>
        </dl>
        <p v-if="description" class="details-description" data-test="thread-group-description">{{ description }}</p>
        <!-- UsageBody already hosts thread.usage; keep the slot alive even before usage arrives. -->
        <UsageBody v-if="usage" class="details-usage" :usage="usage" :source="usageSource" show-title />
        <PluginSlot v-else name="thread.usage" :context="{ usage, source: usageSource }" />
      </section>
      <section v-for="group in groups" :key="group.id" :data-test="`mobile-session-${group.id}`" :aria-label="group.label">
        <h3 class="details-group-title">{{ group.label }}</h3>
        <div class="details-card">
          <div v-if="group.id === 'conversation' && kind !== 'session'" class="details-topics">
            <PluginSlot name="thread.topics" :context="{ ...context, store, locale, openScope }">
              <TopicSwitcher :store="store" :scope="scope" :thread="thread" :locale="locale" @open="openScope" />
            </PluginSlot>
          </div>
          <button v-for="row in group.rows" :key="row.testId" type="button" class="details-action" :class="{ 'is-danger': row.danger }" :data-test="row.testId" @click="row.run">
            <component :is="row.icon" :size="18" aria-hidden="true" />
            <span>{{ row.label }}</span>
            <span v-if="row.badge" class="details-badge" data-test="workbench-inbox-count">{{ row.badge }}</span>
            <ChevronRight class="details-chevron" :size="15" aria-hidden="true" />
          </button>
        </div>
      </section>
      <PluginSlot name="pane.header.actions" :context="{ ...context, close: () => emit('close') }" />
    </div>
  </MobileSheet>
</template>

<style scoped>
.session-details {
  max-width: 36rem;
  margin-inline: auto;
  display: grid;
  gap: 0.875rem;
  padding: 0.125rem 0.5rem 0.5rem;
}
.details-card { border: 1px solid var(--hairline); border-radius: 0.875rem; background: var(--raised); min-width: 0; }
.details-summary { padding: 0.75rem; }
.details-identity { display: flex; align-items: center; gap: 0.75rem; }
.details-identity > :first-child { flex: none; }
.details-identity-text { min-width: 0; overflow-wrap: anywhere; }
.details-identity h3 { margin: 0; font-size: 1rem; line-height: 1.3; }
.details-identity p, .details-description { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.8125rem; }
.details-description { margin-top: 0.75rem; overflow-wrap: anywhere; }
.details-metadata { display: grid; gap: 0.5rem; margin: 0.75rem 0 0; font-size: 0.8125rem; }
.details-metadata dt { color: var(--fg-muted); }
.details-metadata dd { margin: 0; overflow-wrap: anywhere; }
.details-usage { border-top: 1px solid var(--hairline); margin-top: 0.75rem; padding-top: 0.75rem; }
.details-group-title { margin: 0 0.75rem 0.375rem; color: var(--fg-muted); font-size: 0.8125rem; font-weight: 600; }
.details-action {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  min-height: 44px;
  padding: 0.375rem 0.75rem;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--fg);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.details-action:first-child { border-start-start-radius: inherit; border-start-end-radius: inherit; }
.details-action:last-child { border-end-start-radius: inherit; border-end-end-radius: inherit; }
.details-action:not(:first-child) { border-top: 1px solid var(--hairline); }
.details-action > span:first-of-type { flex: 1; min-width: 0; }
.details-action svg { flex: none; }
.details-action:active { background: var(--fill-hover); }
@media (hover: hover) { .details-action:hover { background: var(--fill-hover); } }
.details-action:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.details-action.is-danger { color: var(--danger); }
.details-chevron { color: var(--fg-muted); }
.details-badge { border-radius: var(--r-pill); padding: 0.125rem 0.5rem; background: var(--fill-strong); font-size: 0.75rem; }
.details-topics { padding: 0 0.75rem; }
.details-topics :deep(.topic-switcher-trigger) { width: 100%; max-width: none; min-height: 44px; border: 0; padding: 0; border-radius: 0; background: transparent; justify-content: space-between; font: inherit; }
.details-topics :deep(.topic-switcher-panel) { position: static; width: 100%; margin-bottom: 0.375rem; box-shadow: none; }
.details-topics :deep(.topic-row) { min-height: 44px; }
</style>
