<script lang="ts">
/** Every tooltip currently on screen. Escape closes all of them together, so one
 *  instance's stopImmediatePropagation cannot strand a sibling tooltip visible. */
const openTooltips = new Set<() => void>();
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref } from "vue";
import { computeCalloutPlacement } from "../lib/fue-placement";

// Small hover/focus tooltip (relay-web redesign §G): bg-fg text-bg, shown after
// a 300ms hover or on keyboard focus; on touch, a tap shows it for 2s. Used for
// the session-list cold-start hint (an SVG `title` never shows on touch).
// The bubble is teleported to <body> with fixed positioning, so an overflow-hidden
// ancestor (e.g. the sidebar row's swipe clip layer) can never clip it.
// While visible it follows its anchor: any scroll (capture phase, so nested
// scrollers count) or resize re-runs placement once per animation frame; it flips
// to the opposite side when the preferred one doesn't fit, clamps horizontally
// 8px inside the viewport, and hides once the anchor leaves the viewport.
const props = withDefaults(defineProps<{ text: string; placement?: "top" | "bottom" }>(), {
  placement: "bottom",
});

const GAP = 8;
/** Keep the bubble and its arrow this far from the viewport edges. */
const VIEWPORT_MARGIN = 8;
/** Keep the arrow this far from the bubble's rounded corners when clamped. */
const ARROW_INSET = 8;

const visible = ref(false);
const anchor = ref<HTMLElement | null>(null);
const bubble = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0, side: "below" as "above" | "below", arrowLeft: null as number | null });
let hoverTimer: ReturnType<typeof setTimeout> | null = null;
let touchTimer: ReturnType<typeof setTimeout> | null = null;
let frame: number | null = null;
let tracking = false;
let listening = false;

function clearTimers(): void {
  if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
  if (touchTimer) { clearTimeout(touchTimer); touchTimer = null; }
}

function reposition(): void {
  const a = anchor.value;
  if (!a || !visible.value) return;
  const r = a.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // jsdom reports a zero rect for every element; only measured geometry may
  // prove the anchor scrolled off-screen.
  const measurable = r.width > 0 || r.height > 0;
  if (measurable && (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw)) {
    hide();
    return;
  }
  const b = bubble.value?.getBoundingClientRect();
  const size = { width: b?.width ?? 0, height: b?.height ?? 0 };
  const p = computeCalloutPlacement(
    { top: r.top, left: r.left, width: r.width, height: r.height },
    size,
    { width: vw, height: vh },
    GAP,
    props.placement === "top" ? "above" : "below",
  );
  // Point the arrow at the anchor's center even when the bubble is clamped.
  const arrowLeft = size.width > 0
    ? Math.min(Math.max(r.left + r.width / 2 - p.left, ARROW_INSET), size.width - ARROW_INSET)
    : null;
  // The placement math flips sides and clamps horizontally; finish the job by
  // clamping vertically too, so a tall bubble near the bottom never leaves the
  // viewport when neither side has enough room.
  const maxTop = Math.max(VIEWPORT_MARGIN, vh - size.height - VIEWPORT_MARGIN);
  const top = Math.min(Math.max(VIEWPORT_MARGIN, p.top), maxTop);
  pos.value = { left: p.left, top, side: p.placement, arrowLeft };
}

function schedule(): void {
  if (frame !== null) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    reposition();
  });
}

function startTracking(): void {
  if (tracking) return;
  tracking = true;
  window.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule, { passive: true });
}

function stopTracking(): void {
  if (!tracking) return;
  tracking = false;
  window.removeEventListener("scroll", schedule, { capture: true });
  window.removeEventListener("resize", schedule);
  if (frame !== null) { cancelAnimationFrame(frame); frame = null; }
}

function show(): void {
  visible.value = true;
  openTooltips.add(hide);
  startListening();
  startTracking();
  reposition();
  // Re-place once the bubble has rendered and can be measured.
  void nextTick(reposition);
}
function hide(): void {
  openTooltips.delete(hide);
  visible.value = false;
  clearTimers();
  stopListening();
  stopTracking();
}
function startListening(): void {
  if (listening) return;
  listening = true;
  window.addEventListener("pointerdown", onDocumentPointerDown, true);
  window.addEventListener("keydown", onDocumentKeydown, true);
}
function stopListening(): void {
  if (!listening) return;
  listening = false;
  window.removeEventListener("pointerdown", onDocumentPointerDown, true);
  window.removeEventListener("keydown", onDocumentKeydown, true);
}

