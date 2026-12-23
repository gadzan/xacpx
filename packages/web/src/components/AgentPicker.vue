<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, ChevronDown, Search, SearchX } from "lucide-vue-next";
import type { ThreadRemoteAgent } from "../thread/store";
import { resolveThreadLocale, threadText, type ThreadLocale, type ThreadTextKey } from "../thread/text";
import { computeDropdownHorizontalPlacement, measureDropdownPlacement, useDropdown } from "../lib/use-dropdown";
import type { DropdownHorizontalPlacement } from "../lib/use-dropdown";
import AgentIcon from "./AgentIcon.vue";

export type AgentOption = ThreadRemoteAgent & {
  configured?: boolean;
  installed?: "builtin" | "yes" | "no" | "unknown" | boolean;
  modelCandidates?: string[];
};

const props = withDefaults(defineProps<{
  modelValue: string;
  agents: AgentOption[];
  loading?: boolean;
  disabled?: boolean;
  dataTest?: string;
  locale?: ThreadLocale | string;
}>(), { loading: false, disabled: false, dataTest: "agent-picker" });

const emit = defineEmits<{
  "update:modelValue": [value: string];
  select: [value: string];
  commit: [value: string];
}>();
const t = (key: ThreadTextKey) => threadText(key, resolveThreadLocale(props.locale));
const dd = useDropdown();
const draft = ref(props.modelValue);
const lastCommitted = ref(props.modelValue);
let dirty = false;
const query = ref("");
const upward = ref(false);
const maxHeight = ref<number | null>(null);
const horizontal = ref<DropdownHorizontalPlacement | null>(null);
const panel = ref<HTMLElement | null>(null);
const composing = ref(false);
const pickerCopy = computed(() => resolveThreadLocale(props.locale) === "zh"
  ? { adjustFilter: "换个关键词，或清空搜索查看全部 Agent。" }
  : { adjustFilter: "Try another keyword, or clear the search to see every Agent." });
let focusIsReturn = false;

watch(() => props.modelValue, (value) => {
  if (value === draft.value) return;
  draft.value = value;
  lastCommitted.value = value;
  dirty = false;
});

const configured = computed(() => props.agents.filter((agent) => {
  const installed: unknown = agent.installed;
  return agent.configured === true
    || (agent.configured === undefined && installed !== false && installed !== "no" && installed !== "unknown");
}));
const available = computed(() => props.agents.filter((agent) => !configured.value.includes(agent)));
const needle = computed(() => query.value.trim().toLowerCase());
const matches = (agent: AgentOption) => !needle.value
  || agent.name.toLowerCase().includes(needle.value)
  || agent.driver.toLowerCase().includes(needle.value);
const groups = computed(() => [
  { label: t("configuredAgents"), agents: configured.value.filter(matches) },
  { label: t("availableAgents"), agents: available.value.filter(matches) },
].filter((group) => group.agents.length > 0));
const navigable = computed(() => groups.value.flatMap((group) => group.agents));
const navigableIndexByName = computed(() => new Map(navigable.value.map((agent, index) => [agent.name, index])));
const custom = computed(() => !!draft.value.trim() && !props.agents.some((agent) => agent.name === draft.value.trim()));
const selectedAgent = computed(() => props.agents.find((agent) => agent.name === draft.value.trim()));

function isHighlighted(name: string): boolean {
  if (dd.highlight < 0) return false;
  return navigableIndexByName.value.get(name) === dd.highlight;
}
/** The brand mark of the current value: a known Agent's driver, or whatever the reader
 *  typed (an unknown driver falls back to the generic glyph). */
const triggerDriver = computed(() => selectedAgent.value?.driver || draft.value.trim());

function installedLabel(agent: AgentOption): string {
  const installed: unknown = agent.installed;
  if (installed === true || installed === "builtin" || installed === "yes") return t("installed");
  if (installed === false || installed === "no") return t("notInstalled");
  return t("installUnknown");
}

const AGENT_MIN_WIDTH = 240;
const AGENT_MAX_WIDTH = 320;

