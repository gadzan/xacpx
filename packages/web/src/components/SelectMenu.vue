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
import { Check, ChevronDown, Search } from "lucide-vue-next";
import { measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";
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
const search = ref<HTMLInputElement | null>(null);

const rows = computed(() => props.groups.flatMap((group) => group.options));
const filteredGroups = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return props.groups;
  return props.groups.map((group) => ({
    ...group,
    options: group.options.filter((option) =>
      option.label.toLowerCase().includes(needle)
      || option.value.toLowerCase().includes(needle)
      || option.sub?.toLowerCase().includes(needle)),
  })).filter((group) => group.options.length > 0);
});
const navigable = computed(() => filteredGroups.value.flatMap((group) => group.options).filter((option) => !option.disabled));
const showSearch = computed(() => props.searchable === true || rows.value.length > 7);
const selectedLabel = computed(() => rows.value.find((option) => option.value === props.modelValue)?.label ?? "");

function place(): void {
  const fit = measureDropdownPlacement(dd.trigger, props.placement);
  upward.value = fit.upward;
  maxHeight.value = fit.maxHeight;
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
    query.value = "";
    return;
  }
  query.value = "";
  await nextTick(place);
  if (showSearch.value) search.value?.focus();
  else dd.trigger?.focus();
  const selected = navigable.value.findIndex((option) => option.value === props.modelValue);
  dd.highlight = selected;
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", place);
});

watch(navigable, (options) => dd.setNav(options.length, selectIndex), { immediate: true });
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
      :disabled="disabled"
      class="flex w-full items-center justify-between gap-2 rounded-input border border-hairline bg-bg/60 px-3 text-left text-sm text-fg transition-colors hover:border-hairline-strong hover:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.04]"
      :class="compact ? 'h-7 min-w-0 max-w-full rounded-sm px-1.5 font-mono text-xs' : 'h-9'"
      @click="dd.toggle()"
    >
      <span class="min-w-0 truncate" :class="selectedLabel ? '' : 'text-fg-muted'">{{ selectedLabel || placeholder || t('selectPlaceholder') }}</span>
      <ChevronDown :size="compact ? 12 : 16" class="shrink-0 text-fg-muted transition-transform duration-150 motion-reduce:transition-none" :class="dd.open ? 'rotate-180' : ''" />
    </button>

    <div
      v-if="dd.open"
      data-dd-panel
      role="listbox"
      :aria-label="ariaLabel"
      class="thin-scroll absolute z-40 max-h-80 min-w-full overflow-y-auto overscroll-contain rounded-menu border border-hairline bg-glass-strong p-1 shadow-glass-float backdrop-blur-glass backdrop-saturate-glass"
      :class="upward ? 'bottom-full mb-1' : 'top-full mt-1'"
      :style="{ maxHeight: `${maxHeight ?? 320}px` }"
    >
      <div v-if="showSearch" class="sticky top-0 z-10 -mx-1 -mt-1 mb-1 flex h-8 items-center gap-2 rounded-item border border-hairline bg-fill-track px-2 transition-colors focus-within:border-hairline-strong">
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
          class="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
        />
      </div>
      <template v-for="(group, groupIndex) in filteredGroups" :key="group.label ?? groupIndex">
        <p v-if="group.label" class="px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">{{ group.label }}</p>
        <button
          v-for="option in group.options"
          :key="option.value"
          type="button"
          role="option"
          :data-test="option.testId"
          :data-value="option.value"
          :aria-selected="option.value === modelValue"
          :disabled="option.disabled"
          class="flex min-h-[34px] w-full items-center gap-2 rounded-item px-2 py-1 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          :class="option.value === modelValue ? 'bg-fill-strong font-medium text-fg' : 'text-fg hover:bg-fill-hover'"
          @mousedown.prevent="choose(option.value)"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate">{{ option.label }}</span>
            <span v-if="option.sub" class="block truncate font-mono text-xs text-fg-muted" :title="option.sub">{{ option.sub }}</span>
          </span>
          <span v-if="option.hint" class="shrink-0 text-xs text-fg-muted">{{ option.hint }}</span>
          <Check v-if="option.value === modelValue" :size="15" class="shrink-0 text-accent-text" />
        </button>
      </template>
      <p v-if="!filteredGroups.length" class="px-2 py-3 text-sm text-fg-muted">{{ t('noMatches') }}</p>
    </div>
  </div>
</template>
