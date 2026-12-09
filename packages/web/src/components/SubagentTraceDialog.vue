<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  ChevronsDownUp,
  ChevronsUpDown,
  Hourglass,
  LoaderCircle,
  Network,
  RotateCcw,
  X,
} from "lucide-vue-next";
import type { Thread } from "@ganglion/xacpx-relay-protocol";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import {
  pluginApiUnavailable,
  traceSubagents,
  type DispatchedTraceSession,
  type TraceSubagent,
} from "../lib/topic-worktree-trace-api";
import PluginSlot from "../thread/PluginSlot.vue";
import SubagentStepCard from "./SubagentStepCard.vue";
import DispatchedSessionCard from "./DispatchedSessionCard.vue";
import { formatDuration } from "../lib/trace-format";
import { lockBodyScroll, modalLayers, navigateBack, pushModal, unlockBodyScroll } from "../lib/mobile-back";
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
  openScope: [scope: ThreadScope];
}>();

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
type StatusFilter = "all" | "running" | "queued" | "failed" | "done";
const zh = () => resolveThreadLocale(props.locale) === "zh";
const copy = {
  summary: (agents: number, steps: number) => (zh()
    ? `${agents} 个 Subagent · ${steps} 步`
    : `${agents} subagent${agents === 1 ? "" : "s"} · ${steps} step${steps === 1 ? "" : "s"}`),
  statusRunning: () => (zh() ? "进行中" : "Running"),
  statusQueued: () => (zh() ? "排队中" : "Queued"),
  statusFailed: () => (zh() ? "有失败" : "Has failures"),
  statusDone: () => (zh() ? "已完成" : "Completed"),
  statusIdle: () => (zh() ? "已记录" : "Recorded"),
  filterAll: () => (zh() ? "全部" : "All"),
  filterRunning: () => (zh() ? "进行中" : "Running"),
  filterQueued: () => (zh() ? "排队中" : "Queued"),
  filterFailed: () => (zh() ? "失败" : "Failed"),
  filterDone: () => (zh() ? "完成" : "Done"),
  expandAll: () => (zh() ? "展开全部步骤" : "Expand all steps"),
  collapseAll: () => (zh() ? "收起全部步骤" : "Collapse all steps"),
  retry: () => (zh() ? "重新加载" : "Retry"),
};

const LAYER_ID = "subagent-trace-dialog";

const dialogEl = ref<HTMLElement | null>(null);
const subagents = ref<TraceSubagent[]>([]);
const sessions = ref<DispatchedTraceSession[]>([]);
const loading = ref(false);
const unavailable = ref(false);
const error = ref<string | null>(null);
const filter = ref<StatusFilter>("all");
const expandedStepIds = ref(new Set<string>());
let epoch = 0;
let disposed = false;

const ordered = computed(() => subagents.value
  .map((subagent, index) => ({ subagent, index }))
  .sort((left, right) => left.subagent.depth - right.subagent.depth || left.index - right.index)
  .map((entry) => entry.subagent));

function statusKind(status: string): "running" | "queued" | "failed" | "done" | "other" {
  const value = status.toLowerCase();
  if (value === "running") return "running";
  if (value === "pending" || value === "queued") return "queued";
  if (value === "failed" || value === "error") return "failed";
  if (value === "done" || value === "completed" || value === "success") return "done";
  // Cancelled / unknown states stay visible in "All" but are never counted as Done.
  return "other";
}

const counts = computed(() => {
  const out = { all: ordered.value.length, running: 0, queued: 0, failed: 0, done: 0, other: 0 };
  for (const subagent of ordered.value) out[statusKind(subagent.status)] += 1;
  return out;
});

const filtered = computed(() => filter.value === "all"
  ? ordered.value
  : ordered.value.filter((subagent) => statusKind(subagent.status) === filter.value));

const stepCount = computed(() => ordered.value.reduce((total, subagent) => total + subagent.steps.length, 0));

/** Overall tone: anything still running owns the header, then failures, then queued
 *  work, then completion; a run with only cancelled/unknown children reads as
 *  "recorded", not as a success. */
