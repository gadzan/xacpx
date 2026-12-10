<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AlertTriangle, CircleHelp } from "lucide-vue-next";
import { settleConfirm, useConfirmState } from "../lib/use-confirm";
import { navigateBack, pushModal } from "../lib/mobile-back";
import UiButton from "./UiButton.vue";

// Global host for confirm({...}) — mounted once near the app root. Teleports to body so
// it overlays everything (including other dialogs). Esc cancels, Enter confirms.
const pending = useConfirmState();
const dialogEl = ref<HTMLElement | null>(null);

// The confirm owns a history entry while it is open, so the Android back key and the
// iOS swipe cancel it like Esc does instead of leaving the site.
let unregister: (() => void) | null = null;
let previouslyFocused: HTMLElement | null = null;
// The second click of a double-click on the button that opened the confirm
// lands on the scrim; without this window it would cancel the confirm at once.
const SCRIM_GRACE_MS = 350;
let openedAt = 0;

function focusables(): HTMLElement[] {
  return dialogEl.value
    ? Array.from(dialogEl.value.querySelectorAll<HTMLElement>('button:not([disabled]),[tabindex]:not([tabindex="-1"])'))
    : [];
}

watch(pending, (p, prev) => {
  if (p) {
    openedAt = performance.now();
    if (!prev) {
      previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    void nextTick(() => {
      dialogEl.value?.focus();
    });
  } else if (prev) {
    const target = previouslyFocused;
    previouslyFocused = null;
    if (target?.isConnected) target.focus();
  }
  unregister?.();
  unregister = p ? pushModal({ id: "confirm", close: () => settleConfirm(false) }) : null;
});

function onKey(e: KeyboardEvent): void {
  if (!pending.value) return;
  if (e.key === "Escape") { e.preventDefault(); navigateBack(); return; }
  if (e.key === "Enter") {
    // Never confirm from the Enter that commits an IME composition ("229" is
    // the legacy keyCode browsers report for the same event).
    if (e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    const cancelBtn = dialogEl.value?.querySelector<HTMLElement>('[data-test="confirm-cancel"]');
    if (cancelBtn && document.activeElement === cancelBtn) {
      navigateBack();
      return;
    }
    settleConfirm(true);
    return;
  }
  if (e.key === "Tab") {
    const els = focusables();
    if (!els.length) return;
    const first = els[0]!, last = els[els.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    if (!active || !dialogEl.value?.contains(active) || active === dialogEl.value) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }
}
function onScrimClick(): void {
  if (performance.now() - openedAt < SCRIM_GRACE_MS) return;
  navigateBack();
}
onMounted(() => window.addEventListener("keydown", onKey));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey);
  unregister?.();
  unregister = null;
  if (previouslyFocused?.isConnected) previouslyFocused.focus();
  previouslyFocused = null;
});
</script>

<template>
  <Teleport to="body">
    <div v-if="pending" class="fixed inset-0 z-confirm flex items-center justify-center p-4">
      <div class="absolute inset-0 bg-scrim backdrop-blur-scrim" data-test="confirm-scrim" @click="onScrimClick" />
      <!-- A confirm dialog has no ✕: cancel is the way out. -->
      <div ref="dialogEl" role="alertdialog" aria-modal="true" data-test="confirm-dialog" tabindex="-1"
           :aria-label="pending.title"
           :data-tone="pending.tone === 'danger' ? 'danger' : 'default'"
           class="confirm-panel relative max-h-[calc(100dvh-2rem)] w-[calc(100vw-40px)] max-w-[380px] overflow-y-auto overscroll-contain rounded-2xl bg-glass-strong p-5 shadow-glass-float backdrop-blur-glass backdrop-saturate-glass outline-none">
        <div class="flex items-start gap-3">
          <div data-test="confirm-icon" aria-hidden="true" class="confirm-icon grid h-9 w-9 shrink-0 place-items-center rounded-lg"
               :class="pending.tone === 'danger' ? 'bg-danger/10 text-danger-overlay' : 'bg-accent-soft text-accent-text-overlay'">
            <AlertTriangle v-if="pending.tone === 'danger'" :size="18" />
            <CircleHelp v-else :size="18" />
          </div>
          <div class="min-w-0 flex-1 pt-0.5">
            <h2 class="confirm-title text-base font-semibold text-fg break-words [overflow-wrap:anywhere]">{{ pending.title }}</h2>
            <p v-if="pending.message" class="confirm-message mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-muted-overlay [overflow-wrap:anywhere]">{{ pending.message }}</p>
          </div>
        </div>
        <div class="confirm-actions mt-5 flex min-w-0 gap-2 lg:justify-end">
          <UiButton variant="secondary" mobile-block data-test="confirm-cancel" @click="navigateBack">
            {{ pending.cancelLabel ?? $t("common.cancel") }}
          </UiButton>
          <UiButton
            mobile-block
            data-test="confirm-ok"
            :variant="pending.tone === 'danger' ? 'danger' : 'primary'"
            @click="settleConfirm(true)"
          >{{ pending.confirmLabel ?? $t("common.confirm") }}</UiButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* The confirm is a bounded surface: long copy scrolls inside it instead of
   pushing its buttons past the phone viewport. */
.confirm-panel {
  max-height: calc(100vh - 2rem);
  max-height: calc(100dvh - 2rem);
  animation: confirm-panel-pop var(--dur-base, 180ms) var(--ease-spring, cubic-bezier(0.22, 1, 0.36, 1));
}
.confirm-panel:focus-visible {
  box-shadow: inset 0 1px 0 var(--glass-highlight), inset 0 0 0 1px var(--glass-border), var(--glass-shadow);
}
.confirm-actions :deep(button) {
  min-width: 0;
}
@media (max-width: 640px) {
  .confirm-actions :deep(button) {
    min-height: 2.75rem;
  }
}
@media (max-width: 360px) {
  .confirm-actions {
    flex-wrap: wrap;
  }
  .confirm-actions :deep(button) {
    flex-basis: 100%;
  }
}
@keyframes confirm-panel-pop { from { transform: scale(0.97) translateY(6px); opacity: 0; } to { transform: scale(1) translateY(0); opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .confirm-panel {
    animation: none;
  }
}
</style>
