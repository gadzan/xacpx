<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import { AlertTriangle, Check, LoaderPinwheel } from "lucide-vue-next";
import type { TurnPartView } from "../lib/turn-parts";
import {
  createTickerThrottle,
  extractTickerEntries,
  selectTickerEntries,
  type TickerEntry,
} from "../lib/work-ticker";

const props = withDefaults(defineProps<{
  parts: TurnPartView[];
  locale?: string;
}>(), {
  locale: undefined,
});

const emit = defineEmits<{ expand: [] }>();
const { t, locale: i18nLocale } = useI18n();
const zh = computed(() => String(props.locale ?? i18nLocale.value).toLowerCase().startsWith("zh"));
const localeCode = computed<"zh" | "en">(() => zh.value ? "zh" : "en");

const ROW_HEIGHT = 24;
const LIVE_ANNOUNCE_MS = 2000;

const viewportWidth = ref(typeof window === "undefined" ? 1024 : window.innerWidth);
const maxVisible = computed(() => {
  if (viewportWidth.value >= 1024) return 4;
  if (viewportWidth.value >= 341) return 3;
  return 2;
});

const selectedEntries = computed(() => selectTickerEntries(
  extractTickerEntries(props.parts ?? [], localeCode.value),
  maxVisible.value,
));
const displayedEntries = shallowRef<TickerEntry[]>([]);
const throttle = createTickerThrottle((entries) => {
  displayedEntries.value = entries;
}, 250);
watch(selectedEntries, (entries) => throttle.push(entries), { immediate: true });
let skipLeavingRows = false;
// A viewport breakpoint change is not a streaming update: reveal the new row
// budget on the same tick instead of waiting out the throttle window, and do
// not keep an over-budget leaving row in the DOM for 180ms.
watch(maxVisible, () => {
  skipLeavingRows = true;
  throttle.flush();
});

interface RenderedRow extends TickerEntry {
  slot: number;
  entering: boolean;
  leaving: boolean;
}

const renderedRows = shallowRef<RenderedRow[]>([]);
let previousVisibleKeys = new Set<string>();
let pruneTimer: ReturnType<typeof setTimeout> | null = null;

function pruneLeavingRows(): void {
  if (pruneTimer !== null) {
    clearTimeout(pruneTimer);
    pruneTimer = null;
  }
  renderedRows.value = renderedRows.value.filter((row) => !row.leaving);
}

function reconcileRows(entries: TickerEntry[]): void {
  const nextKeys = new Set(entries.map((entry) => entry.key));
  const enteringKeys = new Set(entries
    .filter((entry) => !previousVisibleKeys.has(entry.key))
    .map((entry) => entry.key));
  const leaving = skipLeavingRows ? [] : [
    ...renderedRows.value.filter((row) => row.leaving && !nextKeys.has(row.key)),
    ...renderedRows.value
      .filter((row) => !row.leaving && !nextKeys.has(row.key))
      .map((row) => ({ ...row, entering: false, leaving: true })),
  ];
  skipLeavingRows = false;
  const visible = entries.map((entry, index) => ({
    ...entry,
    slot: entries.length - 1 - index,
    entering: enteringKeys.has(entry.key),
    leaving: false,
  }));
  renderedRows.value = [...leaving, ...visible];
  previousVisibleKeys = nextKeys;

  if (pruneTimer !== null) {
    clearTimeout(pruneTimer);
    pruneTimer = null;
  }
  if (leaving.length > 0) {
    pruneTimer = setTimeout(() => {
      pruneTimer = null;
      renderedRows.value = renderedRows.value.filter((row) => !row.leaving);
    }, 180);
  }
}
watch(displayedEntries, reconcileRows, { immediate: true });

const windowHeight = computed(() => Math.min(maxVisible.value, displayedEntries.value.length) * ROW_HEIGHT);
const masked = computed(() => displayedEntries.value.length >= 2);
const latest = computed(() => displayedEntries.value.at(-1));

function statusWord(entry: TickerEntry): string {
  const key = entry.status === "running"
    ? "tools.running"
    : entry.status === "error" ? "tools.failed" : "tools.finished";
  return t(key, {}, { locale: localeCode.value === "zh" ? "zh-CN" : "en" });
}

const ariaLabel = computed(() => {
  if (!latest.value) return zh.value ? "展开工作过程" : "Expand work process";
  return `${statusWord(latest.value)}: ${latest.value.label} · ${zh.value ? "展开工作过程" : "Expand work process"}`;
});

function metaText(entry: TickerEntry): string {
  if (entry.kind === "tool" && (entry.count ?? 1) > 1) return `×${entry.count}`;
  return entry.progress ?? "";
}

const liveText = ref("");
let liveTimer: ReturnType<typeof setTimeout> | null = null;
let lastAnnouncedAt = Number.NEGATIVE_INFINITY;
let lastAnnouncedSignature = "";
const latestSignature = computed(() => latest.value ? `${latest.value.key}\u0000${latest.value.status}` : "");

function announceLatest(): void {
  const entry = latest.value;
  if (!entry) return;
  const meta = metaText(entry);
  liveText.value = `${statusWord(entry)}: ${entry.label}${meta ? ` ${meta}` : ""}`;
  lastAnnouncedAt = Date.now();
  lastAnnouncedSignature = `${entry.key}\u0000${entry.status}`;
}

