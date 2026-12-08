<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ChevronDown, RefreshCw, Search } from "lucide-vue-next";
import type { ThreadRuntimeModels } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import { measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";

const props = withDefaults(defineProps<{
  modelValue: string;
  models: ThreadRuntimeModels;
  candidates?: string[];
  loading?: boolean;
  refreshing?: boolean;
  disabled?: boolean;
  dataTest?: string;
  locale?: ThreadLocale | string;
}>(), {
  loading: false,
  refreshing: false,
  disabled: false,
  dataTest: "model-picker",
  candidates: () => [],
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
  refresh: [];
}>();
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const dd = useDropdown();
const draft = ref(props.modelValue);
const query = ref("");
const upward = ref(false);
const maxHeight = ref<number | null>(null);
const toggleButton = ref<HTMLElement | null>(null);
let focusIsReturn = false;
let spaceToggleWasOpen = false;

watch(() => props.modelValue, (value) => { draft.value = value; });

const needle = computed(() => query.value.trim().toLowerCase());
const matches = (label: string, value: string) => !needle.value
  || label.toLowerCase().includes(needle.value)
  || value.toLowerCase().includes(needle.value);
const detected = computed(() => props.models.filter((model) => matches(model.name ?? model.modelId, model.modelId)));
const suggestions = computed(() => {
  const known = new Set(props.models.map((model) => model.modelId));
  return props.candidates.filter((candidate) => !known.has(candidate) && matches(candidate, candidate));
});
const showDefault = computed(() => matches(t("defaultOption"), ""));
const navigable = computed(() => [
  ...(showDefault.value ? [""] : []),
  ...detected.value.map((model) => model.modelId),
  ...suggestions.value,
]);
const detectedBase = computed(() => (showDefault.value ? 1 : 0));
const suggestionBase = computed(() => detectedBase.value + detected.value.length);
const busy = computed(() => props.loading || props.refreshing);

function place(): void {
  const fit = measureDropdownPlacement(dd.trigger);
  upward.value = fit.upward;
  maxHeight.value = fit.maxHeight;
}

function open(resetQuery = true): void {
  if (focusIsReturn) {
    focusIsReturn = false;
    return;
  }
  if (props.disabled || dd.open) return;
  if (resetQuery) query.value = "";
  dd.openMenu();
  void nextTick(place);
}

function closeWithFocus(): void {
  focusIsReturn = true;
  dd.closeMenu({ focusTrigger: true });
  queueMicrotask(() => { focusIsReturn = false; });
}

function guardEscapeFocus(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !dd.open) return;
  focusIsReturn = true;
  queueMicrotask(() => { focusIsReturn = false; });
}

function guardSpaceToggle(event: KeyboardEvent): void {
  if (event.key !== " " || !toggleButton.value?.contains(event.target as Node)) return;
  spaceToggleWasOpen = dd.open;
}

function toggleFromButton(): void {
  const wasOpen = spaceToggleWasOpen;
  spaceToggleWasOpen = false;
  // use-dropdown already consumed Space to select a highlighted row; the
  // toggle must not immediately reopen the list after that selection.
  if (wasOpen) {
    if (dd.open) closeWithFocus();
    return;
  }
  open();
}

function togglePanel(): void {
  if (dd.open) {
    dd.closeMenu();
    return;
  }
  open();
}

function input(event: Event): void {
  draft.value = (event.target as HTMLInputElement).value;
  query.value = draft.value;
  emit("update:modelValue", draft.value);
  if (!dd.open) open(false);
}

function choose(value: string): void {
  draft.value = value;
  query.value = "";
  emit("update:modelValue", value);
  closeWithFocus();
}

function selectIndex(index: number): void {
  const value = navigable.value[index];
  if (value !== undefined) choose(value);
}

function selectHighlighted(event: KeyboardEvent): void {
  if (!dd.open || dd.highlight < 0) return;
  event.preventDefault();
  selectIndex(dd.highlight);
}

watch(navigable, (values) => {
  dd.setNav(values.length, selectIndex);
  if (dd.highlight >= values.length) dd.highlight = values.length ? values.length - 1 : -1;
}, { immediate: true });

function onScroll(event: Event): void {
  if (event.target instanceof Element && event.target.closest("[data-dd-panel]")) return;
  place();
}

watch(() => dd.open, (open) => {
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", place);
  if (!open) return;
  void nextTick(place);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", place);
});
onMounted(() => {
  window.addEventListener("keydown", guardEscapeFocus, true);
  window.addEventListener("keydown", guardSpaceToggle, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", guardEscapeFocus, true);
  window.removeEventListener("keydown", guardSpaceToggle, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", place);
});
</script>

<template>
  <div class="relative min-w-0" data-test="model-picker-root">
    <div class="relative">
      <Search v-if="dd.open" :size="14" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
      <input
        :ref="(el) => (dd.trigger = el as HTMLElement | null)"
        :data-test="dataTest"
        :value="draft"
        :disabled="disabled"
        autocomplete="off"
        aria-autocomplete="list"
        :aria-expanded="dd.open"
        :aria-label="t('model')"
        :placeholder="loading ? t('probingModels') : t('defaultOption')"
        class="h-9 w-full rounded-input border border-hairline bg-bg/60 pr-16 text-sm text-fg outline-none transition-colors placeholder:text-fg-muted hover:border-hairline-strong focus:border-hairline-strong disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.04]"
        :class="dd.open ? 'pl-8' : 'pl-3'"
        @focus="open()"
        @click="open()"
        @input="input"
        @keydown.space="selectHighlighted"
      />
      <button
        type="button"
        data-test="model-picker-refresh"
        class="absolute right-1 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50"
        :aria-label="t('refreshModels')"
        :title="t('refreshModels')"
        :aria-busy="busy"
        :disabled="busy || disabled"
        @mousedown.prevent
        @click="emit('refresh')"
      >
        <RefreshCw :size="14" :class="{ 'animate-spin motion-reduce:animate-none': busy }" />
      </button>
      <button
        type="button"
        :ref="(el) => (toggleButton = el as HTMLElement | null)"
        data-test="model-picker-toggle"
        class="absolute right-8 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50"
        :aria-label="t('model')"
        :disabled="disabled"
        @mousedown.prevent
        @keydown.space.prevent="toggleFromButton"
        @click="togglePanel"
      >
        <ChevronDown :size="15" class="transition-transform duration-150 motion-reduce:transition-none" :class="dd.open ? 'rotate-180' : ''" />
      </button>
    </div>

    <div
      v-if="dd.open"
      data-dd-panel
      role="listbox"
      :aria-label="t('model')"
      class="thin-scroll absolute z-40 max-h-80 min-w-full overflow-y-auto overscroll-contain rounded-menu border border-hairline bg-glass-strong p-1 shadow-glass-float backdrop-blur-glass backdrop-saturate-glass"
      :class="upward ? 'bottom-full mb-1' : 'top-full mt-1'"
      :style="{ maxHeight: `${maxHeight ?? 320}px` }"
    >
      <div class="sticky top-0 z-10 -mx-1 -mt-1 mb-1 flex h-8 items-center gap-2 rounded-item border border-hairline bg-fill-track px-2 transition-colors focus-within:border-hairline-strong">
        <Search :size="14" class="shrink-0 text-fg-muted" />
        <input
          v-model="query"
          type="search"
          data-test="model-picker-search"
          data-ring="container"
          autocomplete="off"
          :placeholder="t('filterOptions')"
          :aria-label="t('filterOptions')"
          class="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-muted"
          @keydown.enter.prevent
        />
      </div>
      <p v-if="loading" class="px-2 py-3 text-sm text-fg-muted">{{ t("probingModels") }}</p>
      <button
        v-if="showDefault"
        type="button"
        role="option"
        data-test="model-picker-default"
        :aria-selected="modelValue === ''"
        class="flex min-h-[34px] w-full items-center gap-2 rounded-item px-2 py-1 text-left text-sm transition-colors hover:bg-fill-hover"
        :class="[modelValue === '' ? 'bg-fill-strong font-medium text-fg' : 'text-fg', dd.highlight === 0 ? 'bg-fill-hover' : '']"
        @mousedown.prevent
        @click="choose('')"
      >
        <span class="min-w-0 flex-1 truncate">{{ t("defaultOption") }}</span>
        <Check v-if="modelValue === ''" :size="15" class="shrink-0 text-accent-text" />
      </button>
      <template v-if="detected.length">
        <p class="px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">{{ t("detectedModels") }}</p>
        <button
          v-for="(model, index) in detected"
          :key="model.modelId"
          type="button"
          role="option"
          data-test="model-option"
          :data-model-id="model.modelId"
          :aria-selected="model.modelId === modelValue"
          class="flex min-h-[34px] w-full items-center gap-2 rounded-item px-2 py-1 text-left text-sm transition-colors hover:bg-fill-hover"
          :class="[model.modelId === modelValue ? 'bg-fill-strong font-medium text-fg' : 'text-fg', dd.highlight === detectedBase + index ? 'bg-fill-hover' : '']"
          @mousedown.prevent
          @click="choose(model.modelId)"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate">{{ model.name ?? model.modelId }}</span>
            <span v-if="model.name && model.name !== model.modelId" class="block truncate font-mono text-xs text-fg-muted">{{ model.modelId }}</span>
          </span>
          <Check v-if="model.modelId === modelValue" :size="15" class="shrink-0 text-accent-text" />
        </button>
      </template>
      <template v-if="suggestions.length">
        <p class="px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">{{ t("modelCandidates") }}</p>
        <button
          v-for="(candidate, index) in suggestions"
          :key="candidate"
          type="button"
          role="option"
          data-test="model-suggestion"
          :data-model-id="candidate"
          :aria-selected="candidate === modelValue"
          class="flex min-h-[34px] w-full items-center gap-2 rounded-item px-2 py-1 text-left font-mono text-sm transition-colors hover:bg-fill-hover"
          :class="[candidate === modelValue ? 'bg-fill-strong font-medium text-fg' : 'text-fg', dd.highlight === suggestionBase + index ? 'bg-fill-hover' : '']"
          @mousedown.prevent
          @click="choose(candidate)"
        >
          <span class="min-w-0 flex-1 truncate">{{ candidate }}</span>
          <Check v-if="candidate === modelValue" :size="15" class="shrink-0 text-accent-text" />
        </button>
      </template>
      <p v-if="!loading && !showDefault && !detected.length && !suggestions.length" class="px-2 py-3 text-sm text-fg-muted">{{ t("noModelMatches") }}</p>
      <p class="border-t border-hairline px-2 pb-1 pt-2 text-xs text-fg-muted">{{ t("customModelHint") }}</p>
    </div>
  </div>
</template>
