<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Brain, Check, CircleAlert, CirclePause, Clock3, LoaderCircle } from "lucide-vue-next";
import { useI18n } from "vue-i18n";

type LiveTurnStatus = "running" | "thinking" | "executing" | "waiting" | "interrupted" | "failed" | "completed";

const props = defineProps<{
  startedAt?: string;
  label?: string;
  /** Explicit live phase. Kept optional so the sidebar's compact elapsed pill
   *  keeps its existing layout when a caller has only a start time. */
  status?: LiveTurnStatus;
  /** Keep the sidebar's elapsed-first pill while still carrying the phase in
   *  its icon, colour and accessible label. */
  compact?: boolean;
  /** Optional BCP-47/UI locale override for the built-in phase labels. */
  locale?: string;
  /** Group/Bot output can name the live speaker without opening a second row. */
  speaker?: string;
}>();

const { locale: i18nLocale } = useI18n();
const resolvedLocale = computed(() => props.locale ?? String(i18nLocale.value ?? "en"));
const zh = computed(() => resolvedLocale.value.toLowerCase().startsWith("zh"));

const phase = computed<LiveTurnStatus>(() => props.status ?? "running");
const phaseLabels = computed<Record<LiveTurnStatus, string>>(() => zh.value
  ? {
      running: "运行中",
      thinking: "思考中",
      executing: "执行中",
      waiting: "等待审批",
      interrupted: "已中断",
      failed: "失败",
      completed: "已完成",
    }
  : {
      running: "Running",
      thinking: "Thinking",
      executing: "Executing",
      waiting: "Waiting for approval",
      interrupted: "Interrupted",
      failed: "Failed",
      completed: "Completed",
    });
const phaseLabel = computed(() => props.label?.trim() || phaseLabels.value[phase.value]);
const active = computed(() => phase.value === "running"
  || phase.value === "thinking"
  || phase.value === "executing"
  || phase.value === "waiting");
const statusIcon = computed(() => {
  if (phase.value === "thinking") return Brain;
  if (phase.value === "executing") return LoaderCircle;
  if (phase.value === "waiting") return Clock3;
  if (phase.value === "interrupted") return CirclePause;
  if (phase.value === "failed") return CircleAlert;
  if (phase.value === "completed") return Check;
  return null;
});

const now = ref(Date.now());
let timer: number | undefined;

function startTime(): number | null {
  const started = Date.parse(props.startedAt ?? "");
  if (!Number.isFinite(started) || started > now.value) return null;
  return started;
}

const elapsed = computed(() => {
  const started = startTime();
  if (started === null) return null;
  const seconds = Math.max(0, Math.floor((now.value - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
});

/** When a caller names the phase, the label is the story and elapsed is
 *  supporting detail. Without one, keep the sidebar's compact "5s" pill. */
const showPhase = computed(() => props.status !== undefined && !props.compact);
const primary = computed(() => showPhase.value ? phaseLabel.value : (elapsed.value ?? phaseLabel.value));
const showElapsed = computed(() => props.status !== undefined && !props.compact && elapsed.value !== null);
const accessibleLabel = computed(() => {
  if (elapsed.value === null) return phaseLabel.value;
  return zh.value
    ? `${phaseLabel.value}，已用时 ${elapsed.value}`
    : `${phaseLabel.value}, ${elapsed.value} elapsed`;
});
const hoverLabel = computed(() => [phaseLabel.value, elapsed.value].filter(Boolean).join(" · "));

function tick(): void {
  now.value = Date.now();
}

function syncTimer(): void {
  tick();
  const shouldTick = startTime() !== null;
  if (shouldTick && timer === undefined) timer = window.setInterval(tick, 1000);
  if (!shouldTick && timer !== undefined) {
    window.clearInterval(timer);
    timer = undefined;
  }
}

watch(() => props.startedAt, syncTimer);
onMounted(syncTimer);
onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer);
});
</script>

