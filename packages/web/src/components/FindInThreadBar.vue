<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ChevronDown, ChevronUp, Search, X } from "lucide-vue-next";
import type { ThreadLocale } from "../thread/text";

const props = withDefaults(defineProps<{
  query: string;
  matchCount: number;
  activeIndex: number;
  /** True while earlier pages remain unloaded (same scope as the pane). */
  hasMore?: boolean;
  /** Existing older-page load is in flight; entry stays visible but disabled. */
  loadingOlder?: boolean;
  caseSensitive?: boolean;
  locale?: ThreadLocale | string;
}>(), { activeIndex: 0, hasMore: false, loadingOlder: false, caseSensitive: false });

const emit = defineEmits<{
  "update:query": [value: string];
  "update:caseSensitive": [value: boolean];
  previous: [];
  next: [];
  close: [];
  loadOlder: [];
}>();

const { locale: i18nLocale } = useI18n();
const zh = computed(() => String(props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));
const copy = (en: string, zhText: string) => zh.value ? zhText : en;
const placeholder = computed(() => copy("Find in conversation", "在对话中查找"));
const dialogLabel = computed(() => copy("Find in conversation", "在对话中查找"));
const previousLabel = computed(() => copy("Previous match", "上一个匹配"));
const nextLabel = computed(() => copy("Next match", "下一个匹配"));
const closeLabel = computed(() => copy("Close find", "关闭查找"));
const clearLabel = computed(() => copy("Clear search", "清空搜索"));
const caseLabel = computed(() => copy("Match case (Alt+C)", "区分大小写 (Alt+C)"));

const inputRef = ref<HTMLInputElement | null>(null);
const composing = ref(false);
let composedValue: string | null = null;

const hasQuery = computed(() => props.query.trim().length > 0);
const hasMatches = computed(() => props.matchCount > 0);
const showLoadEarlier = computed(() => hasQuery.value && !hasMatches.value && props.hasMore);
const loadEarlierLabel = computed(() => copy("Load earlier messages", "载入更早消息"));
const countTone = computed(() => !hasQuery.value ? "muted" : hasMatches.value ? "matches" : "danger");
const countLabel = computed(() => {
  if (!hasQuery.value) return "0 / 0";
  if (!hasMatches.value) return "0 / 0";
  return `${Math.min(props.activeIndex + 1, props.matchCount)} / ${props.matchCount}`;
});

function focusInput(): void {
  const input = inputRef.value;
  if (!input) return;
  input.focus({ preventScroll: true });
  input.select();
}

function onInput(event: Event): void {
  const input = event.target as HTMLInputElement;
  const native = event as InputEvent & { keyCode?: number };
  if (composing.value || native.isComposing === true || native.keyCode === 229) return;
  if (composedValue === input.value) {
    composedValue = null;
    return;
  }
  composedValue = null;
  emit("update:query", input.value);
}

function onCompositionStart(): void {
  composing.value = true;
  composedValue = null;
}

function onCompositionEnd(event: CompositionEvent): void {
  composing.value = false;
  const value = (event.target as HTMLInputElement).value;
  composedValue = value;
  emit("update:query", value);
}

function clearSearch(): void {
  composing.value = false;
  composedValue = null;
  emit("update:query", "");
  focusInput();
}

function toggleCase(): void {
  emit("update:caseSensitive", !props.caseSensitive);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && (event.code === "KeyC" || event.key.toLowerCase() === "c")
    && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    toggleCase();
    return;
  }
  if (event.key === "Escape") {
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    emit("close");
    return;
  }
  if (event.key !== "Enter" || (event.target as HTMLElement | null)?.tagName !== "INPUT") return;
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (event.shiftKey) emit("previous");
  else emit("next");
}

onMounted(focusInput);
</script>

<template>
  <div
    class="find-in-thread-bar"
    data-test="find-in-thread-bar"
    role="search"
    :aria-label="dialogLabel"
    @keydown="onKeydown"
  >
    <Search :size="14" class="find-in-thread-icon" aria-hidden="true" />
    <input
      ref="inputRef"
      class="find-in-thread-input"
      data-test="find-in-thread-input"
      type="text"
      role="searchbox"
      autocomplete="off"
      spellcheck="false"
      :value="query"
      :placeholder="placeholder"
      :aria-label="dialogLabel"
      @input="onInput"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
    />
    <button
      v-if="query.length > 0"
      type="button"
      class="find-in-thread-button"
      data-test="find-in-thread-clear"
      :aria-label="clearLabel"
      :title="clearLabel"
      @click="clearSearch"
    ><X :size="13" aria-hidden="true" /></button>
    <button
      type="button"
      class="find-in-thread-button find-in-thread-case"
      data-test="find-in-thread-case"
      :aria-pressed="caseSensitive"
      :aria-label="caseLabel"
      :title="caseLabel"
      @click="toggleCase"
    >Aa</button>
    <span
      class="find-in-thread-count"
      data-test="find-in-thread-count"
      :data-tone="countTone"
      aria-live="polite"
      aria-atomic="true"
    >{{ countLabel }}</span>
    <button
      type="button"
      class="find-in-thread-button"
      data-test="find-in-thread-previous"
      :aria-label="previousLabel"
      :title="previousLabel"
      :disabled="!hasMatches"
      @click="emit('previous')"
    ><ChevronUp :size="15" aria-hidden="true" /></button>
    <button
      type="button"
      class="find-in-thread-button"
      data-test="find-in-thread-next"
      :aria-label="nextLabel"
      :title="nextLabel"
      :disabled="!hasMatches"
      @click="emit('next')"
    ><ChevronDown :size="15" aria-hidden="true" /></button>
    <button
      v-if="showLoadEarlier"
      type="button"
      class="find-in-thread-load-earlier"
      data-test="find-in-thread-load-earlier"
      :aria-label="loadEarlierLabel"
      :title="loadEarlierLabel"
      :disabled="loadingOlder"
      @click="emit('loadOlder')"
    >{{ loadEarlierLabel }}</button>
    <button
      type="button"
      class="find-in-thread-button find-in-thread-close"
      data-test="find-in-thread-close"
      :aria-label="closeLabel"
      :title="closeLabel"
      @click="emit('close')"
    ><X :size="15" aria-hidden="true" /></button>
  </div>
