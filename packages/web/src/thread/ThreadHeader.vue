<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { Activity, Archive, ArchiveRestore, Copy, Download, GitBranch, GitFork, MessagesSquare, MoreHorizontal, PanelTopOpen, RotateCcw, Settings2, Trash2, Users } from "lucide-vue-next";
import AgentIcon from "../components/AgentIcon.vue";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

import PluginSlot from "./PluginSlot.vue";
import TopicSwitcher from "../components/TopicSwitcher.vue";
import type { ThreadEngine, ThreadScope, ThreadSwitchTarget } from "./store";
import { scopeKey } from "./store";
import type { ThreadKindAdapter as KindAdapter } from "./kind-adapters";
import { PLUGIN_UI_HOST_KEY, type PluginUIHost } from "./plugin-ui";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "./text";
import { displayInstanceName } from "./instance-name";
import { modalLayers, navigateBack, pushModal } from "../lib/mobile-back";
import { avatarForThread, resolveThreadBotIdentity } from "../lib/bot-avatar-state";
import BotAvatar from "../components/BotAvatar.vue";
import BotGlancePopover from "../components/BotGlancePopover.vue";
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
  mobileChrome?: boolean;
  /** Only a Topic whose parent is a Group carries group members / roundtable. */
  groupTopic?: boolean;
  /** A Topic whose parent kind is still being resolved keeps its group entries hidden. */
  groupUnknown?: boolean;
  /** An enabled Claude Pane Mod warrants the stage-1 terminal takeover entry. */
  paneModAvailable?: boolean;
}>();

const emit = defineEmits<{
  switch: [target: ThreadSwitchTarget];
  cancelSwitch: [revision: number];
  archive: [archived: boolean];
  fork: [];
  clear: [];
  delete: [];
  open: [scope: ThreadScope];
  "open-new-tab": [scope: ThreadScope];
  "created-untitled": [scope: ThreadScope];
  "archived-current": [scope: ThreadScope];
  members: [];
  policy: [];
  persona: [];
  topic: [];
  worktree: [];
  roundtable: [];
  trace: [];
  usage: [];
  "export-markdown": [];
  "copy-markdown": [];
  "terminal-takeover": [];
}>();

const pluginHost = inject<PluginUIHost | null>(PLUGIN_UI_HOST_KEY, null);
const adapter = computed(() => pluginHost?.adapterFor(props.thread?.kind ?? props.adapter.kind) ?? props.adapter);
const kind = computed(() => adapter.value.kind);
const title = computed(() => {
  // TOPIC-001 2.3: an auto-title-pending/untitled topic always shows the
  // catalog placeholder, never the stored literal.
  const marker = (props.thread?.policy as { autoTitle?: { pending?: unknown; untitled?: unknown } } | undefined)?.autoTitle;
  if (kind.value === "topic" && (marker?.pending === true || marker?.untitled === true)) {
    return threadText("topicsUntitled", resolveThreadLocale(props.locale));
  }
  return props.thread?.title || adapter.value.fallbackTitle;
});
/** SSOT avatar (TOPIC-008): topics inherit the parent Bot through the store
 *  index; direct threads resolve exactly as before. */
const headerAvatar = computed(() => {
  if (!props.thread) return undefined;
  return resolveThreadBotIdentity(props.thread, (id: string) => props.store.threadById?.(props.scope.instanceId, id)).avatar;
});
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const zh = computed(() => resolveThreadLocale(props.locale) === "zh");
const copy = (en: string, zhText: string) => (zh.value ? zhText : en);
const archived = computed(() => props.thread?.status === "archived");
const targetAgent = computed(() => props.thread?.switchTarget?.agent ?? props.thread?.executionDriver ?? "");
const targetMachine = computed(() => props.thread?.executionInstanceId ?? props.scope.instanceId);
const machineName = computed(() => displayInstanceName(props.store, targetMachine.value));
const showTopics = computed(() => kind.value === "direct" || kind.value === "group" || kind.value === "topic");
// The avatar already says what this is. Only a Topic needs a word, and it is a soft
// localized label — never a bare uppercase kind constant.
const isTopic = computed(() => kind.value === "topic");
const kindLabel = computed(() => copy("Topic", "话题"));
const groupLike = computed(() => kind.value === "group" || (kind.value === "topic" && props.groupTopic === true));
/** While a Topic's parent kind is being resolved, its group entry points stay
 *  hidden instead of flashing Members/Roundtable for a Bot sub-topic. */
