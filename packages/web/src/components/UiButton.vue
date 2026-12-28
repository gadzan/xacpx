<script setup lang="ts">
import { ref } from "vue";
import { LoaderCircle } from "lucide-vue-next";

// One button for the whole board: four variants, two visual sizes, and a hit
// area that grows to 44px on coarse pointers (the visual height stays 28/32).
//
// Pressing it moves it: a 2% inward scale over the shared 150ms curve, so the
// control answers the pointer before the action lands. Under reduced motion the
// scale is dropped and only the fill changes.
//
// The sizes are the VISUAL surface. `mobile-block` is the dialog-footer shape
// (full-width and 44 tall below lg, compact from lg) that the small forms use;
// it is a layout choice, not a size.
const props = withDefaults(defineProps<{
  variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
  size?: "sm" | "md";
  disabled?: boolean;
  /** Keep the control inert and show a small progress spinner without changing its label. */
  busy?: boolean;
  type?: "button" | "submit" | "reset";
  /** Stretch to the row and grow to touch height below lg. */
  mobileBlock?: boolean;
}>(), {
  variant: "primary",
  size: "md",
  disabled: false,
  busy: false,
  type: "button",
  mobileBlock: false,
});

const VARIANTS: Record<NonNullable<typeof props.variant>, string> = {
  // Scheme A: a flat ink fill at zero shadow — the ink itself carries the
  // weight, and hover is a lightness step, never a sheen or a tinted shadow.
  primary: "bg-accent text-on-accent hover:bg-accent-hover disabled:opacity-40",
  // Secondary is a frosted wafer: translucent, hairline-edged, with a
  // specular top edge. On the raised workbench a solid white pill vanishes.
  secondary: "border border-hairline bg-raised/75 text-fg shadow-btn-raised backdrop-blur-sm hover:bg-raised disabled:opacity-40 dark:bg-white/[0.06] dark:hover:bg-white/[0.11]",
  ghost: "text-fg-muted hover:bg-fill-hover hover:text-fg active:bg-fill-strong disabled:opacity-40",
  danger: "bg-danger text-on-danger hover:bg-danger/90 disabled:opacity-40",
  "danger-ghost": "border border-transparent text-danger-text hover:border-danger/20 hover:bg-danger/10 disabled:opacity-40",
};
const SIZES: Record<NonNullable<typeof props.size>, string> = {
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3 text-ui",
};

// The element, for callers that manage focus themselves (a confirm's safe
// default, a hit-area measurement). A template ref on a component yields the
// instance, not the node.
const el = ref<HTMLButtonElement | null>(null);
defineExpose({ el });
</script>

<template>
  <button
    ref="el"
    :type="type"
    :disabled="disabled || busy"
    :aria-busy="busy ? true : undefined"
    :data-busy="busy ? true : undefined"
    class="ui-button inline-flex shrink-0 items-center justify-center gap-1.5 rounded-btn font-medium transition-[transform,background-color,border-color,box-shadow,color] duration-150 ease-ui active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-not-allowed [@media(pointer:coarse)]:min-h-11"
    :class="[
      VARIANTS[variant],
      SIZES[size],
      mobileBlock ? 'h-11 flex-1 lg:h-8 lg:flex-none' : '',
      props.busy ? 'cursor-progress' : '',
    ]"
  >
    <LoaderCircle v-if="busy" :size="14" class="ui-button-spinner animate-spin motion-reduce:animate-none" aria-hidden="true" />
    <slot />
  </button>
</template>

<style scoped>
/* Outline, not box-shadow: filled buttons carry their own shadow and would
   overwrite Tailwind's composed ring shadow. The offset keeps the ring legible
   on every fill without changing the control's footprint. */
.ui-button:focus-visible { outline: 2px solid rgb(var(--c-focus)); outline-offset: 2px; }
/* Busy is a disabled state with progress still legible; the static spinner and
   a slightly stronger opacity keep it from reading as an ordinary disabled row. */
.ui-button[data-busy] { opacity: 0.72; }
.ui-button[data-busy] .ui-button-spinner { opacity: 1; }
</style>
