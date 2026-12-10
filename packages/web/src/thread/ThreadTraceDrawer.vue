<script setup lang="ts">
import { computed, defineComponent, ref } from "vue";
import { RefreshCw, X } from "lucide-vue-next";
import type { ThreadEvent, ThreadKind } from "@ganglion/xacpx-relay-protocol";
import type { ThreadTracePage } from "./store";
import { resolveThreadLocale, threadText, type ThreadLocale } from "./text";
import ThreadTimeline from "./ThreadTimeline.vue";
import { useModalA11y } from "../lib/use-modal-a11y";

const props = withDefaults(defineProps<{
  open: boolean;
  trace: ThreadTracePage | null;
  kind: ThreadKind;
  driver?: string | null;
  loading?: boolean;
  error?: string | null;
  locale?: ThreadLocale | string;
  /** Full conversation title, shown with native tooltip and single-line truncation. */
  title?: string;
}>(), {
  driver: null,
  loading: false,
  error: null,
});

const emit = defineEmits<{ close: []; loadOlder: [] }>();
const dialogEl = ref<HTMLElement | null>(null);
function close(): void { emit("close"); }
/** Mounted only while the drawer is open, so the shared escape/focus layer is
 *  registered for exactly the drawer's visible lifetime (never on a closed mount). */
const TraceA11y = defineComponent({
  name: "ThreadTraceA11y",
  setup() {
    useModalA11y(dialogEl, close, {
      initialFocus: () => dialogEl.value?.querySelector<HTMLElement>('[data-test="thread-trace-close"]') ?? null,
    });
    return () => null;
  },
});
const t = (key: Parameters<typeof threadText>[0]) => threadText(key, resolveThreadLocale(props.locale));
const zh = computed(() => resolveThreadLocale(props.locale).startsWith("zh"));
const labels = computed(() => zh.value
  ? { loading: "正在加载运行轨迹…", empty: "还没有记录工具步骤。", retry: "重试", turn: "回合", turns: "回合", step: "步骤", steps: "步骤", event: "事件", events: "事件", complete: "已完成", recording: "记录中", interrupted: "已中断", unavailable: "不可用" }
  : { loading: "Loading run trace…", empty: "No tool steps recorded.", retry: "Retry", turn: "turn", turns: "turns", step: "step", steps: "steps", event: "event", events: "events", complete: "Complete", recording: "Recording", interrupted: "Interrupted", unavailable: "Unavailable" });
function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
const traceTitle = computed(() => props.title?.trim() || t("trace"));
const events = computed(() => props.trace?.events ?? []);
const turnCount = computed(() => new Set(events.value.map((event) => event.turnId).filter(Boolean)).size);
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
}
function isToolStep(event: ThreadEvent): boolean {
  const payload = recordOf(event.payload);
  const stream = recordOf(payload?.stream) ?? payload;
  return stream?.type === "prompt.tool_event";
}
const stepCount = computed(() => events.value.filter(isToolStep).length);
const statusLabel = computed(() => {
  const state = props.trace?.recordingState;
  if (state === "recording") return labels.value.recording;
  if (state === "interrupted") return labels.value.interrupted;
  if (state === "unavailable") return labels.value.unavailable;
  if (state === "complete") return labels.value.complete;
  return state ?? "";
});
</script>

<template>
  <div v-if="open" class="thread-trace-backdrop" data-test="thread-trace-backdrop" @click.self="close">
    <aside ref="dialogEl" class="thread-trace" data-test="thread-trace" role="dialog" aria-modal="true" :aria-label="traceTitle" tabindex="-1">
      <TraceA11y v-if="open" />
      <header class="thread-trace-bar">
        <span class="thread-trace-heading">
          <strong class="thread-trace-title" :title="traceTitle">{{ traceTitle }}</strong>
          <small v-if="props.kind" class="thread-trace-subtitle">{{ kind }}</small>
        </span>
        <span v-if="trace" class="thread-trace-state" :class="`is-${trace.recordingState}`">{{ statusLabel }}</span>
        <span v-if="trace" class="thread-trace-counts" data-test="thread-trace-counts">
          <span v-if="turnCount">{{ countLabel(turnCount, labels.turn, labels.turns) }}</span>
          <span v-if="stepCount">{{ countLabel(stepCount, labels.step, labels.steps) }}</span>
          <span v-if="!turnCount && !stepCount">{{ countLabel(events.length, labels.event, labels.events) }}</span>
        </span>
        <button type="button" class="thread-trace-close" data-test="thread-trace-close" :aria-label="t('closeTrace')" @click="emit('close')">
          <X :size="15" />
        </button>
      </header>
      <p v-if="trace?.completenessReason" class="thread-trace-completeness" :title="trace.completenessReason">{{ trace.completenessReason }}</p>
      <div v-if="error" class="thread-trace-error" role="alert" data-test="thread-trace-error">
        <span>{{ error }}</span>
        <button type="button" class="thread-trace-retry" data-test="thread-trace-retry" @click="emit('loadOlder')">
          <RefreshCw :size="13" />{{ labels.retry }}
        </button>
      </div>
      <p v-else-if="loading && !trace" class="thread-trace-loading" data-test="thread-trace-loading">{{ labels.loading }}</p>
      <ThreadTimeline
        v-else-if="events.length"
        :events="events"
        :kind="kind"
        :driver="driver"
        :loading="loading"
        :has-more="trace?.hasMore ?? false"
        :loading-older="loading"
        :locale="locale"
        @load-older="emit('loadOlder')"
      />
      <p v-else-if="loading" class="thread-trace-loading" data-test="thread-trace-loading">{{ labels.loading }}</p>
      <p v-else class="thread-trace-loading" data-test="thread-trace-empty">{{ labels.empty }}</p>
    </aside>
  </div>