const groupEntryVisible = computed(() => groupLike.value && !props.groupUnknown);
const memberCount = computed(() => props.members?.length ?? 0);
const showPersona = computed(() => kind.value === "direct" && adapter.value.capabilities.persona);
const showMembers = computed(() => groupEntryVisible.value && adapter.value.capabilities.participants);
const showPolicy = computed(() => kind.value === "group" && adapter.value.capabilities.policies);
/** A Topic leaves membership to its Group parent, so it never claims a stale count. */
const membersLabel = computed(() => kind.value === "topic"
  ? copy("Members", "成员")
  : copy(`Members ${memberCount.value}`, `成员 ${memberCount.value}`));
const agentDriver = computed(() => {
  const explicit = (props.driver ?? "").trim();
  return explicit || props.store.driverForThread(props.thread, props.scope.instanceId) || "";
});
const canDelete = computed(() => kind.value === "topic" || kind.value === "session");
const { t: i18nT } = useI18n();

interface MenuItem {
  id: string;
  testId: string;
  label: string;
  icon: Component;
  /** Marks the one irreversible action so it is the only red row at rest. */
  destructive?: boolean;
  run: () => void;
}

const toolItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [
    { id: "trace", testId: "thread-trace-open", label: copy("Run details", "运行详情"), icon: Activity, run: () => emit("trace") },
  ];
  if (adapter.value.capabilities.worktree) {
    items.push({ id: "worktree", testId: "thread-worktree", label: copy("Worktree", "工作树"), icon: GitBranch, run: () => emit("worktree") });
  }
  if (groupEntryVisible.value && adapter.value.capabilities.roundtable) {
    items.push({ id: "roundtable", testId: "thread-roundtable", label: copy("Roundtable", "圆桌讨论"), icon: MessagesSquare, run: () => emit("roundtable") });
  }
  if (adapter.value.capabilities.fork) {
    items.push({ id: "fork", testId: "thread-fork", label: copy("Fork conversation", "分叉会话"), icon: GitFork, run: () => emit("fork") });
  }
  if (props.thread) {
    items.push({ id: "export-markdown", testId: "thread-export-markdown", label: t("exportMarkdown"), icon: Download, run: () => emit("export-markdown") });
    items.push({ id: "copy-markdown", testId: "thread-copy-markdown", label: t("copyMarkdown"), icon: Copy, run: () => emit("copy-markdown") });
  }
  return items;
});
const dangerItems = computed<MenuItem[]>(() => {
  const items: MenuItem[] = [
    { id: "clear", testId: "thread-clear", label: copy("Clear context", "清空上下文"), icon: RotateCcw, run: () => emit("clear") },
    {
      id: "archive",
      testId: "thread-archive",
      label: archived.value ? copy("Unarchive", "取消归档") : copy("Archive", "归档会话"),
      icon: archived.value ? ArchiveRestore : Archive,
      run: () => emit("archive", !archived.value),
    },
  ];
  if (canDelete.value) {
    items.push({ id: "delete", testId: "thread-delete", label: copy("Delete", "删除会话"), icon: Trash2, destructive: true, run: () => emit("delete") });
  }
  return items;
});

const moreTrigger = ref<HTMLElement | null>(null);
const moreMenu = ref<HTMLElement | null>(null);
const moreOpen = ref(false);
let unregisterMore: (() => void) | null = null;
const moreStyle = reactive({ top: "0px", left: "0px", width: "240px" });

function placeMore(): void {
  const anchor = moreTrigger.value;
  if (!anchor || !moreOpen.value) return;
  const rect = anchor.getBoundingClientRect();
  const margin = 12;
  const width = Math.min(240, Math.max(0, window.innerWidth - margin * 2));
  const height = moreMenu.value?.offsetHeight ?? 0;
  const left = Math.min(Math.max(margin, rect.right - width), Math.max(margin, window.innerWidth - width - margin));
  const below = rect.bottom + 6;
  const above = rect.top - height - 6;
  const top = below + height > window.innerHeight - margin && above > margin
    ? above
    : Math.min(below, Math.max(margin, window.innerHeight - height - margin));
  moreStyle.width = `${width}px`;
  moreStyle.left = `${left}px`;
  moreStyle.top = `${top}px`;
}