function horizontalInput(rect: DOMRect, fit: ReturnType<typeof measureDropdownPlacement>, desiredWidth?: number) {
  return {
    triggerLeft: rect.left,
    triggerWidth: rect.width,
    clipLeft: fit.clipLeft,
    clipRight: fit.clipRight,
    // A trigger wider than the component minimum keeps its own width: the
    // panel's floor is the wider of the two, so short options never shrink
    // below the trigger they hang from.
    minWidth: Math.max(AGENT_MIN_WIDTH, rect.width),
    maxWidth: AGENT_MAX_WIDTH,
    ...(desiredWidth ? { desiredWidth } : {}),
  };
}

/**
 * Second placement pass: the panel sizes itself (`w-max` between the floor
 * and cap above) to the longest row's natural width, so once it is in the
 * DOM its rendered width IS the desired width. Recompute against that real
 * width so the offset keeps both edges inside the clip band even when a
 * long name/driver widened the panel past the floor (no width jump: this
 * pass only moves `left`).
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

function open(): void {
  if (focusIsReturn) {
    focusIsReturn = false;
    return;
  }
  if (props.disabled || dd.open) return;
  query.value = "";
  dd.openMenu();
  void nextTick(place);
}

function guardEscapeFocus(event: KeyboardEvent): void {
  if (event.key !== "Escape" || !dd.open) return;
  focusIsReturn = true;
  // Chromium may hand focus back to the trigger after the microtask queue has
  // already flushed when Escape clears a search field, so hold this guard for
  // one macrotask instead of a microtask.
  window.setTimeout(() => { focusIsReturn = false; }, 0);
}

function input(event: Event): void {
  draft.value = (event.target as HTMLInputElement).value;
  query.value = draft.value;
  dirty = true;
  emit("update:modelValue", draft.value);
  if (!dd.open) open();
}

function startComposition(): void {
  composing.value = true;
  dd.setNav(0, selectIndex);
}

function endComposition(): void {
  composing.value = false;
  dd.setNav(navigable.value.length, selectIndex);
}

function choose(name: string): void {
  draft.value = name;
  query.value = "";
  dirty = false;
  lastCommitted.value = name;
  emit("update:modelValue", name);
  emit("select", name);
  dd.closeMenu({ focusTrigger: true });
}

function commit(): void {
  if (composing.value) return;
  const value = draft.value.trim();
  if (!dirty || !value || value === lastCommitted.value) return;
  dirty = false;
  lastCommitted.value = value;
  emit("commit", value);
}

function selectIndex(index: number): void {
  const agent = navigable.value[index];
  if (agent) choose(agent.name);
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
watch(navigable, (agents) => {
  dd.setNav(composing.value ? 0 : agents.length, selectIndex);
  if (dd.open) place();
}, { immediate: true });

watch(needle, () => { dd.highlight = -1; });

watch(() => dd.highlight, (index) => {
  if (index < 0) return;
  panel.value?.querySelectorAll<HTMLElement>('[role="option"]')[index]?.scrollIntoView?.({ block: "nearest" });
}, { flush: "post" });
onMounted(() => {
  window.addEventListener("keydown", guardEscapeFocus, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", guardEscapeFocus, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", place);
});
</script>

<template>
  <div class="relative min-w-0">
    <div class="relative">
      <Search v-if="dd.open" :size="14" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-muted" />
      <AgentIcon v-else-if="triggerDriver" :driver="triggerDriver" :size="16" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
      <input
        :ref="(el) => (dd.trigger = el as HTMLElement | null)"
        :data-test="dataTest"
        :value="draft"
        :disabled="disabled"
        autocomplete="off"
        aria-autocomplete="list"
        :aria-expanded="dd.open"
        :aria-label="t('agent')"
        :placeholder="t('agent')"
        class="h-9 w-full rounded-input border border-hairline bg-bg/60 pr-9 text-sm text-fg outline-none transition-colors placeholder:text-fg-muted hover:border-hairline-strong focus:border-hairline-strong disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.04]"
        :class="dd.open ? 'pl-8' : triggerDriver ? 'pl-9' : 'pl-3'"
        :title="draft"
        @focus="open"
        @click="open"
        @input="input"
        @compositionstart="startComposition"
        @compositionend="endComposition"
        @blur="commit"
        @keydown.enter.prevent="commit"
      />
      <button
        type="button"
        data-test="agent-picker-toggle"
        class="absolute right-1 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg disabled:opacity-50"
        :aria-label="t('agent')"
        :disabled="disabled"
        @mousedown.prevent
        @click="dd.toggle()"
      >
        <ChevronDown :size="15" class="transition-transform duration-150 motion-reduce:transition-none" :class="dd.open ? 'rotate-180' : ''" />
      </button>
    </div>

    <div
      v-if="dd.open"
      ref="panel"
      data-dd-panel
      role="listbox"
      :aria-label="t('agent')"
      class="thin-scroll absolute z-40 max-h-80 w-max min-w-60 overflow-y-auto overscroll-contain rounded-menu border border-hairline bg-glass-strong p-1 shadow-glass-float backdrop-blur-glass backdrop-saturate-glass"
      :class="upward ? 'bottom-full mb-1' : 'top-full mt-1'"
      :style="{
        maxHeight: `${maxHeight ?? 320}px`,
        ...(horizontal ? { maxWidth: `${horizontal.maxWidth}px`, minWidth: `${horizontal.minWidth}px`, left: `${horizontal.offsetX}px` } : {}),
      }"
    >
      <p v-if="loading" class="px-2 py-3 text-sm text-fg-muted">{{ t("loading") }}</p>
      <template v-for="(group, groupIndex) in groups" :key="group.label ?? groupIndex">
        <p class="flex items-center justify-between gap-2 px-2 pb-1 pt-2 text-[11px] font-medium text-fg-muted">
          <span>{{ group.label }}</span>
          <span class="font-mono text-[10px] font-normal text-fg-subtle">{{ group.agents.length }}</span>
        </p>
        <button
          v-for="agent in group.agents"
          :key="agent.name"
          type="button"
          role="option"
          :data-test="`agent-option-${agent.name}`"
          :data-value="agent.name"
          :title="`${agent.name} — ${agent.driver}`"
          :aria-selected="agent.name === modelValue"
          :data-highlighted="isHighlighted(agent.name) ? 'true' : undefined"
          class="flex min-h-[34px] w-full items-center gap-2 rounded-item px-2 py-1 text-left text-sm transition-colors hover:bg-fill-hover max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
          :class="[
            agent.name === modelValue ? 'bg-fill-strong font-medium text-fg' : 'text-fg',
            isHighlighted(agent.name) ? 'bg-fill-hover ring-1 ring-inset ring-hairline-strong' : '',
          ]"
          @mousedown.prevent="choose(agent.name)"
        >
          <AgentIcon :driver="agent.driver || agent.name" :size="18" class="shrink-0" />
          <span class="min-w-0 flex-1">
            <span class="block truncate" :title="agent.name">{{ agent.name }}</span>
            <span class="block truncate font-mono text-xs text-fg-muted" :title="agent.driver">{{ agent.driver }}</span>
          </span>
          <span class="shrink-0 text-xs text-fg-muted">{{ installedLabel(agent) }}</span>
          <span class="grid h-[15px] w-[15px] shrink-0 place-items-center">
            <Check v-if="agent.name === modelValue" :size="15" class="text-accent-text" />
          </span>
        </button>
      </template>
      <div
        v-if="!loading && !groups.length"
        data-test="agent-picker-empty"
        role="status"
        class="mx-1 my-1 flex flex-col items-center gap-1.5 rounded-item border border-dashed border-hairline px-3 py-5 text-center normal-case tracking-normal"
      >
        <SearchX :size="18" class="text-fg-subtle" />
        <p class="m-0 text-sm font-medium text-fg">{{ t("noAgentMatches") }}</p>
        <p class="m-0 text-xs leading-relaxed text-fg-muted">{{ pickerCopy.adjustFilter }}</p>
      </div>
      <p v-if="custom" class="border-t border-hairline px-2 pb-1 pt-2 text-xs text-fg-muted">{{ t("agentCustomHint") }}</p>
    </div>
  </div>
</template>
