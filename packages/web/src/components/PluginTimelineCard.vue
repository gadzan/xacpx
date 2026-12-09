<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AlertTriangle, CheckCircle2, LoaderCircle, Puzzle } from "lucide-vue-next";
import type { PluginUIHost, TimelineCardContext, TimelineCardMatch } from "../thread/plugin-ui";

const props = defineProps<{
  host: PluginUIHost;
  card: TimelineCardMatch;
  context: TimelineCardContext;
}>();
const emit = defineEmits<{ fallback: [] }>();
const mountEl = ref<HTMLElement | null>(null);
const showHostHeader = ref(true);
let cleanup: (() => void) | undefined;
let disposed = false;

type StatusTone = "running" | "pending" | "success" | "error" | "neutral";

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}
function humanize(value: string): string {
  const text = value.replace(/[-_:/]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : value;
}
const part = computed(() => recordOf(props.context.part));
const payload = computed(() => recordOf(props.context.event?.payload));
const zh = computed(() => String(props.context.state.locale).startsWith("zh"));
const cardTitle = computed(() => {
  const title = part.value.title;
  return typeof title === "string" && title.trim() ? title : humanize(props.card.id);
});
const cardSubtitle = computed(() => {
  const summary = part.value.summary;
  if (typeof summary === "string" && summary.trim()) return summary;
  const kind = part.value.kind;
  if (typeof kind === "string" && kind.trim()) return humanize(kind);
  if (props.context.streamType) return props.context.streamType;
  return props.context.event?.kind ?? "";
});
const cardStatus = computed<{ tone: StatusTone; label: string } | null>(() => {
  const values: unknown[] = [
    part.value.status,
    payload.value.status,
    payload.value.state,
    payload.value.phase,
    props.context.action,
  ];
  const raw = values.find((value) => typeof value === "string" && value.trim()) as string | undefined;
  if (!raw) return null;
  const normalized = raw.toLowerCase();
  if (["running", "in_progress", "in-progress", "streaming", "active", "working"].includes(normalized)) {
    return { tone: "running", label: zh.value ? "正在运行" : "Running" };
  }
  if (["pending", "waiting", "open", "needs_confirmation", "needs-confirmation", "confirm"].includes(normalized)) {
    return { tone: "pending", label: zh.value ? "等待确认" : "Needs confirmation" };
  }
  if (["success", "succeeded", "completed", "complete", "done", "merged"].includes(normalized)) {
    return { tone: "success", label: zh.value ? "已完成" : "Done" };
  }
  if (["error", "failed", "failure", "cancelled", "canceled"].includes(normalized)) {
    return { tone: "error", label: zh.value ? "出错" : "Error" };
  }
  return { tone: "neutral", label: humanize(raw) };
});

function stop(): void {
  const current = cleanup;
  cleanup = undefined;
  try { current?.(); } catch (error) { console.error("plugin timeline cleanup failed", error); }
}
function render(): void {
  if (disposed || !mountEl.value) return;
  stop();
  try {
    cleanup = props.host.renderTimelineCard(props.card, mountEl.value, props.context);
    const ownHeader = mountEl.value.querySelector("header, [data-plugin-card-header], .plugin-card-header, .xacpx-card-head");
    showHostHeader.value = !ownHeader;
  } catch (error) {
    // The host already cleaned the failed mount. Signal the timeline so the
    // native structured card can take over without losing the event.
    console.error("plugin timeline card failed", error);
    emit("fallback");
  }
}
onMounted(render);
watch(
  () => [props.card.id, props.context.event?.id, props.host.revision.value, props.context.thread, props.context.action, props.context.streamType],
  render,
);
onBeforeUnmount(() => {
  disposed = true;
  stop();
});
</script>

<template>
  <article class="plugin-timeline-card" data-test="plugin-timeline-card" :data-card="card.id" :data-plugin="card.pluginId">
    <header v-if="showHostHeader" class="plugin-timeline-header" data-test="plugin-timeline-header">
      <span class="plugin-timeline-glyph" aria-hidden="true"><Puzzle :size="16" /></span>
      <span class="plugin-timeline-identity">
        <strong :title="cardTitle">{{ cardTitle }}</strong>
        <small v-if="cardSubtitle" :title="cardSubtitle">{{ cardSubtitle }}</small>
      </span>
      <span class="plugin-timeline-meta">
        <span class="plugin-timeline-source" data-test="plugin-timeline-source">{{ card.pluginId }}</span>
        <span v-if="cardStatus" class="plugin-timeline-status" :class="`is-${cardStatus.tone}`" data-test="plugin-timeline-status">
          <LoaderCircle v-if="cardStatus.tone === 'running'" :size="11" class="spinning" />
          <CheckCircle2 v-else-if="cardStatus.tone === 'success'" :size="11" />
          <AlertTriangle v-else-if="cardStatus.tone === 'error' || cardStatus.tone === 'pending'" :size="11" />
          <span v-else class="plugin-timeline-status-dot" aria-hidden="true" />
          {{ cardStatus.label }}
        </span>
      </span>
    </header>
    <div ref="mountEl" class="plugin-timeline-mount" />
  </article>
</template>

<style scoped>
.plugin-timeline-card { display: block; min-width: 0; max-width: 100%; overflow: hidden; border: 1px solid var(--border); border-radius: 0.75rem; background: color-mix(in srgb, var(--surface) 64%, var(--bg)); box-shadow: inset 0 1px 0 color-mix(in srgb, var(--fg) 4%, transparent); }
.plugin-timeline-mount { min-width: 0; padding: 0.75rem; }
.plugin-timeline-mount:empty { display: none; }
.plugin-timeline-header { display: flex; min-width: 0; align-items: center; gap: 0.5rem; padding: 0.625rem 0.75rem; border-bottom: 1px solid var(--border); }
.plugin-timeline-glyph { display: grid; width: 1.875rem; height: 1.875rem; flex: none; place-items: center; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--fg-muted); }
.plugin-timeline-identity { display: flex; min-width: 0; flex: 1; flex-direction: column; line-height: 1.25; }
.plugin-timeline-identity strong { overflow: hidden; color: var(--fg); font-size: 0.8125rem; font-weight: 650; text-overflow: ellipsis; white-space: nowrap; }
.plugin-timeline-identity small { overflow: hidden; color: var(--fg-muted); font-size: 0.6875rem; text-overflow: ellipsis; white-space: nowrap; }
.plugin-timeline-meta { display: inline-flex; min-width: 0; flex: none; align-items: center; gap: 0.3125rem; }
.plugin-timeline-source { max-width: 7rem; overflow: hidden; color: var(--fg-muted); font-size: 0.625rem; text-overflow: ellipsis; white-space: nowrap; }
.plugin-timeline-status { display: inline-flex; flex: none; align-items: center; gap: 0.1875rem; border-radius: 999px; padding: 0.125rem 0.375rem; font-size: 0.625rem; font-weight: 600; white-space: nowrap; }
.plugin-timeline-status.is-running { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.plugin-timeline-status.is-pending { background: color-mix(in srgb, var(--warning) 12%, transparent); color: var(--warning); }
.plugin-timeline-status.is-success { background: color-mix(in srgb, var(--success) 12%, transparent); color: var(--success); }
.plugin-timeline-status.is-error { background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); }
.plugin-timeline-status.is-neutral { background: color-mix(in srgb, var(--fg-muted) 10%, transparent); color: var(--fg-muted); }
.plugin-timeline-status-dot { width: 0.375rem; height: 0.375rem; border-radius: 999px; background: currentColor; }
.plugin-timeline-card :deep(*) { min-width: 0; }
.plugin-timeline-card :deep(p), .plugin-timeline-card :deep(li), .plugin-timeline-card :deep(h1), .plugin-timeline-card :deep(h2), .plugin-timeline-card :deep(h3), .plugin-timeline-card :deep(code), .plugin-timeline-card :deep(a) { overflow-wrap: anywhere; word-break: break-word; }
.plugin-timeline-card :deep(pre), .plugin-timeline-card :deep(table) { max-width: 100%; overflow-x: auto; overscroll-behavior-inline: contain; }
.plugin-timeline-card :deep(pre) { padding: 0.5rem 0.625rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--bg); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; font-family: var(--font-mono, monospace); font-size: 0.75rem; }
.plugin-timeline-card :deep(img), .plugin-timeline-card :deep(video) { max-width: 100%; height: auto; }
.plugin-timeline-card :deep(button), .plugin-timeline-card :deep(input), .plugin-timeline-card :deep(select), .plugin-timeline-card :deep(textarea) { max-width: 100%; }
.plugin-timeline-card :deep([data-plugin-card-actions]), .plugin-timeline-card :deep(.plugin-card-actions), .plugin-timeline-card :deep(.xacpx-card-actions) { display: flex; flex-wrap: wrap; gap: 0.375rem; margin-top: 0.625rem; }
.plugin-timeline-card :deep([data-plugin-card-actions] button), .plugin-timeline-card :deep(.plugin-card-actions button), .plugin-timeline-card :deep(.xacpx-card-actions button) { display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--border); border-radius: 0.375rem; background: var(--surface); color: var(--fg); padding: 0.25rem 0.625rem; font: inherit; font-size: 0.75rem; cursor: pointer; }
.plugin-timeline-card :deep([data-plugin-card-actions] button:hover), .plugin-timeline-card :deep(.plugin-card-actions button:hover), .plugin-timeline-card :deep(.xacpx-card-actions button:hover) { border-color: var(--fg-muted); }
.plugin-timeline-card :deep(button:disabled) { cursor: default; opacity: 0.55; }
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 1023px), (pointer: coarse) {
  .plugin-timeline-card :deep(button) { min-height: 2.75rem; touch-action: manipulation; }
  .plugin-timeline-header { padding: 0.625rem; }
  .plugin-timeline-source { max-width: 5rem; }
}
@media (max-width: 480px) {
  .plugin-timeline-header { flex-wrap: wrap; }
  .plugin-timeline-identity { flex-basis: calc(100% - 2.5rem); }
  .plugin-timeline-meta { flex: 1 1 calc(100% - 2.375rem); width: auto; margin-left: 2.375rem; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
}
</style>
