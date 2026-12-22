<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Check, ChevronRight, ListChecks, LoaderPinwheel, Minus } from "lucide-vue-next";
import type { PlanEntryView } from "../lib/turn-parts";

const props = withDefaults(defineProps<{
  entries: PlanEntryView[];
  active?: boolean;
  variant?: "inline" | "stack";
}>(), { variant: "inline" });
const expanded = defineModel<boolean>("expanded", { default: true });
const { t, locale } = useI18n();
const listEl = ref<HTMLUListElement | null>(null);
const done = computed(() => props.entries.filter((entry) => entry.status === "completed").length);
const zh = computed(() => String(locale.value).toLowerCase().startsWith("zh"));
const progressLabel = computed(() => `${done.value}/${props.entries.length} ${zh.value ? "已完成" : "completed"}`);
const activeIndex = computed(() => {
  const running = props.entries.findIndex((entry) => entry.status === "in_progress");
  if (running >= 0) return running;
  for (let index = props.entries.length - 1; index >= 0; index -= 1) {
    if (props.entries[index]?.status === "completed") return index;
  }
  return props.entries.length - 1;
});
const iconOf = (status: PlanEntryView["status"]) => status === "completed" ? Check : status === "in_progress" ? LoaderPinwheel : Minus;
const classOf = (status: PlanEntryView["status"]) => status === "in_progress" ? "text-accent" : status === "completed" ? "text-fg-muted" : "text-fg-muted opacity-60";
function statusLabel(status: PlanEntryView["status"]): string {
  if (status === "completed") return zh.value ? "已完成" : "Completed";
  if (status === "in_progress") return zh.value ? "进行中" : "In progress";
  return zh.value ? "待处理" : "Pending";
}

async function scrollToActive(): Promise<void> {
  if (!expanded.value) return;
  await nextTick();
  const item = listEl.value?.children[activeIndex.value] as HTMLElement | undefined;
  item?.scrollIntoView?.({ block: "nearest" });
}
watch(() => props.entries, scrollToActive, { flush: "post" });
watch(expanded, scrollToActive);
watch(() => props.active, (active) => { if (active !== undefined) expanded.value = active; });
</script>

<template>
  <div v-if="entries.length" data-test="plan-panel" :data-plan-variant="variant" :class="['plan-panel rounded-sm text-[12.5px]', variant === 'stack' ? 'max-h-[min(40vh,20rem)] overflow-hidden rounded-xl border border-hairline bg-bg/65 px-2 pt-2' : 'p-2']">
    <button
      type="button"
      data-test="plan-toggle"
      :aria-expanded="expanded"
      aria-controls="plan-list"
      :aria-label="t('plan.togglePlan')"
      class="work-header mb-1 flex w-full items-center gap-1.5 rounded-md text-xs font-medium text-fg-muted transition-colors hover:text-fg"
      @click="expanded = !expanded"
    >
      <ListChecks :size="13" class="shrink-0" />
      <span class="shrink-0">{{ t("plan.title") }}</span>
      <span data-test="plan-progress" class="plan-progress ml-auto shrink-0 font-mono text-[10px] font-medium tabular-nums text-fg-muted">
        {{ progressLabel }}
      </span>
      <ChevronRight :size="12" class="work-chevron shrink-0" :class="{ 'is-open': expanded }" />
    </button>
    <ul
      v-show="expanded"
      id="plan-list"
      ref="listEl"
      :class="['thin-scroll space-y-0.5 overflow-y-auto overflow-x-hidden', variant === 'stack' ? 'max-h-[calc(min(40vh,20rem)-2.5rem)]' : 'max-h-48']"
    >
      <li
        v-for="(entry, index) in entries"
        :key="index"
        :data-test="index === activeIndex ? 'plan-active' : undefined"
        :data-state="entry.status"
        class="flex min-w-0 items-start gap-2 py-0.5"
      >
        <span
          class="plan-status-icon mt-0.5 inline-flex shrink-0 items-center justify-center"
          :title="statusLabel(entry.status)"
          :aria-label="statusLabel(entry.status)"
          :data-test="'plan-status-' + entry.status"
        >
          <component :is="iconOf(entry.status)" :size="13" :class="[classOf(entry.status), 'shrink-0', entry.status === 'in_progress' ? 'animate-spin motion-reduce:animate-none' : '']" />
        </span>
        <span :class="['plan-text min-w-0 flex-1 leading-snug', entry.status === 'in_progress' ? 'text-fg' : 'text-fg-muted']">{{ entry.content }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.plan-panel {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  contain: inline-size;
}
.plan-panel .work-header {
  min-width: 0;
  max-width: 100%;
}
.plan-panel ul,
.plan-panel li {
  min-width: 0;
  max-width: 100%;
}
.work-chevron {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-chevron.is-open {
  transform: rotate(90deg);
}
.plan-progress {
  letter-spacing: -0.01em;
}
.plan-status-icon {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.plan-status-icon svg {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.plan-text {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
  word-break: break-word;
  white-space: pre-wrap;
}
@media (pointer: coarse) {
  .work-header {
    min-height: 2.75rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .work-chevron,
  .plan-status-icon,
  .plan-status-icon svg {
    transition: none;
  }
}
</style>
