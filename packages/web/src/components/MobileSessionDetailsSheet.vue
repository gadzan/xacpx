<script lang="ts">
export type MobileWorkbenchAction = "files" | "terminal" | "desktop" | "sessions" | "search" | "inbox" | "split" | "create";
export type MobileConversationAction = "trace" | "members" | "policy" | "persona" | "worktree" | "roundtable" | "fork" | "clear" | "archive" | "delete" | "collab" | "export-markdown" | "copy-markdown";
</script>

<script setup lang="ts">
import { computed, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import { Activity, Archive, ArchiveRestore, ArrowLeftRight, ChevronDown, ChevronRight, Columns2, Copy, Download, ExternalLink, FileText, FolderGit2, FolderTree, GitBranch, GitFork, GitPullRequest, Inbox, List, MessagesSquare, Monitor, Plus, RotateCcw, Search, Shield, Sparkles, TerminalSquare, Trash2, Users } from "lucide-vue-next";
import type { BotAvatarConfig } from "../lib/bot-avatar/types";
import { botDisabled, botLinkedWorkspaces, threadProfileId } from "../lib/bot-group-api";
import type { UsageSnapshot } from "../lib/turn-parts";
import type { ThreadKindAdapter } from "../thread/kind-adapters";
import { displayInstanceName } from "../thread/instance-name";
import PluginSlot from "../thread/PluginSlot.vue";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadTextKey } from "../thread/text";
import { glanceEnvironment, glanceOutputs } from "./bot-glance";
import AgentIcon from "./AgentIcon.vue";
import BotAvatar from "./BotAvatar.vue";
import BotAvatarQuickView from "./BotAvatarQuickView.vue";
import GroupAvatarStack, { type AvatarMember } from "./GroupAvatarStack.vue";
import MobileSheet from "./MobileSheet.vue";
import TopicSwitcher from "./TopicSwitcher.vue";
import UsageBody from "./UsageBody.vue";
import type { UsageSource } from "./usage-state";
import { loadDesktopEntry, desktopEntryVisible } from "../lib/desktop-stream-capability";
import type { DesktopEntryDecision } from "../lib/desktop-entry";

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
  /** Only a Topic whose parent is a Group carries group members / roundtable. */
  groupTopic?: boolean;
  /** A Topic whose parent kind is still being resolved keeps its group entries hidden. */
  groupUnknown?: boolean;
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
// The collaboration hub title lives in the app catalog (`collab.title`, the
// drawer heading) rather than the thread-local strings above.
const { t: appT } = useI18n();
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
const groupLike = computed(() => kind.value === "group" || (kind.value === "topic" && props.groupTopic === true));
/** While a Topic's parent kind is being resolved, its group entry points stay
 *  hidden instead of flashing Members/Roundtable for a Bot sub-topic. */
const groupEntryVisible = computed(() => groupLike.value && !props.groupUnknown);
const kindLabel = computed(() => {
  const names = zh.value
    ? { session: "会话", direct: "伙伴", group: "群组", topic: "话题" }
    : { session: "Session", direct: "Bot", group: "Group", topic: "Topic" };
  return names[kind.value] ?? kind.value;
});
const events = computed(() => props.store.pane(props.scope)?.events ?? []);
const environment = computed(() => props.thread ? glanceEnvironment(props.thread, events.value, props.store, props.scope) : null);
const effort = computed(() => props.thread?.switchTarget?.effort?.trim() || "");
const kindLine = computed(() => [
  kindLabel.value,
  displayInstanceName(props.store, machine.value),
  agent.value,
  model.value ?? (agent.value && (zh.value ? "默认模型" : "Default model")),
  effort.value,
].filter(Boolean).join(" · "));
const linkedIds = computed(() => (
  props.thread && kind.value === "direct" ? botLinkedWorkspaces(props.thread, events.value) : []
));
const linkedProjects = computed(() => {
  const available = props.store.workspacesFor(props.scope);
  return linkedIds.value.flatMap((id) => {
    const workspace = available.find((entry) => entry.id === id);
    if (!workspace || workspace.kind === "dedicated") return [];
    return [{ id, name: workspace.name || id, path: workspace.cwd || "" }];
  });
});
const workspaceVisible = computed(() => Boolean(environment.value?.workspacePath));
const workspaceKindLabel = computed(() => environment.value?.dedicated
  ? (zh.value ? "专属私有工作区" : "Private workspace")
  : (zh.value ? "公共工作区" : "Public workspace"));
