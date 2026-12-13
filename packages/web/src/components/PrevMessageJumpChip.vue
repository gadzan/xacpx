<script setup lang="ts">
import { ArrowUp } from "lucide-vue-next";

const props = defineProps<{
  visible: boolean;
  /** Accessible name, e.g. "Jump to previous message: …". */
  label: string;
  /** Hover preview (the previous message's first line). */
  title?: string;
}>();
const emit = defineEmits<{ jump: [] }>();
</script>

<template>
  <Transition name="ui-float">
    <button
      v-if="visible"
      type="button"
      class="prev-jump-chip"
      data-test="prev-message-jump"
      :aria-label="label"
      :title="title ?? label"
      @click="emit('jump')"
    >
      <ArrowUp :size="14" aria-hidden="true" />
    </button>
  </Transition>
</template>

<style scoped>
.prev-jump-chip {
  position: absolute;
  /* Sits above the centered jump-latest pill so the two never overlap. */
  inset: auto 0 calc(4rem + env(safe-area-inset-bottom, 0px));
  z-index: 2;
  display: grid;
  width: 2.75rem;
  height: 2.75rem;
  place-items: center;
  margin: 0 auto;
  border: 1px solid var(--glass-border);
  border-radius: var(--r-pill);
  background: var(--glass-bg);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-saturate));
  box-shadow: var(--glass-shadow);
  color: var(--fg);
  cursor: pointer;
  transition: background-color var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.prev-jump-chip :deep(svg) { display: block; }
.prev-jump-chip:hover {
  background-image: linear-gradient(var(--fill-hover), var(--fill-hover));
  box-shadow: var(--shadow-pop);
}
.prev-jump-chip:active { transform: scale(0.98); }
.prev-jump-chip:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--accent); }
@media (prefers-reduced-motion: reduce) {
  .prev-jump-chip { transition: none; }
  .prev-jump-chip:active { transform: none; }
}
</style>