const overall = computed<"running" | "queued" | "failed" | "done" | "idle">(() => {
  if (!ordered.value.length) return "idle";
  if (counts.value.running > 0) return "running";
  if (counts.value.failed > 0) return "failed";
  if (counts.value.queued > 0) return "queued";
  if (counts.value.done === ordered.value.length) return "done";
  return "idle";
});
const overallLabel = computed(() => ({
  running: copy.statusRunning,
  queued: copy.statusQueued,
  failed: copy.statusFailed,
  done: copy.statusDone,
  idle: copy.statusIdle,
})[overall.value]());
const overallIcon = computed(() => ({
  running: LoaderCircle,
  queued: Hourglass,
  failed: AlertCircle,
  done: CheckCircle2,
  idle: Network,
})[overall.value]);

const duration = computed(() => {
  if (!ordered.value.length) return "";
  const total = ordered.value.reduce((sum, subagent) => sum + (subagent.durationMs ?? 0), 0);
  if (!ordered.value.every((subagent) => subagent.durationMs !== undefined)) return "";
  return formatDuration(total);
});

const filterOptions = computed(() => [
  { key: "all" as const, label: copy.filterAll(), count: counts.value.all },
  { key: "running" as const, label: copy.filterRunning(), count: counts.value.running },
  { key: "queued" as const, label: copy.filterQueued(), count: counts.value.queued },
  { key: "failed" as const, label: copy.filterFailed(), count: counts.value.failed },
  { key: "done" as const, label: copy.filterDone(), count: counts.value.done },
  // A filter nobody can hit is noise: only offer the buckets that exist right now.
].filter((option) => option.key === "all" || option.count > 0));

async function load(): Promise<void> {
  const current = ++epoch;
  const account = props.store.accountEpoch();
  subagents.value = [];
  sessions.value = [];
  filter.value = "all";
  expandedStepIds.value = new Set();
  error.value = null;
  unavailable.value = false;
  loading.value = true;
  try {
    const result = await traceSubagents(props.store, props.scope, props.turnId ?? undefined);
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    subagents.value = result.subagents;
    sessions.value = result.sessions;
  } catch (cause) {
    if (disposed || current !== epoch || account !== props.store.accountEpoch()) return;
    if (pluginApiUnavailable(cause)) unavailable.value = true;
    else error.value = cause instanceof Error ? cause.message : t("traceError");
  } finally {
    if (current === epoch) loading.value = false;
  }
}

function close(): void {
  emit("close");
}