const workspaceValue = computed(() => environment.value?.workspacePath ?? "");
const outputs = computed(() => kind.value === "session" ? [] : glanceOutputs(events.value));
const showAllOutputs = ref(false);
const visibleOutputs = computed(() => showAllOutputs.value ? outputs.value : outputs.value.slice(0, 3));
const avatarPreviewOpen = ref(false);
const activeTurn = computed(() => props.store.activeTurn(props.scope));
const archived = computed(() => props.thread?.status === "archived");
const statusKey = computed(() => {
  if (archived.value) return "archived";
  if (kind.value === "direct" && props.thread && botDisabled(props.thread, events.value)) return "disabled";
  if (activeTurn.value) return "running";
  return "active";
});
const statusLabel = computed(() => {
  const labels = zh.value
    ? { running: "运行中", active: "活跃", disabled: "已停用", archived: "已归档" }
    : { running: "Running", active: "Active", disabled: "Disabled", archived: "Archived" };
  return labels[statusKey.value];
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
watch([machine, () => props.thread?.workspaceId, () => linkedIds.value.join("|")], () => {
  const needsPublicWorkspace = Boolean(
    (props.thread?.workspaceId && !environment.value?.dedicated)
    || linkedIds.value.length,
  );
  if (needsPublicWorkspace && !props.store.workspacesFor(props.scope).some((workspace) => workspace.kind !== "dedicated")) {
    void props.store.loadWorkspaces(props.scope).catch(() => {});
  }
}, { immediate: true });
watch(() => props.thread?.id, () => {
  showAllOutputs.value = false;
  avatarPreviewOpen.value = false;
});
const context = computed(() => ({ scope: props.scope, thread: props.thread ?? undefined }));

/** Whether this instance offers a desktop at all (stream, or the legacy tunnel). */
const desktopEntry = ref<DesktopEntryDecision | null>(null);
watch(
  () => props.scope.instanceId,
  async (instanceId) => {
    if (!instanceId) {
      desktopEntry.value = null;
      return;
    }
    const decision = await loadDesktopEntry((name, input) => props.store.rpc(name, input), instanceId);
    if (instanceId !== props.scope.instanceId) return;
    desktopEntry.value = decision;
  },
  { immediate: true },
);
const desktopVisible = computed(() => desktopEntryVisible(desktopEntry.value));

/** Same probe shape for the collaboration hub: the entry is offered only
 *  after `plugin.collab.list` actually answers on this instance (the
 *  drawer's own unavailable signal). A failed probe — plugin disabled,
 *  unknown RPC, or a lost reply — hides the entry instead of opening a
 *  drawer that cannot operate. Availability is recorded per instance and
 *  the row only renders for the CURRENT instance's confirmed answer, so
 *  switching instances hides the entry while the new probe is in flight
 *  instead of inheriting the previous instance's `true`. Refresh boundary:
 *  `plugin.changed` carries no instanceId and `plugins.list` is unscoped,
 *  so there is no trustworthy per-instance disable signal to re-probe from
 *  — availability refreshes when the details sheet (re)opens on an
 *  instance. */
const collabConfirmedFor = ref<string | null>(null);
const collabAvailable = computed(
  () => collabConfirmedFor.value !== null && collabConfirmedFor.value === props.scope.instanceId,
);
watch(
  () => props.scope.instanceId,
  async (instanceId) => {
    if (!instanceId) {
      collabConfirmedFor.value = null;
      return;
    }
    try {
      await props.store.rpc("plugin.collab.list", {
        instanceId,
        threadId: props.scope.threadId,
        direction: "all",
        limit: 1,
      }, { instanceId });
      if (instanceId !== props.scope.instanceId) return;
      collabConfirmedFor.value = instanceId;
    } catch {
      if (instanceId !== props.scope.instanceId) return;
      collabConfirmedFor.value = null;
    }
  },
  { immediate: true },
);

interface Row {
  testId: string;
  label: string;
  hint?: string;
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
      { testId: "workbench-tool-desktop", label: zh.value ? "桌面" : "Desktop", icon: Monitor, run: workbench("desktop"), show: desktopVisible.value },
      { testId: "workbench-sidebar-toggle", label: zh.value ? "全部会话" : "All conversations", icon: List, run: workbench("sessions") },
      { testId: "workbench-command-open", label: zh.value ? "快速跳转" : "Quick jump", icon: Search, run: workbench("search") },
      { testId: "workbench-inbox-open", label: zh.value ? "待你处理" : "Needs you", icon: Inbox, run: workbench("inbox"), badge: props.inboxCount },
      { testId: "mobile-session-split", label: t("openInSplit"), icon: Columns2, run: workbench("split") },
      { testId: "workbench-new", label: t("newThread"), icon: Plus, run: workbench("create"), show: props.canCreate === true },
    ].filter((row) => row.show !== false) },
    { id: "conversation", label: zh.value ? "会话" : "Conversation", rows: [
      { testId: "thread-members", label: t("participants"), icon: Users, run: conversation("members"), show: capabilities.participants && groupEntryVisible.value },
      { testId: "thread-policy", label: t("policy"), icon: Shield, run: conversation("policy"), show: capabilities.policies && groupEntryVisible.value },
      { testId: "thread-persona", label: t("persona"), hint: kind.value === "direct" ? (zh.value ? "人设 · 模型 · 记忆 · 自动化" : "Profile · Model · Memory · Automations") : undefined, icon: Sparkles, run: conversation("persona"), show: capabilities.persona },
      { testId: "thread-worktree", label: t("worktree"), icon: GitBranch, run: conversation("worktree"), show: capabilities.worktree },
      { testId: "thread-roundtable", label: t("collaborationRoundtable"), icon: MessagesSquare, run: conversation("roundtable"), show: capabilities.roundtable && groupEntryVisible.value },
      { testId: "thread-collab-open", label: appT("collab.title"), icon: ArrowLeftRight, run: conversation("collab"), show: collabAvailable.value && Boolean(props.thread) },
      { testId: "thread-fork", label: t("forkThread"), icon: GitFork, run: conversation("fork"), show: capabilities.fork },
      { testId: "thread-export-markdown", label: t("exportMarkdown"), icon: Download, run: conversation("export-markdown"), show: Boolean(props.thread) },
      { testId: "thread-copy-markdown", label: t("copyMarkdown"), icon: Copy, run: conversation("copy-markdown"), show: Boolean(props.thread) },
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
          <button v-if="kind === 'direct'" type="button" class="details-avatar-button" data-test="mobile-session-avatar" :aria-label="zh ? '查看伙伴头像' : 'View Bot avatar'" @click="avatarPreviewOpen = true">
            <BotAvatar :avatar="avatar" :driver="driver" :name="title" :size="44" static />
          </button>
          <GroupAvatarStack v-else-if="kind === 'group' || kind === 'topic'" :bots="members" :name="title" :size="44" :total-count="members.length" :disabled-count="members.filter((member) => member.enabled === false).length" decorative />
          <AgentIcon v-else :driver="driver" :size="32" />
          <div class="details-identity-text">
            <div class="details-title-line">
              <h3>{{ title }}</h3>
              <span class="details-status" :class="`is-${statusKey}`" data-test="mobile-session-status">{{ statusLabel }}</span>
            </div>
            <p data-test="mobile-session-kind">{{ kindLine }}</p>
          </div>
        </div>
        <dl v-if="workspaceVisible || memberNames.length" class="details-metadata">
          <div v-if="workspaceVisible">
            <dt data-test="mobile-session-workspace-kind">
              {{ workspaceKindLabel }}<span v-if="environment?.workspace"> · {{ environment.workspace }}</span>
            </dt>
            <dd data-test="mobile-session-workspace">{{ workspaceValue }}</dd>
          </div>
          <div v-if="memberNames.length">
            <dt>{{ zh ? `${memberNames.length} 位成员` : `${memberNames.length} ${memberNames.length === 1 ? 'member' : 'members'}` }}</dt>
            <dd data-test="mobile-session-members">{{ memberNames.join(zh ? '、' : ', ') }}</dd>
          </div>
        </dl>
        <div v-if="linkedProjects.length" class="details-linked" data-test="mobile-session-linked-workspaces">
          <div class="details-linked-head">
            <span>{{ zh ? '关联项目' : 'Linked projects' }}</span>
            <span class="details-linked-count">{{ linkedProjects.length }}</span>
          </div>
          <ul class="details-linked-list">
            <li v-for="project in linkedProjects" :key="project.id" class="details-linked-row" data-test="mobile-session-linked-workspace" :title="project.path || project.name">
              <FolderGit2 :size="15" aria-hidden="true" />
              <span class="details-linked-copy">
                <strong>{{ project.name }}</strong>
                <small v-if="project.path">{{ project.path }}</small>
              </span>
            </li>
          </ul>
        </div>
        <p v-if="description" class="details-description" data-test="thread-group-description">{{ description }}</p>
        <!-- UsageBody already hosts thread.usage; keep the slot alive even before usage arrives. -->
        <UsageBody v-if="usage" class="details-usage" :usage="usage" :source="usageSource" show-title />
        <PluginSlot v-else name="thread.usage" :context="{ usage, source: usageSource }" />
      </section>
      <section v-if="outputs.length" class="details-card details-outputs" data-test="mobile-session-outputs" :aria-label="zh ? '近期产出' : 'Recent outputs'">
        <div class="details-outputs-head">
          <h3>{{ zh ? '近期产出' : 'Recent outputs' }}</h3>
          <span>{{ outputs.length }}</span>
        </div>
        <template v-for="output in visibleOutputs" :key="output.key">
          <a v-if="output.url" class="details-output-row is-link" data-test="mobile-session-output" :data-kind="output.kind" :href="output.url" target="_blank" rel="noopener noreferrer">
            <GitPullRequest :size="16" aria-hidden="true" />
            <span class="details-output-copy"><strong>{{ output.label }}</strong><small v-if="output.kind === 'file' && output.detail">{{ output.detail }}</small></span>
            <ExternalLink :size="14" aria-hidden="true" />
          </a>
          <div v-else class="details-output-row" data-test="mobile-session-output" :data-kind="output.kind">
            <FileText :size="16" aria-hidden="true" />
            <span class="details-output-copy"><strong>{{ output.label }}</strong><small v-if="output.detail">{{ output.detail }}</small></span>
          </div>
        </template>
        <button v-if="outputs.length > 3" type="button" class="details-outputs-toggle" data-test="mobile-session-outputs-toggle" :aria-expanded="showAllOutputs" @click="showAllOutputs = !showAllOutputs">
          {{ showAllOutputs ? (zh ? '收起' : 'Show less') : (zh ? '显示更多' : 'Show more') }}
          <ChevronDown :size="14" :class="{ 'is-open': showAllOutputs }" aria-hidden="true" />
        </button>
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
            <span class="details-action-copy">
              <span class="details-action-label">{{ row.label }}</span>
              <span v-if="row.hint" class="details-action-hint" data-test="thread-persona-hint">{{ row.hint }}</span>
            </span>
            <span v-if="row.badge" class="details-badge" data-test="workbench-inbox-count">{{ row.badge }}</span>
            <ChevronRight class="details-chevron" :size="15" aria-hidden="true" />
          </button>
        </div>
      </section>
      <PluginSlot name="pane.header.actions" :context="{ ...context, close: () => emit('close') }" />
      <BotAvatarQuickView v-if="avatarPreviewOpen" :avatar="avatar" :driver="driver" :name="title" @close="avatarPreviewOpen = false" />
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
.details-avatar-button { display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 999px; background: transparent; cursor: pointer; }
.details-avatar-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.details-avatar-button:active { opacity: 0.82; }
.details-identity-text { min-width: 0; overflow-wrap: anywhere; }
.details-title-line { display: flex; align-items: center; flex-wrap: wrap; gap: 0.375rem; }
.details-title-line h3 { margin: 0; font-size: 1rem; line-height: 1.3; }
.details-status { flex: none; border-radius: var(--r-pill); padding: 0.0625rem 0.4375rem; font-size: 0.625rem; font-weight: 600; line-height: 1.4; }
.details-status.is-active, .details-status.is-running { background: color-mix(in srgb, var(--success, #2f855a) 12%, transparent); color: var(--success, #2f855a); }
.details-status.is-disabled { background: color-mix(in srgb, var(--warning, #b7791f) 12%, transparent); color: var(--warning, #b7791f); }
.details-status.is-archived { background: var(--fill-strong); color: var(--fg-muted); }
.details-identity p, .details-description { margin: 0.25rem 0 0; color: var(--fg-muted); font-size: 0.8125rem; }
.details-description { margin-top: 0.75rem; overflow-wrap: anywhere; }
.details-metadata { display: grid; gap: 0.5rem; margin: 0.75rem 0 0; font-size: 0.8125rem; }
.details-metadata dt { color: var(--fg-muted); overflow-wrap: anywhere; }
.details-metadata dd { margin: 0; overflow-wrap: anywhere; }
.details-linked { margin-top: 0.75rem; padding-top: 0.625rem; border-top: 1px solid var(--hairline); }
.details-linked-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.details-linked-count { border-radius: var(--r-pill); background: var(--fill-hover); padding: 0.0625rem 0.375rem; font-size: 0.6875rem; }
.details-linked-list { display: grid; gap: 0.25rem; margin: 0.375rem 0 0; padding: 0; list-style: none; }
.details-linked-row { display: flex; align-items: center; gap: 0.5rem; min-height: 2rem; color: var(--fg-muted); }
.details-linked-row > svg { flex: none; }
.details-linked-copy { display: grid; min-width: 0; gap: 0.0625rem; }
.details-linked-copy strong { color: var(--fg); font-size: 0.75rem; font-weight: 550; overflow-wrap: anywhere; }
.details-linked-copy small { color: var(--fg-subtle); font-size: 0.6875rem; overflow-wrap: anywhere; }
.details-usage { border-top: 1px solid var(--hairline); margin-top: 0.75rem; padding-top: 0.75rem; }
.details-group-title { margin: 0 0.75rem 0.375rem; color: var(--fg-muted); font-size: 0.8125rem; font-weight: 600; }
.details-outputs { overflow: hidden; }
.details-outputs-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.625rem 0.75rem 0.375rem; color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.details-outputs-head h3 { margin: 0; }
.details-outputs-head > span { border-radius: var(--r-pill); background: var(--fill-hover); padding: 0.0625rem 0.375rem; font-size: 0.6875rem; }
.details-output-row { display: flex; align-items: center; gap: 0.625rem; min-height: 44px; padding: 0.375rem 0.75rem; border-top: 1px solid var(--hairline); color: var(--fg-muted); text-decoration: none; }
.details-output-row.is-link { cursor: pointer; }
.details-output-row.is-link:active { background: var(--fill-hover); }
.details-output-row > svg { flex: none; }
.details-output-copy { display: grid; min-width: 0; flex: 1; gap: 0.0625rem; }
.details-output-copy strong { color: var(--fg); font-size: 0.75rem; font-weight: 550; overflow-wrap: anywhere; }
.details-output-copy small { color: var(--fg-subtle); font-size: 0.6875rem; overflow-wrap: anywhere; }
.details-outputs-toggle { display: flex; align-items: center; justify-content: center; gap: 0.25rem; width: 100%; min-height: 44px; border: 0; border-top: 1px solid var(--hairline); background: transparent; color: var(--fg-muted); font: inherit; font-size: 0.75rem; cursor: pointer; }
.details-outputs-toggle:active { background: var(--fill-hover); }
.details-outputs-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.details-outputs-toggle svg { transition: transform var(--dur-fast) var(--ease); }
.details-outputs-toggle svg.is-open { transform: rotate(180deg); }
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
.details-action-copy { display: grid; min-width: 0; flex: 1; gap: 0.0625rem; }
.details-action-label { overflow-wrap: anywhere; }
.details-action-hint { color: var(--fg-subtle); font-size: 0.6875rem; line-height: 1.3; overflow-wrap: anywhere; }
.details-action svg { flex: none; }
.details-action:active { background: var(--fill-hover); }
@media (hover: hover) { .details-action:hover { background: var(--fill-hover); } }
@media (hover: hover) { .details-avatar-button:hover { background: var(--fill-hover); } .details-output-row.is-link:hover { background: var(--fill-hover); } .details-outputs-toggle:hover { background: var(--fill-hover); } }
.details-action:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.details-action.is-danger { color: var(--danger); }
.details-chevron { color: var(--fg-muted); }
.details-badge { border-radius: var(--r-pill); padding: 0.125rem 0.5rem; background: var(--fill-strong); font-size: 0.75rem; }
.details-topics { padding: 0 0.75rem; }
.details-topics :deep(.topic-switcher-trigger) { width: 100%; max-width: none; min-height: 44px; border: 0; padding: 0; border-radius: 0; background: transparent; justify-content: space-between; font: inherit; }
.details-topics :deep(.topic-switcher-panel) { position: static; width: 100%; margin-bottom: 0.375rem; box-shadow: none; }
.details-topics :deep(.topic-row) { min-height: 44px; }
/* The avatar preview teleports to body and must sit above the mobile sheet (81). */
:global([data-test="bot-avatar-quick-view-overlay"]) { z-index: 90; }
@media (prefers-reduced-motion: reduce) {
  .details-outputs-toggle svg { transition: none; }
}
</style>
