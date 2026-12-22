<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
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
const isMobile = ref(typeof window !== "undefined" && window.innerWidth <= 640);
const mobileExpanded = ref(false);
function syncViewport(): void {
  isMobile.value = typeof window !== "undefined" && window.innerWidth <= 640;
}
onMounted(() => window.addEventListener("resize", syncViewport, { passive: true }));
onBeforeUnmount(() => window.removeEventListener("resize", syncViewport));
watch(isMobile, (mobile) => { if (mobile) mobileExpanded.value = false; });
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
interface IndexedEntry {
  entry: PlanEntryView;
  index: number;
}
const indexedEntries = computed<IndexedEntry[]>(() => props.entries.map((entry, index) => ({ entry, index })));
const activePeekIndex = computed(() => props.entries.findIndex((entry) => entry.status === "in_progress"));
const mobileBefore = computed<IndexedEntry[]>(() => {
  if (!isMobile.value) return [];
  const split = activePeekIndex.value;
  return split < 0 ? indexedEntries.value : indexedEntries.value.slice(0, split);
});
const mobilePeek = computed<IndexedEntry | null>(() => {
  if (!isMobile.value) return null;
  const split = activePeekIndex.value;
  return split >= 0 ? indexedEntries.value[split] ?? null : null;
});
const mobileAfter = computed<IndexedEntry[]>(() => {
  if (!isMobile.value) return [];
  const split = activePeekIndex.value;
  return split >= 0 ? indexedEntries.value.slice(split + 1) : [];
});
const listVisible = computed(() => isMobile.value ? true : expanded.value);
const listExpanded = computed(() => isMobile.value ? mobileExpanded.value : expanded.value);
const listClass = computed(() => [
  "thin-scroll space-y-0.5 overflow-y-auto overflow-x-hidden",
  props.variant === "stack" ? "max-h-[calc(min(40vh,20rem)-2.5rem)]" : "max-h-48",
]);
const iconOf = (status: PlanEntryView["status"]) => status === "completed" ? Check : status === "in_progress" ? LoaderPinwheel : Minus;
const classOf = (status: PlanEntryView["status"]) => status === "in_progress" ? "text-accent" : status === "completed" ? "text-fg-muted" : "text-fg-muted opacity-60";
function statusLabel(status: PlanEntryView["status"]): string {
  if (status === "completed") return zh.value ? "已完成" : "Completed";
  if (status === "in_progress") return zh.value ? "进行中" : "In progress";
  return zh.value ? "待处理" : "Pending";
}

function togglePlan(): void {
  if (isMobile.value) mobileExpanded.value = !mobileExpanded.value;
  else expanded.value = !expanded.value;
}
async function scrollToActive(): Promise<void> {
  if (isMobile.value ? !mobileExpanded.value : !expanded.value) return;
  await nextTick();
  const item = listEl.value?.children[activeIndex.value] as HTMLElement | undefined;
  item?.scrollIntoView?.({ block: "nearest" });
}
watch(() => props.entries, scrollToActive, { flush: "post" });
watch([expanded, mobileExpanded, isMobile], scrollToActive);
watch(() => props.active, (active) => { if (active !== undefined) expanded.value = active; });
</script>

