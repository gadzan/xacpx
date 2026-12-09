<script setup lang="ts">
/**
 * The one switch in the app: a 44x26 track inside a 44x44 transparent hit disc.
 * The knob keeps a 3px inset on both sides in both states — 44 - 2*3 - 20 = 18px
 * of travel — so the dot never drifts toward one edge as it toggles.
 *
 * The travel is a transform on a fixed `left: 3px`, not an animated `left`: the
 * knob is composited while it slides, so the toggle never re-lays-out the row
 * around it (a track whose left moves relayouts on every frame).
 */
const props = defineProps<{
  checked: boolean;
  /** Accessible name; the switch carries no visible text. */
  label: string;
  disabled?: boolean;
  busy?: boolean;
  /** Dims the control when a tap cannot change it for a reason other than `disabled`. */
  muted?: boolean;
  testId?: string;
}>();
const emit = defineEmits<{ toggle: [] }>();

function onClick(): void {
  if (props.disabled || props.busy) return;
  emit("toggle");
}
</script>

<template>
  <button type="button" role="switch" :data-test="props.testId" :aria-checked="props.checked"
          :aria-label="props.label" :aria-busy="props.busy" :disabled="props.disabled"
          class="ui-switch relative h-[26px] w-11 shrink-0 rounded-full disabled:cursor-not-allowed disabled:opacity-60"
          :class="{ 'is-busy': props.busy }"
          @click="onClick">
    <span class="ui-switch-track relative block h-[26px] w-[44px] rounded-full transition-colors duration-150 ease-ui motion-reduce:transition-none"
          :class="[props.checked ? 'bg-accent' : 'bg-fill-track', props.muted ? 'opacity-60' : '']">
      <span class="ui-switch-knob absolute left-[3px] top-[3px] block h-5 w-5 rounded-full bg-raised shadow-press transition-transform duration-150 ease-ui motion-reduce:transition-none"
            :class="props.checked ? 'translate-x-[18px]' : 'translate-x-0'" />
      <span v-if="props.busy" class="ui-switch-spinner" :style="{ left: props.checked ? '31px' : '13px' }" aria-hidden="true" />
    </span>
  </button>
</template>

<style scoped>
/* The compact desktop track keeps its row height, while a transparent pseudo
   element gives the pointer a full 44px vertical target. Coarse pointers get
   a little extra width as well; the layout around the switch never changes. */
.ui-switch::after {
  content: "";
  position: absolute;
  inset: -9px 0;
  border-radius: 999px;
}
.ui-switch:focus-visible {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: 2px;
}
.ui-switch.is-busy {
  cursor: progress;
}
.ui-switch.is-busy .ui-switch-track {
  opacity: 0.88;
}
.ui-switch-spinner {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  margin: -5px 0 0 -5px;
  border: 2px solid rgb(var(--c-accent) / 0.35);
  border-top-color: rgb(var(--c-accent));
  border-radius: 50%;
  pointer-events: none;
  animation: ui-switch-spin 0.7s linear infinite;
}
@keyframes ui-switch-spin {
  to { transform: rotate(360deg); }
}
@media (pointer: coarse) {
  .ui-switch::after {
    inset: -9px -6px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ui-switch-track,
  .ui-switch-knob {
    transition: none;
  }
  .ui-switch-spinner {
    animation: none;
  }
}
</style>
