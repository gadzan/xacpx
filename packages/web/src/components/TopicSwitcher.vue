<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Archive, ArchiveRestore, Check, ChevronDown, ExternalLink, LoaderCircle, Pencil, Plus, Search, X } from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import type { TopicSummary } from "../lib/topic-worktree-trace-api";
import { createTopic as createTopicRpc, listTopics, pluginApiUnavailable } from "../lib/topic-worktree-trace-api";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  store: ThreadEngine;
  scope: ThreadScope;
  thread?: Thread | null;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  /** In-place switch inside the current Bot tab (default). The Shell owns
   *  tab identity; this component never asks for a new window tab. */
  open: [scope: ThreadScope];
  /** Explicit "open in new tab" secondary action. */
  "open-new-tab": [scope: ThreadScope];
  /** A lightweight (untitled) topic was created and switched in: the Shell
   *  may land focus in the Composer (the one sanctioned auto-focus path). */
  "created-untitled": [scope: ThreadScope];
  /** The current topic was archived and the switcher fell back to the parent. */
  "archived-current": [scope: ThreadScope];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const open = ref(false);
const loading = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
const includeArchived = ref(false);
const topics = ref<TopicSummary[]>([]);
const creating = ref(false);
const createFailed = ref(false);
const createError = ref<string | null>(null);
const creatingInline = ref(false);
const newTopicDraft = ref("");
const newTopicInput = ref<HTMLInputElement | null>(null);
const renameTargetId = ref<string | null>(null);
const renameDraft = ref("");
const renameInput = ref<HTMLInputElement[]>([]);
const renameBusy = ref(false);
const renameError = ref<string | null>(null);
const archiveBusyId = ref<string | null>(null);
const archivedNotice = ref<string | null>(null);
let archivedNoticeTimer: ReturnType<typeof setTimeout> | undefined;
const query = ref("");
const searchInput = ref<HTMLInputElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const panelStyle = ref({ top: "0px", left: "0px", width: "320px", maxHeight: "min(24rem,60vh)", transformOrigin: "top center" });
const trigger = ref<HTMLElement | null>(null);
let epoch = 0;
let createEpoch = 0;

const COPY = {
  en: {
    search: "Search topics",
    clearSearch: "Clear search",
    noMatch: "No matching topics.",
    active: "{n} active",
    running: "Running",
    archived: "Archived",
    updated: "Updated",
    noTime: "No activity yet",
    retry: "Retry",
    returnMain: "Back to main conversation",
    untitledPending: "(waiting for the first reply)",
  },
  zh: {
    search: "搜索子话题",
    clearSearch: "清除搜索",
    noMatch: "没有匹配的子话题。",
    active: "{n} 个活动",
    running: "运行中",
    archived: "已归档",
    updated: "更新于",
    noTime: "暂无活动",
    retry: "重试",
    returnMain: "返回主会话",
    untitledPending: "（等待首轮对话命名）",
  },
} as const;

const locale = computed(() => resolveThreadLocale(props.locale));
const msg = (key: keyof (typeof COPY)["en"]) => COPY[locale.value][key];
const normalizedQuery = computed(() => query.value.trim().toLowerCase());
const filteredTopics = computed(() => {
  const term = normalizedQuery.value;
  return term ? topics.value.filter((topic) => topic.title.toLowerCase().includes(term)) : topics.value;
});
const activeTopicCount = computed(() => topics.value.filter((topic) => !topic.archived).length);
const activeTopicLabel = computed(() => msg("active").replace("{n}", String(activeTopicCount.value)));

