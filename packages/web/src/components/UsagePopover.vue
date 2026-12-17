<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, Teleport, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { UsageSnapshot } from "../lib/turn-parts";
import type { CompactAvailability, CompactOutcome } from "../lib/compact-status";
import { useIsMobile } from "../lib/use-dropdown";
import { modalLayers, pushModal } from "../lib/mobile-back";
import MobileSheet from "./MobileSheet.vue";
import UsageBody from "./UsageBody.vue";

const props = defineProps<{
  usage: UsageSnapshot | null;
  /** A plugin may be installed but disabled: show the trace-derived value only. */
  source?: "rpc" | "trace" | "none";
  /** Viewport rect of the trigger; without it the card centers. */
  anchor?: { top: number; left: number; width: number; height: number } | null;
  /** Clicking the trigger itself toggles the popover; it is not "outside". */
  trigger?: HTMLElement | null;
  locale?: string;
  compactAvailability?: CompactAvailability;
  compactReason?: string | null;
  compactBusy?: boolean;
  compactOutcome?: CompactOutcome;
  compactErrorReason?: string | null;
}>();
const emit = defineEmits<{ dismiss: []; compact: [] }>();
const { t } = useI18n();
const isMobile = useIsMobile();
const card = ref<HTMLElement | null>(null);
const style = ref<Record<string, string>>({ visibility: "hidden" });
let frame: number | undefined;
let pointerListenerTimer: ReturnType<typeof setTimeout> | undefined;
let previousFocus: HTMLElement | null = null;
let dismissFromPointer = false;
let leaveFromFocus = false;

function restoreFocus(): void {
  const active = document.activeElement;
  const activeInsideCard = active instanceof Node && Boolean(card.value?.contains(active));
  if (active !== null && active !== document.body && !activeInsideCard) return;
  const target = props.trigger?.isConnected ? props.trigger : previousFocus;
  if (target?.isConnected) target.focus({ preventScroll: true });
}

function restoreFocusAfterPointer(): void {
  const target = props.trigger;
  // The browser's default pointer action can move focus after unmount; restore
  // once the gesture settles unless the user focused another control.
  if (!target) return;
  const restore = () => {
    if (!target.isConnected) return;
    const active = document.activeElement;
    if (active === null || active === document.body) target.focus({ preventScroll: true });
  };
  window.addEventListener("pointerup", () => window.setTimeout(restore, 0), { once: true, capture: true });
  window.setTimeout(restore, 0);
  window.requestAnimationFrame(restore);
}

function reposition(): void {
  frame = undefined;
  const element = card.value;
  if (!element) return;
  const { offsetWidth: width, offsetHeight: height } = element;
  const anchor = props.trigger?.isConnected ? props.trigger.getBoundingClientRect() : props.anchor;
  const { clientWidth: viewportWidth, clientHeight: viewportHeight } = document.documentElement;
  const vw = viewportWidth || window.innerWidth;
  const vh = viewportHeight || window.innerHeight;
  const gutter = 12;
  // The trigger lives at the bottom of the conversation, so prefer opening
  // upward whenever the card would otherwise be clamped over the composer.
  const below = anchor ? vh - (anchor.top + anchor.height) : 0;
  const above = anchor ? anchor.top : 0;
  const openUp = below < height + gutter && above >= below;
  const top = anchor
    ? openUp ? anchor.top - height - 6 : anchor.top + anchor.height + 6
    : (vh - height) / 2;
  const left = anchor?.left ?? (vw - width) / 2;
  style.value = {
    top: `${Math.max(gutter, Math.min(top, vh - height - gutter))}px`,
    left: `${Math.max(gutter, Math.min(left, vw - width - gutter))}px`,
    visibility: "visible",
  };
}

function schedulePosition(): void {
  if (card.value && frame === undefined) frame = window.requestAnimationFrame(reposition);
}

const closePopover = (): void => { emit("dismiss"); };

watch(isMobile, (mobile, _, onCleanup) => {
  if (mobile) return;
  const release = pushModal({ id: "usage-popover", close: closePopover });
  onCleanup(release);
}, { immediate: true });

function isTopmost(): boolean {
  return card.value !== null && modalLayers.value.at(-1)?.close === closePopover;
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented || !isTopmost()) return;
  event.preventDefault();
  emit("dismiss");
}

function onDocPointer(event: PointerEvent): void {
  if (!isTopmost()) return;
  const path = event.composedPath();
  if (path.includes(card.value!) || (props.trigger && path.includes(props.trigger))) return;
  dismissFromPointer = true;
  emit("dismiss");
}

const CARD_FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function focusablesInCard(): HTMLElement[] {
  return card.value ? Array.from(card.value.querySelectorAll<HTMLElement>(CARD_FOCUSABLE)) : [];
}

