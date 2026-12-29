<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ChevronDown, RefreshCw, Search, SearchX } from "lucide-vue-next";
import type { ThreadRuntimeModels } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import { computeDropdownHorizontalPlacement, measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";
import type { DropdownHorizontalPlacement } from "../lib/use-dropdown";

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
const horizontal = ref<DropdownHorizontalPlacement | null>(null);
const panel = ref<HTMLElement | null>(null);
const composing = ref(false);
const refreshPending = ref(false);
const pickerCopy = computed(() => resolveThreadLocale(props.locale) === "zh"
  ? { adjustFilter: "换个关键词，或清空筛选查看全部模型。" }
  : { adjustFilter: "Try another keyword, or clear the filter to see every model." });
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
const busy = computed(() => refreshPending.value || props.loading || props.refreshing);

watch([() => props.loading, () => props.refreshing], ([loading, refreshing]) => {
  if (!loading && !refreshing) refreshPending.value = false;
});

const MODEL_MIN_WIDTH = 260;
const MODEL_MAX_WIDTH = 360;

function horizontalInput(rect: DOMRect, fit: ReturnType<typeof measureDropdownPlacement>, desiredWidth?: number) {
  return {
    triggerLeft: rect.left,
    triggerWidth: rect.width,
    clipLeft: fit.clipLeft,
    clipRight: fit.clipRight,
    // A trigger wider than the component minimum keeps its own width: the
    // panel's floor is the wider of the two, so short options never shrink
    // below the trigger they hang from.
    minWidth: Math.max(MODEL_MIN_WIDTH, rect.width),
    maxWidth: MODEL_MAX_WIDTH,
    ...(desiredWidth ? { desiredWidth } : {}),
  };
}

/**
 * Second placement pass: the panel sizes itself (`w-max` between the floor
 * and cap above) to the longest row's natural width, so once it is in the
 * DOM its rendered width IS the desired width. Recompute against that real
 * width so the offset keeps both edges inside the clip band even when a
 * long model id widened the panel past the floor (no width jump: this pass
 * only moves `left`).
 */
function measureAndCorrect(): void {
  if (!dd.open) return;
  const el = panel.value;
  const rect = dd.trigger?.getBoundingClientRect();
  if (!el || !rect || rect.width === 0) return;
  const fit = measureDropdownPlacement(dd.trigger);
  horizontal.value = computeDropdownHorizontalPlacement(
    horizontalInput(rect, fit, el.getBoundingClientRect().width),
  );
}

function place(): void {
  const fit = measureDropdownPlacement(dd.trigger);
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
  // Chromium may hand focus back to the trigger after the microtask queue has
  // already flushed when Escape clears a search field, so hold this guard for
  // one macrotask instead of a microtask.
  window.setTimeout(() => { focusIsReturn = false; }, 0);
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

function startComposition(): void {
  composing.value = true;
  dd.setNav(0, selectIndex);
}

function endComposition(): void {
  composing.value = false;
  dd.setNav(navigable.value.length, selectIndex);
}

function refresh(): void {
  if (busy.value) return;
  refreshPending.value = true;
  emit("refresh");
  void nextTick(() => {
    if (!props.loading && !props.refreshing) refreshPending.value = false;
  });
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
  if (composing.value || !dd.open || dd.highlight < 0) return;
  event.preventDefault();
  selectIndex(dd.highlight);
}

watch(navigable, (values) => {
  if (dd.open) place();
  dd.setNav(composing.value ? 0 : values.length, selectIndex);
  if (dd.highlight >= values.length) dd.highlight = values.length ? values.length - 1 : -1;
}, { immediate: true });

watch(needle, () => { dd.highlight = -1; });

watch(() => dd.highlight, (index) => {
  if (index < 0) return;
  panel.value?.querySelectorAll<HTMLElement>('[role="option"]')[index]?.scrollIntoView?.({ block: "nearest" });
}, { flush: "post" });

function optionTitle(model: { modelId: string; name?: string }): string {
  return model.name && model.name !== model.modelId ? `${model.name} — ${model.modelId}` : model.modelId;
}

function onScroll(event: Event): void {
  if (event.target instanceof Element && event.target.closest("[data-dd-panel]")) return;
  place();
}

watch(() => dd.open, (open) => {
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", place);
  if (!open) {
    composing.value = false;
    dd.setNav(navigable.value.length, selectIndex);
    return;
  }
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
        :title="draft || t('defaultOption')"
        @focus="open()"
        @click="open()"
        @input="input"
        @compositionstart="startComposition"
        @compositionend="endComposition"
        @keydown.space="selectHighlighted"
      />
      <button
        type="button"
        data-test="model-picker-refresh"
        class="absolute right-1 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50"
        :aria-label="busy ? t('probingModels') : t('refreshModels')"
        :title="busy ? t('probingModels') : t('refreshModels')"
        :aria-busy="busy"
        :disabled="busy || disabled"
        @mousedown.prevent
        @click="refresh"
      >
        <RefreshCw :size="14" :class="{ 'animate-spin motion-reduce:animate-none': busy }" data-test="model-picker-refreshing" />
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
      ref="panel"
      data-dd-panel
      role="listbox"
      :aria-label="t('model')"
      class="absolute z-40 flex max-h-80 w-max min-w-65 flex-col overflow-hidden rounded-menu border border-hairline bg-raised p-0 shadow-pop"
      :class="upward ? 'bottom-full mb-1' : 'top-full mt-1'"
      :style="{
        maxHeight: `${maxHeight ?? 320}px`,
        ...(horizontal ? { maxWidth: `${horizontal.maxWidth}px`, minWidth: `${horizontal.minWidth}px`, left: `${horizontal.offsetX}px` } : {}),
      }"
    >
      <div
        data-test="model-picker-filter"
        class="shrink-0 border-b border-hairline bg-raised p-1.5 max-lg:p-1"
      >
        <label class="flex h-8 items-center gap-2 rounded-input border border-hairline bg-bg px-2.5 transition-colors focus-within:border-hairline-strong max-lg:h-11 dark:bg-white/[0.04]">
          <Search :size="14" class="shrink-0 text-fg-muted" />
          <input
            v-model="query"
            type="search"
            data-test="model-picker-search"
            data-ring="container"
            autocomplete="off"
            :placeholder="t('filterOptions')"
            :aria-label="t('filterOptions')"
            class="h-full min-w-0 flex-1 bg-transparent p-0 text-sm text-fg outline-none placeholder:text-fg-muted"
            @keydown.enter.prevent
            @compositionstart="startComposition"
            @compositionend="endComposition"
          />
        </label>
      </div>
      <div
        data-test="model-picker-list"
        class="thin-scroll min-h-0 overflow-y-auto overscroll-contain p-1"
      >
        <p v-if="loading" class="px-2 py-3 text-sm text-fg-muted">{{ t("probingModels") }}</p>
        <button
          v-if="showDefault"
          type="button"
          role="option"
          data-test="model-picker-default"
          :title="t('defaultOption')"
          :aria-selected="modelValue === ''"
          class="flex min-h-[34px] w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm transition-colors hover:bg-fill-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
          :class="[modelValue === '' ? 'bg-fill-strong font-medium text-fg' : 'text-fg', dd.highlight === 0 ? 'bg-fill-hover ring-1 ring-inset ring-hairline-strong' : '']"
          @mousedown.prevent
          @click="choose('')"
        >
          <span class="min-w-0 flex-1 truncate">{{ t("defaultOption") }}</span>
          <span class="grid h-[15px] w-[15px] shrink-0 place-items-center">
            <Check v-if="modelValue === ''" :size="15" class="text-fg" />
          </span>
        </button>
        <template v-if="detected.length">
          <p class="flex items-center justify-between gap-2 px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">
            <span>{{ t("detectedModels") }}</span>
            <span class="font-mono text-[10px] font-normal text-fg-subtle">{{ detected.length }}</span>
          </p>
          <button
            v-for="(model, index) in detected"
            :key="model.modelId"
            type="button"
            role="option"
            data-test="model-option"
            :data-model-id="model.modelId"
            :title="optionTitle(model)"
            :aria-selected="model.modelId === modelValue"
            class="flex min-h-[34px] w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm transition-colors hover:bg-fill-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
            :class="[model.modelId === modelValue ? 'bg-fill-strong font-medium text-fg' : 'text-fg', dd.highlight === detectedBase + index ? 'bg-fill-hover ring-1 ring-inset ring-hairline-strong' : '']"
            @mousedown.prevent
            @click="choose(model.modelId)"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate" :title="model.name ?? model.modelId">{{ model.name ?? model.modelId }}</span>
              <span v-if="model.name && model.name !== model.modelId" class="block truncate font-mono text-xs text-fg-muted" :title="model.modelId">{{ model.modelId }}</span>
            </span>
            <span class="grid h-[15px] w-[15px] shrink-0 place-items-center">
              <Check v-if="model.modelId === modelValue" :size="15" class="text-fg" />
            </span>
          </button>
        </template>
        <template v-if="suggestions.length">
          <p class="flex items-center justify-between gap-2 px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">
            <span>{{ t("modelCandidates") }}</span>
            <span class="font-mono text-[10px] font-normal text-fg-subtle">{{ suggestions.length }}</span>
          </p>
          <button
            v-for="(candidate, index) in suggestions"
            :key="candidate"
            type="button"
            role="option"
            data-test="model-suggestion"
            :data-model-id="candidate"
            :title="candidate"
            :aria-selected="candidate === modelValue"
            class="flex min-h-[34px] w-full items-center gap-2 rounded-sm px-2 py-1 text-left font-mono text-sm transition-colors hover:bg-fill-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
            :class="[candidate === modelValue ? 'bg-fill-strong font-medium text-fg' : 'text-fg', dd.highlight === suggestionBase + index ? 'bg-fill-hover ring-1 ring-inset ring-hairline-strong' : '']"
            @mousedown.prevent
            @click="choose(candidate)"
          >
            <span class="min-w-0 flex-1 truncate">{{ candidate }}</span>
            <span class="grid h-[15px] w-[15px] shrink-0 place-items-center">
              <Check v-if="candidate === modelValue" :size="15" class="text-fg" />
            </span>
          </button>
        </template>
        <div
          v-if="!loading && !showDefault && !detected.length && !suggestions.length"
          data-test="model-picker-empty"
          role="status"
          class="mx-1 my-1 flex flex-col items-center gap-1.5 rounded-sm border border-dashed border-hairline px-3 py-5 text-center normal-case tracking-normal"
        >
          <SearchX :size="18" class="text-fg-subtle" />
          <p class="m-0 text-sm font-medium text-fg">{{ t("noModelMatches") }}</p>
          <p class="m-0 text-xs leading-relaxed text-fg-muted">{{ pickerCopy.adjustFilter }}</p>
        </div>
        <p class="border-t border-hairline px-2 pb-1 pt-2 text-xs text-fg-muted">{{ t("customModelHint") }}</p>
      </div>
    </div>
  </div>
</template>