<template>
  <div v-if="entries.length" data-test="plan-panel" :data-plan-variant="variant" :class="['plan-panel rounded-sm text-[12.5px]', variant === 'stack' ? 'max-h-[min(40vh,20rem)] overflow-hidden rounded-xl border border-hairline bg-bg/65 px-2 pt-2' : 'p-2']">
    <button
      type="button"
      data-test="plan-toggle"
      :aria-expanded="listExpanded"
      aria-controls="plan-list"
      :aria-label="t('plan.togglePlan')"
      class="work-header mb-1 flex w-full items-center gap-1.5 rounded-md text-xs font-medium text-fg-muted transition-colors hover:text-fg"
      @click="togglePlan"
    >
      <ListChecks :size="13" class="shrink-0" />
      <span class="shrink-0">{{ t("plan.title") }}</span>
      <span data-test="plan-progress" class="plan-progress ml-auto shrink-0 font-mono text-[10px] font-medium tabular-nums text-fg-muted">
        {{ progressLabel }}
      </span>
      <ChevronRight :size="12" class="work-chevron shrink-0" :class="{ 'is-open': listExpanded }" />
    </button>
    <Transition name="work-fold">
      <div
        v-show="listVisible"
        id="plan-list"
        class="work-fold plan-list-fold"
        :inert="listVisible ? undefined : true"
        :aria-hidden="listVisible ? undefined : 'true'"
      >
        <div class="work-fold-inner">
          <template v-if="isMobile">
            <div
              class="work-fold plan-mobile-fold"
              :class="{ 'is-open': mobileExpanded }"
              :inert="mobileExpanded ? undefined : true"
              :aria-hidden="mobileExpanded ? undefined : 'true'"
            >
              <div class="work-fold-inner">
                <ul :class="listClass">
                  <li
                    v-for="item in mobileBefore"
                    :key="item.index"
                    :data-test="item.index === activeIndex ? 'plan-active' : undefined"
                    :data-state="item.entry.status"
                    class="flex min-w-0 items-start gap-2 py-0.5"
                  >
                    <span
                      class="plan-status-icon mt-0.5 inline-flex shrink-0 items-center justify-center"
                      :title="statusLabel(item.entry.status)"
                      :aria-label="statusLabel(item.entry.status)"
                      :data-test="'plan-status-' + item.entry.status"
                    >
                      <component :is="iconOf(item.entry.status)" :size="13" :class="[classOf(item.entry.status), 'shrink-0', item.entry.status === 'in_progress' ? 'animate-spin motion-reduce:animate-none' : '']" />
                    </span>
                    <span :class="['plan-text min-w-0 flex-1 leading-snug', item.entry.status === 'in_progress' ? 'text-fg' : 'text-fg-muted']">{{ item.entry.content }}</span>
                  </li>
                </ul>
              </div>
            </div>
            <ul v-if="mobilePeek" data-test="plan-peek" :class="listClass">
              <li
                :data-test="mobilePeek.index === activeIndex ? 'plan-active' : undefined"
                :data-state="mobilePeek.entry.status"
                class="flex min-w-0 items-start gap-2 py-0.5"
              >
                <span
                  class="plan-status-icon mt-0.5 inline-flex shrink-0 items-center justify-center"
                  :title="statusLabel(mobilePeek.entry.status)"
                  :aria-label="statusLabel(mobilePeek.entry.status)"
                  :data-test="'plan-status-' + mobilePeek.entry.status"
                >
                  <component :is="iconOf(mobilePeek.entry.status)" :size="13" :class="[classOf(mobilePeek.entry.status), 'shrink-0', mobilePeek.entry.status === 'in_progress' ? 'animate-spin motion-reduce:animate-none' : '']" />
                </span>
                <span :class="['plan-text min-w-0 flex-1 leading-snug', mobilePeek.entry.status === 'in_progress' ? 'text-fg' : 'text-fg-muted']">{{ mobilePeek.entry.content }}</span>
              </li>
            </ul>
            <div
              class="work-fold plan-mobile-fold"
              :class="{ 'is-open': mobileExpanded }"
              :inert="mobileExpanded ? undefined : true"
              :aria-hidden="mobileExpanded ? undefined : 'true'"
            >
              <div class="work-fold-inner">
                <ul :class="listClass">
                  <li
                    v-for="item in mobileAfter"
                    :key="item.index"
                    :data-test="item.index === activeIndex ? 'plan-active' : undefined"
                    :data-state="item.entry.status"
                    class="flex min-w-0 items-start gap-2 py-0.5"
                  >
                    <span
                      class="plan-status-icon mt-0.5 inline-flex shrink-0 items-center justify-center"
                      :title="statusLabel(item.entry.status)"
                      :aria-label="statusLabel(item.entry.status)"
                      :data-test="'plan-status-' + item.entry.status"
                    >
                      <component :is="iconOf(item.entry.status)" :size="13" :class="[classOf(item.entry.status), 'shrink-0', item.entry.status === 'in_progress' ? 'animate-spin motion-reduce:animate-none' : '']" />
                    </span>
                    <span :class="['plan-text min-w-0 flex-1 leading-snug', item.entry.status === 'in_progress' ? 'text-fg' : 'text-fg-muted']">{{ item.entry.content }}</span>
                  </li>
                </ul>
              </div>
            </div>
          </template>
          <ul v-else ref="listEl" :class="listClass">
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
      </div>
    </Transition>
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
.plan-mobile-fold {
  grid-template-rows: 0fr;
  opacity: 0;
  transition: grid-template-rows var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.plan-mobile-fold.is-open {
  grid-template-rows: 1fr;
  opacity: 1;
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
@media (max-width: 640px) {
  .plan-panel {
    padding-top: 0.125rem;
    padding-bottom: 0.125rem;
  }
  .plan-panel .work-header {
    min-height: 2rem;
    margin-bottom: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .work-header,
  .work-chevron,
  .work-fold-enter-active,
  .work-fold-leave-active,
  .plan-mobile-fold,
  .plan-status-icon,
  .plan-status-icon svg {
    transition: none;
  }
}
</style>
