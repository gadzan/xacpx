<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Archive, Check, ChevronDown, LoaderCircle, Plus, Search, X } from "lucide-vue-next";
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

const emit = defineEmits<{ open: [scope: ThreadScope] }>();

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
const pillLabel = computed(() => activeTopic.value?.title || (activeTopicId.value ? props.thread?.title : "") || t("topicsTitle"));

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

async function createTopic(): Promise<void> {
  const parent = parentThreadId.value;
  if (!parent || creating.value) return;
  const instanceId = props.scope.instanceId;
  const current = ++createEpoch;
  const account = props.store.accountEpoch();
  const snapshot = `${instanceId}\u0000${parent}\u0000${open.value ? "open" : "closed"}`;
  creating.value = true;
  createFailed.value = false;
  createError.value = null;
  try {
    const thread = await createTopicRpc(props.store, { instanceId, threadId: parent });
    if (current !== createEpoch || account !== props.store.accountEpoch()) return;
    if (snapshot !== `${props.scope.instanceId}\u0000${parentThreadId.value ?? ""}\u0000${open.value ? "open" : "closed"}`) return;
    props.store.rememberThread(thread, instanceId);
    open.value = false;
    emit("open", { instanceId, threadId: thread.id });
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
  await createTopic();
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
  }
});
function onViewportChange(event?: Event): void {
  if (!open.value) return;
  if (event?.type === "scroll" && event.target instanceof Node && panel.value?.contains(event.target)) return;
  place();
}

onMounted(() => {
  document.addEventListener("pointerdown", closeOnOutside);
  window.addEventListener("resize", onViewportChange);
  window.addEventListener("scroll", onViewportChange, true);
});
onBeforeUnmount(() => {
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
        <span class="topic-row-title">{{ msg("returnMain") }}</span>
        <Check :size="13" class="topic-check" aria-hidden="true" />
      </button>
      <p v-if="query.trim() && !filteredTopics.length && !loading && !unavailable" class="topic-note" data-test="topic-search-empty">{{ msg("noMatch") }}</p>
      <p v-else-if="!topics.length && !loading && !unavailable" class="topic-note" data-test="topic-empty">{{ t("topicsEmpty") }}</p>
      <button
        v-for="topic in filteredTopics"
        :key="topic.threadId"
        type="button"
        role="option"
        class="topic-row topic-topic-row"
        :class="{ 'is-active': topic.threadId === activeTopicId, 'is-archived': topic.archived }"
        :aria-selected="topic.threadId === activeTopicId"
        :data-test="`topic-item-${topic.threadId}`"
        :data-topic-id="topic.threadId"
        :data-topic-status="topic.latestTurnState ?? ''"
        data-topic-nav-item
        @click="select(topic)"
      >
        <span class="topic-row-main">
          <span class="topic-row-title">{{ topic.title }}</span>
          <span class="topic-row-meta">
            <span class="topic-time">{{ updatedLabel(topic) }}</span>
            <span v-if="topic.archived" class="topic-flag is-archived-status" :title="t('topicsArchived')"><Archive :size="11" />{{ msg("archived") }}</span>
            <span v-else-if="topic.activeTurnCount" class="topic-flag is-running" :title="t('topicsRunning')"><LoaderCircle :size="11" class="spinning" />{{ msg("running") }}</span>
          </span>
        </span>
        <span v-if="topic.pendingApprovals" class="topic-badge needs-you" :title="t('topicsPending')">{{ topic.pendingApprovals }}</span>
        <Check v-if="topic.threadId === activeTopicId" :size="13" class="topic-check" :aria-label="t('topicsCurrent')" />
      </button>
      <label v-if="!unavailable" class="topic-archived-toggle" data-test="topic-archived-toggle">
        <input v-model="includeArchived" type="checkbox" />
        <span>{{ t("topicsShowArchived") }}</span>
      </label>
      <button
        v-if="!unavailable"
        type="button"
        class="topic-row topic-new"
        data-test="topic-new"
        :disabled="creating || !parentThreadId"
        @click="createTopic"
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
