<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowUpRight, Columns2, LoaderCircle, Search, X } from "lucide-vue-next";
import type { Thread, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../../store";
import ThreadPane from "../../ThreadPane.vue";
import BotAvatar from "../../../components/BotAvatar.vue";
import { avatarForThread } from "../../../lib/bot-avatar-state";

/**
 * Split-conversation tab body: pick a conversation, then host a full,
 * interactive ThreadPane for it inside the right sidebar.
 *
 * Host contract matches the other right-sidebar tab bodies: `store`, `scope`, `tabId`, `active`,
 * `locale`, `state`; emits `patchState`, `openScope`, `titleChange`.
 */
const props = defineProps<{
  store: ThreadEngine;
  scope: ThreadScope | null;
  tabId: string;
  active: boolean;
  locale?: string;
  state?: Record<string, unknown>;
}>();

const emit = defineEmits<{
  patchState: [patch: Record<string, unknown>];
  openScope: [scope: ThreadScope];
  split: [scope: ThreadScope];
  "open-scheduled": [];
  titleChange: [title: string];
}>();

const { locale: i18nLocale } = useI18n();
const zh = computed(() => String(props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));
const copy = (en: string, cn: string) => zh.value ? cn : en;

const boundInstanceId = computed(() => typeof props.state?.instanceId === "string" ? props.state.instanceId : "");
const boundThreadId = computed(() => typeof props.state?.threadId === "string" ? props.state.threadId : "");
const bound = computed(() => Boolean(boundInstanceId.value && boundThreadId.value));
const targetScope = computed<ThreadScope | null>(() => bound.value
  ? { instanceId: boundInstanceId.value, threadId: boundThreadId.value }
  : null);

const pane = computed(() => (targetScope.value ? props.store.pane(targetScope.value) : undefined));
const targetThread = computed<Thread | null>(() => pane.value?.thread ?? null);
const archived = computed(() => targetThread.value?.status === "archived");
const targetMissing = ref(false);

const paneRef = ref<InstanceType<typeof ThreadPane> | null>(null);
const rootRef = ref<HTMLElement | null>(null);
/** Shortcuts belong to the pane that owns focus. The embedded timeline has no
 *  `.workbench-pane` ancestor, so without an explicit answer it would claim
 *  Ctrl+F at the same moment as the main pane and open two find bars. */
const splitFocused = ref(false);
function onSplitFocusIn(): void {
  splitFocused.value = true;
}
function onSplitFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget as Node | null;
  const root = rootRef.value;
  if (root && next && root.contains(next)) return;
  splitFocused.value = false;
}
const candidates = ref<Thread[]>([]);
const loading = ref(false);
const query = ref("");
const searchRef = ref<HTMLInputElement | null>(null);

const hostInstanceId = computed(() => props.scope?.instanceId ?? boundInstanceId.value);
const hostThreadId = computed(() => props.scope?.threadId ?? "");

const filtered = computed(() => {
  const term = query.value.trim().toLowerCase();
  const list = candidates.value.filter((thread) => thread.id !== hostThreadId.value);
  if (!term) return list;
  return list.filter((thread) => (thread.title || thread.id).toLowerCase().includes(term));
});
const botCandidates = computed(() => filtered.value.filter((thread) => thread.kind === "direct" || thread.kind === "group"));
const sessionCandidates = computed(() => filtered.value.filter((thread) => thread.kind === "session" || thread.kind === "topic"));
/** The header switch offers every other conversation, never the host one: a
 *  split tab that mirrored the pane behind it would show the same thread
 *  twice. The bound thread is rendered by the select itself, so it is not
 *  repeated here. */
const switchOptions = computed(() => candidates.value.filter((thread) =>
  thread.id !== targetThread.value?.id && thread.id !== hostThreadId.value));

function targetName(thread: Thread): string {
  return thread.title?.trim() || thread.id;
}

function avatarFor(thread: Thread | null) {
  if (!thread) return undefined;
  return avatarForThread(thread, pane.value?.events ?? []);
}

async function loadCandidates(): Promise<void> {
  const instanceId = hostInstanceId.value;
  if (!instanceId || loading.value) return;
  loading.value = true;
  try {
    const kinds: ThreadKind[] = ["session", "topic", "direct", "group"];
    const pages = await Promise.all(kinds.map((kind) =>
      props.store.loadThreads({ instanceId, kind }).catch(() => null)));
    const seen = new Set<string>();
    const next: Thread[] = [];
    for (const page of pages) {
      for (const thread of page?.items ?? []) {
        if (seen.has(thread.id)) continue;
        seen.add(thread.id);
        next.push(thread);
      }
    }
    candidates.value = next;
  } finally {
    loading.value = false;
  }
}

function choose(thread: Thread): void {
  emit("patchState", { instanceId: hostInstanceId.value, threadId: thread.id });
  emit("titleChange", targetName(thread));
  targetMissing.value = false;
}

