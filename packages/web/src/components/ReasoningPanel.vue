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
function lockFold(el: Element): void {
  el.setAttribute("inert", "");
  el.setAttribute("aria-hidden", "true");
}
</script>

<template>
  <div class="reasoning-panel text-xs" :data-state="streaming ? 'streaming' : 'done'">
    <button
      type="button"
      data-test="reasoning-toggle"
      class="work-header group flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg"
      :aria-expanded="open"
      @click="toggle"
    >
      <Brain :size="13" class="shrink-0 transition-colors" :class="streaming ? 'text-accent' : 'text-fg-muted group-hover:text-fg'" />
      <span class="shrink-0 font-medium transition-colors" :class="streaming ? 'shimmer-text text-accent-text' : ''">{{ streaming ? t("reasoning.reasoningStreaming") : t("reasoning.reasoning") }}</span>
      <span v-if="streaming" data-test="reasoning-shimmer" class="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none" aria-hidden="true" />
      <span class="ml-auto inline-flex min-w-0 shrink-0 items-center gap-1.5">
        <span v-if="durationLabel" class="font-mono text-[11px] tabular-nums">{{ durationLabel }}</span>
        <ChevronRight :size="12" class="work-chevron shrink-0 opacity-60" :class="{ 'is-open': open }" />
      </span>
    </button>
    <Transition name="work-fold" @before-leave="lockFold">
      <div v-if="open" class="work-fold">
        <div class="work-fold-inner">
          <p data-test="reasoning-body" class="work-body work-body-text my-0.5 pl-7 pr-2 text-[12.5px] leading-[1.6] text-fg-muted">
            {{ reasoning }}
          </p>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.reasoning-panel {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  contain: inline-size;
}
.reasoning-panel .work-header {
  min-width: 0;
  max-width: 100%;
}
.work-chevron {
  transition: transform var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.work-chevron.is-open {
  transform: rotate(90deg);
}
.work-body-text {
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  word-break: break-word;
}
.work-fold {
  display: grid;
  grid-template-rows: 1fr;
  min-width: 0;
  max-width: 100%;
}
.work-fold-inner {
  min-width: 0;
  max-width: 100%;
  min-height: 0;
  overflow: hidden;
}
.work-fold-enter-active,
.work-fold-leave-active {
  overflow: hidden;
  transition: grid-template-rows var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), opacity var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  transform-origin: top left;
}
.work-fold-enter-from,
.work-fold-leave-to {
  grid-template-rows: 0fr;
  opacity: 0;
}
@media (pointer: coarse) {
  .work-header {
    min-height: 2.75rem;
  }
}
@media (max-width: 640px) {
  .work-header {
    min-height: 2rem;
    padding-top: 0.25rem;
    padding-bottom: 0.25rem;
  }
}
@media (prefers-reduced-motion: reduce) {
  .work-header,
  .work-chevron,
  .work-fold-enter-active,
  .work-fold-leave-active {
    transition: none;
  }
}
</style>