function dismissFromFocus(): void {
  leaveFromFocus = true;
  emit("dismiss");
}

function onCardFocusOut(event: FocusEvent): void {
  if (isMobile.value) return;
  const next = event.relatedTarget;
  if (!(next instanceof Node)) return;
  if (card.value?.contains(next) || next === props.trigger) return;
  dismissFromFocus();
}

function onCardKeydown(event: KeyboardEvent): void {
  if (isMobile.value || event.key !== "Tab") return;
  const active = document.activeElement;
  if (active !== card.value && !(active instanceof Node && card.value?.contains(active))) return;
  const items = focusablesInCard();
  if (items.length === 0) {
    if (active === card.value) dismissFromFocus();
    return;
  }
  if (event.shiftKey ? active === items[0] || active === card.value : active === items[items.length - 1]) {
    dismissFromFocus();
  }
}

watch(card, (element, _, onCleanup) => {
  if (!element) return;
  reposition();
  if (!isMobile.value) void nextTick(() => {
    if (card.value === element) element.focus({ preventScroll: true });
  });
  if (typeof ResizeObserver === "undefined") return;
  const observer = new ResizeObserver(schedulePosition);
  observer.observe(element);
  onCleanup(() => observer.disconnect());
}, { flush: "post" });
watch(() => [props.anchor, props.trigger], schedulePosition, { flush: "post" });

onMounted(() => {
  const active = document.activeElement;
  previousFocus = active instanceof HTMLElement && active !== document.body ? active : null;
  window.addEventListener("keydown", onKey);
  window.addEventListener("resize", schedulePosition);
  window.addEventListener("scroll", schedulePosition, { capture: true, passive: true });
  // Arm after the opening gesture has finished bubbling.
  pointerListenerTimer = setTimeout(() => {
    document.addEventListener("pointerdown", onDocPointer, true);
  }, 0);
});
onBeforeUnmount(() => {
  if (!leaveFromFocus) {
    restoreFocus();
    if (dismissFromPointer) restoreFocusAfterPointer();
  }
  if (frame !== undefined) window.cancelAnimationFrame(frame);
  clearTimeout(pointerListenerTimer);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("resize", schedulePosition);
  window.removeEventListener("scroll", schedulePosition, true);
  document.removeEventListener("pointerdown", onDocPointer, true);
});
</script>

<template>
  <MobileSheet
    v-if="isMobile"
    :title="t('chat.usage.contextWindow')"
    test-id="usage-sheet"
    :locale="locale"
    @close="emit('dismiss')"
  >
    <div
      class="usage-sheet-region"
      data-sheet-initial-focus
      tabindex="0"
      role="region"
      :aria-label="t('chat.usage.contextWindow')"
    >
      <UsageBody
        :usage="usage"
        :source="source"
        :show-title="false"
        :compact-availability="compactAvailability"
        :compact-reason="compactReason"
        :compact-busy="compactBusy"
        :compact-outcome="compactOutcome"
        :compact-error-reason="compactErrorReason"
        @compact="emit('compact')"
      />
    </div>
  </MobileSheet>
  <Teleport v-else to="body">
    <div
      ref="card"
      class="usage-popover thin-scroll"
      :style="style"
      role="dialog"
      tabindex="0"
      :aria-label="t('chat.usage.contextWindow')"
      @focusout="onCardFocusOut"
      @keydown="onCardKeydown"
    >
      <UsageBody
        :usage="usage"
        :source="source"
        :compact-availability="compactAvailability"
        :compact-reason="compactReason"
        :compact-busy="compactBusy"
        :compact-outcome="compactOutcome"
        :compact-error-reason="compactErrorReason"
        @compact="emit('compact')"
      />
    </div>
  </Teleport>
</template>

<style scoped>
.usage-sheet-region { min-width: 0; outline: none; }
.usage-sheet-region:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; border-radius: var(--r-btn); }
.usage-popover { position: fixed; z-index: 60; box-sizing: border-box; width: min(23rem, calc(100vw - 1.5rem)); max-height: calc(100dvh - 1.5rem); overflow: auto; overscroll-behavior: contain; border: 1px solid var(--hairline); border-radius: var(--r-card); background: rgb(var(--c-raised)); box-shadow: var(--shadow-pop); padding: 1rem; color: var(--fg); font-size: .8125rem; outline: none; animation: usage-popover-pop var(--dur-fast, 140ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.usage-popover:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@keyframes usage-popover-pop { from { transform: scale(0.96) translateY(-4px); opacity: 0; } to { transform: scale(1) translateY(0); opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .usage-popover { animation: none; }
}
</style>
