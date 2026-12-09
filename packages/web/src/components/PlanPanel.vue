<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { CheckCircle2, ChevronRight, Circle, ListChecks, Loader2 } from "lucide-vue-next";
import type { PlanEntryView } from "../lib/turn-parts";

const props = withDefaults(defineProps<{
  entries: PlanEntryView[];
  active?: boolean;
  variant?: "inline" | "stack";
}>(), { variant: "inline" });
const expanded = defineModel<boolean>("expanded", { default: true });
const { t } = useI18n();
const listEl = ref<HTMLUListElement | null>(null);
const done = computed(() => props.entries.filter((entry) => entry.status === "completed").length);
const activeIndex = computed(() => {
  const running = props.entries.findIndex((entry) => entry.status === "in_progress");
  if (running >= 0) return running;
  for (let index = props.entries.length - 1; index >= 0; index -= 1) {
    if (props.entries[index]?.status === "completed") return index;
  }
  return props.entries.length - 1;
});
const iconOf = (status: PlanEntryView["status"]) => status === "completed" ? CheckCircle2 : status === "in_progress" ? Loader2 : Circle;
const classOf = (status: PlanEntryView["status"]) => status === "completed" ? "text-run" : status === "in_progress" ? "text-accent" : "text-fg-muted";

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
  <div v-if="entries.length" data-test="plan-panel" :class="['rounded-sm text-sm', variant === 'stack' ? 'max-h-[min(40vh,20rem)] overflow-hidden rounded-2xl border border-hairline bg-bg/75 px-2 pt-2 backdrop-blur-md dark:bg-white/[0.04]' : 'p-2']">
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
      {{ t("plan.title") }}
      <span class="ml-auto font-mono tabular-nums">{{ done }}/{{ entries.length }}</span>
      <ChevronRight :size="12" class="work-chevron shrink-0" :class="{ 'is-open': expanded }" />
    </button>
    <ul
      v-show="expanded"
      id="plan-list"
      ref="listEl"
      :class="['thin-scroll space-y-0.5 overflow-y-auto border-l-2 border-hairline pl-3', variant === 'stack' ? 'max-h-[calc(min(40vh,20rem)-2.5rem)]' : 'max-h-48']"
    >
      <li
        v-for="(entry, index) in entries"
        :key="index"
        :data-test="index === activeIndex ? 'plan-active' : undefined"
        class="flex items-start gap-1.5"
      >
        <component :is="iconOf(entry.status)" :size="13" :class="[classOf(entry.status), 'mt-0.5 shrink-0', entry.status === 'in_progress' ? 'animate-spin motion-reduce:animate-none' : '']" />
        <span :class="['min-w-0', entry.status === 'completed' ? 'text-fg-muted line-through' : 'text-fg']">{{ entry.content }}</span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.work-chevron {
  transition: transform 200ms cubic-bezier(.32, .72, 0, 1);
}
.work-chevron.is-open {
  transform: rotate(90deg);
}
@media (pointer: coarse) {
  .work-header {
    min-height: 2.5rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .work-chevron {
    transition: none;
  }
}
</style>