function openMore(): void {
  moreOpen.value = true;
  void nextTick(() => {
    placeMore();
    moreMenu.value?.querySelector<HTMLElement>("button")?.focus();
  });
}

function closeMore(returnFocus = false): void {
  if (!moreOpen.value) return;
  moreOpen.value = false;
  if (returnFocus) moreTrigger.value?.focus();
}

function toggleMore(): void {
  if (moreOpen.value) closeMore();
  else openMore();
}

function runMore(item: MenuItem): void {
  // Hand focus back to the toggle first: overlays opened from here capture
  // document.activeElement as their restore target, and the menu row that
  // would otherwise be captured is about to unmount.
  closeMore();
  moreTrigger.value?.focus();
  item.run();
}

function onMoreOutside(event: PointerEvent): void {
  if (!moreOpen.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (moreTrigger.value?.contains(target) || moreMenu.value?.contains(target)) return;
  closeMore();
}

function onMoreKeydown(event: KeyboardEvent): void {
  if (!moreOpen.value || event.key !== "Escape" || event.isComposing) return;
  // A floating layer above this menu (command palette, a dialog) owns
  // Escape first; only claim it when this menu is the topmost surface.
  const layerId = `thread-more-menu:${scopeKey(props.scope)}`;
  const top = modalLayers.value[modalLayers.value.length - 1];
  if (top && top.id !== layerId) return;
  event.preventDefault();
  event.stopPropagation();
  const layer = modalLayers.value[modalLayers.value.length - 1];
  if (layer?.id === layerId) navigateBack();
  else closeMore(true);
}

function onMoreViewport(event?: Event): void {
  if (!moreOpen.value) return;
  if (event?.type === "scroll" && event.target instanceof Node && moreMenu.value?.contains(event.target)) return;
  placeMore();
}

/** Registers this menu in the shared layer stack so Escape ordering stays
 *  honest: a layer above the menu receives Escape before the menu does.
 *  The id carries the scopeKey so split panes cannot overwrite each other's
 *  layer registration (each pane's menu is its own surface). */
watch(moreOpen, (open) => {
  if (open) {
    unregisterMore = pushModal({ id: `thread-more-menu:${scopeKey(props.scope)}`, close: () => closeMore(true) });
  } else {
    unregisterMore?.();
    unregisterMore = null;
  }
}, { flush: "post" });

watch(() => props.scope.threadId, () => closeMore());

onMounted(() => {
  document.addEventListener("pointerdown", onMoreOutside);
  document.addEventListener("keydown", onMoreKeydown, true);
  window.addEventListener("resize", onMoreViewport);
  window.addEventListener("scroll", onMoreViewport, true);
});
onBeforeUnmount(() => {
  unregisterMore?.();
  unregisterMore = null;
  document.removeEventListener("pointerdown", onMoreOutside);
  document.removeEventListener("keydown", onMoreKeydown, true);
  window.removeEventListener("resize", onMoreViewport);
  window.removeEventListener("scroll", onMoreViewport, true);
});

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
  groupTopic: groupLike.value,
  groupUnknown: props.groupUnknown ?? false,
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
  groupLike.value,
  props.paneModAvailable === true,
].join("|"));
</script>

