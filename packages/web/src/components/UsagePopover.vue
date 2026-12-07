<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import type { UsageSnapshot } from "../lib/turn-parts";
import PluginSlot from "../thread/PluginSlot.vue";

const props = defineProps<{
  usage: UsageSnapshot | null;
  /** A plugin may be installed but disabled: show the trace-derived value only. */
  source?: "rpc" | "trace" | "none";
  /** Viewport rect of the trigger; without it the card centers. */
  anchor?: { top: number; left: number; width: number; height: number } | null;
  /** Clicking the trigger itself toggles the popover; it is not "outside". */
  trigger?: HTMLElement | null;
}>();
const emit = defineEmits<{ dismiss: [] }>();
const { t } = useI18n();
const card = ref<HTMLElement | null>(null);
const style = ref<Record<string, string>>({ visibility: "hidden" });
let pointerListenerTimer: ReturnType<typeof setTimeout> | undefined;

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

function reposition(): void {
  const element = card.value;
  if (!element) return;
  const width = element.offsetWidth || 240;
  const height = element.offsetHeight || 160;
  const anchor = props.anchor;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const top = anchor ? Math.min(viewport.height - height - 8, Math.max(8, anchor.top + anchor.height + 6)) : viewport.height / 2 - height / 2;
  const left = anchor ? Math.min(viewport.width - width - 8, Math.max(8, anchor.left)) : viewport.width / 2 - width / 2;
  style.value = { top: `${Math.max(8, top)}px`, left: `${Math.max(8, left)}px`, visibility: "visible" };
}
function onKey(event: KeyboardEvent): void { if (event.key === "Escape") emit("dismiss"); }
function onDocPointer(event: PointerEvent): void {
  if (props.trigger?.contains(event.target as Node)) return;
  if (card.value && !card.value.contains(event.target as Node)) emit("dismiss");
}

onMounted(() => {
  reposition();
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", reposition);
  pointerListenerTimer = setTimeout(() => {
    pointerListenerTimer = undefined;
    document.addEventListener("pointerdown", onDocPointer);
  }, 0);
});
onBeforeUnmount(() => {
  if (pointerListenerTimer !== undefined) clearTimeout(pointerListenerTimer);
  pointerListenerTimer = undefined;
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", reposition);
  document.removeEventListener("pointerdown", onDocPointer);
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="card"
      data-test="usage-popover"
      class="usage-popover thin-scroll"
      :style="style"
      role="dialog"
      :aria-label="t('chat.usage.contextWindow')"
    >
      <p class="usage-popover-title">{{ t("chat.usage.contextWindow") }}</p>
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
  </Teleport>
</template>

<style scoped>
.usage-popover { position: fixed; z-index: 60; width: 15rem; max-width: calc(100vw - 1rem); max-height: calc(100vh - 2rem); overflow: auto; border: 1px solid var(--hairline); border-radius: var(--r-menu); background: rgb(var(--c-raised)); box-shadow: var(--shadow-pop); padding: .75rem; color: var(--fg); font-size: .8125rem; }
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
