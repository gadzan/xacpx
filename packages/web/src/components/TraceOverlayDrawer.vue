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
let disposed = false;
let unsubscribeEvents: (() => void) | null = null;
let reloadTimer: ReturnType<typeof setTimeout> | null = null;
let reloadTrailing = false;
const TRACE_RELOAD_THROTTLE_MS = 250;
const traceTitle = computed(() => props.thread?.title?.trim() || t("traceDetail"));
const sourceKey = () => `${props.scope.instanceId}:${props.scope.threadId}:${props.store.recentNamespace()}`;
function owns(token: number, account: number, source: string): boolean {
  return !disposed && token === epoch && account === props.store.accountEpoch() && source === sourceKey();
}

const isGroup = computed(() => props.thread?.kind === "group" || props.thread?.kind === "topic");
const kindLabel = computed(() => props.thread?.kind ?? "session");
const localeCode = computed(() => resolveThreadLocale(props.locale));
const zh = computed(() => localeCode.value.startsWith("zh"));
const labels = computed(() => zh.value
  ? { running: "运行中", done: "已完成", failed: "失败", step: "步骤", steps: "步骤", member: "成员", members: "成员", pending: "待处理", retry: "重试", title: "运行详情" }
  : { running: "Running", done: "Done", failed: "Failed", step: "step", steps: "steps", member: "member", members: "members", pending: "pending", retry: "Retry", title: "Run details" });
function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
const turnStatus = computed(() => {
  const status = detail.value?.turn.status;
  if (status === "running" || status === "pending") return { label: labels.value.running, tone: "running" };
  if (status === "terminal" || status === "completed" || status === "done") return { label: labels.value.done, tone: "done" };
  if (status === "failed" || status === "error" || status === "cancelled") return { label: labels.value.failed, tone: "failed" };
  return null;
});
const pendingCount = computed(() => detail.value?.pendingInteractions.length ?? 0);

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  const source = sourceKey();
  loading.value = true;
  error.value = null;
  unavailable.value = false;
  try {
    let turnId = props.turnId ?? resolvedTurnId.value;
    if (!turnId) {
      const runs = await props.store.loadRuns(props.scope, { limit: 20 });
      if (!owns(current, account, source)) return;
      turnId = runs.find((turn) => turn.state !== "terminal")?.id ?? runs[0]?.id ?? null;
    }
    resolvedTurnId.value = turnId;
    if (!turnId) {
      detail.value = null;
      return;
    }
    const loaded = await traceRunDetail(props.store, props.scope, turnId);
    if (!owns(current, account, source)) return;
    detail.value = loaded;
  } catch (cause) {
    if (!owns(current, account, source)) return;
    detail.value = null;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (owns(current, account, source)) loading.value = false;
  }
}

async function stopRun(turnId: string): Promise<void> {
  if (stopping.value) return;
  const account = props.store.accountEpoch();
  const source = sourceKey();
  stopping.value = true;
  try {
    await props.store.cancel(props.scope, { runId: turnId });
    if (disposed || source !== sourceKey() || account !== props.store.accountEpoch()) return;
    await load();
  } catch (cause) {
    if (!disposed && source === sourceKey() && account === props.store.accountEpoch()) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!disposed && source === sourceKey() && account === props.store.accountEpoch()) stopping.value = false;
  }
}

async function respond(interactionId: string, answer: string): Promise<void> {
  if (respondingIds.value.has(interactionId)) return;
  const account = props.store.accountEpoch();
  const source = sourceKey();
  const pending = new Set(respondingIds.value);
  pending.add(interactionId);
  respondingIds.value = pending;
  error.value = null;
  try {
    await props.store.respondInteraction(props.scope, interactionId, answer);
    if (disposed || source !== sourceKey() || account !== props.store.accountEpoch()) return;
    await load();
  } catch (cause) {
    if (!disposed && source === sourceKey() && account === props.store.accountEpoch()) {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!disposed && source === sourceKey() && respondingIds.value.has(interactionId)) {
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
  if (!props.open || disposed) return;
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
      if (props.open && !disposed) void load();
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
    if (sourceChanged) {
      stopping.value = false;
      respondingIds.value = new Set();
      error.value = null;
      unavailable.value = false;
    }
    void load();
  },
  { immediate: true },
);
onMounted(() => {
  unsubscribeEvents = props.store.subscribe(onTraceEvent);
});
onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
  clearReloadTimer();
  unsubscribeEvents?.();
  unsubscribeEvents = null;
});
</script>

