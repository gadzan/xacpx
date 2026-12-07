<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Archive, Check, ChevronDown, LoaderCircle, Plus } from "lucide-vue-next";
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
const trigger = ref<HTMLElement | null>(null);
let epoch = 0;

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
  creating.value = true;
  error.value = null;
  const account = props.store.accountEpoch();
  const snapshot = `${parent}\u0000${open.value ? "open" : "closed"}`;
  try {
    const thread = await createTopicRpc(props.store, {
      instanceId: props.scope.instanceId,
      threadId: parent,
    });
    if (account !== props.store.accountEpoch()) return;
    if (snapshot !== `${parentThreadId.value}\u0000${open.value ? "open" : "closed"}`) return;
    props.store.rememberThread(thread, props.scope.instanceId);
    open.value = false;
    emit("open", { instanceId: props.scope.instanceId, threadId: thread.id });
  } catch (cause) {
    if (account !== props.store.accountEpoch()) return;
    if (!open.value) return;
    error.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (account === props.store.accountEpoch()) creating.value = false;
  }
}

function closeOnOutside(event: PointerEvent): void {
  if (!open.value) return;
  const target = event.target;
  if (!(target instanceof Node)) return;
  if (trigger.value?.contains(target)) return;
  if (target instanceof Element && target.closest(".topic-switcher-panel")) return;
  open.value = false;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !open.value) return;
  event.preventDefault();
  open.value = false;
  trigger.value?.focus();
}

watch(
  [() => props.scope.instanceId, parentThreadId, () => props.store.recentNamespace(), includeArchived],
  () => { void load(); },
  { immediate: true },
);
watch(open, (value) => {
  if (value && (error.value || unavailable.value)) void load();
});
onMounted(() => document.addEventListener("pointerdown", closeOnOutside));
onBeforeUnmount(() => document.removeEventListener("pointerdown", closeOnOutside));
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

    <div v-if="open" class="topic-switcher-panel" data-test="topic-switcher-panel" role="listbox" :aria-label="t('topicsTitle')">
      <p v-if="loading && !topics.length" class="topic-note">{{ t("topicsLoading") }}</p>
      <p v-else-if="unavailable" class="topic-note" data-test="topic-unavailable">{{ t("topicsUnavailable") }}</p>
      <p v-else-if="error" class="topic-note is-error" role="alert" data-test="topic-error">{{ error }}</p>
      <button
        v-if="parentThreadId && activeTopicId"
        type="button"
        class="topic-row topic-parent"
        data-test="topic-return-parent"
        @click="returnToParent"
      >← {{ t("topicsReturnParent") }}</button>
      <p v-if="!topics.length && !loading && !unavailable" class="topic-note" data-test="topic-empty">{{ t("topicsEmpty") }}</p>
      <button
        v-for="topic in topics"
        :key="topic.threadId"
        type="button"
        role="option"
        class="topic-row"
        :class="{ 'is-active': topic.threadId === activeTopicId, 'is-archived': topic.archived }"
        :aria-selected="topic.threadId === activeTopicId"
        :data-test="`topic-item-${topic.threadId}`"
        :data-topic-id="topic.threadId"
        :data-topic-status="topic.latestTurnState ?? ''"
        @click="select(topic)"
      >
        <span class="topic-row-title">{{ topic.title }}</span>
        <span v-if="topic.archived" class="topic-flag" :title="t('topicsArchived')"><Archive :size="12" /></span>
        <span v-if="topic.pendingApprovals" class="topic-badge needs-you" :title="t('topicsPending')">{{ topic.pendingApprovals }}</span>
        <LoaderCircle v-else-if="topic.activeTurnCount" :size="12" class="spinning topic-running" :title="t('topicsRunning')" />
        <Check v-else-if="topic.threadId === activeTopicId" :size="13" class="topic-check" />
      </button>
      <label v-if="!unavailable && !error" class="topic-archived-toggle" data-test="topic-archived-toggle">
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
.topic-switcher-trigger:hover { border-color: var(--accent); }
.topic-switcher-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.topic-switcher-chevron { transition: transform 150ms ease; }
.topic-switcher-chevron.is-open { transform: rotate(180deg); }
.topic-switcher-panel {
  position: absolute;
  z-index: 40;
  top: calc(100% + 0.375rem);
  left: 0;
  display: grid;
  gap: 0.125rem;
  width: min(20rem, calc(100vw - 2rem));
  max-height: min(24rem, 60vh);
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 0.75rem;
  background: var(--surface);
  padding: 0.375rem;
  box-shadow: 0 1rem 2.5rem color-mix(in srgb, var(--bg) 45%, transparent);
}
.topic-row {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  width: 100%;
  min-height: 2rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.8125rem;
  text-align: left;
  cursor: pointer;
}
.topic-row:hover, .topic-row.is-active { background: var(--fill-hover); }
.topic-row.is-active { font-weight: 600; }
.topic-row.is-archived { color: var(--fg-muted); }
.topic-row-title { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.topic-row.topic-parent { color: var(--fg-muted); font-size: 0.75rem; }
.topic-check { color: var(--accent); }
.topic-running { color: var(--accent); }
.topic-flag { color: var(--fg-muted); }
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
.topic-archived-toggle {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.5rem;
  color: var(--fg-muted);
  font-size: 0.6875rem;
}
.topic-archived-toggle input { margin: 0; }
.topic-row.topic-new { color: var(--accent); font-size: 0.75rem; font-weight: 600; }
.topic-row:disabled { opacity: 0.55; cursor: default; }
@media (max-width: 640px) {
  .topic-switcher { width: 100%; }
  .topic-switcher-trigger { width: 100%; max-width: none; }
  .topic-switcher-panel { right: 0; width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .topic-switcher-chevron { transition: none; }
}
</style>
