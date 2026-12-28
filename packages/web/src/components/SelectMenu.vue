<script lang="ts">
export interface SelectOption {
  value: string;
  label: string;
  sub?: string;
  disabled?: boolean;
  hint?: string;
  testId?: string;
}
export interface SelectGroup {
  label?: string;
  options: SelectOption[];
}
</script>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { Check, ChevronDown, Search, SearchX } from "lucide-vue-next";
import { computeDropdownHorizontalPlacement, measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";
import type { DropdownHorizontalPlacement } from "../lib/use-dropdown";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";

const props = withDefaults(defineProps<{
  modelValue: string;
  groups: SelectGroup[];
  placeholder?: string;
  dataTest?: string;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  compact?: boolean;
  placement?: "bottom" | "bottom-end" | "top" | "top-end";
  searchable?: boolean;
  locale?: ThreadLocale | string;
}>(), { placement: "bottom", compact: false });

const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));

const emit = defineEmits<{ "update:modelValue": [value: string] }>();
const dd = useDropdown();
const query = ref("");
const upward = ref(false);
const maxHeight = ref<number | null>(null);
const horizontal = ref<DropdownHorizontalPlacement | null>(null);
const composing = ref(false);
const optionElements = ref<Record<string, HTMLElement | null>>({});
const search = ref<HTMLInputElement | null>(null);
const panel = ref<HTMLElement | null>(null);

const rows = computed(() => props.groups.flatMap((group) => group.options));
const needle = computed(() => query.value.trim().toLowerCase());
const filteredGroups = computed(() => {
  const needleValue = needle.value;
  if (!needleValue) return props.groups;
  return props.groups.map((group) => ({
    ...group,
    options: group.options.filter((option) =>
      option.label.toLowerCase().includes(needleValue)
      || option.value.toLowerCase().includes(needleValue)
      || option.sub?.toLowerCase().includes(needleValue)),
  })).filter((group) => group.options.length > 0);
});
const navigable = computed(() => filteredGroups.value.flatMap((group) => group.options).filter((option) => !option.disabled));
const navigableIndexByValue = computed(() => new Map(navigable.value.map((option, index) => [option.value, index])));
const showSearch = computed(() => props.searchable === true || rows.value.length > 7);
const selectedLabel = computed(() => rows.value.find((option) => option.value === props.modelValue)?.label ?? "");

function isHighlighted(option: SelectOption): boolean {
  if (option.disabled || dd.highlight < 0) return false;
  return navigableIndexByValue.value.get(option.value) === dd.highlight;
}

const SELECT_MIN_WIDTH = 240;
const SELECT_MAX_WIDTH = 384;

function horizontalInput(rect: DOMRect, fit: ReturnType<typeof measureDropdownPlacement>, desiredWidth?: number) {
  return {
    triggerLeft: rect.left,
    triggerWidth: rect.width,
    clipLeft: fit.clipLeft,
    clipRight: fit.clipRight,
    // A trigger wider than the component minimum keeps its own width: the
    // panel's floor is the wider of the two, so short options never shrink
    // below the trigger they hang from.
    minWidth: Math.max(SELECT_MIN_WIDTH, rect.width),
    maxWidth: SELECT_MAX_WIDTH,
    // `bottom-end`/`top-end` hand their right anchoring to the shared
    // placement computation, which still pins to the left clip edge when an
    // end-aligned panel would spill past it.
    preferredAlign: props.placement.endsWith("-end") ? ("end" as const) : undefined,
    ...(desiredWidth ? { desiredWidth } : {}),
  };
}

/**
 * Second placement pass: the panel sizes itself (`w-max` between the floor
 * and cap above) to the longest row's natural width, so once it is in the
 * DOM its rendered width IS the desired width. Recompute against that real
 * width so the offset keeps both edges inside the clip band even when a
 * long label/sub widened the panel past the floor (no width jump: this pass
 * only moves `left`).
 */
function measureAndCorrect(): void {
  if (!dd.open) return;
  const el = panel.value;
  const rect = dd.trigger?.getBoundingClientRect();
  if (!el || !rect || rect.width === 0) return;
  const fit = measureDropdownPlacement(dd.trigger, props.placement);
  horizontal.value = computeDropdownHorizontalPlacement(
    horizontalInput(rect, fit, el.getBoundingClientRect().width),
  );
}

