<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AlertTriangle } from "lucide-vue-next";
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
           class="relative w-[calc(100vw-40px)] max-w-[380px] rounded-2xl bg-glass-strong p-5 shadow-glass-float backdrop-blur-glass backdrop-saturate-glass outline-none">
        <div class="flex items-start gap-3">
          <div class="grid h-9 w-9 shrink-0 place-items-center rounded-lg"
               :class="pending.tone === 'default' ? 'bg-accent-soft text-accent-text-overlay' : 'bg-danger/10 text-danger-overlay'">
            <AlertTriangle :size="18" />
          </div>
          <div class="min-w-0 flex-1 pt-0.5">
            <h2 class="text-base font-semibold text-fg">{{ pending.title }}</h2>
            <p v-if="pending.message" class="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-muted-overlay">{{ pending.message }}</p>
          </div>
        </div>
        <div class="mt-5 flex gap-2 lg:justify-end">
          <UiButton variant="secondary" mobile-block data-test="confirm-cancel" @click="navigateBack">
            {{ pending.cancelLabel ?? $t("common.cancel") }}
          </UiButton>
          <UiButton
            mobile-block
            data-test="confirm-ok"
            :variant="pending.tone === 'default' ? 'primary' : 'danger'"
            @click="settleConfirm(true)"
          >{{ pending.confirmLabel ?? $t("common.confirm") }}</UiButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>
