<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { UsageSnapshot } from "../lib/turn-parts";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{
  usage: UsageSnapshot | null;
  source?: "rpc" | "trace" | "none";
  showTitle?: boolean;
}>();

const { t } = useI18n();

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
      return new Intl.NumberFormat(undefined, { style: "currency", currency: cost.currency, maximumFractionDigits: 4 }).format(cost.amount);
    } catch { /* unknown currency code → plain number */ }
  }
  return cost.currency ? `${cost.amount} ${cost.currency}` : String(cost.amount);
});
const used = computed(() => (props.usage?.contextTokens ?? 0).toLocaleString());
const size = computed(() => (props.usage?.contextWindow ?? 0).toLocaleString());
const percent = computed(() => props.usage?.percent ?? 0);
</script>

<template>
  <div data-test="usage-popover" class="usage-body">
    <p v-if="showTitle !== false" class="usage-popover-title">{{ t("chat.usage.contextWindow") }}</p>
    <div class="usage-popover-meter" data-test="usage-meter">
      <span :style="{ width: `${Math.min(100, percent)}%` }" />
    </div>
    <div class="usage-popover-row tabular-nums">
      <span data-test="usage-context">{{ used }} / {{ size }}</span>
      <span data-test="usage-percent" :class="percent >= 90 ? 'text-danger-text' : percent >= 75 ? 'text-warn' : 'text-fg-muted'">{{ percent }}%</span>
    </div>
    <template v-if="rows.length">
      <p class="usage-popover-title usage-popover-title-spaced">{{ t("chat.usage.tokens") }}</p>
      <dl class="usage-popover-breakdown" data-test="usage-breakdown">
        <div v-for="row in rows" :key="row.key" class="usage-popover-row tabular-nums">
          <dt>{{ row.label }}</dt>
          <dd :data-test="`usage-${row.key}`">{{ row.value.toLocaleString() }}</dd>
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
.usage-popover-meter { height: .25rem; margin-bottom: .375rem; overflow: hidden; border-radius: var(--r-pill); background: var(--fill-track); }
.usage-popover-meter span { display: block; height: 100%; border-radius: var(--r-pill); background: var(--accent); transition: width var(--dur-base) var(--ease); }
.usage-popover-row { display: flex; align-items: baseline; justify-content: space-between; gap: .5rem; }
.usage-popover-row dt { color: var(--fg-muted); }
.usage-popover-row dd { margin: 0; }
.usage-popover-breakdown { display: grid; gap: .125rem; margin: 0; }
.usage-popover-foot { margin: .5rem 0 0; color: var(--fg-muted); font-size: .6875rem; }
@media (prefers-reduced-motion: reduce) { .usage-popover-meter span { transition: none; } }
</style>