function place(): void {
  const fit = measureDropdownPlacement(dd.trigger, props.placement);
  upward.value = fit.upward;
  maxHeight.value = fit.maxHeight;
  const rect = dd.trigger?.getBoundingClientRect();
  // jsdom reports zero geometry: keep the neutral CSS-only sizing there.
  if (!rect || rect.width === 0) {
    horizontal.value = null;
    return;
  }
  // Keep the previous pass's width as the provisional desired width so a
  // re-place (scroll/resize/filter) does not snap a widened panel back to
  // the floor before the measure pass corrects it.
  horizontal.value = computeDropdownHorizontalPlacement(
    horizontalInput(rect, fit, horizontal.value?.width),
  );
  void nextTick(measureAndCorrect);
}

function startComposition(): void {
  composing.value = true;
  dd.setNav(0, selectIndex);
}

function endComposition(): void {
  composing.value = false;
  dd.setNav(navigable.value.length, selectIndex);
}

function setOptionRef(value: string, el: unknown): void {
  optionElements.value[value] = el instanceof HTMLElement ? el : null;
}

function optionTitle(option: SelectOption): string {
  return option.sub ? `${option.label} — ${option.sub}` : option.label;
}

function choose(value: string): void {
  emit("update:modelValue", value);
  dd.closeMenu({ focusTrigger: true });
}

function selectIndex(index: number): void {
  const option = navigable.value[index];
  if (option) choose(option.value);
}

function onScroll(event: Event): void {
  if (event.target instanceof Element && event.target.closest("[data-dd-panel]")) return;
  place();
}

watch(() => dd.open, async (open) => {
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", place);
  if (!open) {
    composing.value = false;
    query.value = "";
    dd.setNav(navigable.value.length, selectIndex);
    return;
  }
  composing.value = false;
  query.value = "";
  await nextTick(place);
  if (showSearch.value) search.value?.focus();
  else dd.trigger?.focus();
  const selected = navigable.value.findIndex((option) => option.value === props.modelValue);
  dd.highlight = selected;
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", place);
});

watch(navigable, (options) => {
  if (dd.open) place();
  dd.setNav(composing.value ? 0 : options.length, selectIndex);
}, { immediate: true });

watch(needle, () => { dd.highlight = -1; });

watch(() => dd.highlight, (index) => {
  const option = navigable.value[index];
  if (!option) return;
  optionElements.value[option.value]?.scrollIntoView?.({ block: "nearest" });
}, { flush: "post" });
onBeforeUnmount(() => {
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", place);
});
</script>