/** Escape only closes the top-most layer: a nested dialog (or the pickers) on top of this
 *  one owns the key, exactly like the shared modal stack does elsewhere. */
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
function ownsTopLayer(): boolean {
  return modalLayers.value[modalLayers.value.length - 1]?.close === close;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (event.defaultPrevented || !ownsTopLayer()) return;
    event.preventDefault();
    navigateBack();
    return;
  }
  if (event.key !== "Tab" || !ownsTopLayer()) return;
  const el = dialogEl.value;
  if (!el) return;
  const focusables = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
  if (!focusables.length) return;
  const first = focusables[0]!;
  const last = focusables[focusables.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (event.shiftKey && (active === first || !el.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !el.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}

let releaseLayer: (() => void) | null = null;
let previousFocus: HTMLElement | null = null;

function activate(): void {
  if (releaseLayer) return;
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  releaseLayer = pushModal({ id: LAYER_ID, close });
  lockBodyScroll();
  document.addEventListener("keydown", onKeydown);
  void nextTick(() => {
    if (!props.open) return;
    const target = dialogEl.value?.querySelector<HTMLElement>('[data-test="subagent-trace-close"]') ?? null;
    (target ?? dialogEl.value)?.focus();
  });
}

function deactivate(): void {
  if (!releaseLayer) return;
  releaseLayer();
  releaseLayer = null;
  unlockBodyScroll();
  document.removeEventListener("keydown", onKeydown);
  previousFocus?.focus?.();
  previousFocus = null;
}

function setAllSteps(open: boolean): void {
  if (open) {
    const ids = new Set<string>();
    for (const subagent of ordered.value) {
      for (const step of subagent.steps) ids.add(step.toolCallId);
    }
    expandedStepIds.value = ids;
  } else {
    expandedStepIds.value = new Set();
  }
  applyExpandedStepState();
}

const STEP_TEST_PREFIX = "subagent-step-";
function stepIdOf(details: HTMLDetailsElement): string | null {
  return details.closest<HTMLElement>(`[data-test^='${STEP_TEST_PREFIX}']`)?.getAttribute("data-test")?.slice(STEP_TEST_PREFIX.length) ?? null;
}
function onStepToggle(event: Event): void {
  const details = event.target;
  if (!(details instanceof HTMLDetailsElement)) return;
  const id = stepIdOf(details);
  if (!id) return;
  if (details.open) expandedStepIds.value.add(id);
  else expandedStepIds.value.delete(id);
}
/** The step cards stay a read-only child component, so their native <details> state
 *  is reconciled from this reactive Set whenever filtering remounts a card. */
function applyExpandedStepState(): void {
  const tree = dialogEl.value?.querySelector<HTMLElement>("[data-test='subagent-tree']");
  if (!tree) return;
  tree.querySelectorAll<HTMLDetailsElement>("details").forEach((details) => {
    details.addEventListener("toggle", onStepToggle);
    const id = stepIdOf(details);
    if (id) details.open = expandedStepIds.value.has(id);
  });
}
watch(filtered, () => { void nextTick(applyExpandedStepState); }, { flush: "post" });

watch(() => props.open, (open) => { if (open) activate(); else deactivate(); }, { immediate: true, flush: "post" });

watch(
  [() => props.open, () => props.scope.instanceId, () => props.scope.threadId, () => props.turnId, () => props.store.recentNamespace()],
  () => {
    if (!props.open) {
      epoch += 1;
      subagents.value = [];
      sessions.value = [];
      loading.value = false;
      unavailable.value = false;
      error.value = null;
      filter.value = "all";
      expandedStepIds.value = new Set();
      return;
    }
    void load();
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  epoch += 1;
  deactivate();
});
</script>

<template>
  <div v-if="open" class="subagent-backdrop" data-test="subagent-trace-dialog" @click.self="close">
    <section
      ref="dialogEl"
      class="subagent-dialog"
      data-test="subagent-trace-panel"
      tabindex="-1"
      role="dialog"
      aria-modal="true"
      aria-labelledby="subagent-trace-title"
    >
      <header class="subagent-dialog-head">
        <Network :size="16" aria-hidden="true" />
        <h2 id="subagent-trace-title">{{ t("traceSubagents") }}</h2>
        <span v-if="turnId" class="subagent-turn">#{{ turnId.slice(0, 8) }}</span>
        <span
          v-if="!loading"
          class="subagent-overall"
          :class="`is-${overall}`"
          data-test="subagent-trace-status"
          :data-status="overall"
        >
          <component :is="overallIcon" :size="11" :class="{ spinning: overall === 'running' }" />
          {{ overallLabel }}
        </span>
        <button type="button" class="subagent-close" data-test="subagent-trace-close" :aria-label="t('cancel')" @click="close"><X :size="16" /></button>
      </header>

      <div v-if="!loading && !error && !unavailable && ordered.length" class="subagent-summary" data-test="subagent-trace-summary">
        <span>{{ copy.summary(ordered.length, stepCount) }}</span>
        <span v-if="duration" class="subagent-duration">{{ duration }}</span>
      </div>

      <div v-if="!loading && !error && !unavailable && ordered.length" class="subagent-toolbar" data-test="subagent-trace-filters" role="group" :aria-label="copy.filterAll()">
        <button
          v-for="option in filterOptions"
          :key="option.key"
          type="button"
          class="subagent-filter"
          :class="{ 'is-active': filter === option.key }"
          :aria-pressed="filter === option.key"
          :data-test="`subagent-trace-filter-${option.key}`"
          @click="filter = option.key"
        >{{ option.label }}<span class="subagent-filter-count">{{ option.count }}</span></button>
        <span class="subagent-toolbar-gap" />
        <button
          type="button"
          class="subagent-tool"
          data-test="subagent-trace-expand"
          :aria-label="copy.expandAll()"
          :title="copy.expandAll()"
          :disabled="stepCount === 0"
          @click="setAllSteps(true)"
        ><ChevronsUpDown :size="14" /></button>
        <button
          type="button"
          class="subagent-tool"
          data-test="subagent-trace-collapse"
          :aria-label="copy.collapseAll()"
          :title="copy.collapseAll()"
          :disabled="stepCount === 0"
          @click="setAllSteps(false)"
        ><ChevronsDownUp :size="14" /></button>
      </div>

      <div class="subagent-dialog-body">
        <p v-if="loading" class="subagent-note" data-test="subagent-loading"><LoaderCircle :size="13" class="spinning" /> {{ t("loading") }}</p>
        <div v-else-if="unavailable" class="subagent-note-block">
          <p class="subagent-note" data-test="subagent-unavailable">{{ t("traceUnavailable") }}</p>
        </div>
        <div v-else-if="error" class="subagent-note-block">
          <p class="subagent-note is-danger" role="alert" data-test="subagent-error">{{ error }}</p>
          <button type="button" class="subagent-retry" data-test="subagent-trace-retry" @click="load">
            <RotateCcw :size="12" />{{ copy.retry() }}
          </button>
        </div>
        <PluginSlot
          v-else
          name="trace.subagents"
          :context="{ scope, thread: thread ?? undefined, turnId, subagents, sessions }"
          :context-key="`${turnId}:${subagents.length}:${sessions.length}`"
        >
          <section class="subagent-section" data-test="subagent-tree">
            <h3><Bot :size="12" /> {{ t("traceSubagents") }}</h3>
            <p v-if="!ordered.length" class="subagent-note" data-test="subagent-empty">{{ t("traceNoSubagents") }}</p>
            <div v-else class="subagent-list">
              <SubagentStepCard v-for="subagent in filtered" :key="subagent.toolCallId" :subagent="subagent" :locale="locale" />
            </div>
          </section>
          <section class="subagent-section" data-test="dispatched-sessions">
            <h3>{{ t("traceDispatched") }}</h3>
            <p v-if="!sessions.length" class="subagent-note" data-test="dispatched-empty">{{ t("traceNoSessions") }}</p>
            <div v-else class="subagent-list">
              <DispatchedSessionCard
                v-for="session in sessions"
                :key="session.threadId"
                :session="session"
                :instance-id="scope.instanceId"
                :locale="locale"
                @open="emit('openScope', $event)"
              />
            </div>
          </section>
        </PluginSlot>
      </div>
    </section>
  </div>
</template>

<style scoped>
.subagent-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: color-mix(in srgb, var(--bg) 58%, transparent);
  backdrop-filter: blur(4px);
}
.subagent-dialog {
  display: flex;
  flex-direction: column;
  width: min(34rem, 100%);
  max-height: min(86vh, 52rem);
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 0.875rem;
  background: var(--surface);
  box-shadow: 0 1.5rem 4rem color-mix(in srgb, var(--bg) 55%, transparent);
  overflow: hidden;
}
.subagent-dialog:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
.subagent-dialog-head { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 0.75rem 1rem; border-bottom: 1px solid var(--border); }
.subagent-dialog-head h2 { margin: 0; min-width: 0; overflow-wrap: anywhere; font-size: 0.9375rem; }
.subagent-turn { color: var(--fg-muted); font-family: var(--font-mono); font-size: 0.6875rem; }
.subagent-overall { display: inline-flex; flex: none; align-items: center; gap: 0.1875rem; border-radius: 999px; padding: 0.0625rem 0.4375rem; font-size: 0.6875rem; line-height: 1.4; }
.subagent-overall.is-running { color: var(--warning); background: color-mix(in srgb, var(--warning) 12%, transparent); }
.subagent-overall.is-queued { color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.subagent-overall.is-failed { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, transparent); }
.subagent-overall.is-done { color: var(--success); background: color-mix(in srgb, var(--success) 11%, transparent); }
.subagent-overall.is-idle { color: var(--fg-muted); background: var(--fill-strong); }
.subagent-overall .spinning { animation: subagent-overall-spin 1s linear infinite; }
@keyframes subagent-overall-spin { to { transform: rotate(360deg); } }
.subagent-close { display: grid; flex: none; place-items: center; width: 1.75rem; height: 1.75rem; margin-left: auto; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.subagent-close:hover { background: var(--fill-hover); color: var(--fg); }
.subagent-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.subagent-summary { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 0.375rem; padding: 0.5rem 1rem 0; color: var(--fg-muted); font-size: 0.6875rem; }
.subagent-duration { font-variant-numeric: tabular-nums; }
.subagent-toolbar { display: flex; flex: none; flex-wrap: wrap; align-items: center; gap: 0.25rem; padding: 0.5rem 1rem 0; }
.subagent-filter { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 1.75rem; padding: 0 0.5rem; border: 1px solid var(--border); border-radius: 999px; background: transparent; color: var(--fg-muted); font-size: 0.6875rem; cursor: pointer; transition: color var(--dur-base) var(--ease), border-color var(--dur-base) var(--ease), background-color var(--dur-base) var(--ease); }
.subagent-filter:hover { color: var(--fg); border-color: var(--hairline-strong); }
.subagent-filter.is-active { color: var(--fg); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, transparent); }
.subagent-filter:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.subagent-filter-count { font-variant-numeric: tabular-nums; opacity: 0.7; }
.subagent-toolbar-gap { flex: 1 1 auto; }
.subagent-tool { display: grid; flex: none; place-items: center; width: 1.75rem; height: 1.75rem; border: 1px solid var(--border); border-radius: 0.4375rem; background: transparent; color: var(--fg-muted); cursor: pointer; }
.subagent-tool:hover:enabled { color: var(--fg); border-color: var(--hairline-strong); }
.subagent-tool:disabled { opacity: 0.45; cursor: default; }
.subagent-tool:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.subagent-dialog-body { display: grid; gap: 0.875rem; min-width: 0; min-height: 0; overflow: auto; padding: 0.625rem 0.75rem 0.75rem; }
.subagent-note-block { display: grid; gap: 0.5rem; justify-items: start; }
.subagent-retry { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 2rem; padding: 0 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg); font-size: 0.75rem; cursor: pointer; }
.subagent-retry:hover { border-color: var(--hairline-strong); }
.subagent-section { display: grid; gap: 0.375rem; min-width: 0; }
.subagent-section h3 { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; margin: 0; color: var(--fg-muted); font-size: 0.6875rem; letter-spacing: 0.04em; text-transform: uppercase; }
.subagent-list { display: grid; gap: 0.375rem; min-width: 0; }
.subagent-note { display: flex; align-items: center; gap: 0.375rem; margin: 0; color: var(--fg-muted); font-size: 0.75rem; overflow-wrap: anywhere; }
.subagent-note.is-danger { color: var(--danger); }
@media (max-width: 639px) {
  .subagent-backdrop { align-items: end; padding: 0; }
  .subagent-dialog {
    width: 100%;
    max-width: none;
    max-height: 88dvh;
    border-radius: 1rem 1rem 0 0;
    border-bottom: 0;
    padding-bottom: env(safe-area-inset-bottom, 0);
  }
  .subagent-dialog-head { padding: 0.625rem 0.75rem; }
  .subagent-summary, .subagent-dialog-body { padding-left: 0.75rem; padding-right: 0.75rem; }
  .subagent-toolbar { padding: 0.375rem 0.75rem 0; }
  .subagent-close, .subagent-tool { width: 2.75rem; height: 2.75rem; }
  .subagent-filter, .subagent-retry { min-height: 2.75rem; }
}
@media (pointer: coarse) {
  .subagent-close, .subagent-tool { width: 2.75rem; height: 2.75rem; }
  .subagent-filter, .subagent-retry { min-height: 2.75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .subagent-overall .spinning { animation: none; }
  .subagent-filter { transition: none; }
}
</style>