<template>
  <PluginSlot name="thread.header" replace :context="overrideContext" :context-key="overrideContextKey">
  <header v-if="mobileChrome" class="thread-header thread-header-anchor" data-test="thread-header">
    <h1 class="sr-only" data-test="thread-title">{{ title }}</h1>
  </header>
  <header v-else class="thread-header" data-test="thread-header">
    <div class="thread-header-main">
      <div class="thread-header-title">
        <BotAvatar
          v-if="kind === 'direct' || (kind === 'topic' && !groupLike)"
          :avatar="avatar ?? headerAvatar"
          :driver="driver"
          :name="title"
          :size="36"
          static
          class="thread-header-avatar"
        />
        <GroupAvatarStack
          v-else-if="groupLike"
          :bots="members ?? []"
          :size="36"
          :name="title"
          :total-count="memberCount"
          :disabled-count="members?.filter((member) => member.enabled === false).length ?? 0"
          class="thread-header-avatar"
        />
        <span v-if="isTopic" class="thread-header-kind" data-test="thread-kind">{{ kindLabel }}</span>
        <AgentIcon
          v-if="kind === 'session' && agentDriver"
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
        <div class="thread-header-tools">
          <button
            v-if="paneModAvailable"
            type="button"
            class="thread-header-pill"
            data-test="thread-terminal-takeover"
            :aria-label="t('claudeTakeoverTitle')"
            :title="t('claudeTakeoverTitle')"
            @click="emit('terminal-takeover')"
          ><PanelTopOpen :size="15" aria-hidden="true" /></button>
          <BotGlancePopover
            v-if="kind === 'direct' && thread"
            :scope="scope"
            :store="store"
            :thread="thread"
            :avatar="avatar ?? headerAvatar"
            :driver="driver"
            :bot-disabled="botDisabled"
            :locale="locale"
            @open="emit('open', $event)"
            @persona="emit('persona')"
            @topic="emit('topic')"
          />
          <button
            v-if="showPersona"
            type="button"
            class="thread-header-pill"
            data-test="thread-persona"
            :aria-label="copy('Bot settings', 'Bot 设置')"
            :title="copy('Bot settings', 'Bot 设置')"
            @click="emit('persona')"
          ><Settings2 :size="15" aria-hidden="true" /></button>
          <button
            v-if="showMembers"
            type="button"
            class="thread-header-pill"
            data-test="thread-members"
            :aria-label="membersLabel"
            :title="membersLabel"
            @click="emit('members')"
          ><Users :size="15" aria-hidden="true" /><span v-if="memberCount" class="thread-header-badge" data-test="thread-members-count" aria-hidden="true">{{ memberCount }}</span></button>
          <button
            v-if="showPolicy"
            type="button"
            class="thread-header-pill"
            data-test="thread-policy"
            :aria-label="copy('Group settings', '群设置')"
            :title="copy('Group settings', '群设置')"
            @click="emit('policy')"
          ><Settings2 :size="15" aria-hidden="true" /></button>
          <button
            ref="moreTrigger"
            type="button"
            class="thread-header-button thread-more-toggle"
            :class="{ 'is-active': moreOpen }"
            data-test="thread-more-toggle"
            aria-haspopup="menu"
            :aria-expanded="moreOpen"
            :aria-label="copy('More actions', '更多操作')"
            :title="copy('More actions', '更多操作')"
            @click="toggleMore"
          ><MoreHorizontal :size="16" aria-hidden="true" /></button>
          <PluginSlot name="pane.header.actions" :context="{ scope, thread: thread ?? undefined }" />
        </div>
      </div>
    </div>

    <p v-if="description" class="thread-header-description" :title="description" data-test="thread-group-description">{{ description }}</p>
    <div v-if="showTopics" class="thread-header-topics">
      <PluginSlot name="thread.topics" :context="{ scope, thread: thread ?? undefined, store, locale }">
        <TopicSwitcher :store="store" :scope="scope" :thread="thread" :locale="locale" @open="emit('open', $event)" @open-new-tab="emit('open-new-tab', $event)" @created-untitled="emit('created-untitled', $event)" @archived-current="emit('archived-current', $event)" />
      </PluginSlot>
    </div>

    <p v-if="switchError" class="thread-header-error" role="alert" data-test="thread-switch-error">
      {{ switchError }}
    </p>
  </header>
  </PluginSlot>

  <Teleport to="body">
    <Transition name="thread-menu">
      <div
        v-if="moreOpen"
        ref="moreMenu"
        class="thread-more-menu"
        role="menu"
        :aria-label="copy('More actions', '更多操作')"
        :style="moreStyle"
        data-test="thread-more-menu"
      >
        <div class="thread-more-section">
          <p class="thread-more-title">{{ copy("View & tools", "查看与工具") }}</p>
          <button
            v-for="item in toolItems"
            :key="item.id"
            type="button"
            role="menuitem"
            class="thread-more-item"
            :data-test="item.testId"
            @click="runMore(item)"
          >
            <component :is="item.icon" :size="15" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </button>
        </div>
        <div class="thread-more-divider" role="separator" />
        <div class="thread-more-section is-danger">
          <p class="thread-more-title">{{ copy("Changes or deletes data", "会改变或删除数据") }}</p>
          <button
            v-for="item in dangerItems"
            :key="item.id"
            type="button"
            role="menuitem"
            class="thread-more-item is-danger"
            :class="{ 'is-destructive': item.destructive }"
            :data-test="item.testId"
            @click="runMore(item)"
          >
            <component :is="item.icon" :size="15" aria-hidden="true" />
            <span>{{ item.label }}</span>
          </button>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.thread-header {
  border-bottom: 1px solid var(--hairline);
  padding: 0.4375rem 0.875rem;
  background: transparent;
}
.thread-header.thread-header-anchor {
  position: absolute;
  height: 0;
  padding: 0;
  border: 0;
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
  font-size: 0.875rem;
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
  flex: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fg) 6%, transparent);
  color: var(--fg-muted);
  padding: 0.0625rem 0.4375rem;
  font-size: 0.6875rem;
  font-weight: 550;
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
.thread-header-tools {
  display: contents;
}
.thread-header-button {
  display: inline-grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  min-height: 1.75rem;
  min-width: 1.75rem;
  flex: none;
  border: 1px solid transparent;
  border-radius: 0.4375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  font: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), background-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-header-button:hover,