<template>
  <div class="relative min-w-0">
    <button
      :id="id"
      :ref="(el) => (dd.trigger = el as HTMLElement | null)"
      type="button"
      :data-test="dataTest"
      :data-selected="modelValue"
      :aria-label="ariaLabel"
      :aria-haspopup="true"
      :aria-expanded="dd.open"
      :title="selectedLabel || placeholder || t('selectPlaceholder')"
      :disabled="disabled"
      class="flex w-full items-center justify-between gap-2 rounded-input border border-hairline bg-bg/60 px-3 text-left text-sm text-fg transition-colors hover:border-hairline-strong hover:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[rgb(var(--c-focus))]/40 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.04]"
      :class="compact ? 'h-7 min-w-0 max-w-full rounded-sm px-1.5 font-mono text-xs' : 'h-9 max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11'"
      @click="dd.toggle()"
    >
      <span class="min-w-0 truncate" :class="selectedLabel ? '' : 'text-fg-muted'">{{ selectedLabel || placeholder || t('selectPlaceholder') }}</span>
      <ChevronDown :size="compact ? 12 : 16" class="select-chevron shrink-0 text-fg-muted" :class="dd.open ? 'rotate-180' : ''" />
    </button>

    <div
      v-if="dd.open"
      ref="panel"
      data-dd-panel
      role="listbox"
      :aria-label="ariaLabel"
      class="select-panel absolute z-40 flex max-h-80 min-w-60 w-max flex-col overflow-hidden rounded-menu border border-hairline bg-glass-strong p-0 shadow-glass-float backdrop-blur-glass backdrop-saturate-glass"
      :data-origin="upward ? 'bottom' : 'top'"
      :class="[upward ? 'bottom-full mb-1' : 'top-full mt-1']"
      :style="{
        maxHeight: `${maxHeight ?? 320}px`,
        ...(horizontal ? { maxWidth: `${horizontal.maxWidth}px`, minWidth: `${horizontal.minWidth}px`, left: `${horizontal.offsetX}px` } : {}),
      }"
    >
      <div
        v-if="showSearch"
        data-test="select-menu-filter"
        class="shrink-0 border-b border-hairline bg-raised p-1.5 max-lg:p-1"
      >
        <label class="flex h-8 items-center gap-2 rounded-input border border-hairline bg-bg px-2.5 transition-colors focus-within:border-hairline-strong max-lg:h-11 dark:bg-white/[0.04]">
          <Search :size="14" class="shrink-0 text-fg-muted" />
          <input
            ref="search"
            v-model="query"
            type="search"
            data-test="select-menu-search"
            data-ring="container"
            :aria-label="ariaLabel"
            :placeholder="ariaLabel"
            autocomplete="off"
            class="h-full min-w-0 flex-1 bg-transparent p-0 text-sm text-fg outline-none placeholder:text-fg-muted"
            @compositionstart="startComposition"
            @compositionend="endComposition"
          />
        </label>
      </div>
      <div
        data-test="select-menu-list"
        class="thin-scroll min-h-0 overflow-y-auto overscroll-contain p-1"
      >
        <template v-for="(group, groupIndex) in filteredGroups" :key="group.label ?? groupIndex">
          <p v-if="group.label" class="flex items-center justify-between gap-2 px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">
            <span>{{ group.label }}</span>
            <span class="font-mono text-[10px] font-normal text-fg-subtle">{{ group.options.length }}</span>
          </p>
          <button
            v-for="option in group.options"
            :key="option.value"
            :ref="(el) => setOptionRef(option.value, el)"
            type="button"
            role="option"
            :data-test="option.testId"
            :data-value="option.value"
            :title="optionTitle(option)"
            :aria-selected="option.value === modelValue"
            :data-highlighted="isHighlighted(option) ? 'true' : undefined"
            :disabled="option.disabled"
            class="select-option flex min-h-[34px] w-full items-center gap-2 rounded-item px-2 py-1 text-left text-sm disabled:cursor-not-allowed max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
            :class="[
              option.value === modelValue ? 'bg-fill-strong' : '',
              option.disabled
                ? 'text-fg-muted'
                : option.value === modelValue
                  ? 'font-medium text-fg'
                  : 'text-fg hover:bg-fill-hover',
              isHighlighted(option) ? 'bg-fill-hover ring-1 ring-inset ring-hairline-strong' : '',
            ]"
            @mousedown.prevent="choose(option.value)"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate" :title="option.label">{{ option.label }}</span>
              <span v-if="option.sub" class="block truncate font-mono text-xs text-fg-muted" :title="option.sub">{{ option.sub }}</span>
            </span>
            <span v-if="option.hint" class="shrink-0 text-xs text-fg-muted" :title="option.hint">{{ option.hint }}</span>
            <span class="grid h-[15px] w-[15px] shrink-0 place-items-center">
              <Check v-if="option.value === modelValue" :size="15" class="text-fg" />
            </span>
          </button>
        </template>
        <div
          v-if="!filteredGroups.length"
          data-test="select-menu-empty"
          role="status"
          class="mx-1 my-1 flex flex-col items-center gap-1.5 rounded-item border border-dashed border-hairline px-3 py-5 text-center normal-case tracking-normal"
        >
          <SearchX :size="18" class="text-fg-subtle" />
          <p class="m-0 text-sm font-medium text-fg">{{ t('noMatches') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* One motion language for the whole menu: the panel pops from its trigger, the
   chevron turns with it, and a row answers a press in a micro-step. */
.select-panel {
  animation: select-panel-pop var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  transform-origin: top center;
}
.select-panel[data-origin="bottom"] {
  transform-origin: bottom center;
}
.select-chevron {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.select-option {
  transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.select-option:active:not(:disabled) {
  transform: scale(0.98);
}
@keyframes select-panel-pop {
  from { transform: scale(0.96) translateY(-4px); opacity: 0; }
  to { transform: scale(1) translateY(0); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .select-panel { animation: none; }
  .select-chevron, .select-option { transition: none; }
  .select-option:active:not(:disabled) { transform: none; }
}
</style>
