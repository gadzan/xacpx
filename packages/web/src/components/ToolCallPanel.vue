<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Check, ChevronRight, FileText, Globe, Lightbulb, LoaderPinwheel, Move, Pencil, Search, Terminal, Trash2, Wrench } from "lucide-vue-next";
import type { ToolStepView } from "../lib/turn-parts";
import ToolStepDetail from "./ToolStepDetail.vue";

/** Running tool work shows its latest five steps, so the agent is never invisible. */
const LIVE_PREVIEW_LIMIT = 5;

const props = defineProps<{ steps: ToolStepView[] }>();
const { t, locale } = useI18n();
const zh = computed(() => String(locale.value).toLowerCase().startsWith("zh"));
/** null = the component's own default; a boolean is the user's remembered choice. */
const chosenOpen = ref<boolean | null>(null);
const expanded = ref<Set<string>>(new Set());
const icons: Record<string, typeof Wrench> = {
  read: FileText,
  search: Search,
  execute: Terminal,
  edit: Pencil,
  delete: Trash2,
  move: Move,
  fetch: Globe,
  think: Lightbulb,
  other: Wrench,
};
const failed = computed(() => props.steps.filter((step) => step.status === "error").length);
const runningCount = computed(() => props.steps.filter((step) => step.status === "running").length);
const running = computed(() => runningCount.value > 0);
const hasDuration = computed(() => props.steps.some((step) => typeof step.durationMs === "number"));
const totalDurationMs = computed(() => props.steps.reduce(
  (total, step) => typeof step.durationMs === "number" ? total + step.durationMs : total,
  0,
));
/** A running panel of five or fewer steps already shows everything, so a toggle would be a no-op. */
const canToggle = computed(() => !running.value || props.steps.length > LIVE_PREVIEW_LIMIT);
const open = computed(() => chosenOpen.value ?? false);
const bodyVisible = computed(() => running.value || open.value);
const visibleSteps = computed(() => running.value && !open.value
  ? props.steps.slice(-LIVE_PREVIEW_LIMIT)
  : props.steps);
const failedOnly = ref(false);
// Failed-only filters the FULL step list, not just the live preview tail,
// so an early failure outside the last five stays reachable while running.
const displayedSteps = computed(() => failedOnly.value
  ? props.steps.filter((step) => step.status === "error")
  : visibleSteps.value);
watch(failed, (count) => { if (count === 0) failedOnly.value = false; });
const canShowFailedOnly = computed(() => bodyVisible.value && failed.value > 0 && failed.value < props.steps.length);
const canShowExpandAll = computed(() => bodyVisible.value && displayedSteps.value.length >= 2);
const toolbarVisible = computed(() => canShowFailedOnly.value || canShowExpandAll.value);
const allExpanded = computed(() => displayedSteps.value.length > 0
  && displayedSteps.value.every((step) => expanded.value.has(step.toolCallId)));
