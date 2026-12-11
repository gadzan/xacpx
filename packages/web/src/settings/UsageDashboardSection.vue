<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { RefreshCw, X } from "lucide-vue-next";
import { isPluginUnavailable } from "../lib/bot-group-api";
import type { MachineSettingsRpc } from "./machine-settings-render";
import type { WorkbenchState } from "../thread/plugin-ui";

type UsageRange = "today" | "7d" | "30d" | "all";

interface UsageSummary {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  cacheHitRate?: number;
  totalCostUsd?: number;
  currencies?: Record<string, number>;
  turnCount?: number;
  threadCount?: number;
  todayTokens?: number;
  todayCostUsd?: number;
}

interface UsageDay {
  day: string;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  costUsd?: number;
  turnCount?: number;
}

interface UsageByAgent {
  driver: string;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  costUsd?: number;
  turnCount?: number;
  todayTokens?: number;
}

interface UsageByModel {
  driver: string;
  model: string;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  costUsd?: number;
  turnCount?: number;
}

interface UsageByThread {
  threadId: string;
  title?: string;
  kind?: string;
  driver?: string;
  model?: string;
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  costUsd?: number;
  turnCount?: number;
  lastAt?: string | number;
}

interface UsageHistory {
  todayKey?: string;
  range?: string;
  selectedDay?: string;
  summary?: UsageSummary;
  daily?: UsageDay[];
  byAgent?: UsageByAgent[];
  byModel?: UsageByModel[];
  byThread?: UsageByThread[];
}

const props = defineProps<{
  rpc: MachineSettingsRpc;
  store?: {
    openPane?: (scope: { instanceId: string; threadId: string }) => unknown;
    loadRemoteInstances?: (includeOffline?: boolean) => Promise<unknown>;
    data?: { remoteInstances?: Array<{ instanceId: string; online: boolean }> };
  };
  workbenchState?: WorkbenchState;
}>();

const { t } = useI18n();
const router = (() => {
  try { return useRouter(); } catch { return undefined; }
})();
const instanceId = computed(() => props.workbenchState?.activeScope?.instanceId ?? "local");

const history = ref<UsageHistory | null>(null);
const unavailable = ref(false);
const loading = ref(false);
const error = ref("");
const range = ref<UsageRange>("all");
const selectedDay = ref("");
const driverFilter = ref("");
let disposed = false;
let epoch = 0;

const summary = computed<UsageSummary>(() => history.value?.summary ?? {});
const daily = computed<UsageDay[]>(() => [...(history.value?.daily ?? [])].sort((a, b) => a.day.localeCompare(b.day)));
const byAgent = computed<UsageByAgent[]>(() => history.value?.byAgent ?? []);
const byModel = computed<UsageByModel[]>(() => history.value?.byModel ?? []);
const byThread = computed<UsageByThread[]>(() => history.value?.byThread ?? []);
const drivers = computed(() => [...new Set([
  ...byAgent.value.map((row) => row.driver),
  ...byModel.value.map((row) => row.driver),
  ...byThread.value.map((row) => row.driver).filter((d): d is string => Boolean(d)),
].filter(Boolean))]);
const hasData = computed(() => daily.value.length > 0 || (summary.value.totalTokens ?? 0) > 0 || byAgent.value.length > 0);
const cacheHitPercent = computed(() => {
  const rate = Math.max(0, summary.value.cacheHitRate ?? 0);
  return `${rate.toFixed(1)}%`;
});

function fmtNum(value: number | undefined): string {
  return Math.round(value ?? 0).toLocaleString("en-US");
}