.thread-header-button.is-active {
  color: var(--fg);
  background: var(--fill-hover);
}
.thread-header-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  color: var(--fg);
}
.thread-header-pill {
  position: relative;
  display: inline-grid;
  width: 1.75rem;
  height: 1.75rem;
  min-height: 1.75rem;
  min-width: 1.75rem;
  flex: none;
  place-items: center;
  gap: 0;
  border: 1px solid transparent;
  border-radius: 0.4375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  font: inherit;
  cursor: pointer;
  transition: color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), background-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-header-pill:hover {
  color: var(--fg);
  background: var(--fill-hover);
  border-color: var(--hairline);
}
.thread-header-pill.is-active { border-color: color-mix(in srgb, var(--accent) 40%, var(--hairline)); color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
.thread-header-badge {
  position: absolute;
  top: -0.3125rem;
  right: -0.3125rem;
  display: inline-grid;
  min-width: 1rem;
  height: 1rem;
  place-items: center;
  border-radius: 999px;
  background: var(--fill-strong, var(--fill-hover));
  box-shadow: 0 0 0 2px var(--raised);
  padding: 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.5625rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.thread-header-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
  color: var(--fg);
}
.thread-header-pill:active,
.thread-header-button:active {
  transform: scale(0.97);
}
.thread-more-menu {
  max-height: calc(100dvh - 2rem);
  overflow-y: auto;
  position: fixed;
  z-index: 72;
  display: grid;
  gap: 0.25rem;
  padding: 0.375rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--raised) 92%, var(--surface));
  box-shadow: var(--shadow-pop);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  color: var(--fg);
  transform-origin: top right;
}
.thread-more-section {
  display: grid;
  gap: 0.0625rem;
}
.thread-more-title {
  margin: 0;
  padding: 0.25rem 0.5rem 0.1875rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.thread-more-divider {
  height: 1px;
  margin: 0.125rem 0.25rem;
  background: var(--hairline);
}
.thread-more-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2.25rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color 120ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-more-item > svg {
  flex: none;
}
.thread-more-item:hover {
  background: var(--fill-hover);
}
.thread-more-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
@media (pointer: coarse) {
  .thread-more-item { min-height: 2.75rem; }
}
.thread-more-item.is-danger:hover {
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
/* Only the irreversible action wears the danger colour at rest; the rest tint on hover. */
.thread-more-item.is-destructive {
  color: var(--danger);
}
.thread-more-item.is-destructive:hover {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.thread-menu-enter-active {
  transition: opacity 140ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform 140ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.thread-menu-leave-active {
  transition: opacity 110ms var(--ease-exit, cubic-bezier(0.4, 0, 1, 1)), transform 110ms var(--ease-exit, cubic-bezier(0.4, 0, 1, 1));
}
.thread-menu-enter-from,
.thread-menu-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.96);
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
  .thread-header-tools {
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    align-items: center;
    gap: 0.25rem;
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
  .thread-header-button,
  .thread-header-pill {
    min-width: 2rem;
    min-height: 2rem;
    flex: none;
  }
}
@media (pointer: coarse) {
  .thread-header-button,
  .thread-header-pill {
    min-width: 2.75rem;
    min-height: 2.75rem;
  }
  .thread-more-item {
    min-height: 2.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .thread-header-button,
  .thread-header-pill,
  .thread-more-item,
  .thread-menu-enter-active,
  .thread-menu-leave-active {
    transition: none;
  }
}
</style>