function unbind(): void {
  emit("patchState", { instanceId: "", threadId: "" });
  emit("titleChange", "");
  targetMissing.value = false;
  void nextTick(() => searchRef.value?.focus({ preventScroll: true }));
}

/** The embedded pane reports its own conversation gone (deleted/removed). Only
 *  the split bound to that very scope releases itself back to the picker; the
 *  host's main pane is a different surface and is never told to close. */
function onTargetGone(scope: ThreadScope): void {
  const target = targetScope.value;
  if (!target || target.instanceId !== scope.instanceId || target.threadId !== scope.threadId) return;
  unbind();
}

function openInMain(): void {
  if (targetScope.value) emit("openScope", targetScope.value);
}

async function switchTo(event: Event): Promise<void> {
  const instanceId = (event.target as HTMLSelectElement).value;
  const thread = candidates.value.find((entry) => entry.id === instanceId);
  if (thread) choose(thread);
}

/** Resolve the bound conversation, and degrade gracefully when it was deleted
 *  or archived: the picker comes back instead of a dead pane. */
async function syncBinding(): Promise<void> {
  const scope = targetScope.value;
  if (!scope) {
    targetMissing.value = false;
    return;
  }
  if (!props.store.pane(scope)?.thread) {
    await props.store.loadThread(scope).catch(() => null);
  }
  if (!props.store.pane(scope)?.thread) {
    targetMissing.value = true;
    return;
  }
  targetMissing.value = false;
  const thread = props.store.pane(scope)?.thread;
  if (thread) emit("titleChange", targetName(thread));
}

watch(() => [boundInstanceId.value, boundThreadId.value], () => {
  targetMissing.value = false;
  void syncBinding();
}, { immediate: true });

watch(targetThread, (thread) => {
  if (thread) emit("titleChange", targetName(thread));
});

watch(() => props.active, (active) => {
  // A hidden tab owns no focus, so it must not keep claiming shortcuts.
  if (!active) splitFocused.value = false;
  if (active && bound.value) void syncBinding();
});

// Any active tab asks for the catalog once: the picker needs it, and so does
// the header switch of a restored, already-bound tab. An idle tab costs no
// network work.
watch([() => props.active, bound, targetMissing], ([active, isBound, missing]) => {
  if (!active) return;
  if (!isBound || missing || candidates.value.length === 0) void loadCandidates();
}, { immediate: true });

defineExpose({ refresh: syncBinding });
</script>

