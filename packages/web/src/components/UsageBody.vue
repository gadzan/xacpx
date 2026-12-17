<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { LoaderCircle, Minimize2, SlidersHorizontal } from "lucide-vue-next";
import type { UsageSnapshot } from "../lib/turn-parts";
import {
  compactErrorMessageKey,
  compactStatusMessageKey,
  type CompactAvailability,
  type CompactOutcome,
} from "../lib/compact-status";
import PluginSlot from "../thread/PluginSlot.vue";

const props = withDefaults(defineProps<{
  usage: UsageSnapshot | null;
  source?: "rpc" | "trace" | "none";
  showTitle?: boolean;
  /** The mobile details sheet reuses this body without the action boundary. */
  showActions?: boolean;
  compactAvailability?: CompactAvailability;
  compactReason?: string | null;
  compactBusy?: boolean;
  compactOutcome?: CompactOutcome;
  compactErrorReason?: string | null;
}>(), {
  showTitle: true,
  showActions: true,
  compactAvailability: "unavailable",
  compactReason: null,
  compactBusy: false,
  compactOutcome: null,
  compactErrorReason: null,
});
const emit = defineEmits<{ compact: [] }>();

const { t, locale } = useI18n();
const number = computed(() => new Intl.NumberFormat(locale.value));

const rows = computed(() => {
  const usage = props.usage;
  if (!usage) return [];
  const entries: Array<{ key: string; label: string; value: number | undefined }> = [
    { key: "inputTokens", label: t("chat.usage.input"), value: usage.inputTokens },
    { key: "outputTokens", label: t("chat.usage.output"), value: usage.outputTokens },
    { key: "cachedReadTokens", label: t("chat.usage.cacheRead"), value: usage.cachedReadTokens },
    { key: "cachedWriteTokens", label: t("chat.usage.cacheWrite"), value: usage.cachedWriteTokens },
    { key: "thoughtTokens", label: t("chat.usage.thinking"), value: usage.thoughtTokens },
    { key: "totalTokens", label: t("chat.usage.total"), value: usage.totalTokens },
  ];
  return entries.filter((entry): entry is { key: string; label: string; value: number } => typeof entry.value === "number");
});
const cost = computed(() => {
  const cost = props.usage?.cost;
  if (!cost) return null;
  if (cost.currency) {
    try {
      return new Intl.NumberFormat(locale.value, { style: "currency", currency: cost.currency, maximumFractionDigits: 4 }).format(cost.amount);
    } catch { /* unknown currency code → plain number */ }
  }
  return cost.currency ? `${cost.amount} ${cost.currency}` : String(cost.amount);
});
const usedValue = computed(() => props.usage?.contextTokens ?? 0);
const sizeValue = computed(() => props.usage?.contextWindow ?? 0);
const used = computed(() => number.value.format(usedValue.value));
const size = computed(() => number.value.format(sizeValue.value));
const remainingValue = computed(() => sizeValue.value - usedValue.value);
const overLimit = computed(() => Boolean(props.usage && usedValue.value > sizeValue.value));
const remainingLabel = computed(() => overLimit.value ? t("chat.usage.overBy") : t("chat.usage.remaining"));
const remaining = computed(() => number.value.format(overLimit.value ? Math.abs(remainingValue.value) : remainingValue.value));
const percent = computed(() => {
  if (overLimit.value && sizeValue.value > 0) {
    return Math.round((usedValue.value / sizeValue.value) * 1000) / 10;
  }
  return props.usage?.percent ?? 0;
});
const progress = computed(() => Math.max(0, Math.min(100, percent.value)));
const tone = computed(() => percent.value >= 90 ? "danger" : percent.value >= 75 ? "warning" : "normal");
const statusLabel = computed(() => {
  if (overLimit.value) return t("chat.usage.statusOver");
  if (tone.value === "danger") return t("chat.usage.statusNear");
  if (tone.value === "warning") return t("chat.usage.statusHigh");
  return t("chat.usage.statusHealthy");
});
const statusDetail = computed(() => {
  if (overLimit.value) return t("chat.usage.detailOver");
  if (tone.value === "danger") return t("chat.usage.detailNear");
  if (tone.value === "warning") return t("chat.usage.detailHigh");
  return t("chat.usage.detailHealthy");
});
const warning = computed(() => tone.value === "normal" ? "" : statusLabel.value);
const breakdownNote = computed(() => {
  if (!props.usage) return "";
  if (rows.value.length === 0) return t("chat.usage.breakdownMissing");
  if (props.usage.totalTokens === undefined
    || props.usage.inputTokens === undefined
    || props.usage.outputTokens === undefined) {
    return t("chat.usage.breakdownPartial");
  }
  return "";
});
const compactUnavailableText = computed(() => t(compactStatusMessageKey(props.compactReason)));
const compactErrorText = computed(() => t(compactErrorMessageKey(props.compactErrorReason)));
function onCompactClick(): void {
  if (props.compactBusy) return;
  emit("compact");
}
const root = ref<HTMLElement | null>(null);
// If a real state change removes the focused compact control (button or
// alert), land on the existing always-mounted, tabbable host region (the
// mobile sheet region or desktop dialog). Move before the update so a leaving
// alert cannot drop focus to <body>; leave external focus alone and do
// nothing on normal close/unmount.
watch(
  () => [props.compactAvailability, props.compactOutcome] as const,
  ([availability, outcome]) => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !root.value?.contains(active)) return;
    const removed = (active.dataset.test === "usage-compact-button" && availability !== "available")
      || (active.dataset.test === "usage-compact-error" && outcome !== "error");
    if (!removed) return;
    const target = root.value.closest<HTMLElement>('[data-sheet-initial-focus], [role="dialog"]') ?? root.value;
    if (target.isConnected) target.focus({ preventScroll: true });
  },
);
</script>