</template>

<style scoped>
.thread-trace-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  justify-content: flex-end;
  background: color-mix(in srgb, var(--bg) 55%, transparent);
  animation: thread-trace-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.thread-trace {
  display: flex;
  flex-direction: column;
  width: min(34rem, 92vw);
  min-width: 0;
  min-height: 0;
  max-width: 100vw;
  height: 100%;
  border-left: 1px solid var(--border);
  background: var(--surface);
  box-shadow: -1rem 0 3rem color-mix(in srgb, var(--bg) 40%, transparent);
  animation: thread-trace-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.thread-trace-bar {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.5rem;
  min-height: 2.75rem;
  padding: 0 0.75rem;
  border-bottom: 1px solid var(--border);
  color: var(--fg);
  font-size: 0.875rem;
}
.thread-trace-heading { display: flex; min-width: 0; flex: 1; flex-direction: column; line-height: 1.2; }
.thread-trace-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.875rem; }
.thread-trace-subtitle { overflow: hidden; color: var(--fg-muted); text-overflow: ellipsis; white-space: nowrap; font-size: 0.625rem; }
.thread-trace-state {
  flex: none;
  border-radius: 999px;
  background: var(--bg);
  color: var(--fg-muted);
  padding: 0.0625rem 0.5rem;
  font-size: 0.6875rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.thread-trace-state.is-recording { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.thread-trace-state.is-interrupted, .thread-trace-state.is-unavailable { background: color-mix(in srgb, var(--danger) 10%, transparent); color: var(--danger); }
.thread-trace-counts { display: inline-flex; flex: none; align-items: center; gap: 0.3125rem; color: var(--fg-muted); font-size: 0.625rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.thread-trace-completeness { min-width: 0; margin: 0; overflow: hidden; border-bottom: 1px solid var(--border); padding: 0.375rem 0.75rem; color: var(--fg-muted); text-overflow: ellipsis; white-space: nowrap; font-size: 0.6875rem; }
.thread-trace-close {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  flex: none;
  margin-left: auto;
  border: 0;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--fg-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.thread-trace-close:hover {
  background: var(--bg);
  color: var(--fg);
}
.thread-trace-close:focus-visible, .thread-trace-retry:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.thread-trace-error { display: flex; min-width: 0; align-items: center; justify-content: space-between; gap: 0.625rem; margin: 0; padding: 0.75rem; color: var(--danger); font-size: 0.8125rem; }
.thread-trace-error > span { min-width: 0; overflow-wrap: anywhere; }
.thread-trace-retry { display: inline-flex; flex: none; min-height: 1.75rem; align-items: center; gap: 0.25rem; border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border)); border-radius: 0.375rem; background: var(--surface); color: var(--danger); padding: 0 0.5rem; font: inherit; font-size: 0.6875rem; cursor: pointer; }
.thread-trace-loading {
  margin: 0;
  padding: 0.75rem;
  overflow-wrap: anywhere;
  color: var(--fg-muted);
  font-size: 0.8125rem;
}
:deep(.thread-timeline) {
  flex: 1;
  min-width: 0;
  min-height: 0;
}
@media (max-width: 480px), (pointer: coarse) {
  .thread-trace { width: 100vw; max-width: 100vw; border-left: 0; }
  .thread-trace-bar { gap: 0.375rem; padding: 0 0.625rem; }
  .thread-trace-close, .thread-trace-retry { width: 2.75rem; height: 2.75rem; }
  .thread-trace-state { font-size: 0.625rem; }
  .thread-trace-counts { gap: 0.25rem; font-size: 0.5625rem; }
}
@media (max-width: 360px) {
  .thread-trace-bar { flex-wrap: wrap; row-gap: 0.25rem; padding-block: 0.375rem; }
  .thread-trace-heading { flex: 1 1 100%; }
  .thread-trace-title { overflow: visible; white-space: normal; text-overflow: clip; overflow-wrap: anywhere; line-height: 1.3; }
  .thread-trace-state { order: 2; }
  .thread-trace-counts { order: 3; }
  .thread-trace-close { order: 4; }
}
@keyframes thread-trace-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes thread-trace-slide { from { transform: translateX(100%); } to { transform: translateX(0); } }
@media (prefers-reduced-motion: reduce) {
  .thread-trace-close { transition: none; }
  .thread-trace-backdrop, .thread-trace { animation: none; }
}
</style>
