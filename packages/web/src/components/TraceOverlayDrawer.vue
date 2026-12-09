<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Activity, Bot, LoaderCircle, RefreshCw } from "lucide-vue-next";
import type { RealtimeEvent, Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { pluginApiUnavailable, traceRunDetail, type TraceRunDetail } from "../lib/topic-worktree-trace-api";
import MobileSheet from "./MobileSheet.vue";
import PluginSlot from "../thread/PluginSlot.vue";
import ConversationRunDetailContent from "./ConversationRunDetailContent.vue";
import GroupRunDetailContent from "./GroupRunDetailContent.vue";
import { useIsMobile } from "../lib/use-dropdown";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = defineProps<{
  open: boolean;
  store: ThreadEngine;
  scope: ThreadScope;
  thread?: Thread | null;
  turnId?: string | null;
  locale?: ThreadLocale | string;
}>();

const emit = defineEmits<{
  close: [];
  subagents: [turnId: string];
  fork: [turnId: string];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const detail = ref<TraceRunDetail | null>(null);
const resolvedTurnId = ref<string | null>(null);
const loading = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
const stopping = ref(false);
const respondingIds = ref<ReadonlySet<string>>(new Set());
const isMobile = useIsMobile();
let epoch = 0;
let unsubscribeEvents: (() => void) | null = null;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
let reloadTrailing = false;
const TRACE_RELOAD_THROTTLE_MS = 250;

const isGroup = computed(() => props.thread?.kind === "group" || props.thread?.kind === "topic");
const kindLabel = computed(() => props.thread?.kind ?? "session");
const localeCode = computed(() => resolveThreadLocale(props.locale));

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  loading.value = true;
  error.value = null;
  unavailable.value = false;
  try {
    let turnId = props.turnId ?? resolvedTurnId.value;
    if (!turnId) {
      const runs = await props.store.loadRuns(props.scope, { limit: 20 });
      if (current !== epoch || account !== props.store.accountEpoch()) return;
      turnId = runs.find((turn) => turn.state !== "terminal")?.id ?? runs[0]?.id ?? null;
    }
    resolvedTurnId.value = turnId;
    if (!turnId) {
      detail.value = null;
      return;
    }
    const loaded = await traceRunDetail(props.store, props.scope, turnId);
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    detail.value = loaded;
  } catch (cause) {
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    detail.value = null;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (current === epoch) loading.value = false;
  }
}

async function stopRun(turnId: string): Promise<void> {
  if (stopping.value) return;
  const current = ++epoch;
  const account = props.store.accountEpoch();
  stopping.value = true;
  try {
    await props.store.cancel(props.scope, { runId: turnId });
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    await load();
  } catch (cause) {
    if (current === epoch && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    stopping.value = false;
  }
}

async function respond(interactionId: string, answer: string): Promise<void> {
  if (respondingIds.value.has(interactionId)) return;
  const current = epoch;
  const account = props.store.accountEpoch();
  const pending = new Set(respondingIds.value);
  pending.add(interactionId);
  respondingIds.value = pending;
  error.value = null;
  try {
    await props.store.respondInteraction(props.scope, interactionId, answer);
    if (current !== epoch || account !== props.store.accountEpoch()) return;
    await load();
  } catch (cause) {
    if (current === epoch && account === props.store.accountEpoch()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (respondingIds.value.has(interactionId)) {
      const next = new Set(respondingIds.value);
      next.delete(interactionId);
      respondingIds.value = next;
    }
  }
}

function openSubagents(): void {
  const turnId = resolvedTurnId.value ?? detail.value?.turn.id;
  if (turnId) emit("subagents", turnId);
}

function clearReloadTimer(): void {
  if (reloadTimer) clearTimeout(reloadTimer);
  reloadTimer = null;
  reloadTrailing = false;
}

/** Leading + trailing throttle: the first event in a window reloads right
 *  away, then a burst collapses into at most one follow-up reload. */
function scheduleReload(immediate: boolean): void {
  if (!props.open) return;
  if (immediate) {
    void load();
    return;
  }
  if (!reloadTimer) {
    void load();
    reloadTrailing = false;
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      if (!reloadTrailing) return;
      reloadTrailing = false;
      if (props.open) void load();
    }, TRACE_RELOAD_THROTTLE_MS);
    return;
  }
  reloadTrailing = true;
}

function onTraceEvent(event: RealtimeEvent): void {
  if (!props.open || event.type !== "thread.event") return;
  if (event.instanceId !== props.scope.instanceId || event.threadId !== props.scope.threadId) return;
  scheduleReload(event.event.kind === "lifecycle");
}

watch(
  [() => props.open, () => props.scope.instanceId, () => props.scope.threadId, () => props.turnId, () => props.store.recentNamespace()],
  ([isOpen, instanceId, threadId, turnId, recentNamespace], previous) => {
    if (!isOpen) {
      clearReloadTimer();
      epoch += 1;
      detail.value = null;
      resolvedTurnId.value = null;
      loading.value = false;
      unavailable.value = false;
      error.value = null;
      stopping.value = false;
      respondingIds.value = new Set();
      return;
    }
    const wasOpen = previous?.[0] ?? false;
    const sourceChanged = wasOpen && (
      previous[1] !== instanceId
      || previous[2] !== threadId
      || previous[4] !== recentNamespace
    );
    if (!wasOpen || sourceChanged || (previous?.[3] && !turnId)) {
      clearReloadTimer();
      resolvedTurnId.value = null;
    }
    void load();
  },
  { immediate: true },
);
onMounted(() => {
  unsubscribeEvents = props.store.subscribe(onTraceEvent);
});
onBeforeUnmount(() => {
  clearReloadTimer();
  unsubscribeEvents?.();
  unsubscribeEvents = null;
});
</script>

<template>
  <MobileSheet
    v-if="open"
    :title="t('traceDetail')"
    :desktop="!isMobile"
    :mobile-only="isMobile"
    test-id="trace-overlay-drawer"
    :locale="localeCode"
    @close="emit('close')"
  >
    <div class="trace-drawer" data-test="trace-drawer-content">
      <header class="trace-drawer-head">
        <span class="trace-drawer-kind"><Activity :size="13" /> {{ kindLabel }}</span>
        <span v-if="detail" class="trace-drawer-turn">#{{ detail.turn.id.slice(0, 8) }}</span>
        <button type="button" class="trace-drawer-action" data-test="trace-subagents-open" :disabled="!resolvedTurnId" @click="openSubagents">
          <Bot :size="13" /> {{ t("traceSubagents") }}
        </button>
        <button type="button" class="trace-drawer-action" data-test="trace-refresh" :disabled="loading" @click="load">
          <RefreshCw :size="13" :class="{ spinning: loading }" /> {{ t("traceRefresh") }}
        </button>
      </header>
      <p v-if="loading && !detail" class="trace-drawer-note" data-test="trace-loading">
        <LoaderCircle :size="14" class="spinning" /> {{ t("traceLoadingDetail") }}
      </p>
      <p v-else-if="unavailable" class="trace-drawer-note" data-test="trace-unavailable">{{ t("traceUnavailable") }}</p>
      <p v-else-if="error && !detail" class="trace-drawer-note is-danger" role="alert" data-test="trace-error">{{ error }}</p>
      <p v-else-if="!detail" class="trace-drawer-note" data-test="trace-empty">{{ t("traceNoSteps") }}</p>
      <PluginSlot
        v-else
        name="trace.detail"
        :context="{ scope, thread: thread ?? undefined, turnId: resolvedTurnId, detail }"
        :context-key="`${resolvedTurnId}:${detail.turn.status}:${detail.toolSteps.length}:${detail.members.length}:${detail.pendingInteractions.length}`"
      >
        <GroupRunDetailContent
          v-if="isGroup"
          :detail="detail"
          :locale="locale"
          :stopping="stopping"
          :can-stop="true"
          :responding-ids="respondingIds"
          @stop="stopRun"
          @respond="respond"
          @fork="emit('fork', $event)"
        />
        <ConversationRunDetailContent
          v-else
          :detail="detail"
          :locale="locale"
          :stopping="stopping"
          :can-stop="true"
          :responding-ids="respondingIds"
          @stop="stopRun"
          @respond="respond"
          @fork="emit('fork', $event)"
        />
      </PluginSlot>
      <p v-if="error && detail" class="trace-drawer-note is-danger" role="alert" data-test="trace-error">{{ error }}</p>
    </div>
  </MobileSheet>
</template>

<style scoped>
.trace-drawer { display: grid; min-width: 0; }
.trace-drawer-head { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; padding: 0.5rem 0.75rem; border-bottom: 1px solid var(--border); }
.trace-drawer-kind, .trace-drawer-turn { display: inline-flex; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.trace-drawer-turn { font-family: var(--font-mono); }
.trace-drawer-action { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 1.75rem; margin-left: auto; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.trace-drawer-action + .trace-drawer-action { margin-left: 0; }
.trace-drawer-action:disabled { opacity: 0.55; cursor: default; }
.trace-drawer-note { display: flex; align-items: center; gap: 0.375rem; margin: 0; padding: 0.75rem; color: var(--fg-muted); font-size: 0.75rem; }
.trace-drawer-note.is-danger { color: var(--danger); }
</style>
