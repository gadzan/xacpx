<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { MoreHorizontal } from "lucide-vue-next";

/** One metadata micro-chip strip, shared by the split workbench's Session and Bot
 *  columns so both rows are pixel-identical (height, chip style, overflow
 *  behaviour). Fixed 28px row, forced to a single line: a chip strip that wraps
 *  would push every column to a different height.
 *
 *  Overflow is never a hard cut:
 *  - static: the scrolling side fades out with a `mask-image` gradient;
 *  - wheel/trackpad: a vertical wheel scrolls the chips sideways (and only when
 *    there is room, so a track at its end still scrolls the conversation);
 *  - hover (200ms) or the trailing ⋯ button opens the full content in a popover
 *    teleported to <body>, where every field is readable and clickable.
 *
 *  NO `backdrop-filter` here on purpose: it would make this row the containing
 *  block and a stacking context for absolute descendants, trapping the Bot's
 *  TopicSwitcher and the dispatched-session menu inside 28px of header. */
const { t } = useI18n();

// The row is one of two root nodes (the other is the teleported popover), so a
// caller's `data-test` cannot be inherited automatically: it is bound here.
defineOptions({ inheritAttrs: false });

const track = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);
const canScrollLeft = ref(false);
const canScrollRight = ref(false);
const popoverOpen = ref(false);
const popoverStyle = ref<Record<string, string>>({ visibility: "hidden" });

const FADE_PX = 16;
const OPEN_DELAY_MS = 200;
const CLOSE_DELAY_MS = 150;
let hoverTimer = 0;
let leaveTimer = 0;
let observer: ResizeObserver | null = null;

const hasOverflow = computed(() => canScrollLeft.value || canScrollRight.value);

/** Fade only the side that actually has more content, so a strip with one hidden
 *  chip doesn't look like it is cut off on both ends. */
const maskStyle = computed<Record<string, string>>(() => {
  if (!hasOverflow.value) return {} as Record<string, string>;
  const left = canScrollLeft.value ? `${FADE_PX}px` : "0";
  const right = canScrollRight.value ? `${FADE_PX}px` : "0";
  const image = `linear-gradient(to right, transparent 0, #000 ${left}, #000 calc(100% - ${right}), transparent 100%)`;
  return { maskImage: image, WebkitMaskImage: image };
});

function measure(): void {
  const el = track.value;
  if (!el) return;
  canScrollLeft.value = el.scrollLeft > 1;
  canScrollRight.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
}

function onWheel(event: WheelEvent): void {
  const el = track.value;
  if (!el || !hasOverflow.value) return;
  // Only a wheel that is mostly vertical belongs to the chips; a trackpad
  // two-finger swipe already carries its own horizontal delta.
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  const max = el.scrollWidth - el.clientWidth;
  const atEnd = event.deltaY > 0 ? el.scrollLeft >= max - 1 : el.scrollLeft <= 1;
  if (atEnd) return; // let the wheel reach the conversation underneath
  event.preventDefault();
  el.scrollLeft += event.deltaY;
}

// --- full-content popover ----------------------------------------------------
function place(): void {
  const el = track.value;
  const pop = panel.value;
  if (!el || !pop) return;
  const rect = el.getBoundingClientRect();
  const width = Math.min(pop.offsetWidth || 320, window.innerWidth - 16);
  const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - pop.offsetHeight - 8));
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  popoverStyle.value = { top: `${top}px`, left: `${left}px`, maxWidth: `${width}px` };
}

function openNow(): void {
  clearTimeout(leaveTimer);
  clearTimeout(hoverTimer);
  popoverOpen.value = true;
  void nextTick(place);
}

function togglePopover(): void {
  if (popoverOpen.value) {
    clearTimeout(hoverTimer);
    clearTimeout(leaveTimer);
    popoverOpen.value = false;
    return;
  }
  openNow();
}

function requestOpen(): void {
  clearTimeout(leaveTimer);
  // Only a strip that actually hides content offers the full view: a fully
  // readable strip must not pop anything on hover.
  if (popoverOpen.value || !hasOverflow.value) return;
  hoverTimer = window.setTimeout(openNow, OPEN_DELAY_MS);
}

/** The pointer entered the panel from the strip: travelling between the two
 *  must not close it. Unlike `requestOpen`, this never starts the open timer —
 *  the panel only opens from an overflowing strip (or the ⋯ trigger). */
function cancelClose(): void {
  clearTimeout(hoverTimer);
  clearTimeout(leaveTimer);
}

/** The pointer left both the strip and the panel: give it a beat to come back
 *  before closing, so travelling between the two never flickers. */
function requestClose(): void {
  clearTimeout(hoverTimer);
  clearTimeout(leaveTimer);
  leaveTimer = window.setTimeout(() => { popoverOpen.value = false; }, CLOSE_DELAY_MS);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  clearTimeout(hoverTimer);
  clearTimeout(leaveTimer);
  popoverOpen.value = false;
}

/** A scroll anywhere else re-anchors the page under the popover, so it closes.
 *  Scrolling the strip (or the popover itself) is the user reading, not moving. */
function onWindowScroll(event: Event): void {
  const target = event.target as Node | null;
  if (target && (track.value?.contains(target) || panel.value?.contains(target))) return;
  popoverOpen.value = false;
}

onMounted(() => {
  measure();
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(measure);
    if (track.value) observer.observe(track.value);
  }
  window.addEventListener("resize", measure);
  window.addEventListener("scroll", onWindowScroll, true);
  document.addEventListener("keydown", onKeydown, true);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener("resize", measure);
  window.removeEventListener("scroll", onWindowScroll, true);
  document.removeEventListener("keydown", onKeydown, true);
  clearTimeout(hoverTimer);
  clearTimeout(leaveTimer);
});
</script>

<template>
  <!-- `hidden lg:flex`: below lg the pane's own mobile top bar owns this metadata. -->
  <div v-bind="$attrs" class="hidden h-7 shrink-0 items-center gap-1.5 border-b border-hairline bg-surface px-2.5 lg:flex">
    <div v-if="$slots.leading" class="flex shrink-0 items-center">
      <slot name="leading" />
    </div>
    <div ref="track" data-test="overflow-track"
         class="no-scrollbar flex flex-nowrap min-w-0 flex-1 items-center gap-1 overflow-x-auto"
         :style="maskStyle"
         @wheel="onWheel"
         @scroll="measure"
         @mouseenter="requestOpen"
         @mouseleave="requestClose">
      <slot />
    </div>
    <div class="flex shrink-0 items-center gap-0.5">
      <button v-if="hasOverflow" type="button" data-test="overflow-trigger"
              class="grid h-5 w-5 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg"
              :aria-label="t('split.moreDetails')" :title="t('split.moreDetails')"
              :aria-expanded="popoverOpen"
              @click="togglePopover"><MoreHorizontal :size="12" /></button>
      <slot name="trailing" />
    </div>
  </div>
  <Teleport to="body">
    <div v-if="popoverOpen" ref="panel" data-test="overflow-popover"
         class="fixed z-40 max-w-[min(28rem,calc(100vw-16px))] rounded-lg border border-hairline bg-raised p-2 shadow-float"
         :style="popoverStyle"
         @mouseenter="cancelClose"
         @mouseleave="requestClose">
      <slot name="popover" />
    </div>
  </Teleport>
</template>
