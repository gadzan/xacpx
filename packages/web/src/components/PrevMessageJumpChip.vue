<script setup lang="ts">
import { ArrowUp } from "lucide-vue-next";

const props = defineProps<{
  visible: boolean;
  /** Accessible name, e.g. "Jump to previous message: …". */
  label: string;
  /** Hover preview (the previous message's first line). */
  title?: string;
  /**
   * The centered jump-latest pill is on screen. On narrow screens the chip
   * stacks above it (see the 720px rules below) instead of overlapping.
   */
  jumpLatestVisible?: boolean;
}>();
const emit = defineEmits<{ jump: [] }>();
</script>

<template>
  <Transition name="ui-float">
    <button
      v-if="visible"
      type="button"
      class="prev-jump-chip"
      :class="{ 'is-stacked': jumpLatestVisible === true }"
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
  /* Right edge, clear of the latest reply text: a centered chip would sit
     on top of the newest message whenever the jump-latest pill is hidden. */
  inset: auto 0.875rem calc(0.75rem + env(safe-area-inset-bottom, 0px)) auto;
  z-index: 2;
  display: grid;
  width: 2.75rem;
  height: 2.75rem;
  place-items: center;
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
@media (max-width: 720px) {
  /* Bottom-right corner on phones. A toast lifts TranscriptJumpLatest from
     bottom 0.75rem (top edge 3.5rem) to 4.75rem (top edge 7.5rem); the chip
     stays 0.5rem clear of the pill's top edge in both states (3.5rem -> 4rem,
     7.5rem -> 8rem), so neither the pill nor the lifted pill can cover it,
     and with no pill visible it rests in the corner instead of over text.
     `bottom` is never transitioned — the layout box jumps once, like the
     jump-latest pill — so nothing reflows while it plays. */
  .prev-jump-chip.is-stacked { bottom: calc(4rem + env(safe-area-inset-bottom, 0px)); }
  body:has(.global-toast-host .global-toast) .prev-jump-chip {
    bottom: calc(4.75rem + env(safe-area-inset-bottom, 0px));
  }
  body:has(.global-toast-host .global-toast) .prev-jump-chip.is-stacked {
    bottom: calc(8rem + env(safe-area-inset-bottom, 0px));
  }
}
/* Declared after the 720px block so equal-specificity rules there cannot
   re-enable motion under reduced-motion. */
@media (prefers-reduced-motion: reduce) {
  .prev-jump-chip { transition: none; }
  .prev-jump-chip:active { transform: none; }
}
</style>
