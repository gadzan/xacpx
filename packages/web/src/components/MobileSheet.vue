<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { Teleport } from "vue";
import { X } from "lucide-vue-next";
import { useModalA11y } from "../lib/use-modal-a11y";
import { modalLayers, navigateBack } from "../lib/mobile-back";

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ title: string; testId?: string; locale?: string; mobileOnly?: boolean; desktop?: boolean }>(), { testId: "mobile-sheet", locale: "en", mobileOnly: true, desktop: false });
const emit = defineEmits<{ close: [] }>();
const panel = ref<HTMLElement | null>(null);
const dragY = ref(0);
const dragging = ref(false);
let startY = 0;
let closed = false;

const label = computed(() => props.locale.startsWith("zh") ? "关闭" : "Close");
function close(): void {
  if (closed) return;
  closed = true;
  emit("close");
}
function requestClose(): void {
  if (closed) return;
  if (modalLayers.value[modalLayers.value.length - 1]?.close === close) {
    navigateBack();
    if (!closed) close();
    return;
  }
  close();
}
function pointerDown(event: PointerEvent): void {
  if (event.isPrimary === false || (event.pointerType === "mouse" && event.button !== 0)) return;
  startY = event.clientY;
  dragY.value = 0;
  dragging.value = true;
  const target = event.currentTarget as HTMLElement | null;
  target?.setPointerCapture?.(event.pointerId);
}
function pointerMove(event: PointerEvent): void {
  if (!dragging.value || event.isPrimary === false) return;
  dragY.value = Math.max(0, event.clientY - startY);
}
function pointerUp(): void {
  if (!dragging.value) return;
  dragging.value = false;
  if (dragY.value > 88) {
    dragY.value = 0;
    requestClose();
    return;
  }
  dragY.value = 0;
}
function pointerCancel(): void {
  dragging.value = false;
  dragY.value = 0;
}
onBeforeUnmount(() => { dragging.value = false; });
useModalA11y(panel, close, {
  mobileOnly: props.mobileOnly,
  initialFocus: () => panel.value?.querySelector<HTMLElement>("[data-sheet-initial-focus]") ?? null,
});
</script>

<template>
  <Teleport to="body">
    <div class="mobile-sheet-backdrop" :class="{ 'is-desktop': desktop }" data-test="sheet-backdrop" @click="requestClose" />
    <section
      ref="panel"
      v-bind="$attrs"
      class="mobile-sheet-panel"
      :class="{ dragging, 'is-desktop': desktop }"
      :style="dragY ? { transform: `translateY(${dragY}px)` } : undefined"
      :data-test="testId"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      tabindex="-1"
    >
      <div
        class="mobile-sheet-grabber"
        data-test="sheet-grabber"
        aria-hidden="true"
        @pointerdown="pointerDown"
        @pointermove="pointerMove"
        @pointerup="pointerUp"
        @pointercancel="pointerCancel"
      ><span /></div>
      <header class="mobile-sheet-header">
        <h2>{{ title }}</h2>
        <button type="button" data-test="sheet-close" :aria-label="label" @click="requestClose"><X :size="18" /></button>
      </header>
      <div class="mobile-sheet-body thin-scroll"><slot /></div>
    </section>
  </Teleport>
</template>

<style scoped>
.mobile-sheet-backdrop { position: fixed; inset: 0; z-index: 80; background: color-mix(in srgb, var(--bg) 58%, transparent); backdrop-filter: blur(4px); animation: mobile-sheet-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)); }
.mobile-sheet-backdrop.is-desktop { background: color-mix(in srgb, var(--bg) 45%, transparent); backdrop-filter: blur(2px); }
.mobile-sheet-panel { position: fixed; inset: auto 0 0; z-index: 81; display: flex; width: 100%; max-height: min(85dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 12px)); flex-direction: column; overflow: hidden; border: 1px solid var(--border); border-bottom: 0; border-radius: 1.25rem 1.25rem 0 0; background: var(--surface); box-shadow: 0 -1rem 3rem rgb(0 0 0 / 22%); animation: mobile-sheet-rise var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)); transition: transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
.mobile-sheet-panel.dragging { transition: none; }
.mobile-sheet-grabber { display: grid; flex: none; place-items: center; height: 1.25rem; touch-action: none; cursor: grab; }
.mobile-sheet-grabber span { width: 2.25rem; height: 0.3125rem; border-radius: 999px; background: var(--border); }
.mobile-sheet-header { display: flex; flex: none; align-items: center; justify-content: space-between; gap: 1rem; padding: 0 1rem 0.5rem; }
.mobile-sheet-header h2 { margin: 0; font-size: 1rem; }
.mobile-sheet-header button { display: grid; width: 2.75rem; height: 2.75rem; place-items: center; border: 0; border-radius: 999px; background: transparent; color: var(--fg-muted); cursor: pointer; }
.mobile-sheet-header button:hover { background: var(--bg); color: var(--fg); }
.mobile-sheet-body { min-height: 0; flex: 1; padding: 0 0.5rem calc(0.5rem + env(safe-area-inset-bottom, 0px)); overflow-y: auto; overscroll-behavior: contain; }
.mobile-sheet-panel.is-desktop { inset: 0 0 0 auto; width: min(28rem, 92vw); max-height: none; height: 100%; border: 0; border-left: 1px solid var(--border); border-radius: 0; animation: mobile-sheet-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1)); box-shadow: -1rem 0 3rem color-mix(in srgb, var(--bg) 45%, transparent); }
.mobile-sheet-panel.is-desktop .mobile-sheet-grabber { display: none; }
.mobile-sheet-panel.is-desktop .mobile-sheet-header { min-height: 2.5rem; padding: 0 0.625rem; border-bottom: 1px solid var(--border); }
.mobile-sheet-panel.is-desktop .mobile-sheet-header h2 { font-size: 0.9rem; font-weight: 600; }
.mobile-sheet-panel.is-desktop .mobile-sheet-header button { width: 2rem; height: 2rem; }
.mobile-sheet-panel.is-desktop .mobile-sheet-body { padding: 0; }
@keyframes mobile-sheet-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes mobile-sheet-rise { from { transform: translateY(100%); } to { transform: translateY(0); } }
@keyframes mobile-sheet-slide { from { transform: translateX(100%); } to { transform: translateX(0); } }
.mobile-sheet-header button:active { transform: scale(0.96); }
.mobile-sheet-header button { transition: background-color var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), color var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)), transform var(--dur-micro, 100ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1)); }
@media (prefers-reduced-motion: reduce) {
  .mobile-sheet-backdrop, .mobile-sheet-panel, .mobile-sheet-panel.is-desktop { animation: none; transition: none; }
  .mobile-sheet-header button { transition: none; }
  .mobile-sheet-header button:active { transform: none; }
}
</style>
