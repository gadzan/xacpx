<script setup lang="ts">
/**
 * Right-sidebar background-tasks tab: one place to see what is running,
 * queued, delegated, or scheduled for the current instance.
 *
 * Turn and queue rows come straight from the store's live pane state, so
 * they need no fetch and stay correct while the tab is open. Collaboration
 * and scheduled rows come from `plugin.collab.list` / `plugin.scheduler.list`
 * and are skipped silently when those plugins are off.
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import {
  ArrowUpRight,
  CalendarClock,
  Info,
  Loader2,
  MessagesSquare,
  RefreshCw,
  Square,
} from "lucide-vue-next";
import type { ThreadEngine, ThreadScope } from "../../store";
import { PLUGIN_ID } from "../../plugin-gate";
import { rpcCode, rpcMessage } from "../../../lib/workspace-files";
import {
  collabRows,
  emptyCopy,
  filterRows,
  nextRunLabel,
  scheduleRows,
  sortRows,
  type BackgroundFilter,
  type BackgroundRow,
  type CollabEnvelopeSummary,
  type ScheduledJobSummary,
} from "./background-tasks-model";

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
  openFile: [payload: { path: string; line?: number }];
  openDiff: [payload: { path: string; staged?: boolean }];
  titleChange: [title: string];
}>();

const zh = computed(() => (props.locale ?? "").toLowerCase().startsWith("zh"));
const localized = (en: string, textZh: string): string => (zh.value ? textZh : en);

const filter = ref<BackgroundFilter>("all");
const collabEnvelopes = ref<CollabEnvelopeSummary[]>([]);
const scheduledJobs = ref<ScheduledJobSummary[]>([]);
const collabLoading = ref(false);
const scheduleLoading = ref(false);
const collabAvailable = ref(true);
const scheduleAvailable = ref(true);
const error = ref("");
const cancelling = ref<Record<string, boolean>>({});

let loadEpoch = 0;
let disposed = false;

const hasScope = computed(() => Boolean(props.scope));
const instanceId = computed(() => props.scope?.instanceId ?? "");
// DEV-022 B: collab rows belong to the plugin-team domain (the
// plugin-collab-bus fragment no longer registers); scheduled rows to
// plugin-scheduler. Both go through the unified scoped gate read.
function pluginEnabled(domainId: string): boolean {
  return props.store.pluginCapabilityEnabled(domainId,
    instanceId.value && props.store.isConfirmedRelay() ? instanceId.value : null);
}

const titles = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const entry of props.store.data.recentThreads) map[entry.threadId] = entry.title;
  for (const pane of Object.values(props.store.data.panes)) {
    if (pane.thread?.title) map[pane.threadId] = pane.thread.title;
  }
  return map;
});

const panes = computed(() => Object.values(props.store.data.panes)
  .filter((pane) => !instanceId.value || pane.instanceId === instanceId.value));

const turnRows = computed<BackgroundRow[]>(() => {
  const rows: BackgroundRow[] = [];
  // No active conversation: never borrow another conversation's panes. A
  // stale tab restored at an empty scope must not list or cancel anyone else.
  if (!props.scope) return rows;
  for (const pane of panes.value) {
    const scope: ThreadScope = { instanceId: pane.instanceId, threadId: pane.threadId };
    const title = pane.thread?.title?.trim() || titles.value[pane.threadId] || pane.threadId;
    const active = props.store.activeTurn(scope);
    if (active) {
      rows.push({
        id: `turn:${pane.threadId}:${active.turnId}`,
        kind: "turn",
        title,
        detail: localized("Running now", "正在运行"),
        status: "running",
        at: active.startedAt,
        instanceId: pane.instanceId,
        threadId: pane.threadId,
        cancellable: true,
      });
    }
    for (const item of pane.queue) {
      if (item.state !== "queued" && item.state !== "blocked") continue;
      rows.push({
        id: `queue:${item.id}`,
        kind: "queue",
        title,
        detail: item.state === "blocked"
          ? localized("Waiting on an earlier message", "等待前一条消息")
          : localized(`Queued #${item.id.slice(-4)}`, `排队 ${item.id.slice(-4)}`),
        status: "queued",
        instanceId: pane.instanceId,
        threadId: pane.threadId,
        cancellable: true,
      });
    }
  }
  return rows;
});

const remoteRows = computed<BackgroundRow[]>(() => [
  ...(collabAvailable.value
    ? collabRows(collabEnvelopes.value, { instanceId: instanceId.value, zh: zh.value, titles: titles.value })
    : []),
  ...(scheduleAvailable.value
    ? scheduleRows(scheduledJobs.value, { instanceId: instanceId.value, zh: zh.value, titles: titles.value })
    : []),
]);

const allRows = computed(() => sortRows([...turnRows.value, ...remoteRows.value]));
const rows = computed(() => filterRows(allRows.value, filter.value));
const runningCount = computed(() => turnRows.value.length + collabRows(collabEnvelopes.value, {
  instanceId: instanceId.value,
  zh: zh.value,
  titles: titles.value,
}).length);
const scheduledCount = computed(() => scheduleRows(scheduledJobs.value, { instanceId: instanceId.value }).length);
const loading = computed(() => collabLoading.value || scheduleLoading.value);
const copy = computed(() => emptyCopy(filter.value, zh.value));

const filters = computed(() => [
  { key: "all" as const, label: localized("All", "全部"), count: allRows.value.length },
  { key: "running" as const, label: localized("Running", "运行中"), count: runningCount.value },
  { key: "scheduled" as const, label: localized("Scheduled", "定时"), count: scheduledCount.value },
]);

function skipped(code: string): boolean {
  return code === "unknown-rpc"
    || code === "plugin-disabled"
    || code === "not-found"
    || code === "method-not-found"
    || code === "rpc-not-found";
}

function now(): number {
  return Date.now();
}

async function loadCollab(epoch: number): Promise<void> {
  if (!instanceId.value || !pluginEnabled(PLUGIN_ID.team)) {
    collabAvailable.value = false;
    collabEnvelopes.value = [];
    return;
  }
  collabLoading.value = true;
  try {
    const result = await props.store.rpc<{ envelopes: CollabEnvelopeSummary[] }>("plugin.collab.list", {
      instanceId: instanceId.value,
      direction: "all",
      limit: 50,
    }, { instanceId: instanceId.value });
    if (disposed || epoch !== loadEpoch) return;
    collabEnvelopes.value = result.envelopes ?? [];
    collabAvailable.value = true;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    if (skipped(rpcCode(cause))) {
      collabAvailable.value = false;
      collabEnvelopes.value = [];
      return;
    }
    collabAvailable.value = false;
    error.value = rpcMessage(cause) || localized("Could not load collaboration tasks", "无法加载协作任务");
  } finally {
    if (!disposed && epoch === loadEpoch) collabLoading.value = false;
  }
}

async function loadSchedules(epoch: number): Promise<void> {
  if (!instanceId.value || !pluginEnabled(PLUGIN_ID.scheduler)) {
    scheduleAvailable.value = false;
    scheduledJobs.value = [];
    return;
  }
  scheduleLoading.value = true;
  try {
    const result = await props.store.rpc<{ jobs: ScheduledJobSummary[] }>(
      "plugin.scheduler.list",
      {},
      { instanceId: instanceId.value },
    );
    if (disposed || epoch !== loadEpoch) return;
    scheduledJobs.value = result.jobs ?? [];
    scheduleAvailable.value = true;
  } catch (cause) {
    if (disposed || epoch !== loadEpoch) return;
    if (skipped(rpcCode(cause))) {
      scheduleAvailable.value = false;
      scheduledJobs.value = [];
      return;
    }
    scheduleAvailable.value = false;
    error.value = rpcMessage(cause) || localized("Could not load scheduled jobs", "无法加载定时任务");
  } finally {
    if (!disposed && epoch === loadEpoch) scheduleLoading.value = false;
  }
}

async function refresh(): Promise<void> {
  const epoch = ++loadEpoch;
  error.value = "";
  if (!props.scope) {
    collabEnvelopes.value = [];
    scheduledJobs.value = [];
    collabAvailable.value = false;
    scheduleAvailable.value = false;
    collabLoading.value = false;
    scheduleLoading.value = false;
    return;
  }
  await Promise.all([loadCollab(epoch), loadSchedules(epoch)]);
}

function setFilter(next: BackgroundFilter): void {
  filter.value = next;
  emit("patchState", { backgroundFilter: next });
}

function openRow(row: BackgroundRow): void {
  if (!row.instanceId || !row.threadId) return;
  emit("openScope", { instanceId: row.instanceId, threadId: row.threadId });
}

async function cancelRow(row: BackgroundRow): Promise<void> {
  // Single-flight lives in the rendered `:disabled` binding below; a second
  // click can never reach here while a cancel is in flight.
  if (!row.instanceId || !row.threadId) return;
  const scope: ThreadScope = { instanceId: row.instanceId, threadId: row.threadId };
  cancelling.value = { ...cancelling.value, [row.id]: true };
  error.value = "";
  try {
    if (row.kind === "turn") {
      await props.store.cancel(scope, { runId: row.id.split(":").pop() ?? "" });
    } else if (row.kind === "queue") {
      await props.store.cancelQueue(scope, row.id.replace(/^queue:/, ""));
    }
  } catch (cause) {
    error.value = rpcMessage(cause) || localized("Could not cancel this task", "无法取消这个任务");
  } finally {
    const next = { ...cancelling.value };
    delete next[row.id];
    cancelling.value = next;
  }
}

function rowTime(row: BackgroundRow): string {
  if (row.kind === "schedule" && typeof row.at === "number") {
    return nextRunLabel(row.at, now(), zh.value);
  }
  return "";
}

function rowIcon(row: BackgroundRow) {
  if (row.kind === "collab") return MessagesSquare;
  if (row.kind === "schedule") return CalendarClock;
  return Loader2;
}

function restoreFilter(): void {
  const saved = props.state?.backgroundFilter;
  if (saved === "all" || saved === "running" || saved === "scheduled") filter.value = saved;
}

watch(() => [props.active, instanceId.value], () => {
  if (props.active) void refresh();
}, { immediate: true });

watch(rows, (value) => {
  const running = value.filter((row) => row.status === "running" || row.status === "queued").length;
  emit("titleChange", running > 0
    ? localized(`Background · ${running} running`, `后台 · ${running} 运行中`)
    : localized("Background tasks", "后台任务"));
}, { immediate: true });

restoreFilter();

onBeforeUnmount(() => {
  disposed = true;
  loadEpoch += 1;
});
</script>

<template>
  <div class="rsb-tasks" :data-tab-id="props.tabId">
    <div v-if="!hasScope" class="rsb-tasks-empty" data-test="background-tasks-unavailable">
      <Info :size="16" aria-hidden="true" />
      <p class="rsb-tasks-empty-title">{{ localized("Select a conversation", "先选择一个会话") }}</p>
      <p class="rsb-tasks-empty-body">{{ localized("Background tasks belong to a conversation. Open one to see its running, queued and scheduled work.", "后台任务属于某个会话。打开一个会话，就能看到它正在运行、排队和定时的任务。") }}</p>
    </div>
    <template v-else>
    <header class="rsb-tasks-head">
      <div class="rsb-tasks-filters" role="tablist" :aria-label="localized('Background task filters', '后台任务筛选')">
        <button
          v-for="entry in filters"
          :key="entry.key"
          type="button"
          role="tab"
          :aria-selected="filter === entry.key"
          :class="['rsb-chip', { 'is-on': filter === entry.key }]"
          :data-test="`tasks-filter-${entry.key}`"
          @click="setFilter(entry.key)"
        >
          {{ entry.label }}
          <span class="rsb-chip-count">{{ entry.count }}</span>
        </button>
      </div>
      <button
        type="button"
        class="rsb-icon-btn"
        :disabled="loading"
        :aria-label="localized('Refresh background tasks', '刷新后台任务')"
        :title="localized('Refresh', '刷新')"
        data-test="tasks-refresh"
        @click="refresh()"
      >
        <Loader2 v-if="loading" :size="14" class="rsb-spin" aria-hidden="true" />
        <RefreshCw v-else :size="14" aria-hidden="true" />
      </button>
    </header>

    <p v-if="error" class="rsb-tasks-error" role="alert" data-test="tasks-error">{{ error }}</p>

    <ul v-if="rows.length" class="rsb-tasks-list thin-scroll" data-test="tasks-list">
      <li v-for="row in rows" :key="row.id" :class="['rsb-task-row', `is-${row.status}`]" :data-kind="row.kind">
        <button
          type="button"
          class="rsb-task-main"
          :title="row.title"
          :data-test="`tasks-row-${row.kind}`"
          @click="openRow(row)"
        >
          <component
            :is="rowIcon(row)"
            :size="14"
            :class="['rsb-task-icon', { 'rsb-spin': row.kind === 'turn' && row.status === 'running' }]"
            aria-hidden="true"
          />
          <span class="rsb-task-text">
            <span class="rsb-task-title">{{ row.title }}</span>
            <span class="rsb-task-detail">
              {{ row.detail }}
              <template v-if="rowTime(row)"> · {{ rowTime(row) }}</template>
            </span>
          </span>
        </button>
        <div class="rsb-task-actions">
          <button
            v-if="row.cancellable"
            type="button"
            class="rsb-icon-btn"
            :disabled="!!cancelling[row.id]"
            :aria-label="localized('Cancel this task', '取消该任务')"
            :title="localized('Cancel', '取消')"
            :data-test="`tasks-cancel-${row.kind}`"
            @click="cancelRow(row)"
          >
            <Loader2 v-if="cancelling[row.id]" :size="13" class="rsb-spin" aria-hidden="true" />
            <Square v-else :size="12" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="rsb-icon-btn"
            :aria-label="localized('Open conversation', '打开会话')"
            :title="localized('Open conversation', '打开会话')"
            :data-test="`tasks-open-${row.kind}`"
            @click="openRow(row)"
          >
            <ArrowUpRight :size="13" aria-hidden="true" />
          </button>
        </div>
      </li>
    </ul>

    <div v-else-if="!loading" class="rsb-tasks-empty" data-test="tasks-empty">
      <Info :size="16" aria-hidden="true" />
      <p class="rsb-tasks-empty-title">{{ copy.title }}</p>
      <p class="rsb-tasks-empty-body">{{ copy.body }}</p>
    </div>

    <p v-else class="rsb-tasks-loading" data-test="tasks-loading">{{ localized("Loading…", "正在加载…") }}</p>

    <p
      v-if="!scheduleAvailable && !collabAvailable && rows.length === 0 && !loading"
      class="rsb-tasks-note"
      data-test="tasks-plugin-note"
    >
      {{ localized("Collaboration and scheduled plugins are off for this instance.", "该实例的协作与定时插件未启用。") }}
    </p>
    </template>
  </div>
</template>

<style scoped>
.rsb-tasks {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  height: 100%;
  padding: 8px 10px 12px;
  color: rgb(var(--c-fg));
  font-size: 12.5px;
}
.rsb-tasks-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.rsb-tasks-filters {
  display: flex;
  gap: 4px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.rsb-tasks-filters::-webkit-scrollbar { display: none; }
.rsb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-pill);
  background: var(--fill-hover);
  color: rgb(var(--c-fg-muted));
  font: inherit;
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.rsb-chip.is-on {
  background: var(--accent-soft);
  color: rgb(var(--c-accent-text));
  border-color: rgb(var(--c-accent) / .35);
}
.rsb-chip-count { font-variant-numeric: tabular-nums; opacity: .8; }
.rsb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  flex: 0 0 auto;
  border: 0;
  border-radius: var(--r-item);
  background: transparent;
  color: rgb(var(--c-fg-muted));
  cursor: pointer;
  transition: background-color var(--dur-micro) var(--ease), color var(--dur-micro) var(--ease);
}
.rsb-icon-btn:hover:not(:disabled) { background: var(--fill-hover); color: rgb(var(--c-fg)); }
.rsb-icon-btn:disabled { opacity: .45; cursor: default; }
.rsb-icon-btn:focus-visible,
.rsb-chip:focus-visible,
.rsb-task-main:focus-visible {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: 1px;
}
.rsb-spin { animation: rsb-spin 900ms linear infinite; }
@keyframes rsb-spin { to { transform: rotate(360deg); } }
.rsb-tasks-error {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--r-input);
  background: rgba(var(--c-danger-overlay), .08);
  color: rgb(var(--c-danger-text));
}
.rsb-tasks-list {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.rsb-task-row {
  display: flex;
  align-items: center;
  gap: 2px;
  border-radius: var(--r-item);
  transition: background-color var(--dur-micro) var(--ease);
}
.rsb-task-row:hover { background: var(--fill-hover); }
.rsb-task-main {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  padding: 6px 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.rsb-task-icon { flex: 0 0 auto; color: rgb(var(--c-fg-muted)); }
.rsb-task-row.is-running .rsb-task-icon { color: rgb(var(--c-run)); }
.rsb-task-row.is-failed .rsb-task-icon { color: rgb(var(--c-danger-text)); }
.rsb-task-row.is-scheduled .rsb-task-icon { color: rgb(var(--c-accent-text)); }
.rsb-task-text { display: flex; flex-direction: column; min-width: 0; }
.rsb-task-title,
.rsb-task-detail {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rsb-task-title { font-weight: 600; }
.rsb-task-detail { color: rgb(var(--c-fg-muted)); }
.rsb-task-actions { display: flex; gap: 1px; flex: 0 0 auto; }
.rsb-tasks-empty,
.rsb-tasks-loading {
  margin: 24px 8px;
  text-align: center;
  color: rgb(var(--c-fg-muted));
}
.rsb-tasks-empty-title {
  margin: 6px 0 4px;
  font-weight: 600;
  color: rgb(var(--c-fg));
}
.rsb-tasks-empty-body { margin: 0; line-height: 1.5; }
.rsb-tasks-note { margin: 0 4px; color: rgb(var(--c-fg-muted)); }

@media (pointer: coarse) {
  .rsb-icon-btn { width: 44px; height: 44px; }
  .rsb-task-main { min-height: 44px; }
  .rsb-chip { min-height: 44px; padding: 0 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .rsb-spin { animation: none; }
  .rsb-chip,
  .rsb-icon-btn,
  .rsb-task-row { transition: none; }
}
</style>