function fmtCompact(value: number | undefined): string {
  const n = value ?? 0;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

function fmtCost(amount: number | undefined): string {
  const n = amount ?? 0;
  return n === 0 ? "$0.00" : `$${n.toFixed(2)}`;
}

function costLabel(amount: number | undefined): string {
  const currencies = summary.value.currencies ?? {};
  const entries = Object.entries(currencies).filter(([, v]) => Number.isFinite(v));
  if (entries.length === 1) {
    const [code, value] = entries[0] as [string, number];
    return code === "USD" ? fmtCost(value) : `${code} ${value.toFixed(2)}`;
  }
  if (entries.length > 1) {
    return entries.map(([code, value]) => code === "USD" ? fmtCost(value) : `${code} ${value.toFixed(2)}`).join(" · ");
  }
  return fmtCost(amount);
}

function dayNumber(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

function dayKey(time: number): string {
  const date = new Date(time);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const heatMax = computed(() => Math.max(1, ...daily.value.map((row) => row.totalTokens ?? 0)));
/**
 * The grid always ends on “today” from the response (todayKey), padded to a
 * full future-dated trailing column when that day is mid-week, so today’s
 * cell exists — and stays drillable — even with zero usage today.
 */
const heatWeeks = computed(() => {
  const byDay = new Map(daily.value.map((row) => [row.day, row]));
  const todayKey = history.value?.todayKey && /^\d{4}-\d{2}-\d{2}$/.test(history.value.todayKey)
    ? history.value.todayKey
    : dayKey(Date.now());
  const today = dayNumber(todayKey);
  const end = today + ((6 - new Date(today).getUTCDay()) * 86_400_000);
  const startWeekDay = end - ((new Date(end).getUTCDay()) * 86_400_000) - 25 * 7 * 86_400_000;
  const weeks: Array<Array<{ day: string; row?: UsageDay; future: boolean }>> = [];
  for (let w = 0; w < 26; w += 1) {
    const week: Array<{ day: string; row?: UsageDay; future: boolean }> = [];
    for (let d = 0; d < 7; d += 1) {
      const time = startWeekDay + (w * 7 + d) * 86_400_000;
      const key = dayKey(time);
      week.push({ day: key, row: byDay.get(key), future: time > today });
    }
    weeks.push(week);
  }
  return weeks;
});
/** The response's today, shared by the future guard and scroll-to-today. */
const todayKey = computed(() => (history.value?.todayKey && /^\d{4}-\d{2}-\d{2}$/.test(history.value.todayKey))
  ? history.value.todayKey
  : dayKey(Date.now()));
const heatEl = ref<HTMLElement | null>(null);
const todayCellEl = ref<HTMLElement | null>(null);
function setTodayCell(el: unknown): void {
  todayCellEl.value = (el as HTMLElement | null) ?? null;
}
/**
 * On coarse pointers the heat grid is wide and has no visible scrollbar, so
 * scroll today into view inside the heat container itself (never the page).
 * Runs when the grid first renders and whenever today changes.
 */
function scrollHeatToToday(): void {
  const host = heatEl.value;
  const cell = todayCellEl.value;
  if (!host || !cell || typeof host.getBoundingClientRect !== "function" || typeof host.scrollTo !== "function") return;
  const coarse = typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
  if (!coarse) return;
  const hostRect = host.getBoundingClientRect();
  const cellRect = cell.getBoundingClientRect();
  const reduceMotion = typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  host.scrollTo({
    left: host.scrollLeft + (cellRect.left - hostRect.left) - (hostRect.width - cellRect.width) / 2,
    behavior: reduceMotion ? "auto" : undefined,
  });
}
/**
 * Only the first appearance of the grid and a real todayKey change may
 * pull the view back to today. Range switches, day drills and refreshes
 * keep whatever position the user already scrolled to.
 */
let heatScrolledFor: string | null = null;
watch(heatEl, (el) => {
  if (!el) {
    // Grid unmounted (e.g. no data): forget, so reappearing scrolls again.
    heatScrolledFor = null;
    return;
  }
  if (heatScrolledFor === todayKey.value) return;
  heatScrolledFor = todayKey.value;
  void nextTick(scrollHeatToToday);
}, { flush: "post" });
watch(heatWeeks, () => {
  const today = todayKey.value;
  if (heatScrolledFor === null) {
    // Grid first rendered: let the heatEl watcher (post-flush) do the scroll.
    return;
  }
  if (heatScrolledFor === today) return;
  heatScrolledFor = today;
  void nextTick(scrollHeatToToday);
});
function heatLevel(tokens: number | undefined): number {
  const value = tokens ?? 0;
  if (value <= 0) return 0;
  const ratio = value / heatMax.value;
  if (ratio <= 0.2) return 1;
  if (ratio <= 0.4) return 2;
  if (ratio <= 0.65) return 3;
  return 4;
}
function dayLabel(row: UsageDay | undefined, day: string): string {
  return t("usage.activityDay", { day, tokens: fmtNum(row?.totalTokens), turns: fmtNum(row?.turnCount) });
}

const barDays = computed(() => daily.value.slice(-30));
function barSegmentTotal(row: UsageDay): number {
  return (row.inputTokens ?? 0) + (row.outputTokens ?? 0) + (row.cachedReadTokens ?? 0) + (row.thoughtTokens ?? 0);
}
const barMax = computed(() => Math.max(1, ...barDays.value.map((row) => barSegmentTotal(row))));
function barSegments(row: UsageDay): Array<{ value: number; height: string }> {
  const total = barSegmentTotal(row);
  const keys = ["inputTokens", "outputTokens", "cachedReadTokens", "thoughtTokens"] as const;
  // Column height scales by the four-segment sum relative to the largest
  // such sum, then segments share that height proportionally inside the
  // column, so the stack can never overflow its track.
  const column = total > 0 ? Math.min(100, (total / barMax.value) * 100) : 0;
  return keys.map((key) => {
    const value = row[key] ?? 0;
    const share = total > 0 ? (value / total) * 100 : 0;
    return { value, height: `${(column * share) / 100}%` };
  });
}
function barLabel(row: UsageDay): string {
  return `${row.day} · ${t("usage.legendInput")} ${fmtNum(row.inputTokens)} · ${t("usage.legendOutput")} ${fmtNum(row.outputTokens)} · ${t("usage.legendCacheRead")} ${fmtNum(row.cachedReadTokens)} · ${t("usage.legendThinking")} ${fmtNum(row.thoughtTokens)}`;
}

async function load(): Promise<void> {
  const current = ++epoch;
  loading.value = true;
  error.value = "";
  try {
    const input: Record<string, unknown> = { instanceId: instanceId.value, limit: 200 };
    if (selectedDay.value) input.day = selectedDay.value;
    else input.range = range.value;
    if (driverFilter.value) input.driver = driverFilter.value;
    const result = await props.rpc<UsageHistory>("plugin.usage.history", input);
    if (disposed || current !== epoch) return;
    history.value = result ?? null;
    unavailable.value = false;
    if (result?.selectedDay) selectedDay.value = result.selectedDay;
  } catch (cause) {
    if (disposed || current !== epoch) return;
    if (isPluginUnavailable(cause)) {
      unavailable.value = true;
      history.value = null;
    } else {
      error.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    if (!disposed && current === epoch) loading.value = false;
  }
}

function setRange(next: UsageRange): void {
  range.value = next;
  selectedDay.value = "";
  void load();
}

function drillDay(day: string): void {
  // Future padding cells are display-only: never drill into a day that has not arrived.
  if (day > todayKey.value) return;
  selectedDay.value = selectedDay.value === day ? "" : day;
  void load();
}

function clearDay(): void {
  selectedDay.value = "";
  void load();
}

function onDateChange(event: Event): void {
  selectedDay.value = (event.target as HTMLInputElement).value || "";
  void load();
}

function openThread(row: UsageByThread): void {
  const scope = { instanceId: instanceId.value, threadId: row.threadId };
  try { props.store?.openPane?.(scope); } catch { /* graceful fallback below */ }
  if (router) void router.push({ name: "dashboard" }).catch(() => undefined);
}

function lastActiveText(value: string | number | undefined): string {
  if (value === undefined) return "—";
  const date = typeof value === "number" ? new Date(value) : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString() : String(value);
}

watch(instanceId, () => {
  selectedDay.value = "";
  driverFilter.value = "";
  void load();
}, { immediate: true });
onBeforeUnmount(() => { disposed = true; epoch += 1; });
</script>

<template>
  <section class="usage-card" data-test="usage-dashboard" aria-labelledby="usage-title">
    <div class="usage-head">
      <div class="min-w-0">
        <h3 id="usage-title">{{ t("usage.title") }}</h3>
        <p>{{ t("usage.subtitle") }}</p>
      </div>
      <button type="button" class="usage-refresh" data-test="usage-refresh" :disabled="loading" @click="load">
        <RefreshCw :size="14" :class="{ spinning: loading }" aria-hidden="true" />{{ t("usage.refresh") }}
      </button>
    </div>

    <p v-if="unavailable" class="usage-unavailable" data-test="usage-unavailable" role="status">{{ t("usage.unavailable") }}</p>

    <template v-else>
      <div class="usage-filters">
        <div class="usage-segments" role="group" :aria-label="t('usage.date')">
          <button type="button" data-test="usage-range-all" :aria-pressed="range === 'all' && !selectedDay" :class="{ active: range === 'all' && !selectedDay }" @click="setRange('all')">{{ t("usage.rangeAll") }}</button>
          <button type="button" data-test="usage-range-30d" :aria-pressed="range === '30d' && !selectedDay" :class="{ active: range === '30d' && !selectedDay }" @click="setRange('30d')">{{ t("usage.range30d") }}</button>
          <button type="button" data-test="usage-range-7d" :aria-pressed="range === '7d' && !selectedDay" :class="{ active: range === '7d' && !selectedDay }" @click="setRange('7d')">{{ t("usage.range7d") }}</button>
          <button type="button" data-test="usage-range-today" :aria-pressed="range === 'today' && !selectedDay" :class="{ active: range === 'today' && !selectedDay }" @click="setRange('today')">{{ t("usage.rangeToday") }}</button>
        </div>
        <label class="usage-field">
          <span>{{ t("usage.date") }}</span>
          <input type="date" data-test="usage-date" :value="selectedDay" @change="onDateChange" />
        </label>
        <label v-if="drivers.length > 1" class="usage-field">
          <span>{{ t("usage.engine") }}</span>
          <select v-model="driverFilter" data-test="usage-driver-filter" @change="load">
            <option value="">{{ t("usage.engineAll") }}</option>
            <option v-for="driver in drivers" :key="driver" :value="driver">{{ driver }}</option>
          </select>
        </label>
      </div>
      <div v-if="selectedDay" class="usage-selected-day" data-test="usage-selected-day">
        <span>{{ t("usage.selectedDay", { day: selectedDay }) }}</span>
        <button type="button" data-test="usage-clear-day" @click="clearDay"><X :size="13" aria-hidden="true" />{{ t("usage.clearDay") }}</button>
      </div>

      <div v-if="hasData" class="usage-kpis" data-test="usage-kpis">
        <div class="usage-kpi">
          <span>{{ t("usage.totalTokens") }}</span>
          <strong>{{ fmtNum(summary.totalTokens) }}</strong>
          <small>{{ t("usage.inputTokens") }} {{ fmtCompact(summary.inputTokens) }} · {{ t("usage.outputTokens") }} {{ fmtCompact(summary.outputTokens) }}</small>
        </div>
        <div class="usage-kpi">
          <span>{{ t("usage.todayTokens") }}</span>
          <strong>{{ fmtNum(summary.todayTokens) }}</strong>
          <small>{{ fmtCost(summary.todayCostUsd) }}</small>
        </div>
        <div class="usage-kpi">
          <span>{{ t("usage.cacheHitRate") }}</span>
          <strong>{{ cacheHitPercent }}</strong>
          <small>{{ t("usage.legendCacheRead") }} {{ fmtCompact(summary.cachedReadTokens) }}</small>
        </div>
        <div class="usage-kpi">
          <span>{{ t("usage.estimatedCost") }}</span>
          <strong>{{ costLabel(summary.totalCostUsd) }}</strong>
          <small>{{ t("usage.activeTurns") }} {{ fmtNum(summary.turnCount) }} · {{ t("usage.activeThreads") }} {{ fmtNum(summary.threadCount) }}</small>
        </div>
      </div>

      <p v-if="!hasData && !loading" class="usage-empty" data-test="usage-empty">{{ t("usage.empty") }}</p>

      <template v-if="hasData">
        <div class="usage-heat-wrap">
          <div class="usage-heat-head">
            <h4>{{ t("usage.activityTitle") }}</h4>
            <span class="usage-heat-legend" aria-hidden="true">{{ t("usage.activityLess") }} <i v-for="level in 5" :key="level" :class="`level-${level - 1}`" /> {{ t("usage.activityMore") }}</span>
          </div>
          <div ref="heatEl" class="usage-heat" data-test="usage-heatmap" role="group" :aria-label="t('usage.activityTitle')">
            <div v-for="(week, wi) in heatWeeks" :key="wi" class="usage-heat-week">
              <button
                v-for="cell in week"
                :key="cell.day"
                :ref="cell.day === todayKey ? setTodayCell : undefined"
                type="button"
                :data-test="`usage-heat-${cell.day}`"
                :data-level="heatLevel(cell.row?.totalTokens)"
                :data-future="cell.future || undefined"
                :disabled="cell.future"
                :aria-disabled="cell.future || undefined"
                :class="[`level-${heatLevel(cell.row?.totalTokens)}`, { selected: selectedDay === cell.day, future: cell.future }]"
                :title="dayLabel(cell.row, cell.day)"
                :aria-label="dayLabel(cell.row, cell.day)"
                @click="drillDay(cell.day)"
              />
            </div>
          </div>
        </div>

        <div class="usage-bars-wrap">
          <div class="usage-heat-head">
            <h4>{{ t("usage.dailyBarsTitle") }}</h4>
            <span class="usage-legend">
              <i class="seg-input" />{{ t("usage.legendInput") }}
              <i class="seg-output" />{{ t("usage.legendOutput") }}
              <i class="seg-cache" />{{ t("usage.legendCacheRead") }}
              <i class="seg-thinking" />{{ t("usage.legendThinking") }}
            </span>
          </div>
          <div class="usage-bars" data-test="usage-daily-bars">
            <button
              v-for="row in barDays"
              :key="row.day"
              type="button"
              class="usage-bar"
              :data-test="`usage-bar-${row.day}`"
              :title="barLabel(row)"
              :aria-label="barLabel(row)"
              @click="drillDay(row.day)"
            >
              <span class="usage-bar-stack">
                <i
                  v-for="(segment, si) in barSegments(row)"
                  :key="si"
                  :class="['seg-input', 'seg-output', 'seg-cache', 'seg-thinking'][si]"
                  :style="{ height: segment.height }"
                />
              </span>
              <small>{{ row.day.slice(5) }}</small>
            </button>
          </div>
        </div>

        <div v-if="byAgent.length" class="usage-table-wrap">
          <h4>{{ t("usage.byAgentTitle") }}</h4>
          <table class="usage-table" data-test="usage-by-agent">
            <thead><tr><th>{{ t("usage.engine") }}</th><th>{{ t("usage.colTokens") }}</th><th>{{ t("usage.colCost") }}</th><th>{{ t("usage.colTurns") }}</th></tr></thead>
            <tbody>
              <tr v-for="row in byAgent" :key="row.driver">
                <td>{{ row.driver }}</td><td>{{ fmtNum(row.totalTokens) }}</td><td>{{ fmtCost(row.costUsd) }}</td><td>{{ fmtNum(row.turnCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="byModel.length" class="usage-table-wrap">
          <h4>{{ t("usage.byModelTitle") }}</h4>
          <table class="usage-table" data-test="usage-by-model">
            <thead><tr><th>{{ t("usage.engine") }}</th><th>Model</th><th>{{ t("usage.colTokens") }}</th><th>{{ t("usage.colCost") }}</th><th>{{ t("usage.colTurns") }}</th></tr></thead>
            <tbody>
              <tr v-for="row in byModel" :key="`${row.driver}/${row.model}`">
                <td>{{ row.driver }}</td><td>{{ row.model }}</td><td>{{ fmtNum(row.totalTokens) }}</td><td>{{ fmtCost(row.costUsd) }}</td><td>{{ fmtNum(row.turnCount) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="byThread.length" class="usage-table-wrap">
          <h4>{{ t("usage.byThreadTitle") }}</h4>
          <table class="usage-table" data-test="usage-by-thread">
            <thead><tr><th>{{ t("usage.byThreadTitle") }}</th><th>{{ t("usage.colTokens") }}</th><th>{{ t("usage.colCost") }}</th><th>{{ t("usage.colTurns") }}</th><th>{{ t("usage.colLastActive") }}</th><th /></tr></thead>
            <tbody>
              <tr v-for="row in byThread" :key="row.threadId">
                <td><button type="button" class="usage-thread-link" :data-test="`usage-thread-${row.threadId}`" @click="openThread(row)">{{ row.title || row.threadId }}</button></td>
                <td>{{ fmtNum(row.totalTokens) }}</td><td>{{ fmtCost(row.costUsd) }}</td><td>{{ fmtNum(row.turnCount) }}</td><td>{{ lastActiveText(row.lastAt) }}</td>
                <td><button type="button" class="usage-open-thread" :data-test="`usage-open-thread-${row.threadId}`" :aria-label="t('usage.openThread')" @click="openThread(row)">{{ t("usage.openThread") }}</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>

    <p v-if="error" class="usage-error" role="alert" data-test="usage-error">{{ error }}</p>
  </section>
</template>

<style scoped>
.usage-card { display: grid; min-width: 0; gap: 0.875rem; padding: 1rem; }
.usage-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.75rem; min-width: 0; }
.usage-head h3 { margin: 0; font-size: 0.9375rem; font-weight: 650; }
.usage-head p { margin: 0 0.25rem 0; color: var(--fg-muted); font-size: 0.75rem; line-height: 1.45; }
.usage-refresh { display: inline-flex; flex: none; align-items: center; gap: 0.375rem; min-height: 2rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg); padding: 0 0.75rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; transition: background-color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-refresh:hover:not(:disabled) { background: var(--fill-hover); }
.usage-refresh:active:not(:disabled) { transform: scale(0.97); }
.usage-refresh:disabled { opacity: 0.5; cursor: default; }
.usage-filters { display: flex; flex-wrap: wrap; align-items: end; gap: 0.625rem; min-width: 0; }
.usage-segments { display: inline-flex; flex-wrap: wrap; gap: 0.25rem; border: 1px solid var(--hairline); border-radius: 999px; padding: 0.25rem; background: var(--fill-track); }
.usage-segments button { min-height: 1.75rem; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); padding: 0 0.625rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; white-space: nowrap; transition: background-color var(--dur-micro, 100ms) linear, color var(--dur-micro, 100ms) linear, transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-segments button.active { background: var(--accent); color: var(--on-accent); }
.usage-segments button:active:not(:disabled) { transform: scale(0.96); }
.usage-field { display: grid; min-width: 0; gap: 0.25rem; color: var(--fg-muted); font-size: 0.75rem; font-weight: 600; }
.usage-field input, .usage-field select { min-width: 0; min-height: 2rem; border: 1px solid var(--hairline); border-radius: 0.625rem; background: var(--bg); padding: 0.375rem 0.5rem; color: var(--fg); font: inherit; font-size: 0.8125rem; }
.usage-selected-day { display: inline-flex; align-items: center; gap: 0.5rem; justify-self: start; border-radius: 999px; background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); padding: 0.25rem 0.5rem 0.25rem 0.75rem; font-size: 0.75rem; font-weight: 650; }
.usage-selected-day button { display: inline-flex; align-items: center; gap: 0.25rem; min-height: 1.75rem; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent); padding: 0 0.625rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; }
.usage-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 0.625rem; min-width: 0; }
.usage-kpi { display: grid; min-width: 0; gap: 0.125rem; border: 1px solid var(--hairline); border-radius: 0.75rem; background: var(--surface); padding: 0.625rem; }
.usage-kpi span { color: var(--fg-muted); font-size: 0.6875rem; font-weight: 600; }
.usage-kpi strong { font-size: 1.125rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.usage-kpi small { color: var(--fg-muted); font-size: 0.6875rem; overflow-wrap: anywhere; }
.usage-heat-wrap, .usage-bars-wrap, .usage-table-wrap { display: grid; min-width: 0; gap: 0.5rem; }
.usage-heat-head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; min-width: 0; }
.usage-heat-head h4, .usage-table-wrap h4 { margin: 0; font-size: 0.8125rem; font-weight: 650; }
.usage-heat-legend { display: inline-flex; align-items: center; gap: 0.25rem; color: var(--fg-muted); font-size: 0.6875rem; }
.usage-heat-legend i { width: 0.625rem; height: 0.625rem; border-radius: 0.1875rem; display: inline-block; }
.usage-heat { display: flex; gap: 3px; min-width: 0; overflow-x: auto; overscroll-behavior-x: contain; padding-bottom: 0.25rem; scrollbar-width: thin; }
.usage-heat-week { display: grid; grid-template-rows: repeat(7, 0.875rem); gap: 3px; flex: none; }
.usage-heat-week button { width: 0.875rem; height: 0.875rem; padding: 0; border: 0; border-radius: 0.1875rem; cursor: pointer; transition: transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-heat-week button:hover { outline: 1px solid var(--fg-muted); }
.usage-heat-week button:active { transform: scale(0.9); }
.usage-heat-week button.selected { outline: 2px solid var(--accent); outline-offset: 1px; }
.usage-heat-week button.future { cursor: default; }
.usage-heat-week button.future::before { content: ""; }
.level-0 { background: var(--fill-track); }
.level-1 { background: color-mix(in srgb, var(--accent) 28%, var(--fill-track)); }
.level-2 { background: color-mix(in srgb, var(--accent) 48%, var(--fill-track)); }
.level-3 { background: color-mix(in srgb, var(--accent) 68%, var(--fill-track)); }
.level-4 { background: var(--accent); }
.usage-legend { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.375rem 0.5rem; color: var(--fg-muted); font-size: 0.6875rem; }
.usage-legend i { width: 0.625rem; height: 0.625rem; border-radius: 0.1875rem; display: inline-block; }
.seg-input { background: var(--accent); }
.seg-output { background: color-mix(in srgb, var(--accent) 55%, white 10%); }
.seg-cache { background: #7c8db0; }
.seg-thinking { background: #b08d7c; }
.usage-bars { display: flex; align-items: end; gap: 4px; min-width: 0; min-height: 8.5rem; overflow-x: auto; overscroll-behavior-x: contain; padding-bottom: 0.25rem; }
.usage-bar { display: grid; grid-template-rows: 1fr auto; justify-items: center; gap: 0.25rem; flex: 1 0 1.75rem; min-width: 1.75rem; height: 8.5rem; padding: 0.375rem 0.125rem; border: 0; border-radius: 0.5rem; background: transparent; color: var(--fg-muted); font: inherit; cursor: pointer; }
.usage-bar:hover { background: var(--fill-hover); }
.usage-bar-stack { display: flex; flex-direction: column-reverse; justify-content: flex-start; align-items: stretch; width: 100%; height: 100%; min-height: 0; border-radius: 0.25rem; overflow: hidden; background: var(--fill-track); }
.usage-bar-stack i { display: block; width: 100%; }
.usage-bars small { font-size: 0.5625rem; font-variant-numeric: tabular-nums; white-space: nowrap; }
.usage-table-wrap { overflow-x: auto; overscroll-behavior-x: contain; }
.usage-table { width: 100%; min-width: 26rem; border-collapse: collapse; font-size: 0.75rem; font-variant-numeric: tabular-nums; }
.usage-table th, .usage-table td { padding: 0.375rem 0.5rem; text-align: left; border-bottom: 1px solid var(--hairline); white-space: nowrap; }
.usage-table th { color: var(--fg-muted); font-weight: 600; }
.usage-thread-link { border: 0; background: transparent; color: var(--accent); padding: 0; font: inherit; font-weight: 650; cursor: pointer; max-width: 12rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
.usage-open-thread { min-height: 1.75rem; border: 1px solid var(--hairline-strong); border-radius: 999px; background: transparent; color: var(--fg); padding: 0 0.625rem; font: inherit; font-size: 0.75rem; font-weight: 650; cursor: pointer; white-space: nowrap; }
.usage-empty, .usage-unavailable { margin: 0; border-radius: 0.625rem; padding: 0.5rem 0.625rem; font-size: 0.8125rem; line-height: 1.45; }
.usage-empty { color: var(--fg-muted); }
.usage-unavailable { border: 1px solid var(--hairline); background: var(--fill-track); color: var(--fg-muted); }
.usage-error { margin: 0; border-radius: 0.625rem; background: color-mix(in srgb, var(--danger) 12%, transparent); color: var(--danger); padding: 0.5rem 0.625rem; font-size: 0.8125rem; }
.spinning { animation: usage-spin 900ms linear infinite; }
@keyframes usage-spin { to { transform: rotate(360deg); } }
@media (max-width: 640px) {
  .usage-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .usage-table { min-width: 22rem; }
}
@media (pointer: coarse) {
  .usage-refresh, .usage-segments button, .usage-field input, .usage-field select, .usage-selected-day button, .usage-open-thread { min-width: 44px; min-height: 44px; }
  /* Heat cells stay visually compact but gain a 44px hit area on coarse
     pointers; the grid scrolls horizontally inside its own wrap so the
     page never overflows at narrow widths. Only the inner chip carries a
     hover/selected ring — the 44px frame itself stays ring-free. */
  .usage-heat { padding-bottom: 0.5rem; }
  .usage-heat-week { grid-template-rows: repeat(7, 44px); }
  .usage-heat-week button { width: 44px; height: 44px; border-radius: 0.625rem; background: transparent; position: relative; }
  .usage-heat-week button::after { content: ""; position: absolute; inset: 50% auto auto 50%; width: 0.875rem; height: 0.875rem; border-radius: 0.1875rem; transform: translate(-50%, -50%); }
  .usage-heat-week button.level-0::after { background: var(--fill-track); }
  .usage-heat-week button.level-1::after { background: color-mix(in srgb, var(--accent) 28%, var(--fill-track)); }
  .usage-heat-week button.level-2::after { background: color-mix(in srgb, var(--accent) 48%, var(--fill-track)); }
  .usage-heat-week button.level-3::after { background: color-mix(in srgb, var(--accent) 68%, var(--fill-track)); }
  .usage-heat-week button.level-4::after { background: var(--accent); }
  .usage-heat-week button:hover { outline: none; }
  .usage-heat-week button:hover::after { outline: 1px solid var(--fg-muted); }
  .usage-heat-week button.selected { outline: none; }
  .usage-heat-week button.selected::after { outline: 2px solid var(--accent); outline-offset: 1px; }
  .usage-heat-week button.future { opacity: 0.45; }
  .usage-heat-week button.future:hover::after { outline: none; }
  .usage-thread-link { min-height: 44px; padding: 0.625rem 0; }
}
@media (prefers-reduced-motion: reduce) {
  .spinning { animation: none; }
  .usage-refresh, .usage-segments button, .usage-heat-week button { transition: none; }
  .usage-refresh:active:not(:disabled), .usage-segments button:active:not(:disabled), .usage-heat-week button:active { transform: none; }
}
</style>
