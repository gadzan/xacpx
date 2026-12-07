<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Circle, FileText, Globe, Loader2, Move, Pencil, Search, Terminal, Trash2, Wrench } from "lucide-vue-next";
import type { ToolStepView } from "../lib/turn-parts";
import ToolStepDetail from "./ToolStepDetail.vue";

const props = defineProps<{ steps: ToolStepView[] }>();
const { t } = useI18n();
const open = ref(false);
const expanded = ref<Set<string>>(new Set());
const icons: Record<string, typeof Wrench> = {
  read: FileText,
  search: Search,
  execute: Terminal,
  edit: Pencil,
  delete: Trash2,
  move: Move,
  fetch: Globe,
  think: Circle,
  other: Wrench,
};
const failed = computed(() => props.steps.filter((step) => step.status === "error").length);
const running = computed(() => props.steps.some((step) => step.status === "running"));
const finished = computed(() => props.steps.length - failed.value - props.steps.filter((step) => step.status === "running").length);

function duration(step: ToolStepView): string {
  if (typeof step.durationMs !== "number") return "";
  if (step.durationMs < 1000) return `${Math.round(step.durationMs)}ms`;
  return `${(step.durationMs / 1000).toFixed(1)}s`;
}
function toggleRow(id: string): void {
  if (expanded.value.has(id)) expanded.value.delete(id);
  else expanded.value.add(id);
  expanded.value = new Set(expanded.value);
}
</script>

<template>
  <div v-if="steps.length" data-test="tool-call-panel" class="text-xs">
    <button
      type="button"
      data-test="tool-call-toggle"
      class="group flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 -mx-1.5 text-left text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg"
      :aria-expanded="open"
      @click="open = !open"
    >
      <Wrench :size="13" class="shrink-0" />
      <span class="font-medium">{{ t("tools.toolSteps") }}</span>
      <span data-test="tool-count" class="font-mono tabular-nums">{{ steps.length }}</span>
      <span v-if="failed" data-test="tool-failed-count" class="text-danger-text">{{ failed }} {{ t("tools.failed").toLowerCase() }}</span>
      <span v-else-if="running" data-test="tool-running" class="inline-flex items-center gap-1 text-accent"><Loader2 :size="11" class="animate-spin motion-reduce:animate-none" />{{ t("tools.running") }}</span>
      <span v-else-if="finished" data-test="tool-finished" class="inline-flex items-center gap-1 text-run"><Check :size="11" />{{ t("tools.finished") }}</span>
      <ChevronDown v-if="open" :size="12" class="ml-auto shrink-0" />
      <ChevronRight v-else :size="12" class="ml-auto shrink-0" />
    </button>
    <ul v-if="open" class="my-1.5 ml-2.5 space-y-1 border-l-2 border-hairline pl-3">
      <li v-for="step in steps" :key="step.toolCallId">
        <button type="button" data-test="tool-row" class="flex w-full items-center gap-1.5 py-0.5 text-left text-xs text-fg-muted transition-colors hover:text-fg" @click="toggleRow(step.toolCallId)">
          <component :is="icons[step.kind] ?? Wrench" :size="12" class="shrink-0" />
          <span class="min-w-0 flex-1 break-all font-mono text-xs" :title="step.title">{{ step.title }}</span>
          <span v-if="duration(step)" class="shrink-0 font-mono text-xs text-fg-muted">{{ duration(step) }}</span>
          <Check v-if="step.status === 'success'" data-test="step-status-success" :size="11" class="text-run" />
          <Loader2 v-else-if="step.status === 'running'" data-test="step-status-running" :size="11" class="animate-spin text-accent motion-reduce:animate-none" />
          <AlertTriangle v-else data-test="step-status-error" :size="11" class="text-danger" />
        </button>
        <div v-if="expanded.has(step.toolCallId)" class="py-1 pl-3">
          <ToolStepDetail :step="step" />
        </div>
      </li>
    </ul>
  </div>
</template>