<template>
  <div ref="root" data-test="usage-popover" class="usage-body" tabindex="-1">
    <p v-if="showTitle" class="usage-popover-title">{{ t("chat.usage.contextWindow") }}</p>
    <p class="usage-context-hint" data-test="usage-context-hint">{{ t("chat.usage.contextHint") }}</p>
    <div class="usage-summary" :data-tone="tone">
      <div class="usage-hero">
        <div class="usage-percent-block">
          <strong class="usage-hero-percent tabular-nums" data-test="usage-percent">{{ percent }}%</strong>
          <span class="usage-status" data-test="usage-status">{{ statusLabel }}</span>
        </div>
        <span class="usage-visually-hidden" aria-hidden="true" data-test="usage-context">{{ used }} / {{ size }}</span>
      </div>
      <div class="usage-popover-meter" data-test="usage-meter" role="progressbar"
           :aria-label="t('chat.usage.contextWindow')" :aria-valuenow="progress"
           :aria-valuetext="warning ? `${percent}% · ${warning}` : `${percent}%`">
        <span class="usage-popover-meter-fill" :style="{ transform: `scaleX(${progress / 100})` }" />
      </div>
      <dl class="usage-metrics" data-test="usage-metrics">
        <div class="usage-metric">
          <dt>{{ t("chat.usage.used") }}</dt>
          <dd class="tabular-nums" data-test="usage-used">{{ used }}</dd>
        </div>
        <div class="usage-metric">
          <dt>{{ t("chat.usage.windowTotal") }}</dt>
          <dd class="tabular-nums" data-test="usage-total">{{ size }}</dd>
        </div>
        <div class="usage-metric">
          <dt data-test="usage-remaining-label">{{ remainingLabel }}</dt>
          <dd class="tabular-nums" data-test="usage-remaining" :data-over="overLimit ? 'true' : undefined">{{ remaining }}</dd>
        </div>
      </dl>
      <p class="usage-status-detail" data-test="usage-status-detail">{{ statusDetail }}</p>
    </div>
    <section v-if="usage" class="usage-section" data-test="usage-breakdown-section">
      <p class="usage-popover-title">{{ t("chat.usage.tokens") }}</p>
      <dl v-if="rows.length" class="usage-popover-breakdown" data-test="usage-breakdown">
        <div v-for="row in rows" :key="row.key" class="usage-popover-row tabular-nums">
          <dt>{{ row.label }}</dt>
          <dd :data-test="`usage-${row.key}`">{{ number.format(row.value) }}</dd>
        </div>
      </dl>
      <p v-if="breakdownNote" class="usage-popover-foot" data-test="usage-breakdown-note">{{ breakdownNote }}</p>
    </section>
    <section v-if="cost !== null" class="usage-section">
      <p class="usage-popover-title">{{ t("chat.usage.cost") }}</p>
      <div class="usage-popover-row tabular-nums" data-test="usage-cost"><span>{{ cost }}</span></div>
    </section>
    <p v-if="source === 'trace'" class="usage-popover-foot" data-test="usage-source-trace">{{ t("chat.usage.fromTrace") }}</p>
    <template v-if="showActions">
      <div class="usage-divider" role="separator" />
      <section class="usage-actions" data-test="usage-actions" :aria-label="t('chat.usage.actions')">
        <p class="usage-popover-title">{{ t("chat.usage.actions") }}</p>
        <div class="usage-action" data-test="usage-compact-action">
          <div class="usage-action-head">
            <span class="usage-action-name"><Minimize2 :size="13" aria-hidden="true" />{{ t("chat.usage.compact") }}</span>
            <span v-if="compactAvailability === 'unavailable'" class="usage-action-badge">{{ t("chat.usage.unavailable") }}</span>
          </div>
          <button
            v-if="compactAvailability === 'available'"
            type="button"
            class="usage-compact-button"
            data-test="usage-compact-button"
            :aria-disabled="compactBusy ? 'true' : undefined"
            :aria-busy="compactBusy ? 'true' : undefined"
            :aria-describedby="compactBusy ? 'usage-compact-busy' : undefined"
            @click="onCompactClick"
          >{{ t("chat.usage.compactAction") }}</button>
          <p
            v-else-if="compactAvailability === 'loading' || compactAvailability === 'idle'"
            class="usage-action-note"
            data-test="usage-compact-checking"
          >{{ t("chat.usage.compactChecking") }}</p>
          <p
            v-else
            class="usage-action-note"
            data-test="usage-compact-unavailable"
          >{{ compactUnavailableText }}</p>
          <p
            v-if="compactBusy"
            id="usage-compact-busy"
            class="usage-action-note usage-action-feedback is-busy"
            role="status"
            aria-live="polite"
            data-test="usage-compact-busy"
          >
            <LoaderCircle class="usage-compact-spinner" :size="13" aria-hidden="true" />
            <span>{{ t("chat.usage.compactBusy") }}</span>
          </p>
          <Transition name="usage-feedback">
            <p
              v-if="compactOutcome === 'success'"
              class="usage-action-note usage-action-feedback is-success"
              role="status"
              data-test="usage-compact-success"
            >{{ t("chat.usage.compactSuccess") }}</p>
            <p
              v-else-if="compactOutcome === 'error'"
              ref="compactError"
              class="usage-action-note usage-action-feedback is-error"
              role="alert"
              tabindex="0"
              data-test="usage-compact-error"
            >{{ compactErrorText }}</p>
          </Transition>
        </div>
        <div class="usage-action" data-test="usage-window-unavailable">
          <div class="usage-action-head">
            <span class="usage-action-name"><SlidersHorizontal :size="13" aria-hidden="true" />{{ t("chat.usage.adjustWindow") }}</span>
            <span class="usage-action-badge">{{ t("chat.usage.unavailable") }}</span>
          </div>
          <p class="usage-action-note">{{ t("chat.usage.windowUnavailable") }}</p>
        </div>
      </section>
    </template>
    <PluginSlot name="thread.usage" :context="{ usage, source }" />
  </div>
