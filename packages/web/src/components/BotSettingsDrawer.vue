<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { Teleport } from "vue";
import type { Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { modalLayers, navigateBack } from "../lib/mobile-back";
import { useModalA11y } from "../lib/use-modal-a11y";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import { botSettingsText } from "./bot-settings/labels";
import BotEditPanel from "./BotEditPanel.vue";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  events?: ThreadEvent[];
  locale?: string;
}>();

const emit = defineEmits<{
  close: [];
  remove: [];
}>();

const panel = ref<HTMLElement | null>(null);
const dragY = ref(0);
const dragging = ref(false);
let startY = 0;
let closed = false;

const drawerLabel = computed(() => botSettingsText(props.locale ?? "en", "settings"));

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

onBeforeUnmount(() => {
  dragging.value = false;
});

useModalA11y(panel, close, { mobileOnly: false });
</script>

<template>
  <Teleport to="body">
    <div
      class="bot-settings-backdrop"
      data-test="bot-settings-drawer-backdrop"
      @click="requestClose"
    />
    <section
      ref="panel"
      class="bot-settings-drawer"
      :class="{ dragging }"
      :style="dragY ? { transform: `translateY(${dragY}px)` } : undefined"
      data-test="bot-settings-drawer"
      role="dialog"
      aria-modal="true"
      :aria-label="drawerLabel"
      tabindex="-1"
    >
      <div
        class="bot-settings-grabber"
        data-test="bot-settings-drawer-grabber"
        aria-hidden="true"
        @pointerdown="pointerDown"
        @pointermove="pointerMove"
        @pointerup="pointerUp"
        @pointercancel="pointerCancel"
      >
        <span />
      </div>
      <BotEditPanel
        :scope="scope"
        :store="store"
        :thread="thread"
        :events="events"
        :locale="locale"
        @close="requestClose"
        @remove="emit('remove')"
      />
    </section>
  </Teleport>
</template>

<style scoped>
.bot-settings-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: color-mix(in srgb, var(--bg) 45%, transparent);
  backdrop-filter: blur(2px);
  animation: bot-drawer-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.bot-settings-drawer {
  position: fixed;
  inset: 0 0 0 auto;
  z-index: 71;
  display: flex;
  flex-direction: column;
  width: min(34rem, 92vw);
  height: 100dvh;
  max-height: 100dvh;
  overflow: hidden;
  border-left: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface) 94%, var(--bg));
  box-shadow: -1rem 0 3rem color-mix(in srgb, black 22%, transparent);
  animation: bot-drawer-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  outline: none;
}
.bot-settings-drawer.dragging {
  transition: none;
}
.bot-settings-grabber {
  display: none;
}
.bot-settings-drawer :deep(.bot-edit-panel) {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  max-height: none;
  border-bottom: 0;
  background: transparent;
}
.bot-settings-drawer :deep(.bot-edit-body) {
  flex: 1 1 auto;
  padding-bottom: calc(1.25rem + env(safe-area-inset-bottom, 0px));
}

@media (max-width: 639px) {
  .bot-settings-backdrop {
    background: color-mix(in srgb, var(--bg) 58%, transparent);
    backdrop-filter: blur(4px);
  }
  .bot-settings-drawer {
    inset: auto 0 0;
    width: 100%;
    height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    max-height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    border: 1px solid var(--border);
    border-bottom: 0;
    border-radius: 1.25rem 1.25rem 0 0;
    background: color-mix(in srgb, var(--surface) 96%, var(--bg));
    box-shadow: 0 -1rem 3rem rgb(0 0 0 / 24%);
    animation: bot-drawer-rise var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
    transition: transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  }
  .bot-settings-grabber {
    display: grid;
    flex: none;
    place-items: center;
    height: 1.375rem;
    touch-action: none;
    cursor: grab;
  }
  .bot-settings-grabber span {
    width: 2.25rem;
    height: 0.3125rem;
    border-radius: 999px;
    background: var(--border);
  }
}

@keyframes bot-drawer-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes bot-drawer-slide {
  from { transform: translateX(100%); }
  to { transform: translateX(0); }
}
@keyframes bot-drawer-rise {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .bot-settings-backdrop,
  .bot-settings-drawer {
    animation: none;
    transition: none;
  }
}
</style>