<template>
  <span
    class="live-turn-row inline-flex max-w-full min-w-0 shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] leading-none"
    data-test="live-turn-row"
    :data-status="phase"
    role="status"
    aria-live="polite"
    aria-atomic="true"
    :aria-label="accessibleLabel"
    :title="hoverLabel"
  >
    <span v-if="speaker" class="live-turn-speaker shrink-0 truncate" :title="speaker">{{ speaker }}</span>
    <span class="live-turn-indicator inline-flex shrink-0 items-center justify-center" aria-hidden="true">
      <span v-if="phase === 'running'" class="live-turn-dot" :class="{ 'live-turn-pulse': active }" />
      <component v-else-if="statusIcon" :is="statusIcon" :size="11" class="live-turn-icon" :class="{ 'live-turn-pulse': active && phase !== 'executing', 'is-spinning': phase === 'executing' }" />
    </span>
    <span class="live-turn-text min-w-0 truncate">{{ primary }}</span>
    <span v-if="showElapsed" class="live-turn-separator shrink-0" aria-hidden="true">·</span>
    <span v-if="showElapsed" class="live-turn-elapsed shrink-0" aria-hidden="true">{{ elapsed }}</span>
  </span>
</template>

<style scoped>
.live-turn-row {
  max-width: 100%;
  gap: 0.3125rem;
  border: 1px solid transparent;
  font-family: var(--font-mono);
  font-size: 0.625rem;
  letter-spacing: 0.01em;
  transition: color var(--dur-base) var(--ease), background-color var(--dur-base) var(--ease), border-color var(--dur-base) var(--ease);
}

.live-turn-row[data-status="running"],
.live-turn-row[data-status="thinking"],
.live-turn-row[data-status="executing"] {
  color: rgb(var(--c-accent-text));
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 12%, transparent);
}

.live-turn-row[data-status="waiting"] {
  color: var(--warning);
  background: color-mix(in srgb, var(--warning) 10%, transparent);
  border-color: color-mix(in srgb, var(--warning) 14%, transparent);
}

.live-turn-row[data-status="interrupted"] {
  color: var(--fg-muted);
  background: var(--fill-hover);
  border-color: var(--hairline);
}

.live-turn-row[data-status="failed"] {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border-color: color-mix(in srgb, var(--danger) 14%, transparent);
}

.live-turn-row[data-status="completed"] {
  color: var(--success);
  background: color-mix(in srgb, var(--success) 10%, transparent);
  border-color: color-mix(in srgb, var(--success) 14%, transparent);
}

.live-turn-speaker {
  max-width: 7rem;
  color: currentColor;
  opacity: 0.72;
}

.live-turn-speaker::after {
  content: "·";
  margin-inline-start: 0.3125rem;
  opacity: 0.65;
}

.live-turn-indicator {
  width: 0.6875rem;
  height: 0.6875rem;
}

.live-turn-dot {
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 999px;
  background: currentColor;
}

.live-turn-icon {
  flex: none;
}

.live-turn-icon.is-spinning {
  animation: live-turn-spin 1s linear infinite;
}

@keyframes live-turn-spin {
  to { transform: rotate(1turn); }
}

.live-turn-text {
  font-family: inherit;
}

.live-turn-separator {
  opacity: 0.45;
}

.live-turn-elapsed {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  opacity: 0.75;
}

.live-turn-pulse {
  animation: live-turn-breathe 1.8s ease-in-out infinite;
}

@keyframes live-turn-breathe {
  0%, 100% { opacity: 0.48; transform: scale(0.86); }
  50% { opacity: 1; transform: scale(1.08); }
}

@media (pointer: coarse) {
  .live-turn-row {
    min-height: 1.75rem;
    padding-inline: 0.5rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .live-turn-row {
    transition: none;
  }
  .live-turn-pulse,
  .live-turn-icon.is-spinning {
    animation: none;
    opacity: 1;
    transform: none;
  }
}
</style>