<template>
  <MobileSheet
    v-if="open"
    :title="labels.title"
    :desktop="!isMobile"
    :mobile-only="isMobile"
    test-id="trace-overlay-drawer"
    :locale="localeCode"
    @close="emit('close')"
  >
    <div class="trace-drawer" data-test="trace-drawer-content">
      <header class="trace-drawer-head">
        <span class="trace-drawer-kind"><Activity :size="13" />{{ kindLabel }}</span>
        <span class="trace-drawer-title" :title="traceTitle">{{ traceTitle }}</span>
        <span v-if="detail" class="trace-drawer-turn">#{{ detail.turn.id.slice(0, 8) }}</span>
        <span v-if="turnStatus" class="trace-drawer-status" :class="`is-${turnStatus.tone}`" data-test="trace-status">{{ turnStatus.label }}</span>
        <span v-if="detail" class="trace-drawer-counts" data-test="trace-counts">
          <span>{{ countLabel(detail.toolSteps.length, labels.step, labels.steps) }}</span>
          <span>{{ countLabel(detail.members.length, labels.member, labels.members) }}</span>
          <span v-if="pendingCount">{{ countLabel(pendingCount, labels.pending, labels.pending) }}</span>
        </span>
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
      <div v-else-if="error && !detail" class="trace-drawer-note is-danger" role="alert" data-test="trace-error">
        <span>{{ error }}</span>
        <button type="button" class="trace-drawer-action" data-test="trace-retry" @click="load">
          <RefreshCw :size="13" /> {{ labels.retry }}
        </button>
      </div>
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
      <p v-if="error && detail" class="trace-drawer-note is-danger" role="alert" data-test="trace-error">
        <span>{{ error }}</span>
        <button type="button" class="trace-drawer-action" data-test="trace-retry" @click="load">
          <RefreshCw :size="13" /> {{ labels.retry }}
        </button>
      </p>
    </div>
  </MobileSheet>
</template>

<style scoped>
.trace-drawer { display: grid; min-width: 0; max-width: 100%; overflow-x: hidden; }
.trace-drawer-head { display: flex; min-width: 0; flex-wrap: wrap; align-items: center; gap: 0.375rem; padding: 0.5rem 0.75rem; border-bottom: 1px solid var(--border); }
.trace-drawer-kind, .trace-drawer-turn { display: inline-flex; min-width: 0; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.trace-drawer-turn { flex: none; font-family: var(--font-mono); }
.trace-drawer-title { min-width: 0; max-width: 12rem; overflow: hidden; color: var(--fg-muted); text-overflow: ellipsis; white-space: nowrap; font-size: 0.6875rem; }
.trace-drawer-status { flex: none; border-radius: 999px; padding: 0.125rem 0.375rem; font-size: 0.625rem; font-weight: 600; }
.trace-drawer-status.is-running { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.trace-drawer-status.is-done { background: color-mix(in srgb, var(--success) 12%, transparent); color: var(--success); }
.trace-drawer-status.is-failed { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.trace-drawer-counts { display: inline-flex; min-width: 0; align-items: center; gap: 0.3125rem; color: var(--fg-muted); font-size: 0.625rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.trace-drawer-action { display: inline-flex; min-height: 1.75rem; max-width: 100%; align-items: center; justify-content: center; gap: 0.25rem; margin-left: auto; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); padding: 0 0.5rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.trace-drawer-action + .trace-drawer-action { margin-left: 0; }
.trace-drawer-action:disabled { opacity: 0.55; cursor: default; }
.trace-drawer-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.trace-drawer-note { display: flex; min-width: 0; align-items: center; gap: 0.375rem; margin: 0; padding: 0.75rem; color: var(--fg-muted); font-size: 0.75rem; overflow-wrap: anywhere; }
.trace-drawer-note.is-danger { color: var(--danger); }
.trace-drawer-note.is-danger > span { min-width: 0; flex: 1; }
@media (max-width: 480px), (pointer: coarse) {
  .trace-drawer-head { gap: 0.3125rem; padding: 0.5rem 0.625rem; }
  .trace-drawer-action { min-height: 2.75rem; min-width: 2.75rem; }
  .trace-drawer-title { max-width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  :deep(.spinning) { animation: none; }
}
</style>