</template>

<style scoped>
.usage-body { color: var(--fg); }
.usage-popover-title { margin: 0 0 .375rem; color: var(--fg-muted); font-size: .6875rem; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.usage-context-hint { margin: 0 0 .75rem; color: var(--fg-muted); font-size: .75rem; line-height: 1.45; }
.usage-summary { --usage-color: var(--accent); display: grid; gap: .625rem; padding: .8125rem .875rem; border-radius: calc(var(--r-card) - 1px); background: var(--fill-track); }
.usage-summary[data-tone="warning"] { --usage-color: var(--warning); }
.usage-summary[data-tone="danger"] { --usage-color: var(--danger); }
.usage-hero { display: flex; align-items: center; justify-content: space-between; gap: .5rem; min-width: 0; }
.usage-percent-block { display: flex; align-items: baseline; flex-wrap: wrap; gap: .5rem; min-width: 0; }
.usage-hero-percent { color: var(--fg); font-size: 1.75rem; font-weight: 650; line-height: 1; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.usage-status { flex: none; border-radius: var(--r-pill); background: color-mix(in srgb, var(--usage-color) 14%, transparent); color: var(--usage-color); padding: .1875rem .4375rem; font-size: .6875rem; font-weight: 600; line-height: 1.3; white-space: nowrap; }
.usage-popover-meter { height: .5rem; overflow: hidden; border-radius: var(--r-pill); background: color-mix(in srgb, var(--fg) 10%, transparent); }
.usage-popover-meter-fill { display: block; width: 100%; height: 100%; border-radius: var(--r-pill); background: var(--usage-color); transform-origin: left center; transition: transform var(--dur-sheet, 260ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .375rem; margin: 0; }
.usage-metric { display: grid; gap: .1875rem; min-width: 0; padding: .375rem .5rem; border-radius: var(--r-btn); background: color-mix(in srgb, var(--raised) 62%, transparent); }
.usage-metric dt { color: var(--fg-muted); font-size: .625rem; font-weight: 600; letter-spacing: .02em; }
.usage-metric dd { margin: 0; color: var(--fg); font-size: .8125rem; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.usage-metric dd[data-over="true"] { color: var(--danger); }
.usage-status-detail { margin: 0; color: var(--fg-muted); font-size: .75rem; line-height: 1.45; }
.usage-section { margin-top: 1rem; }
.usage-popover-row { display: flex; align-items: baseline; justify-content: space-between; gap: .5rem; font-variant-numeric: tabular-nums; }
.usage-popover-row > * { min-width: 0; overflow-wrap: anywhere; }
.usage-popover-row dt { color: var(--fg-muted); }
.usage-popover-row dd { margin: 0; }
.usage-popover-breakdown { display: grid; gap: .125rem; margin: 0; }
.usage-popover-foot { margin: .5rem 0 0; color: var(--fg-muted); font-size: .6875rem; line-height: 1.45; }
.usage-divider { height: 1px; margin: 1rem 0; background: var(--hairline); }
.usage-actions { display: grid; gap: .625rem; }
.usage-actions .usage-popover-title { margin-bottom: .125rem; }
.usage-action { display: grid; gap: .25rem; }
.usage-action-head { display: flex; align-items: center; justify-content: space-between; gap: .5rem; min-width: 0; }
.usage-action-name { display: inline-flex; align-items: center; gap: .375rem; min-width: 0; color: var(--fg); font-size: .75rem; font-weight: 550; }
.usage-action-name svg { flex: none; color: var(--fg-muted); }
.usage-action-badge { flex: none; border-radius: var(--r-pill); background: var(--fill-track); padding: .0625rem .375rem; color: var(--fg-muted); font-size: .625rem; font-weight: 600; white-space: nowrap; }
.usage-action-note { margin: 0; color: var(--fg-muted); font-size: .6875rem; line-height: 1.45; }
.usage-compact-button { display: inline-flex; align-items: center; justify-content: center; gap: .375rem; align-self: flex-start; min-height: 2rem; padding: .3125rem .75rem; border: 1px solid color-mix(in srgb, var(--accent) 36%, var(--hairline)); border-radius: var(--r-btn); background: color-mix(in srgb, var(--accent) 10%, var(--c-raised)); color: var(--accent); font: inherit; font-size: .75rem; font-weight: 600; line-height: 1.2; cursor: pointer; transition: background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), border-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-compact-button:hover:not([aria-disabled="true"]) { background: color-mix(in srgb, var(--accent) 16%, var(--c-raised)); border-color: color-mix(in srgb, var(--accent) 52%, var(--hairline)); }
.usage-compact-button:active:not([aria-disabled="true"]) { background: color-mix(in srgb, var(--accent) 20%, var(--c-raised)); }
.usage-compact-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.usage-compact-button[aria-disabled="true"] { cursor: default; opacity: .72; }
.usage-compact-spinner { flex: none; animation: usage-compact-spin 900ms linear infinite; }
.usage-action-feedback:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.usage-action-feedback.is-busy { display: inline-flex; align-items: center; gap: .375rem; color: var(--fg-muted); }
.usage-action-feedback.is-success { color: var(--success, var(--accent)); }
.usage-action-feedback.is-error { color: var(--danger); }
.usage-feedback-enter-active, .usage-feedback-leave-active { transition: opacity var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-feedback-enter-from, .usage-feedback-leave-to { opacity: 0; transform: translateY(-2px); }
@keyframes usage-compact-spin { to { transform: rotate(360deg); } }
.usage-visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@media (max-width: 360px) {
  .usage-summary { padding: .75rem; }
  .usage-metric { padding: .375rem .3125rem; }
  .usage-metric dd { font-size: .75rem; }
}
@media (prefers-reduced-motion: reduce) {
  .usage-popover-meter-fill { transition: none; }
  .usage-compact-button { transition: none; }
  .usage-compact-spinner { animation: none; }
  .usage-feedback-enter-active, .usage-feedback-leave-active { transition: none; }
}
</style>