function coarsePointer(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}
function isCoarseEvent(e: PointerEvent): boolean {
  return e.pointerType === "touch" || e.pointerType === "pen" || coarsePointer();
}
function startTouchWindow(): void {
  clearTimers();
  show();
  touchTimer = setTimeout(() => {
    touchTimer = null;
    hide();
  }, 2000);
}
function onPointerEnter(e: PointerEvent): void {
  // A coarse pointer often emits enter/leave around the same tap. Treat the
  // whole interaction as a two-second tap callout instead of a sticky hover.
  if (isCoarseEvent(e)) {
    startTouchWindow();
    return;
  }
  if (hoverTimer) clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    show();
  }, 300);
}
function onPointerLeave(e: PointerEvent): void {
  // Touch has no hover state to lose. The timer above owns dismissing it; an
  // immediate hide here is what used to make the callout flash and stick.
  if (isCoarseEvent(e)) return;
  if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
  // Keyboard focus keeps the tooltip alive after the pointer leaves; focusout
  // (or Escape) owns that dismissal.
  if (anchor.value?.contains(document.activeElement)) return;
  hide();
}
function onPointerDown(e: PointerEvent): void {
  // Some touch browsers skip pointerenter; the tap itself must still open it.
  if (!isCoarseEvent(e)) return;
  startTouchWindow();
}
function onPointerCancel(): void {
  hide();
}
function onFocusOut(e: FocusEvent): void {
  const next = e.relatedTarget as Node | null;
  if (next && anchor.value?.contains(next)) return;
  hide();
}
function onDocumentPointerDown(e: PointerEvent): void {
  if (!visible.value) return;
  const target = e.target as Node | null;
  if (target && (anchor.value?.contains(target) || bubble.value?.contains(target))) return;
  hide();
}
function onDocumentKeydown(e: KeyboardEvent): void {
  if (e.key !== "Escape" || !visible.value) return;
  // A tooltip is the top-most transient affordance: Escape dismisses every visible
  // tooltip without also closing the dialog that annotates them.
  e.preventDefault();
  e.stopImmediatePropagation();
  for (const closeTooltip of [...openTooltips]) closeTooltip();
}
onBeforeUnmount(() => {
  stopListening();
  clearTimers();
  stopTracking();
  openTooltips.delete(hide);
});
</script>

<template>
  <span ref="anchor" class="relative inline-flex" data-test="tooltip-anchor"
        @pointerenter="onPointerEnter" @pointerleave="onPointerLeave"
        @pointerdown="onPointerDown" @pointercancel="onPointerCancel"
        @focusin="show" @focusout="onFocusOut">
    <slot />
    <Teleport to="body">
      <span v-if="visible" ref="bubble" role="tooltip" data-test="tooltip" :data-placement="pos.side"
            class="tooltip-bubble pointer-events-none fixed z-[90] max-w-[240px] rounded-sm bg-glass-strong px-2 py-1 text-xs leading-[18px] text-fg shadow-glass-float backdrop-blur-glass backdrop-saturate-glass [overflow-wrap:anywhere]"
            :style="{ left: `${pos.left}px`, top: `${pos.top}px`, width: 'max-content', maxWidth: `min(240px, calc(100vw - ${VIEWPORT_MARGIN * 2}px))` }">
        {{ props.text }}
        <span class="absolute h-2 w-2 -translate-x-1/2 rotate-45 bg-glass-strong backdrop-blur-glass backdrop-saturate-glass"
              :class="pos.side === 'above' ? '-bottom-1' : '-top-1'"
              :style="{ left: pos.arrowLeft === null ? '50%' : `${pos.arrowLeft}px` }" />
      </span>
    </Teleport>
  </span>
</template>

<style scoped>
.tooltip-bubble {
  animation: tooltip-in 140ms cubic-bezier(.16, 1, .3, 1);
}
@keyframes tooltip-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .tooltip-bubble {
    animation: none;
  }
}
</style>
