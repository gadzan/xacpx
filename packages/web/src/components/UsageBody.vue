<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { UsageSnapshot } from "../lib/turn-parts";
import PluginSlot from "../thread/PluginSlot.vue";

const props = withDefaults(defineProps<{
  usage: UsageSnapshot | null;
  source?: "rpc" | "trace" | "none";
  showTitle?: boolean;
}>(), { showTitle: true });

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
const used = computed(() => number.value.format(props.usage?.contextTokens ?? 0));
const size = computed(() => number.value.format(props.usage?.contextWindow ?? 0));
const percent = computed(() => props.usage?.percent ?? 0);
const progress = computed(() => Math.max(0, Math.min(100, percent.value)));
const tone = computed(() => percent.value >= 90 ? "danger" : percent.value >= 75 ? "warning" : "normal");
const warning = computed(() => {
  const zh = locale.value.toLowerCase().startsWith("zh");
  if (tone.value === "danger") return zh ? "接近上限" : "Near limit";
  if (tone.value === "warning") return zh ? "占用较高" : "High usage";
  return "";
});
</script>

<template>
  <div data-test="usage-popover" class="usage-body">
    <p v-if="showTitle" class="usage-popover-title">{{ t("chat.usage.contextWindow") }}</p>
    <div class="usage-summary" :data-tone="tone">
      <div class="usage-popover-row tabular-nums">
        <span data-test="usage-context">{{ used }} / {{ size }}</span>
        <span class="usage-reading">
          <span v-if="warning" class="usage-warning">{{ warning }}</span>
          <strong data-test="usage-percent">{{ percent }}%</strong>
        </span>
      </div>
      <div class="usage-popover-meter" data-test="usage-meter" role="progressbar"
           :aria-label="t('chat.usage.contextWindow')" :aria-valuenow="progress"
           :aria-valuetext="warning ? `${percent}% · ${warning}` : `${percent}%`">
        <span class="usage-popover-meter-fill" :style="{ transform: `scaleX(${progress / 100})` }" />
      </div>
    </div>
    <template v-if="rows.length">
      <p class="usage-popover-title usage-popover-title-spaced">{{ t("chat.usage.tokens") }}</p>
      <dl class="usage-popover-breakdown" data-test="usage-breakdown">
        <div v-for="row in rows" :key="row.key" class="usage-popover-row tabular-nums">
          <dt>{{ row.label }}</dt>
          <dd :data-test="`usage-${row.key}`">{{ number.format(row.value) }}</dd>
        </div>
      </dl>
    </template>
    <template v-if="cost !== null">
      <p class="usage-popover-title usage-popover-title-spaced">{{ t("chat.usage.cost") }}</p>
      <div class="usage-popover-row tabular-nums" data-test="usage-cost"><span>{{ cost }}</span></div>
    </template>
    <p v-if="source === 'trace'" class="usage-popover-foot" data-test="usage-source-trace">{{ t("chat.usage.fromTrace") }}</p>
    <PluginSlot name="thread.usage" :context="{ usage, source }" />
  </div>
</template>

<style scoped>
.usage-popover-title { margin: 0 0 .25rem; color: var(--fg-muted); font-size: .6875rem; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; }
.usage-popover-title-spaced { margin-top: .75rem; }
.usage-summary { --usage-color: var(--accent); display: grid; gap: .5rem; padding: .625rem .75rem; border-radius: var(--r-btn); background: var(--fill-track); }
.usage-summary[data-tone="warning"] { --usage-color: var(--warning); }
.usage-summary[data-tone="danger"] { --usage-color: var(--danger); }
.usage-reading { display: flex; flex-wrap: wrap; justify-content: end; align-items: baseline; gap: .25rem .5rem; }
.usage-warning { color: var(--usage-color); font-size: .6875rem; }
.usage-reading strong { color: var(--fg); font-size: .9375rem; font-variant-numeric: tabular-nums; }
.usage-popover-meter { height: .375rem; overflow: hidden; border-radius: var(--r-pill); background: color-mix(in srgb, var(--fg) 10%, transparent); }
.usage-popover-meter-fill { display: block; width: 100%; height: 100%; border-radius: var(--r-pill); background: var(--usage-color); transform-origin: left center; transition: transform var(--dur-sheet, 260ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), background-color var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-popover-row { display: flex; align-items: baseline; justify-content: space-between; gap: .5rem; font-variant-numeric: tabular-nums; }
.usage-popover-row > * { min-width: 0; overflow-wrap: anywhere; }
.usage-popover-row dt { color: var(--fg-muted); }
.usage-popover-row dd { margin: 0; }
.usage-popover-breakdown { display: grid; gap: .125rem; margin: 0; }
.usage-popover-foot { margin: .5rem 0 0; color: var(--fg-muted); font-size: .6875rem; }
@media (prefers-reduced-motion: reduce) { .usage-popover-meter-fill { transition: none; } }
</style>
