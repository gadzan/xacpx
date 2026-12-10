<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { Teleport } from "vue";
import type { Policy, Thread, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { modalLayers, navigateBack } from "../lib/mobile-back";
import { useModalA11y } from "../lib/use-modal-a11y";
import type { ThreadEngine, ThreadScope } from "../thread/store";
import GroupMemberPanel from "./GroupMemberPanel.vue";
import GroupPolicyPanel from "./GroupPolicyPanel.vue";
import { resolveThreadLocale, threadText } from "../thread/text";

const props = defineProps<{
  scope: ThreadScope;
  store: ThreadEngine;
  thread: Thread;
  policy: Policy | null;
  events?: ThreadEvent[];
  locale?: string;
  view: "members" | "policy" | "roundtable";
}>();

const emit = defineEmits<{
  close: [];
  saved: [];
}>();

const panel = ref<HTMLElement | null>(null);
const dragY = ref(0);
const dragging = ref(false);
let startY = 0;
let closed = false;

const title = computed(() => props.view === "members"
  ? threadText("participants", resolveThreadLocale(props.locale))
  : props.view === "roundtable"
    ? threadText("collaborationRoundtable", resolveThreadLocale(props.locale))
    : threadText("policy", resolveThreadLocale(props.locale)));

function close(): void {
  if (closed) return;
  closed = true;
  emit("close");
}

function dismissFromOwnLayer(): void {
  if (closed) return;
  // A child dialog (add member / confirm removal) sits above this drawer and
  // owns the top layer; its own scrim handles dismissal. Clicking outside the
  // drawer must not tear down both layers at once.
  if (modalLayers.value[modalLayers.value.length - 1]?.close !== close) return;
  navigateBack();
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
    dismissFromOwnLayer();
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
      class="group-settings-backdrop"
      data-test="group-settings-drawer-backdrop"
      @click="dismissFromOwnLayer"
    />
    <section
      ref="panel"
      class="group-settings-drawer"
      :class="{ dragging }"
      :style="dragY ? { transform: 'translateY(' + String(dragY) + 'px)' } : undefined"
      data-test="group-settings-drawer"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
      tabindex="-1"
    >
      <div
        class="group-settings-grabber"
        data-test="group-settings-drawer-grabber"
        aria-hidden="true"
        @pointerdown="pointerDown"
        @pointermove="pointerMove"
        @pointerup="pointerUp"
        @pointercancel="pointerCancel"
      >
        <span />
      </div>
      <div class="group-settings-body">
        <GroupMemberPanel
          v-if="view === 'members'"
          :scope="scope"
          :store="store"
          :thread="thread"
          :events="events"
          :locale="locale"
          @close="dismissFromOwnLayer"
        />
        <GroupPolicyPanel
          v-else
          :scope="scope"
          :store="store"
          :thread="thread"
          :policy="policy"
          :events="events"
          :locale="locale"
          :focus="view"
          @close="dismissFromOwnLayer"
          @saved="emit('saved')"
        />
      </div>
    </section>
  </Teleport>
</template>

<style scoped>
.group-settings-backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: color-mix(in srgb, var(--bg) 45%, transparent);
  backdrop-filter: blur(2px);
  animation: group-drawer-fade var(--dur-base, 180ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
}
.group-settings-drawer {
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
  animation: group-drawer-slide var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
  outline: none;
}
.group-settings-drawer.dragging {
  transition: none;
}
.group-settings-grabber {
  display: none;
}
.group-settings-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}
.group-settings-body :deep(.group-member-panel),
.group-settings-body :deep(.group-policy-panel) {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  overflow: visible;
  border-bottom: 0;
  background: transparent;
  padding-bottom: calc(1.25rem + env(safe-area-inset-bottom, 0px));
}

@media (max-width: 639px) {
  .group-settings-backdrop {
    background: color-mix(in srgb, var(--bg) 58%, transparent);
    backdrop-filter: blur(4px);
  }
  .group-settings-drawer {
    inset: auto 0 0;
    width: 100%;
    height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    max-height: min(92dvh, calc(100dvh - env(safe-area-inset-top, 0px) - 8px));
    border: 1px solid var(--border);
    border-bottom: 0;
    border-radius: 1.25rem 1.25rem 0 0;
    background: color-mix(in srgb, var(--surface) 96%, var(--bg));
    box-shadow: 0 -1rem 3rem rgb(0 0 0 / 24%);
    animation: group-drawer-rise var(--dur-sheet, 260ms) var(--ease-sheet, cubic-bezier(0.32, 0.72, 0, 1));
    transition: transform var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
  }
  .group-settings-grabber {
    display: grid;
    flex: none;
    place-items: center;
    height: 1.375rem;
    touch-action: none;
    cursor: grab;
  }
  .group-settings-grabber span {
    width: 2.25rem;
    height: 0.3125rem;
    border-radius: 999px;
    background: var(--border);
  }
  .group-settings-body :deep(.group-member-panel),
  .group-settings-body :deep(.group-policy-panel) {
    padding-bottom: calc(1rem + env(safe-area-inset-bottom, 0px));
  }
}

@keyframes group-drawer-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes group-drawer-slide {
  from { transform: translateX(100%); }
  to { transform: translateX(0); }
}
@keyframes group-drawer-rise {
  from { transform: translateY(100%); }
  to { transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .group-settings-backdrop,
  .group-settings-drawer {
    animation: none;
    transition: none;
  }
}
</style>