watch(latestSignature, () => {
  const entry = latest.value;
  if (!entry) {
    liveText.value = "";
    return;
  }
  const signature = `${entry.key}\u0000${entry.status}`;
  if (signature === lastAnnouncedSignature) return;
  const wait = LIVE_ANNOUNCE_MS - (Date.now() - lastAnnouncedAt);
  if (wait <= 0) {
    announceLatest();
    return;
  }
  if (liveTimer === null) {
    liveTimer = setTimeout(() => {
      liveTimer = null;
      if (latest.value && `${latest.value.key}\u0000${latest.value.status}` !== lastAnnouncedSignature) {
        announceLatest();
      }
    }, wait);
  }
}, { immediate: true });

function expand(): void {
  emit("expand");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== "Enter" && event.key !== " " && event.key !== "Space" && event.key !== "Spacebar") return;
  event.preventDefault();
  emit("expand");
}

function onViewportResize(): void {
  viewportWidth.value = window.innerWidth;
}

onMounted(() => {
  window.addEventListener("resize", onViewportResize);
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", onViewportResize);
  throttle.cancel();
  if (liveTimer !== null) {
    clearTimeout(liveTimer);
    liveTimer = null;
  }
  if (pruneTimer !== null) {
    clearTimeout(pruneTimer);
    pruneTimer = null;
  }
});
</script>

<template>
  <div class="work-process-ticker-host" data-test="work-process-ticker-host">
    <button
      type="button"
      class="work-process-ticker"
      data-test="work-process-ticker"
      :aria-label="ariaLabel"
      aria-expanded="false"
      @click="expand"
      @keydown="onKeydown"
    >
      <span
        class="work-ticker-window"
        :class="{ 'is-masked': masked }"
        :style="{ height: `${windowHeight}px` }"
        aria-hidden="true"
      >
        <span
          v-for="row in renderedRows"
          :key="row.key"
          class="work-ticker-row"
          :class="{
            'is-latest': row.slot === 0 && !row.leaving,
            'is-entering': row.entering,
            'is-leaving': row.leaving,
          }"
          :style="{ transform: `translateY(${-row.slot * ROW_HEIGHT}px)` }"
          :data-ticker-key="row.key"
          :data-ticker-kind="row.kind"
          :data-status="row.status"
          data-test="work-process-ticker-row"
        >
          <span class="work-ticker-row-inner">
            <AlertTriangle
              v-if="row.status === 'error'"
              :size="11"
              class="work-ticker-icon is-error"
              aria-hidden="true"
            />
            <LoaderPinwheel
              v-else-if="row.status === 'running'"
              :size="11"
              class="work-ticker-icon is-running"
              aria-hidden="true"
            />
            <Check v-else :size="11" class="work-ticker-icon" aria-hidden="true" />
            <span class="work-ticker-label">{{ row.label }}</span>
            <span v-if="metaText(row)" class="work-ticker-meta">{{ metaText(row) }}</span>
          </span>
        </span>
      </span>
    </button>
    <span
      class="work-ticker-sr"
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-test="work-process-ticker-live"
    >{{ liveText }}</span>
  </div>
</template>

<style scoped>
.work-process-ticker-host {
  display: grid;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  grid-template-rows: 1fr;
}
.work-process-ticker {
  display: block;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  min-height: 0;
  margin: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.work-process-ticker:hover {
  background: var(--fill-hover);
}
.work-process-ticker:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.work-ticker-window {
  position: relative;
  display: block;
  width: 100%;
  min-width: 0;
  overflow: hidden;
  transition: height 180ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-ticker-window.is-masked {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0px, #000 22px, #000 100%);
  mask-image: linear-gradient(to bottom, transparent 0px, #000 22px, #000 100%);
}
.work-ticker-row {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  height: 24px;
  min-width: 0;
  align-items: center;
  padding: 0 0.25rem;
  color: var(--fg-muted);
  font-size: 0.75rem;
  line-height: 1.4;
  transition: transform 180ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-ticker-row.is-latest {
  z-index: 1;
  color: var(--fg);
}
.work-ticker-row.is-leaving {
  z-index: 2;
}
.work-ticker-row-inner {
  display: flex;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.375rem;
}
.work-ticker-icon {
  flex: none;
  color: var(--fg-muted);
}
.work-ticker-icon.is-running {
  color: rgb(var(--c-accent-text));
  animation: work-ticker-spin 1.1s linear infinite;
}
.work-ticker-icon.is-error {
  color: rgb(var(--c-danger-text));
}
.work-ticker-label {
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.work-ticker-meta {
  flex: none;
  color: var(--fg-muted);
  font-size: 0.6875rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.work-ticker-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  border: 0;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}
.work-ticker-row.is-entering .work-ticker-row-inner {
  animation: work-ticker-row-in 180ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)) both;
}
.work-ticker-row.is-leaving .work-ticker-row-inner {
  animation: work-ticker-row-out 180ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)) both;
}
@keyframes work-ticker-spin {
  to { transform: rotate(360deg); }
}
@keyframes work-ticker-row-in {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes work-ticker-row-out {
  from { opacity: 1; transform: translateY(0); }
  to { opacity: 0; transform: translateY(-12px); }
}
.work-ticker-fold-enter-active,
.work-ticker-fold-leave-active {
  overflow: hidden;
  transition: grid-template-rows 180ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity 180ms var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-ticker-fold-enter-from,
.work-ticker-fold-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .work-process-ticker,
  .work-ticker-window,
  .work-ticker-row,
  .work-ticker-row.is-entering .work-ticker-row-inner,
  .work-ticker-row.is-leaving .work-ticker-row-inner,
  .work-ticker-icon.is-running,
  .work-ticker-fold-enter-active,
  .work-ticker-fold-leave-active {
    transition: none;
    animation: none;
  }
}
</style>