function updatedLabel(topic: TopicSummary): string {
  const timestamp = Date.parse(topic.lastActiveAt);
  if (!Number.isFinite(timestamp)) return msg("noTime");
  const date = new Date(timestamp);
  return `${msg("updated")} ${date.toLocaleString(locale.value === "zh" ? "zh-CN" : "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}

const parentThreadId = computed(() => {
  const thread = props.thread;
  if (!thread) return null;
  if (thread.kind === "topic") return thread.parentThreadId ?? null;
  if (thread.kind === "direct" || thread.kind === "group") return thread.id;
  return null;
});
const activeTopicId = computed(() => props.thread?.kind === "topic" ? props.thread.id : null);
const activeTopic = computed(() => topics.value.find((topic) => topic.threadId === activeTopicId.value) ?? null);
const pillLabel = computed(() => topicDisplayTitle(activeTopic.value ?? null, activeTopicId.value ? props.thread : null));

/** Placeholder rule (TOPIC-001 §2.3): only the auto-title state decides.
 *  The stored literal title is never shown for a pending/untitled topic. */
function isUntitledTopic(topic: TopicSummary | null | undefined): boolean {
  return topic?.autoTitlePending === true || topic?.autoTitleUntitled === true;
}
function isUntitledThread(thread: Thread | null | undefined): boolean {
  const marker = (thread?.policy as { autoTitle?: { pending?: unknown; untitled?: unknown } } | undefined)?.autoTitle;
  return marker?.pending === true || marker?.untitled === true;
}
function topicDisplayTitle(topic: TopicSummary | null | undefined, thread?: Thread | null): string {
  if (topic?.autoTitlePending === true) return `${t("topicsUntitled")} ${msg("untitledPending")}`;
  if (isUntitledTopic(topic) || (!topic && isUntitledThread(thread))) return t("topicsUntitled");
  return topic?.title || thread?.title || t("topicsTitle");
}
const returnParentLabel = computed(() => {
  const parent = parentThreadId.value;
  const botName = parent ? props.store.threadById?.(props.scope.instanceId, parent)?.title : undefined;
  return botName ? t("topicsReturnToBot").replace("{name}", botName) : msg("returnMain");
});
function topicAriaLabel(topic: TopicSummary): string {
  return isUntitledTopic(topic) ? t("topicsUntitledPending") : topic.title;
}

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  const parent = parentThreadId.value;
  topics.value = [];
  error.value = null;
  unavailable.value = false;
  if (!parent) {
    loading.value = false;
    return;
  }
  loading.value = true;
  try {
    const loaded = await listTopics(
      props.store,
      { instanceId: props.scope.instanceId, threadId: parent },
      includeArchived.value,
    );
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    topics.value = loaded;
    void nextTick(place);
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (current === epoch) loading.value = false;
  }
}

function select(topic: TopicSummary): void {
  open.value = false;
  emit("open", { instanceId: props.scope.instanceId, threadId: topic.threadId });
}

function returnToParent(): void {
  const parent = parentThreadId.value;
  if (!parent) return;
  open.value = false;
  emit("open", { instanceId: props.scope.instanceId, threadId: parent });
}

function composingNow(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function openInlineCreate(): void {
  if (creating.value || !parentThreadId.value) return;
  creatingInline.value = true;
  newTopicDraft.value = "";
  createFailed.value = false;
  createError.value = null;
  void nextTick(() => newTopicInput.value?.focus());
}
function cancelInlineCreate(refocus = true): void {
  creatingInline.value = false;
  newTopicDraft.value = "";
  if (refocus) void nextTick(() => trigger.value?.focus());
}
function onInlineCreateKeydown(event: KeyboardEvent): void {
  event.stopPropagation();
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelInlineCreate();
    return;
  }
  if (event.key === "Enter" && !composingNow(event)) {
    event.preventDefault();
    void createTopic(newTopicDraft.value);
  }
}

async function createTopic(rawTitle = ""): Promise<void> {
  const parent = parentThreadId.value;
  if (!parent || creating.value) return;
  const title = rawTitle.trim();
  const instanceId = props.scope.instanceId;
  const current = ++createEpoch;
  const account = props.store.accountEpoch();
  const snapshot = `${instanceId}\u0000${parent}\u0000${open.value ? "open" : "closed"}`;
  creating.value = true;
  createFailed.value = false;
  createError.value = null;
  try {
    const thread = await createTopicRpc(props.store, { instanceId, threadId: parent }, title ? { title } : {});
    if (current !== createEpoch || account !== props.store.accountEpoch()) return;
    if (snapshot !== `${props.scope.instanceId}\u0000${parentThreadId.value ?? ""}\u0000${open.value ? "open" : "closed"}`) return;
    props.store.rememberThread(thread, instanceId);
    creatingInline.value = false;
    newTopicDraft.value = "";
    query.value = "";
    open.value = false;
    emit("open", { instanceId, threadId: thread.id });
    if (!title) emit("created-untitled", { instanceId, threadId: thread.id });
    void load();
  } catch (cause) {
    if (current !== createEpoch || account !== props.store.accountEpoch() || !open.value) return;
    createFailed.value = true;
    createError.value = pluginApiUnavailable(cause)
      ? t("topicsUnavailable")
      : cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (current === createEpoch) creating.value = false;
  }
}

async function retryCreate(): Promise<void> {
  createFailed.value = false;
  createError.value = null;
  await createTopic(newTopicDraft.value);
}

function startRename(topic: TopicSummary): void {
  if (renameBusy.value) return;
  renameTargetId.value = topic.threadId;
  renameDraft.value = isUntitledTopic(topic) ? "" : topic.title;
  renameError.value = null;
  void nextTick(() => {
    const target = renameInput.value.find((entry) => entry?.dataset?.test === `topic-rename-input-${topic.threadId}`) ?? renameInput.value[0];
    target?.focus?.();
    target?.select?.();
  });
}
function cancelRename(refocusRow = true): void {
  const id = renameTargetId.value;
  renameTargetId.value = null;
  renameDraft.value = "";
  renameError.value = null;
  if (refocusRow && id) {
    void nextTick(() => panel.value?.querySelector<HTMLElement>(`[data-test="topic-rename-${id}"]`)?.focus());
  }
}
function onRenameKeydown(event: KeyboardEvent, topic: TopicSummary): void {
  event.stopPropagation();
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    cancelRename();
    return;
  }
  if (event.key === "Enter" && !composingNow(event)) {
    event.preventDefault();
    void commitRename(topic);
  }
}
async function commitRename(topic: TopicSummary): Promise<void> {
  if (renameBusy.value || renameTargetId.value !== topic.threadId) return;
  const title = renameDraft.value.trim();
  if (!title || title.length > 500 || title === topic.title) {
    cancelRename();
    return;
  }
  renameBusy.value = true;
  renameError.value = null;
  try {
    const updated = await props.store.updateThread(
      { instanceId: props.scope.instanceId, threadId: topic.threadId },
      { title, ...(topic.revision !== undefined ? { expectedRevision: topic.revision } : {}) },
    );
    topics.value = topics.value.map((entry) => entry.threadId === topic.threadId
      ? { ...entry, title: updated.title ?? title, revision: updated.revision, autoTitlePending: false, autoTitleUntitled: false }
      : entry);
    cancelRename();
  } catch (cause) {
    renameError.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    renameBusy.value = false;
  }
}
function showArchivedNotice(): void {
  archivedNotice.value = t("topicsArchivedNotice");
  if (archivedNoticeTimer) clearTimeout(archivedNoticeTimer);
  archivedNoticeTimer = setTimeout(() => { archivedNotice.value = null; }, 2400);
}
async function toggleArchive(topic: TopicSummary): Promise<void> {
  const instanceId = props.scope.instanceId;
  if (archiveBusyId.value) return;
  if (!topic.archived && topic.activeTurnCount > 0) return;
  const nextArchived = !topic.archived;
  archiveBusyId.value = topic.threadId;
  renameError.value = null;
  try {
    const updated = await props.store.archiveThread(
      { instanceId, threadId: topic.threadId },
      nextArchived,
      topic.revision,
    );
    const wasCurrent = topic.threadId === activeTopicId.value;
    topics.value = topics.value.map((entry) => entry.threadId === topic.threadId
      ? { ...entry, archived: updated.status === "archived", revision: updated.revision }
      : entry);
    if (nextArchived && !includeArchived.value) {
      topics.value = topics.value.filter((entry) => entry.threadId !== topic.threadId);
    }
    if (nextArchived && wasCurrent) {
      const parent = parentThreadId.value;
      open.value = false;
      emit("archived-current", { instanceId, threadId: parent ?? topic.threadId });
      if (parent) emit("open", { instanceId, threadId: parent });
      showArchivedNotice();
    }
  } catch (cause) {
    renameError.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    archiveBusyId.value = null;
  }
}
function openInNewTab(event: Event, topic: TopicSummary): void {
  event.stopPropagation();
  open.value = false;
  emit("open-new-tab", { instanceId: props.scope.instanceId, threadId: topic.threadId });
}
function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

function place(): void {
  const anchor = trigger.value;
  if (!anchor || !open.value) return;
  const rect = anchor.getBoundingClientRect();
  const margin = 12;
  const gap = 6;
  const width = Math.min(320, window.innerWidth - margin * 2);
  const natural = Math.min(panel.value?.scrollHeight ?? 420, 480);
  const below = window.innerHeight - rect.bottom - gap - margin;
  const above = rect.top - gap - margin;
  const useAbove = below < Math.min(natural, 240) && above > below;
  const maxHeight = Math.max(160, useAbove ? above : below);
  panelStyle.value = {
    width: `${width}px`,
    left: `${clamp(rect.left, margin, window.innerWidth - width - margin)}px`,
    maxHeight: `${maxHeight}px`,
    transformOrigin: useAbove ? "bottom center" : "top center",
    top: useAbove
      ? `${Math.max(margin, rect.top - gap - Math.min(natural, maxHeight))}px`
      : `${rect.bottom + gap}px`,
  };
}

function closeOnOutside(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (trigger.value?.contains(target)) return;
  if (panel.value?.contains(target)) return;
  if (target instanceof Element && target.closest(".topic-switcher-panel")) return;
  open.value = false;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    if (!open.value) return;
    event.preventDefault();
    open.value = false;
    trigger.value?.focus();
    return;
  }
  if (!open.value) return;
  if (event.key === "Enter" && event.target === searchInput.value) {
    const first = filteredTopics.value[0];
    if (!first) return;
    event.preventDefault();
    select(first);
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  const items = Array.from(panel.value?.querySelectorAll<HTMLElement>("[data-topic-nav-item]") ?? [])
    .filter((item) => !item.hasAttribute("disabled"));
  if (!items.length) return;
  const active = document.activeElement instanceof HTMLElement && panel.value?.contains(document.activeElement)
    ? document.activeElement
    : event.target instanceof HTMLElement
      ? event.target
      : null;
  const current = active ? items.indexOf(active) : -1;
  const delta = event.key === "ArrowDown" ? 1 : -1;
  const next = current < 0 ? (delta > 0 ? 0 : items.length - 1) : (current + delta + items.length) % items.length;
  items[next]?.focus();
}

watch(
  [() => props.scope.instanceId, parentThreadId, () => props.store.recentNamespace(), includeArchived],
  () => { void load(); },
  { immediate: true },
);
watch(
  () => [props.scope.instanceId, parentThreadId],
  () => {
    createEpoch += 1;
    creating.value = false;
    createFailed.value = false;
    createError.value = null;
  },
);
watch(query, () => { void nextTick(place); });
watch(open, (value) => {
  if (value) {
    query.value = "";
    createFailed.value = false;
    createError.value = null;
    if (error.value || unavailable.value) void load();
    void nextTick(() => {
      place();
      if (typeof window.matchMedia !== "function" || !window.matchMedia("(max-width: 640px)").matches) {
        searchInput.value?.focus();
      }
    });
  } else {
    createEpoch += 1;
    creating.value = false;
    createFailed.value = false;
    createError.value = null;
    creatingInline.value = false;
    newTopicDraft.value = "";
    cancelRename(false);
  }
});
function onViewportChange(event?: Event): void {
  if (!open.value) return;
  if (event?.type === "scroll" && event.target instanceof Node && panel.value?.contains(event.target)) return;
  place();
}

let unsubscribeStore: (() => void) | undefined;
function onStoreEvent(event: { type: string; instanceId?: string; threadId?: string; event?: { kind?: string; payload?: { action?: unknown } } }): void {
  if (event.type !== "thread.event" || event.event?.kind !== "lifecycle") return;
  const action = event.event.payload?.action;
  if (action !== "thread.updated" && action !== "thread.archived" && action !== "thread.restored") return;
  if (event.instanceId !== props.scope.instanceId) return;
  const thread = props.store.threadById?.(event.instanceId, event.threadId ?? "");
  if (thread) {
    topics.value = topics.value.map((entry) => entry.threadId === thread.id
      ? { ...entry, title: thread.title ?? entry.title, revision: thread.revision, archived: thread.status === "archived" }
      : entry);
  }
  if (open.value) void load();
}
onMounted(() => {
  unsubscribeStore = props.store.subscribe?.(onStoreEvent as Parameters<NonNullable<typeof props.store.subscribe>>[0]);
  document.addEventListener("pointerdown", closeOnOutside);
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, true);
});
onBeforeUnmount(() => {
  if (archivedNoticeTimer) clearTimeout(archivedNoticeTimer);
  unsubscribeStore?.();
  document.removeEventListener("pointerdown", closeOnOutside);
  window.removeEventListener("resize", onViewportChange);
  window.removeEventListener("scroll", onViewportChange, true);
});
</script>

<template>
  <div class="topic-switcher" data-test="topic-switcher" @keydown="onKeydown">
    <button
      ref="trigger"
      type="button"
      class="topic-switcher-trigger"
      data-test="topic-switcher-trigger"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :title="pillLabel"
      @click="open = !open"
    >
      <span class="topic-switcher-label" :data-test="thread?.kind === 'direct' ? 'topic-menu' : 'group-topic-pill'">{{ pillLabel }}</span>
      <LoaderCircle v-if="loading" :size="12" class="spinning" aria-hidden="true" />
      <span v-if="activeTopic?.pendingApprovals" class="topic-badge needs-you" data-test="topic-pill-needs-you">{{ activeTopic.pendingApprovals }}</span>
      <LoaderCircle v-else-if="activeTopic?.activeTurnCount" :size="12" class="spinning topic-running" :aria-label="t('topicsRunning')" />
      <ChevronDown :size="12" :class="{ 'is-open': open }" class="topic-switcher-chevron" aria-hidden="true" />
    </button>

    <div v-if="open" ref="panel" class="topic-switcher-panel thin-scroll" data-test="topic-switcher-panel" role="listbox" :aria-label="t('topicsTitle')" :style="panelStyle">
      <div class="topic-panel-head">
        <strong>{{ t("topicsTitle") }}</strong>
        <span v-if="!unavailable" class="topic-active-count" data-test="topic-active-count">{{ activeTopicLabel }}</span>
      </div>
      <label class="topic-search" data-test="topic-search-field">
        <Search :size="13" aria-hidden="true" />
        <input ref="searchInput" v-model="query" type="search" data-test="topic-search" :placeholder="msg('search')" :aria-label="msg('search')" />
        <button v-if="query" type="button" class="topic-search-clear" data-test="topic-search-clear" :aria-label="msg('clearSearch')" @click="query = ''"><X :size="12" /></button>
      </label>
      <p v-if="loading && !topics.length" class="topic-note" data-test="topic-loading">{{ t("topicsLoading") }}</p>
      <p v-else-if="unavailable" class="topic-note" data-test="topic-unavailable">{{ t("topicsUnavailable") }}</p>
      <p v-if="error || createError" class="topic-note is-error" role="alert" data-test="topic-error">{{ error || createError }}</p>
      <p v-if="renameError" class="topic-note is-error" role="alert" data-test="topic-action-error">{{ renameError }}</p>
      <p v-if="archivedNotice" class="topic-note" role="status" data-test="topic-archived-notice">{{ archivedNotice }}</p>
      <button v-if="createFailed" type="button" class="topic-retry" data-test="topic-create-retry" @click="retryCreate">{{ msg("retry") }}</button>
      <button
        v-if="parentThreadId && activeTopicId"
        type="button"
        class="topic-row topic-parent is-current"
        data-test="topic-return-parent"
        data-topic-nav-item
        aria-current="true"
        @click="returnToParent"
      >
        <span class="topic-row-title">{{ returnParentLabel }}</span>
        <Check :size="13" class="topic-check" aria-hidden="true" />
      </button>
      <p v-if="query.trim() && !filteredTopics.length && !loading && !unavailable" class="topic-note" data-test="topic-search-empty">{{ msg("noMatch") }}</p>
      <p v-else-if="!topics.length && !loading && !unavailable" class="topic-note" data-test="topic-empty">{{ t("topicsEmpty") }}</p>
      <div
        v-for="topic in filteredTopics"
        :key="topic.threadId"
        role="option"
        tabindex="0"
        class="topic-row topic-topic-row"
        :class="{ 'is-active': topic.threadId === activeTopicId, 'is-archived': topic.archived }"
        :aria-selected="topic.threadId === activeTopicId"
        :aria-label="topicAriaLabel(topic)"
        :data-test="`topic-item-${topic.threadId}`"
        :data-topic-id="topic.threadId"
        :data-topic-status="topic.latestTurnState ?? ''"
        data-topic-nav-item
        @click="select(topic)"
        @keydown.enter.prevent="renameTargetId === topic.threadId ? undefined : select(topic)"
      >
        <span class="topic-row-main">
          <input
            v-if="renameTargetId === topic.threadId"
            ref="renameInput"
            v-model="renameDraft"
            type="text"
            maxlength="500"
            class="topic-rename-input"
            :data-test="`topic-rename-input-${topic.threadId}`"
            :aria-label="t('topicsRename')"
            :disabled="renameBusy"
            @click.stop
            @keydown="onRenameKeydown($event, topic)"
            @blur="commitRename(topic)"
          />
          <span v-else class="topic-row-title">{{ topicDisplayTitle(topic) }}</span>
          <span class="topic-row-meta">
            <span v-if="topic.autoTitlePending" class="topic-untitled-dot" aria-hidden="true" />
            <span class="topic-time">{{ updatedLabel(topic) }}</span>
            <span v-if="topic.archived" class="topic-flag is-archived-status" :title="t('topicsArchived')"><Archive :size="11" />{{ msg("archived") }}</span>
            <span v-else-if="topic.activeTurnCount" class="topic-flag is-running" :title="t('topicsRunning')"><LoaderCircle :size="11" class="spinning" />{{ msg("running") }}</span>
          </span>
        </span>
        <span v-if="topic.pendingApprovals" class="topic-badge needs-you" :title="t('topicsPending')">{{ topic.pendingApprovals }}</span>
        <Check v-if="topic.threadId === activeTopicId && renameTargetId !== topic.threadId" :size="13" class="topic-check" :aria-label="t('topicsCurrent')" />
        <span class="topic-row-actions" :class="{ 'is-editing': renameTargetId === topic.threadId }">
          <button
            v-if="!topic.archived"
            type="button"
            class="topic-row-action"
            :data-test="`topic-rename-${topic.threadId}`"
            :aria-label="t('topicsRename')"
            :title="t('topicsRename')"
            @click.stop="startRename(topic)"
          ><Pencil :size="13" aria-hidden="true" /></button>
          <button
            v-if="topic.archived"
            type="button"
            class="topic-row-action"
            :data-test="`topic-unarchive-${topic.threadId}`"
            :aria-label="t('topicsUnarchive')"
            :title="t('topicsUnarchive')"
            :disabled="archiveBusyId === topic.threadId"
            @click.stop="toggleArchive(topic)"
          ><ArchiveRestore :size="13" aria-hidden="true" /></button>
          <button
            v-else
            type="button"
            class="topic-row-action"
            :data-test="`topic-archive-${topic.threadId}`"
            :aria-label="t('topicsArchive')"
            :title="topic.activeTurnCount ? t('topicsRunning') : t('topicsArchive')"
            :disabled="archiveBusyId === topic.threadId || topic.activeTurnCount > 0"
            @click.stop="toggleArchive(topic)"
          ><Archive :size="13" aria-hidden="true" /></button>
          <button
            type="button"
            class="topic-row-action"
            :data-test="`topic-newtab-${topic.threadId}`"
            :aria-label="t('topicsOpenInNewTab')"
            :title="t('topicsOpenInNewTab')"
            @click.stop="openInNewTab($event, topic)"
          ><ExternalLink :size="13" aria-hidden="true" /></button>
        </span>
        <span class="topic-row-actions-spacer" aria-hidden="true" />
      </div>
      <label v-if="!unavailable" class="topic-archived-toggle" data-test="topic-archived-toggle">
        <input v-model="includeArchived" type="checkbox" />
        <span>{{ t("topicsShowArchived") }}</span>
      </label>
      <div v-if="!unavailable && creatingInline" class="topic-row topic-new-inline" :aria-busy="creating">
        <Plus :size="13" aria-hidden="true" />
        <input
          ref="newTopicInput"
          v-model="newTopicDraft"
          type="text"
          maxlength="500"
          class="topic-new-input"
          data-test="topic-new-input"
          :placeholder="t('topicsNewPlaceholder')"
          :aria-label="t('topicsNewPlaceholder')"
          :disabled="creating"
          @keydown="onInlineCreateKeydown"
        />
        <button
          type="button"
          class="topic-new-confirm"
          data-test="topic-new-confirm"
          :aria-label="t('topicsNew')"
          :title="t('topicsNew')"
          :disabled="creating"
          @mousedown.prevent
          @click="createTopic(newTopicDraft)"
        >
          <LoaderCircle v-if="creating" :size="13" class="spinning" />
          <Check v-else :size="13" aria-hidden="true" />
        </button>
      </div>
      <button
        v-else-if="!unavailable"
        type="button"
        class="topic-row topic-new"
        data-test="topic-new"
        :disabled="creating || !parentThreadId"
        @click="openInlineCreate"
      >
        <LoaderCircle v-if="creating" :size="13" class="spinning" />
        <Plus v-else :size="13" />
        <span :data-test="thread?.kind === 'group' || thread?.kind === 'topic' ? 'group-new-topic-button' : 'new-topic-button'">{{ t("topicsNew") }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.topic-switcher { position: relative; min-width: 0; }
.topic-switcher-trigger {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  max-width: min(18rem, 60vw);
  min-height: 2rem;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--fg);
  padding: 0 0.625rem;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}
.topic-switcher-trigger:hover, .topic-switcher-trigger[aria-expanded="true"] { background: var(--fill-hover); border-color: var(--border-hover); }
.topic-switcher-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.topic-switcher-chevron { transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.topic-switcher-trigger { transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.topic-switcher-trigger:active { transform: scale(0.98); }
.topic-switcher-chevron.is-open { transform: rotate(180deg); }
.topic-switcher-panel {
  position: fixed;
  z-index: 40;
  top: 0;
  left: 0;
  display: grid;
  gap: 0.25rem;
  width: min(20rem, calc(100vw - 2rem));
  max-height: min(24rem, 60vh);
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--hairline-strong);
  border-radius: 10px;
  background: var(--raised);
  padding: 0.5rem;
  transform-origin: top center;
  animation: topic-panel-pop var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  box-shadow: var(--shadow-pop);
}
.topic-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.3125rem 0.375rem 0.4375rem; }
.topic-panel-head strong { font-size: 0.8125rem; font-weight: 650; }
.topic-active-count { border-radius: 999px; background: var(--fill-hover); padding: 0.0625rem 0.4375rem; color: var(--fg-muted); font-size: 0.625rem; white-space: nowrap; }
.topic-search { display: flex; align-items: center; gap: 0.375rem; min-height: 2.25rem; border: 1px solid var(--hairline-strong); border-radius: 0.5625rem; background: var(--bg); padding: 0 0.5rem; color: var(--fg-subtle); }
.topic-search:focus-within { border-color: var(--border-focus); outline: none; box-shadow: none; }
.topic-search input { min-width: 0; flex: 1; border: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.75rem; outline: none; }
.topic-search input::-webkit-search-cancel-button { display: none; }
.topic-search-clear { display: grid; place-items: center; width: 1.5rem; height: 1.5rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-subtle); cursor: pointer; }
.topic-search-clear:hover { background: var(--fill-hover); color: var(--fg); }
.topic-row {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  min-height: 2.5rem;
  border: 0;
  border-radius: 0.5625rem;
  background: transparent;
  color: var(--fg);
  padding: 0.375rem 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.topic-row:hover, .topic-row.is-active { background: var(--fill-hover); }
.topic-row.is-active { font-weight: 600; }
.topic-row.is-archived { color: var(--fg-muted); }
.topic-row-title { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.topic-topic-row { min-height: 3.25rem; align-items: flex-start; border: 1px solid transparent; }
.topic-topic-row.is-active { border-color: color-mix(in srgb, var(--accent) 25%, var(--hairline)); background: color-mix(in srgb, var(--accent) 7%, transparent); }
.topic-row-main { display: grid; min-width: 0; flex: 1; gap: 0.1875rem; }
.topic-row-main .topic-row-title { flex: none; max-width: 100%; }
.topic-row-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 0.3125rem; min-width: 0; color: var(--fg-subtle); font-size: 0.625rem; font-weight: 400; }
.topic-time { min-width: 0; }
.topic-row.topic-parent { border: 1px solid var(--hairline); background: color-mix(in srgb, var(--accent) 4%, transparent); color: var(--fg-muted); font-size: 0.75rem; }
.topic-row.topic-parent.is-current { border-color: color-mix(in srgb, var(--accent) 32%, var(--hairline)); background: color-mix(in srgb, var(--accent) 8%, transparent); color: var(--fg); }
.topic-parent .topic-row-title { flex: 1; }
.topic-check { flex: none; color: var(--accent); }
.topic-running { color: var(--accent); }
.topic-flag { display: inline-flex; align-items: center; gap: 0.1875rem; color: var(--fg-muted); white-space: nowrap; }
.topic-flag.is-running { color: var(--accent); }
.topic-badge {
  flex: none;
  border-radius: 999px;
  background: var(--fill-strong);
  padding: 0 0.3125rem;
  font-size: 0.625rem;
  line-height: 1.25rem;
}
.topic-badge.needs-you { background: color-mix(in srgb, var(--danger) 18%, transparent); color: var(--danger); }
.topic-note { margin: 0; padding: 0.5rem; color: var(--fg-muted); font-size: 0.75rem; }
.topic-note.is-error { color: var(--danger); }
.topic-retry { justify-self: start; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 0.5rem; background: var(--surface); color: var(--danger); padding: 0 0.625rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.topic-archived-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2rem;
  padding: 0.25rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.topic-archived-toggle input { margin: 0; }
.topic-row.topic-new { color: var(--fg); font-size: 0.75rem; font-weight: 600; }
.topic-row:disabled { opacity: 0.55; cursor: default; }
.topic-row:focus-visible, .topic-search-clear:focus-visible, .topic-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
@media (max-width: 640px) {
  .topic-switcher { width: 100%; }
  .topic-switcher-trigger { width: 100%; max-width: none; min-height: 2.5rem; }
}
@media (max-width: 600px) {
  .topic-switcher-panel { max-width: none; }
  .topic-switcher-trigger { min-height: 2.75rem; }
  .topic-search { min-height: 2.75rem; }
  .topic-search-clear { width: 2.75rem; height: 2.75rem; margin-right: -0.5rem; }
  .topic-row { min-height: 2.75rem; }
  .topic-topic-row { min-height: 3.5rem; }
  .topic-archived-toggle { min-height: 2.75rem; }
  .topic-retry { min-height: 2.75rem; }
}
/* TOPIC-008 inline row management + lightweight create */
.topic-row-actions { display: inline-flex; align-items: center; gap: 0.125rem; flex: none; margin-left: auto; opacity: 0; pointer-events: none; transition: opacity var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.topic-row:hover .topic-row-actions, .topic-row:focus-within .topic-row-actions { opacity: 1; pointer-events: auto; }
.topic-row-actions-spacer { flex: none; width: 5.25rem; }
.topic-row-action { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 0.375rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.topic-row-action:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.topic-row-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.topic-row-action:disabled { opacity: 0.55; cursor: default; }
.topic-rename-input { width: 100%; min-width: 0; border: 1px solid var(--border-focus); border-radius: 0.375rem; background: var(--bg); color: var(--fg); padding: 0.1875rem 0.375rem; font: inherit; font-size: 0.8125rem; outline: none; box-shadow: none; }
.topic-untitled-dot { flex: none; width: 6px; height: 6px; border-radius: 999px; background: var(--fg-faint); animation: topic-untitled-breathe 2.4s ease-in-out infinite; }
@keyframes topic-untitled-breathe { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
.topic-new-inline { display: flex; align-items: center; gap: 0.375rem; cursor: default; }
.topic-new-input { flex: 1; min-width: 0; border: 1px solid var(--hairline-strong); border-radius: 0.5rem; background: var(--bg); color: var(--fg); padding: 0.3125rem 0.5rem; font: inherit; font-size: 0.8125rem; outline: none; }
.topic-new-input:focus { border-color: var(--border-focus); outline: none; box-shadow: none; }
.topic-new-confirm { display: grid; flex: none; place-items: center; width: 1.75rem; height: 1.75rem; border: 0; border-radius: 0.375rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.topic-new-confirm:hover:not(:disabled) { background: var(--fill-hover); color: var(--fg); }
.topic-new-confirm:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
@media (pointer: coarse) {
  .topic-row-actions { opacity: 1; pointer-events: auto; }
  .topic-row-action, .topic-new-confirm { width: 2.75rem; height: 2.75rem; }
  .topic-row-actions-spacer { width: 8.75rem; }
  .topic-rename-input, .topic-new-input { font-size: 16px; }
}
@media (max-width: 600px) {
  .topic-row-actions { opacity: 1; pointer-events: auto; }
  .topic-row-action, .topic-new-confirm { width: 2.75rem; height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .topic-untitled-dot { animation: none; }
  .topic-row-actions { transition: none; }
}
@keyframes topic-panel-pop {
  from { transform: scale(0.96) translateY(-4px); opacity: 0; }
  to { transform: scale(1) translateY(0); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .topic-switcher-chevron, .topic-switcher-trigger { transition: none; }
  .topic-switcher-panel { animation: none; }
  .topic-switcher-trigger:active { transform: none; }
}
</style>