function toggleFailedOnly(): void {
  failedOnly.value = !failedOnly.value;
  if (failedOnly.value) chosenOpen.value = true;
}
function toggleExpandAll(): void {
  if (!allExpanded.value) {
    chosenOpen.value = true;
    const next = new Set(expanded.value);
    for (const step of displayedSteps.value) next.add(step.toolCallId);
    expanded.value = next;
  } else {
    const next = new Set(expanded.value);
    for (const step of displayedSteps.value) next.delete(step.toolCallId);
    expanded.value = next;
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}
function duration(step: ToolStepView): string {
  return typeof step.durationMs === "number" ? formatDuration(step.durationMs) : "";
}
function statusLabel(status: ToolStepView["status"]): string {
  return status === "running" ? t("tools.running") : status === "error" ? t("tools.failed") : t("tools.finished");
}
function togglePanel(): void {
  if (!canToggle.value) return;
  chosenOpen.value = !open.value;
}
function toggleRow(id: string): void {
  // Drilling into a step is an explicit "keep this open" choice, so a later
  // completion never yanks the row the user is reading out from under them.
  if (!expanded.value.has(id)) chosenOpen.value = true;
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
  expanded.value = new Set(expanded.value);
}
function lockFold(el: Element): void {
  el.setAttribute("inert", "");
  el.setAttribute("aria-hidden", "true");
}
</script>

<template>
  <div v-if="steps.length" data-test="tool-call-panel" class="tool-call-panel min-w-0 max-w-full text-xs">
    <button
      type="button"
      data-test="tool-call-toggle"
      class="work-header group flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-fg-muted transition-colors"
      :class="canToggle ? 'cursor-pointer hover:bg-fg/5 hover:text-fg' : 'cursor-default'"
      :disabled="!canToggle"
      :aria-expanded="canToggle ? bodyVisible : undefined"
      @click="togglePanel"
    >
      <LoaderPinwheel v-if="running" :size="13" class="shrink-0 animate-spin text-accent motion-reduce:animate-none" />
      <AlertTriangle v-else-if="failed" :size="13" class="shrink-0 text-danger" />
      <Wrench v-else :size="13" class="shrink-0" />
      <span class="shrink-0 font-medium">{{ t("tools.toolSteps") }}</span>
      <span data-test="tool-count" class="shrink-0 font-mono tabular-nums">{{ steps.length }}</span>
      <span v-if="failed" data-test="tool-failed-count" class="shrink-0 truncate text-danger-text">{{ failed }} {{ t("tools.failed").toLowerCase() }}</span>
      <span v-if="running" data-test="tool-running" class="inline-flex shrink-0 items-center gap-1 text-accent"><LoaderPinwheel :size="11" class="animate-spin motion-reduce:animate-none" />{{ t("tools.running") }}</span>
      <span class="work-header-end ml-auto shrink-0 items-center gap-1.5">
        <span v-if="hasDuration && !running" class="font-mono text-[11px] tabular-nums">{{ formatDuration(totalDurationMs) }}</span>
        <ChevronRight
          v-if="canToggle"
          :size="12"
          class="work-chevron shrink-0"
          :class="{ 'is-open': open }"
        />
      </span>
    </button>
    <div v-if="toolbarVisible" class="tool-panel-toolbar">
      <button
        v-if="canShowExpandAll"
        type="button"
        data-test="tool-call-expand-all"
        class="tool-panel-toolbar-button"
        @click="toggleExpandAll"
      >{{ allExpanded ? (zh ? "全部收起" : "Collapse all") : (zh ? "全部展开" : "Expand all") }}</button>
      <button
        v-if="canShowFailedOnly"
        type="button"
        data-test="tool-call-failed-only"
        class="tool-panel-toolbar-button"
        :aria-pressed="failedOnly"
        @click="toggleFailedOnly"
      >{{ zh ? `仅看失败 (${failed})` : `Failed only (${failed})` }}</button>
    </div>
    <Transition name="work-fold" @before-leave="lockFold">
      <div v-if="bodyVisible" class="work-fold work-list-fold">
        <div class="work-fold-inner">
          <ul class="work-body my-1 min-w-0 space-y-0.5">
            <li v-for="step in displayedSteps" :key="step.toolCallId" class="min-w-0">
              <button
                type="button"
                data-test="tool-row"
                :aria-expanded="expanded.has(step.toolCallId)"
                class="work-row group/row flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg"
                @click="toggleRow(step.toolCallId)"
              >
                <component :is="icons[step.kind] ?? Wrench" :size="12" class="shrink-0" />
                <span class="tool-row-title font-mono text-xs" :title="step.title">{{ step.title }}</span>
                <span v-if="duration(step)" class="shrink-0 font-mono text-xs tabular-nums text-fg-muted">{{ duration(step) }}</span>
                <span
                  data-test="tool-status-badge"
                  :data-state="step.status"
                  class="tool-status shrink-0"
                  :aria-label="statusLabel(step.status)"
                  :title="statusLabel(step.status)"
                >
                  <Check v-if="step.status === 'success'" data-test="step-status-success" :size="14" class="text-fg-muted" />
                  <LoaderPinwheel v-else-if="step.status === 'running'" data-test="step-status-running" :size="14" class="animate-spin text-accent motion-reduce:animate-none" />
                  <template v-else><AlertTriangle data-test="step-status-error" :size="14" class="text-danger" /><span class="tool-status-label">{{ statusLabel(step.status) }}</span></template>
                  <span v-if="step.status === 'running'" class="tool-status-label">{{ statusLabel(step.status) }}</span>
                </span>
                <ChevronRight :size="10" class="row-chevron shrink-0 opacity-50" :class="{ 'is-open': expanded.has(step.toolCallId) }" />
              </button>
              <Transition name="work-fold" @before-leave="lockFold">
                <div v-if="expanded.has(step.toolCallId)" class="work-fold tool-row-detail min-w-0 pl-7 pr-2">
                  <div class="work-fold-inner py-1">
                    <ToolStepDetail :step="step" />
                  </div>
                </div>
              </Transition>
            </li>
          </ul>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.tool-call-panel {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  contain: inline-size;
}
.tool-row-title {
  flex: 1 1 0%;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-row-detail {
  min-width: 0;
  max-width: 100%;
}
.work-chevron {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-chevron.is-open,
.row-chevron.is-open {
  transform: rotate(90deg);
}
.row-chevron {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-header-end,
.tool-status {
  display: inline-flex;
}
.work-header-end {
  align-items: center;
}
.tool-status {
  align-items: center;
  justify-content: flex-end;
  gap: .25rem;
  min-width: 0;
  min-height: 0;
  color: var(--fg-muted);
  font-size: 10px;
  line-height: 1.2;
}
.work-fold {
  display: grid;
  grid-template-rows: 1fr;
  min-width: 0;
  max-width: 100%;
}
.work-fold-inner {
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  overflow: hidden;
}
.tool-status[data-state="running"] {
  color: rgb(var(--c-accent-text));
}
.tool-status[data-state="success"] {
  color: var(--fg-muted);
}
.tool-status[data-state="error"] {
  color: rgb(var(--c-danger-text));
}
.tool-status-label {
  white-space: nowrap;
}
.tool-panel-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: .375rem;
  margin: .25rem 0 .125rem .5rem;
}
.tool-panel-toolbar-button {
  display: inline-flex;
  align-items: center;
  min-height: 1.75rem;
  padding: .125rem .5rem;
  border: 1px solid var(--border);
  border-radius: var(--r-item);
  background: var(--surface);
  color: var(--fg-muted);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.tool-panel-toolbar-button:hover {
  background: var(--accent-soft);
  color: var(--accent);
}
.tool-panel-toolbar-button[aria-pressed="true"] {
  background: rgb(var(--c-danger) / .12);
  border-color: var(--danger);
  color: var(--danger);
}
.tool-panel-toolbar-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.work-fold-enter-active,
.work-fold-leave-active {
  overflow: hidden;
  transition: grid-template-rows var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  transform-origin: top left;
}
.work-fold-enter-from,
.work-fold-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}
@media (max-width: 480px), (pointer: coarse) {
  .tool-panel-toolbar-button {
    min-height: 2.75rem;
    padding: .375rem .75rem;
  }
  .tool-panel-toolbar {
    margin-left: .25rem;
  }
}
@media (max-width: 639px) {
  .tool-status-label {
    display: none;
  }
}
@media (pointer: coarse) {
  .work-header,
  .work-row {
    min-height: 2.75rem;
  }
}
@media (max-width: 640px) {
  .work-header,
  .work-row {
    min-height: 2rem;
    padding-top: .25rem;
    padding-bottom: .25rem;
  }
  .tool-status svg {
    width: 14px;
    height: 14px;
  }
  .tool-panel-toolbar {
    flex-wrap: nowrap;
    gap: .25rem;
    margin: .125rem 0 .125rem .5rem;
  }
  .tool-panel-toolbar-button {
    min-height: 1.875rem;
    height: 1.875rem;
    padding: .125rem .5rem;
    white-space: nowrap;
  }
  .work-list-fold .work-body {
    margin-top: .125rem;
    margin-bottom: .125rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .work-header,
  .work-row,
  .work-chevron,
  .row-chevron,
  .work-fold-enter-active,
  .work-fold-leave-active,
  .tool-panel-toolbar-button {
    transition: none;
  }
}
</style>