</template>

<style scoped>
.find-in-thread-bar {
  position: absolute;
  top: calc(var(--mobile-bar-inset, 0px) + 0.625rem);
  right: 0.625rem;
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 0.25rem;
  min-width: 17rem;
  max-width: calc(100% - 1.25rem);
  min-height: 2.375rem;
  padding: 0.25rem 0.375rem;
  border: 1px solid var(--hairline-strong);
  border-radius: 0.75rem;
  background: color-mix(in srgb, var(--surface) 78%, transparent);
  color: var(--fg);
  box-shadow: var(--shadow-pop);
  -webkit-backdrop-filter: blur(18px);
  backdrop-filter: blur(18px);
  transform-origin: top right;
  animation: find-in-thread-in var(--dur-overlay-in, 180ms) var(--ease, ease-out);
}

.find-in-thread-icon {
  flex: none;
  color: var(--fg-muted);
}

.find-in-thread-input {
  flex: 1 1 auto;
  min-width: 0;
  height: 1.875rem;
  border: 0;
  border-radius: 0.375rem;
  outline: none;
  background: transparent;
  color: var(--fg);
  padding: 0 0.25rem;
  font: inherit;
  font-size: 0.8125rem;
}

.find-in-thread-input::placeholder {
  color: var(--fg-muted);
}

.find-in-thread-bar:focus-within {
  border-color: var(--border-focus);
}
.find-in-thread-input:focus-visible {
  outline: none;
  box-shadow: none;
}

.find-in-thread-count {
  flex: none;
  min-width: 2.75rem;
  color: var(--fg-muted);
  font: 0.6875rem/1 var(--font-mono);
  font-variant-numeric: tabular-nums;
  text-align: center;
  white-space: nowrap;
}

.find-in-thread-count[data-tone="matches"] {
  color: rgb(var(--c-accent-text));
}

.find-in-thread-count[data-tone="danger"] {
  color: var(--danger);
}

.find-in-thread-load-earlier {
  flex: 0 0 auto;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--accent);
  padding: 0.25rem 0.5rem;
  font: inherit;
  font-size: 0.6875rem;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.find-in-thread-load-earlier:hover:not(:disabled) { background: var(--fill-hover); }
.find-in-thread-load-earlier:disabled { opacity: 0.45; cursor: not-allowed; }
.find-in-thread-button {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg-muted);
  padding: 0;
  font: inherit;
  cursor: pointer;
  transition: color var(--dur-fast, 120ms) var(--ease, ease), background-color var(--dur-fast, 120ms) var(--ease, ease);
}

.find-in-thread-button:hover:not(:disabled) {
  color: var(--fg);
  background: var(--fill-hover);
}

.find-in-thread-button:disabled {
  opacity: 0.38;
  cursor: default;
}

.find-in-thread-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.find-in-thread-case {
  font-size: 0.6875rem;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.find-in-thread-case[aria-pressed="true"] {
  background: var(--accent-soft);
  color: var(--accent);
}

@keyframes find-in-thread-in {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (max-width: 640px) {
  .find-in-thread-bar {
    right: 0.625rem;
    left: 0.625rem;
    min-width: 0;
    max-width: none;
    min-height: 3rem;
    transform-origin: top center;
  }

  .find-in-thread-input {
    height: 2.75rem;
  }

  .find-in-thread-button {
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 0.5rem;
  }
}

@media (pointer: coarse) {
  .find-in-thread-bar {
    min-height: 3rem;
  }

  .find-in-thread-input {
    height: 2.75rem;
  }

  .find-in-thread-button {
    width: 2.75rem;
    height: 2.75rem;
    border-radius: 0.5rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .find-in-thread-bar {
    animation: none;
  }

  .find-in-thread-button {
    transition: none;
  }
}
</style>