<template>
  <div
    ref="rootRef"
    class="split-tab-body"
    data-test="split-thread-tab-body"
    :data-tab-id="tabId"
    @focusin="onSplitFocusIn"
    @focusout="onSplitFocusOut"
  >
    <template v-if="bound && targetThread && !archived">
      <header class="split-head" data-test="split-thread-header">
        <BotAvatar
          class="split-head-avatar"
          :avatar="avatarFor(targetThread)"
          :name="targetName(targetThread)"
          :size="22"
          static
        />
        <span class="split-head-title" :title="targetName(targetThread)" data-test="split-thread-title">{{ targetName(targetThread) }}</span>
        <label class="split-switch" :title="copy('Switch conversation', '切换会话')">
          <select
            :value="targetThread.id"
            data-test="split-thread-switch"
            :aria-label="copy('Switch conversation', '切换会话')"
            @change="switchTo"
          >
            <option :value="targetThread.id">{{ targetName(targetThread) }}</option>
            <option
              v-for="thread in switchOptions"
              :key="thread.id"
              :value="thread.id"
            >{{ targetName(thread) }}</option>
          </select>
        </label>
        <button
          type="button"
          class="split-icon-button"
          data-test="split-thread-open-main"
          :title="copy('Open in main pane', '在主栏打开')"
          :aria-label="copy('Open in main pane', '在主栏打开')"
          @click="openInMain"
        >
          <ArrowUpRight :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="split-icon-button"
          data-test="split-thread-clear"
          :title="copy('Choose another conversation', '重新选择会话')"
          :aria-label="copy('Choose another conversation', '重新选择会话')"
          @click="unbind"
        >
          <X :size="14" aria-hidden="true" />
        </button>
      </header>

      <div class="split-pane">
        <ThreadPane
          ref="paneRef"
          :key="`${targetScope!.instanceId}:${targetScope!.threadId}`"
          :scope="targetScope!"
          :store="store"
          :locale="locale"
          :auto-load="active"
          :shortcut-active="active && splitFocused"
          @open="emit('openScope', $event)"
          @split="emit('split', $event)"
          @open-scheduled="emit('open-scheduled')"
          @deleted="onTargetGone($event)"
          @removed="onTargetGone($event)"
        />
      </div>
    </template>

    <div v-else class="split-picker" data-test="split-thread-picker">
      <p v-if="bound && (archived || targetMissing)" class="split-note" data-test="split-thread-unavailable" role="status">
        {{ archived ? copy("This conversation was archived.", "该会话已归档。") : copy("This conversation is no longer available.", "该会话已不可用。") }}
      </p>
      <label class="split-search">
        <Search :size="13" aria-hidden="true" />
        <input
          ref="searchRef"
          v-model="query"
          type="search"
          data-test="split-thread-search"
          :placeholder="copy('Search conversations or bots', '搜索会话或伙伴 Bot')"
          :aria-label="copy('Search conversations or bots', '搜索会话或伙伴 Bot')"
        >
        <LoaderCircle v-if="loading" :size="13" class="spinning" aria-hidden="true" />
      </label>

      <section v-if="botCandidates.length" class="split-group" data-test="split-thread-group-bots">
        <h3>{{ copy("Bots & Groups", "伙伴") }}</h3>
        <button
          v-for="thread in botCandidates"
          :key="thread.id"
          type="button"
          class="split-option"
          :data-test="`split-thread-option-${thread.id}`"
          @click="choose(thread)"
        >
          <BotAvatar :avatar="avatarFor(thread)" :name="targetName(thread)" :size="18" static />
          <span class="split-option-name">{{ targetName(thread) }}</span>
        </button>
      </section>

      <section v-if="sessionCandidates.length" class="split-group" data-test="split-thread-group-sessions">
        <h3>{{ copy("Sessions", "会话") }}</h3>
        <button
          v-for="thread in sessionCandidates"
          :key="thread.id"
          type="button"
          class="split-option"
          :data-test="`split-thread-option-${thread.id}`"
          @click="choose(thread)"
        >
          <Columns2 :size="15" aria-hidden="true" />
          <span class="split-option-name">{{ targetName(thread) }}</span>
        </button>
      </section>

      <p v-if="!loading && !botCandidates.length && !sessionCandidates.length" class="split-note" data-test="split-thread-empty">
        {{ copy("No conversations to show here yet.", "这里还没有可打开的会话。") }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.split-tab-body {
  display: flex;
  min-width: 0;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  color: var(--fg);
}
.split-head {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.375rem;
  min-height: 2.5rem;
  padding: 0.25rem 0.5rem;
  border-bottom: 1px solid var(--hairline);
}
.split-head-avatar { flex: none; }
.split-head-title {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.8125rem;
  font-weight: 650;
}
.split-switch { display: none; flex: none; }
.split-switch select {
  max-width: 9rem;
  border: 1px solid var(--hairline);
  border-radius: 0.5rem;
  background: var(--bg);
  color: var(--fg);
  padding: 0.1875rem 0.375rem;
  font: inherit;
  font-size: 0.6875rem;
}
.split-icon-button {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear;
}
.split-icon-button:hover { background: var(--fill-hover); color: var(--fg); }
.split-icon-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.split-pane { min-width: 0; min-height: 0; flex: 1; display: flex; }
.split-pane > * { min-width: 0; min-height: 0; flex: 1; }
.split-picker {
  display: grid;
  min-width: 0;
  align-content: start;
  gap: 0.625rem;
  padding: 0.75rem;
}
.split-note { margin: 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.split-search {
  display: flex;
  min-height: 2rem;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.5rem;
  background: var(--bg);
  padding: 0 0.5rem;
  color: var(--fg-muted);
}
.split-search:focus-within { border-color: color-mix(in srgb, var(--accent) 58%, var(--hairline-strong)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 10%, transparent); }
.split-search input { min-width: 0; flex: 1; border: 0; background: transparent; color: var(--fg); font: inherit; font-size: 0.75rem; outline: none; }
.split-search input::-webkit-search-cancel-button { display: none; }
.split-group { display: grid; min-width: 0; gap: 0.125rem; }
.split-group h3 { margin: 0 0 0.25rem; font-size: 0.6875rem; font-weight: 650; color: var(--fg-muted); letter-spacing: 0.02em; }
.split-option {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.4375rem;
  min-height: 2rem;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg);
  padding: 0.125rem 0.375rem;
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}
.split-option:hover { background: var(--fill-hover); }
.split-option:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.split-option-name { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.spinning { animation: split-spin 900ms linear infinite; color: var(--fg-muted); }
@keyframes split-spin { to { transform: rotate(360deg); } }
@media (min-width: 420px) {
  .split-switch { display: block; }
}
@media (max-width: 640px) {
  .split-icon-button { width: 2.75rem; height: 2.75rem; }
  .split-option { min-height: 2.75rem; }
  .split-search { min-height: 2.75rem; }
}
@media (pointer: coarse) {
  .split-icon-button { width: 44px; height: 44px; }
  .split-option { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .split-icon-button { transition: none; }
}
</style>
