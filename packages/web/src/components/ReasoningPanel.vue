<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { Brain, ChevronRight } from "lucide-vue-next";

const props = withDefaults(defineProps<{
  reasoning: string;
  defaultOpen?: boolean;
  streaming?: boolean;
  expanded?: boolean;
}>(), { defaultOpen: false, streaming: false, expanded: undefined });
const emit = defineEmits<{ toggle: [] }>();
const { t } = useI18n();
const localOpen = ref(props.defaultOpen);
const open = computed(() => props.expanded ?? localOpen.value);

/** A live thought has no runtime duration yet, so this panel keeps its own clock. */
const startedAt = ref<number | null>(null);
const elapsedMs = ref(0);
let ticker: ReturnType<typeof setInterval> | undefined;
function stopTicker(): void {
  if (ticker !== undefined) {
    clearInterval(ticker);
    ticker = undefined;
  }
}
watch(() => props.streaming, (streaming) => {
  if (streaming) {
    if (startedAt.value === null) startedAt.value = Date.now();
    if (ticker === undefined) {
      ticker = setInterval(() => { elapsedMs.value = Date.now() - (startedAt.value ?? Date.now()); }, 500);
    }
    return;
  }
  stopTicker();
  if (startedAt.value !== null) elapsedMs.value = Date.now() - startedAt.value;
}, { immediate: true });
onBeforeUnmount(stopTicker);

const elapsedDuration = computed(() => startedAt.value === null ? undefined : elapsedMs.value);
const durationLabel = computed(() => {
  const ms = elapsedDuration.value;
  // Sub-second thoughts read better with no number than with a noisy "0.4s".
  return ms !== undefined && ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : "";
});

function toggle(): void {
  if (props.expanded !== undefined) emit("toggle");
  else localOpen.value = !localOpen.value;
}
</script>

<template>
  <div class="text-xs">
    <button
      type="button"
      data-test="reasoning-toggle"
      class="work-header group flex w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 -mx-1.5 text-left text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg"
      :aria-expanded="open"
      @click="toggle"
    >
      <Brain :size="13" class="shrink-0 transition-colors" :class="streaming ? 'text-accent' : 'text-fg-muted group-hover:text-fg'" />
      <span class="shrink-0 font-medium transition-colors" :class="streaming ? 'shimmer-text text-accent-text' : ''">{{ streaming ? t("reasoning.reasoningStreaming") : t("reasoning.reasoning") }}</span>
      <span v-if="streaming" data-test="reasoning-shimmer" class="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none" aria-hidden="true" />
      <span v-if="durationLabel" class="ml-auto shrink-0 font-mono text-[11px] tabular-nums opacity-70">{{ durationLabel }}</span>
      <ChevronRight :size="12" class="work-chevron shrink-0 opacity-60" :class="[{ 'is-open': open }, durationLabel ? '' : 'ml-auto']" />
    </button>
    <Transition name="work-fold">
      <p v-if="open" data-test="reasoning-body" class="work-body my-1 whitespace-pre-wrap border-l-2 border-hairline py-0.5 pl-3 text-ui leading-relaxed text-fg-muted">
        {{ reasoning }}
      </p>
    </Transition>
  </div>
</template>

<style scoped>
.work-chevron {
  transition: transform 200ms cubic-bezier(.32, .72, 0, 1);
}
.work-chevron.is-open {
  transform: rotate(90deg);
}
.work-fold-enter-active,
.work-fold-leave-active {
  transition: opacity 140ms ease, transform 160ms cubic-bezier(.32, .72, 0, 1);
}
.work-fold-enter-from,
.work-fold-leave-to {
  opacity: 0;
  transform: translateY(-0.125rem);
}
@media (pointer: coarse) {
  .work-header {
    min-height: 2.5rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .work-chevron,
  .work-fold-enter-active,
  .work-fold-leave-active {
    transition: none;
  }
}
</style>
