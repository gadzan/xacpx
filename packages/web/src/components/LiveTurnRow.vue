<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps<{
  startedAt?: string;
  label?: string;
}>();

const now = ref(Date.now());
let timer: number | undefined;

const elapsedSeconds = computed(() => {
  const started = Date.parse(props.startedAt ?? "");
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.floor((now.value - started) / 1000));
});

const elapsed = computed(() => {
  const seconds = elapsedSeconds.value;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
});

function tick(): void {
  now.value = Date.now();
}

watch(() => props.startedAt, tick);
onMounted(() => {
  tick();
  timer = window.setInterval(tick, 1000);
});
onBeforeUnmount(() => {
  if (timer !== undefined) window.clearInterval(timer);
});
</script>

<template>
  <span
    class="live-turn-row inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] leading-none text-accent"
    data-test="live-turn-row"
    role="status"
    :aria-label="label"
  >
    <span class="live-turn-pulse h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
    <span>{{ elapsed }}</span>
  </span>
</template>

<style scoped>
.live-turn-pulse {
  animation: live-turn-pulse 1.4s ease-in-out infinite;
}
@keyframes live-turn-pulse {
  0%, 100% { opacity: 0.45; transform: scale(0.82); }
  50% { opacity: 1; transform: scale(1.12); }
}
@media (prefers-reduced-motion: reduce) {
  .live-turn-pulse { animation: none; opacity: 1; }
}
</style>
